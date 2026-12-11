import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  ArrowLeft,
  ArrowUpCircle,
  CheckSquare,
  GraduationCap,
  Search,
  Sparkles,
  Square,
  Users,
} from 'lucide-react';
import {
  createSchoolRecord,
  listSchoolSubcollection,
  promoteStudentsSession,
} from '../../lib/erpDb';
import {
  buildMergedClassOptions,
  getClassSortOrder,
  normalizeGradeKey,
  STANDARD_CLASS_CATALOG,
} from '../../lib/academicCatalog';
import { PortalSession, SchoolEntityDoc } from '../../lib/types';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import {
  ConfirmDialog,
  formatMoney,
  SearchableSelect,
  SkeletonLoader,
} from '../../components/UiPrimitives';

interface PromotionDraft {
  checked: boolean; // true = PASS / GRADUATE, false = FAIL (Retained)
  skipped: boolean; // explicit skip if user wants to exclude from this batch
  passMode: 'PASS' | 'GRADUATE';
  targetClassId: string;
  targetSection: string;
  discount: string;
  remarks: string;
}

export function StudentPromotionPage({
  session,
  authUser,
  notify,
  restrictedClassIds,
  onBackToStudents,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  restrictedClassIds?: string[];
  onBackToStudents?: () => void;
}) {
  const { isSubcollectionEnabled, hasAccess, enabledModules } = useSchoolModules();
  const canEditStudent = hasAccess('students', 'edit');

  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [classes, setClasses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [fromSession, setFromSession] = useState('2025-26');
  const [toSession, setToSession] = useState('2026-27');
  const [classFilter, setClassFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [bulkTargetClassId, setBulkTargetClassId] = useState('');
  const [autoAssignFees, setAutoAssignFees] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, PromotionDraft>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  const sortedClasses = useMemo(
    () =>
      [...classes].sort(
        (a, b) =>
          getClassSortOrder(a.payload?.name || '') - getClassSortOrder(b.payload?.name || '') ||
          String(a.payload?.name || '').localeCompare(String(b.payload?.name || '')),
      ),
    [classes],
  );

  const visibleClasses = useMemo(() => {
    if (!restrictedClassIds) return sortedClasses;
    return sortedClasses.filter((c) => restrictedClassIds.includes(c.id));
  }, [sortedClasses, restrictedClassIds]);

  const mergedPromoTargets = useMemo(() => buildMergedClassOptions(sortedClasses), [sortedClasses]);

  function suggestNextClassOption(
    student: SchoolEntityDoc<any>,
    targetCatalog: ReturnType<typeof buildMergedClassOptions>,
    allClasses: Array<SchoolEntityDoc<any>>,
  ): {
    passMode: 'PASS' | 'GRADUATE';
    targetValue: string;
    section: string;
  } {
    const curOrder = getClassSortOrder(student.payload?.className || '');
    const curGradeKey = normalizeGradeKey(student.payload?.gradeKey || student.payload?.className || '');
    const maxOrder = Math.max(...STANDARD_CLASS_CATALOG.map((c) => c.order));
    if (curOrder >= maxOrder || curGradeKey === 'class_12') {
      return { passMode: 'GRADUATE', targetValue: '', section: student.payload?.section || 'A' };
    }
    const nextStd = STANDARD_CLASS_CATALOG.find((c) => c.order > curOrder);
    if (nextStd) {
      const matchedMerged = targetCatalog.find((m) => m.gradeKey === nextStd.key);
      if (matchedMerged) {
        return {
          passMode: 'PASS',
          targetValue: matchedMerged.value,
          section: student.payload?.section || matchedMerged.section || 'A',
        };
      }
    }
    const nextExisting = allClasses.find((c) => getClassSortOrder(c.payload?.name || '') > curOrder);
    if (nextExisting) {
      return {
        passMode: 'PASS',
        targetValue: nextExisting.id,
        section: student.payload?.section || nextExisting.payload?.section || 'A',
      };
    }
    return { passMode: 'PASS', targetValue: '', section: student.payload?.section || 'A' };
  }

  async function load() {
    setLoading(true);
    try {
      const [stList, clList] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'students', authUser),
        isSubcollectionEnabled('classes')
          ? listSchoolSubcollection(session.schoolId, 'classes', authUser).catch(() => [])
          : Promise.resolve([]),
      ]);
      const sorted = [...clList].sort(
        (a, b) =>
          getClassSortOrder(a.payload?.name || '') - getClassSortOrder(b.payload?.name || '') ||
          String(a.payload?.name || '').localeCompare(String(b.payload?.name || '')),
      );
      const mergedTargets = buildMergedClassOptions(sorted);

      setStudents(stList);
      setClasses(clList);

      const eligible = stList.filter(
        (s) => s.status !== 'TRANSFERRED' && s.status !== 'ARCHIVED' && s.status !== 'ALUMNI',
      );
      const firstFrom = String(eligible[0]?.payload?.academicSession || '2025-26').replace('–', '-');
      const yearMatch = /^(\d{4})/.exec(firstFrom);
      const nextYear = yearMatch ? Number(yearMatch[1]) + 1 : 2026;
      setFromSession(firstFrom);
      setToSession(`${nextYear}-${String((nextYear + 1) % 100).padStart(2, '0')}`);

      const initialDrafts: Record<string, PromotionDraft> = {};
      for (const s of eligible) {
        const sug = suggestNextClassOption(s, mergedTargets, sorted);
        initialDrafts[s.id] = {
          checked: true,
          skipped: false,
          passMode: sug.passMode,
          targetClassId: sug.targetValue,
          targetSection: sug.section,
          discount: '0',
          remarks: '',
        };
      }
      setDrafts(initialDrafts);
    } catch (err: any) {
      notify(err?.message || 'Unable to load students for session promotion.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  const eligibleStudents = useMemo(() => {
    return students.filter((s) => {
      const st = s.status || 'ACTIVE';
      if (st === 'TRANSFERRED' || st === 'ARCHIVED' || st === 'ALUMNI') return false;
      if (restrictedClassIds && !restrictedClassIds.includes(s.payload?.classId || '')) return false;
      return true;
    });
  }, [students, restrictedClassIds]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return eligibleStudents.filter((s) => {
      if (classFilter && s.payload?.classId !== classFilter) return false;
      if (q) {
        const hay = `${s.payload?.name || ''} ${s.payload?.rollNo || ''} ${s.payload?.className || ''} ${s.payload?.guardianName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [eligibleStudents, classFilter, searchQuery]);

  const activeBatchCandidates = useMemo(() => {
    // By default every student in the currently filtered scope is included unless explicitly skipped
    return filteredStudents.filter((s) => !drafts[s.id]?.skipped);
  }, [filteredStudents, drafts]);

  const counts = useMemo(() => {
    let promoting = 0;
    let graduating = 0;
    let failing = 0;
    let skipped = 0;
    for (const s of filteredStudents) {
      const d = drafts[s.id];
      if (d?.skipped) {
        skipped += 1;
      } else if (d?.checked !== false) {
        if (d?.passMode === 'GRADUATE') graduating += 1;
        else promoting += 1;
      } else {
        failing += 1;
      }
    }
    return { total: filteredStudents.length, promoting, graduating, failing, skipped };
  }, [filteredStudents, drafts]);

  function getDraft(s: SchoolEntityDoc<any>): PromotionDraft {
    return (
      drafts[s.id] || {
        checked: true,
        skipped: false,
        passMode: 'PASS',
        targetClassId: '',
        targetSection: s.payload?.section || 'A',
        discount: '0',
        remarks: '',
      }
    );
  }

  function updateRow(student: SchoolEntityDoc<any>, patch: Partial<PromotionDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [student.id]: {
        ...(prev[student.id] || {
          checked: true,
          skipped: false,
          passMode: 'PASS',
          targetClassId: '',
          targetSection: student.payload?.section || 'A',
          discount: '0',
          remarks: '',
        }),
        ...patch,
      },
    }));
  }

  function handleSelectAllVisible(checked: boolean) {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const s of filteredStudents) {
        const cur = next[s.id] || {
          checked: true,
          skipped: false,
          passMode: 'PASS',
          targetClassId: '',
          targetSection: s.payload?.section || 'A',
          discount: '0',
          remarks: '',
        };
        next[s.id] = {
          ...cur,
          skipped: false,
          checked,
        };
      }
      return next;
    });
  }

  function handleApplyBulkTarget(targetVal: string) {
    setBulkTargetClassId(targetVal);
    if (!targetVal) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const s of filteredStudents) {
        const cur = next[s.id];
        if (!cur || cur.skipped || !cur.checked) continue;
        next[s.id] = {
          ...cur,
          passMode: 'PASS',
          targetClassId: targetVal,
        };
      }
      return next;
    });
  }

  function handleAutoSuggestAll() {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const s of filteredStudents) {
        const sug = suggestNextClassOption(s, mergedPromoTargets, sortedClasses);
        next[s.id] = {
          checked: true,
          skipped: false,
          passMode: sug.passMode,
          targetClassId: sug.targetValue,
          targetSection: sug.section,
          discount: prev[s.id]?.discount || '0',
          remarks: prev[s.id]?.remarks || '',
        };
      }
      return next;
    });
    notify('Auto-suggested next class for all active students in view.');
  }

  function validateBeforeConfirm(): boolean {
    const fromS = fromSession.trim();
    const toS = toSession.trim();
    if (!fromS || !toS || fromS === toS) {
      notify('Current Session and Target Session must be valid and different (e.g. 2025-26 → 2026-27).', 'error');
      return false;
    }
    if (activeBatchCandidates.length === 0) {
      notify('No active students in this batch (all rows skipped or none found).', 'error');
      return false;
    }
    for (const s of activeBatchCandidates) {
      const d = getDraft(s);
      if (d.checked && d.passMode === 'PASS' && !d.targetClassId) {
        notify(`Select a target class for "${s.payload?.name}", or uncheck to mark Failed (Retain).`, 'error');
        return false;
      }
    }
    return true;
  }

  async function executePromotion() {
    if (!validateBeforeConfirm()) {
      setConfirmOpen(false);
      return;
    }
    setBusy(true);
    try {
      const createdCatalogMap = new Map<string, string>();
      for (const s of activeBatchCandidates) {
        const d = getDraft(s);
        if (d.checked && d.passMode === 'PASS' && d.targetClassId.startsWith('catalog:') && !createdCatalogMap.has(d.targetClassId)) {
          const gradeKey = d.targetClassId.replace('catalog:', '');
          const existing = classes.find((c) => normalizeGradeKey(c.payload?.name || '') === gradeKey);
          if (existing) {
            createdCatalogMap.set(d.targetClassId, existing.id);
          } else {
            const spec = STANDARD_CLASS_CATALOG.find((c) => c.key === gradeKey);
            const created = await createSchoolRecord({
              schoolId: session.schoolId,
              subcollection: 'classes',
              recordType: 'class',
              payload: {
                name: spec?.name || gradeKey,
                section: d.targetSection || 'A',
                roomNo: spec?.defaultRoom || '',
                capacity: 40,
                classTeacherId: '',
                classTeacherName: '',
              },
              authUser,
              auditAction: 'CLASS_AUTO_CREATED',
              actorName: session.name,
            });
            createdCatalogMap.set(d.targetClassId, created.id);
          }
        }
      }

      const payloadItems = activeBatchCandidates.map((s) => {
        const d = getDraft(s);
        const outcome: 'PASS' | 'FAIL' | 'GRADUATE' = d.checked ? d.passMode : 'FAIL';
        const resolvedTargetId =
          outcome === 'PASS' ? createdCatalogMap.get(d.targetClassId) || d.targetClassId : '';
        return {
          studentId: s.id,
          outcome,
          targetClassId: resolvedTargetId,
          targetSection: d.targetSection || s.payload?.section || 'A',
          discount: Math.max(0, Number(d.discount || 0)),
          remarks: d.remarks || '',
        };
      });

      const res = await promoteStudentsSession(authUser, session.schoolId, {
        fromSession: fromSession.trim(),
        toSession: toSession.trim(),
        autoAssignFees,
        items: payloadItems,
      });

      const totalFeesAssigned = res.results.reduce((sum, r) => sum + Number(r.feeAssigned || 0), 0);
      setConfirmOpen(false);
      await load();
      notify(
        `Session ${res.toSession} completed: ${counts.promoting} promoted, ${counts.failing} retained (failed), ${counts.graduating} graduated${
          totalFeesAssigned > 0 ? ` · ${formatMoney(totalFeesAssigned)} fees assigned` : ''
        }.`,
      );
    } catch (err: any) {
      notify(err?.message || 'Unable to execute session promotion.', 'error');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <SkeletonLoader variant="table" />;
  }

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            {onBackToStudents && (
              <button
                type="button"
                onClick={onBackToStudents}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200 mb-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Student List
              </button>
            )}
            <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-cyan-400" />
              Student Session Promotion
            </h2>
            <p className="text-xs text-slate-300">
              <b>Checked students</b> are marked <b>PASS</b> and promoted to the target class.{' '}
              <b>Unchecked students</b> are automatically marked <b>FAILED</b> and retained in their current class.
            </p>
          </div>
          {canEditStudent && (
            <button
              type="button"
              disabled={busy || activeBatchCandidates.length === 0}
              onClick={() => {
                if (validateBeforeConfirm()) setConfirmOpen(true);
              }}
              className="erp-btn-primary text-xs whitespace-nowrap"
            >
              <ArrowUpCircle className="w-4 h-4" />
              {busy ? 'Processing…' : `Execute Promotion (${activeBatchCandidates.length})`}
            </button>
          )}
        </div>

        {/* Session & Class Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-[#1e3d70]">
          <label className="text-xs text-slate-300 space-y-1">
            <span className="font-semibold">Current Session *</span>
            <input
              className="erp-input"
              value={fromSession}
              onChange={(e) => setFromSession(e.target.value)}
              placeholder="e.g. 2025-26"
            />
          </label>
          <label className="text-xs text-slate-300 space-y-1">
            <span className="font-semibold">Target Next Session *</span>
            <input
              className="erp-input"
              value={toSession}
              onChange={(e) => setToSession(e.target.value)}
              placeholder="e.g. 2026-27"
            />
          </label>
          <div className="text-xs text-slate-300 space-y-1">
            <span className="font-semibold">Filter Class</span>
            <SearchableSelect
              value={classFilter}
              placeholder="All Active Classes"
              emptyOptionLabel="All Active Classes"
              searchPlaceholder="Search class…"
              options={visibleClasses.map((c) => ({
                value: c.id,
                label: `${c.payload?.name || ''} ${c.payload?.section || ''}`.trim(),
              }))}
              onChange={setClassFilter}
            />
          </div>
          <div className="text-xs text-slate-300 space-y-1">
            <span className="font-semibold">Apply Target Class to Selected</span>
            <SearchableSelect
              value={bulkTargetClassId}
              placeholder="Bulk set target class…"
              emptyOptionLabel="Choose target class…"
              searchPlaceholder="Search next class…"
              options={mergedPromoTargets.map((opt) => ({
                value: opt.value,
                label: opt.gradeName,
                subLabel: opt.existingClassId ? 'Configured' : 'Will Auto-Create',
              }))}
              onChange={handleApplyBulkTarget}
            />
          </div>
        </div>

        {/* Bulk Controls & Search */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleSelectAllVisible(true)}
              className="erp-btn-secondary text-xs !py-1.5"
            >
              <CheckSquare className="w-3.5 h-3.5 text-emerald-400" /> Select All (Promote)
            </button>
            <button
              type="button"
              onClick={() => handleSelectAllVisible(false)}
              className="erp-btn-secondary text-xs !py-1.5"
            >
              <Square className="w-3.5 h-3.5 text-amber-400" /> Unselect All (All Failed)
            </button>
            <button
              type="button"
              onClick={handleAutoSuggestAll}
              className="erp-btn-secondary text-xs !py-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" /> Auto-Suggest Next Class
            </button>
            <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer ml-1">
              <input
                type="checkbox"
                checked={autoAssignFees}
                onChange={(e) => setAutoAssignFees(e.target.checked)}
                className="w-4 h-4 accent-cyan-400"
              />
              <span>Auto-assign next session fees</span>
            </label>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              className="erp-input !pl-8 text-xs"
              placeholder="Search student or roll no…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* Clean Metric Strip */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300 pt-1 tabular-nums">
          <span>
            Showing: <b className="text-white">{counts.total}</b>
          </span>
          <span>·</span>
          <span>
            Promoting (Checked): <b className="text-emerald-300">{counts.promoting}</b>
          </span>
          <span>·</span>
          <span>
            Failed / Retaining (Unchecked): <b className="text-amber-300">{counts.failing}</b>
          </span>
          {counts.graduating > 0 && (
            <>
              <span>·</span>
              <span>
                Graduating: <b className="text-cyan-300">{counts.graduating}</b>
              </span>
            </>
          )}
          {counts.skipped > 0 && (
            <>
              <span>·</span>
              <span>
                Skipped: <b className="text-slate-400">{counts.skipped}</b>
              </span>
            </>
          )}
        </div>
      </div>

      {/* Student Promotion List */}
      <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-3">
        {filteredStudents.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <Users className="w-8 h-8 text-slate-500 mx-auto" />
            <p className="text-sm font-semibold text-white">No active students match this filter</p>
            <p className="text-xs text-slate-400">
              Select another class or clear the search box to review eligible students.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredStudents.map((s) => {
              const draft = getDraft(s);
              const isPromote = draft.checked && !draft.skipped;
              const isFail = !draft.checked && !draft.skipped;

              return (
                <div
                  key={s.id}
                  className={`rounded-xl border p-3.5 transition-all grid grid-cols-1 lg:grid-cols-12 gap-3 items-center ${
                    draft.skipped
                      ? 'border-[#1d396a] bg-[#07132b]/50 opacity-60'
                      : isPromote
                        ? 'border-emerald-500/45 bg-[#091d42]/90'
                        : 'border-amber-500/50 bg-[#1a182d]/80'
                  }`}
                >
                  {/* Checkbox + Student Identity */}
                  <div className="lg:col-span-3 flex items-start gap-3 min-w-0">
                    <input
                      type="checkbox"
                      checked={draft.checked && !draft.skipped}
                      disabled={!canEditStudent}
                      onChange={(e) => updateRow(s, { checked: e.target.checked, skipped: false })}
                      className="w-4 h-4 mt-1 accent-emerald-400 cursor-pointer shrink-0"
                      aria-label={`Promote ${s.payload?.name}`}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-white truncate">{s.payload?.name}</p>
                      <p className="text-xs text-slate-300 truncate">
                        {s.payload?.className || 'Unassigned'}
                        {s.payload?.rollNo ? ` · Roll #${s.payload.rollNo}` : ''}
                      </p>
                      <p className="text-[11px] mt-0.5 font-semibold">
                        {draft.skipped ? (
                          <span className="text-slate-400">Skipped from this batch</span>
                        ) : isPromote ? (
                          <span className="text-emerald-300">
                            {draft.passMode === 'GRADUATE' ? 'PASS · Graduating Alumni' : 'PASS · Promoting'}
                          </span>
                        ) : (
                          <span className="text-amber-300">FAILED · Retaining in Current Class</span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Outcome Mode / Retained Status */}
                  <div className="lg:col-span-2">
                    {draft.skipped ? (
                      <div className="text-xs px-3 py-2 rounded-xl border border-[#24497d] bg-[#061024] text-slate-400">
                        Excluded
                      </div>
                    ) : isFail ? (
                      <div className="text-xs px-3 py-2 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-200 font-semibold">
                        FAILED → Retain
                      </div>
                    ) : (
                      <select
                        className="erp-input text-xs !py-2"
                        value={draft.passMode}
                        disabled={!canEditStudent}
                        onChange={(e) => {
                          const nextMode = e.target.value as 'PASS' | 'GRADUATE';
                          const sug =
                            nextMode === 'PASS' && !draft.targetClassId
                              ? suggestNextClassOption(s, mergedPromoTargets, sortedClasses)
                              : null;
                          updateRow(s, {
                            passMode: nextMode,
                            targetClassId: sug?.targetValue || draft.targetClassId,
                          });
                        }}
                      >
                        <option value="PASS">PASS → Next Class</option>
                        <option value="GRADUATE">PASS → Graduate Alumni</option>
                      </select>
                    )}
                  </div>

                  {/* Target Class / Retention Summary */}
                  <div className="lg:col-span-3">
                    {draft.skipped ? (
                      <div className="text-xs text-slate-400">No changes will be saved</div>
                    ) : isFail ? (
                      <div className="text-xs px-3 py-2 rounded-xl border border-[#24497d] bg-[#061024] text-slate-200">
                        Stays in <b>{s.payload?.className || 'Current Class'}</b>
                      </div>
                    ) : draft.passMode === 'GRADUATE' ? (
                      <div className="text-xs px-3 py-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-200 font-semibold">
                        Moved to Alumni Directory
                      </div>
                    ) : (
                      <SearchableSelect
                        value={draft.targetClassId}
                        disabled={!canEditStudent}
                        placeholder="Target Class *"
                        searchPlaceholder="Search next class…"
                        options={mergedPromoTargets.map((opt) => ({
                          value: opt.value,
                          label: opt.gradeName,
                          subLabel: opt.existingClassId ? 'Configured' : 'Will Auto-Create',
                        }))}
                        onChange={(val) => updateRow(s, { targetClassId: val })}
                      />
                    )}
                  </div>

                  {/* Section + Concession */}
                  <div className="lg:col-span-2 grid grid-cols-2 gap-2">
                    <input
                      className="erp-input text-xs !py-2"
                      placeholder="Sec"
                      disabled={!canEditStudent || draft.skipped || (isPromote && draft.passMode === 'GRADUATE')}
                      value={draft.targetSection}
                      onChange={(e) => updateRow(s, { targetSection: e.target.value })}
                      title="Target Section"
                    />
                    <input
                      type="number"
                      min={0}
                      className="erp-input text-xs !py-2"
                      placeholder="Disc ₹"
                      disabled={!canEditStudent || draft.skipped || !autoAssignFees || (isPromote && draft.passMode === 'GRADUATE')}
                      value={draft.discount}
                      onChange={(e) => updateRow(s, { discount: e.target.value })}
                      title="Fee Discount ₹"
                    />
                  </div>

                  {/* Optional Skip Toggle */}
                  <div className="lg:col-span-2 flex justify-end">
                    <button
                      type="button"
                      disabled={!canEditStudent}
                      onClick={() => updateRow(s, { skipped: !draft.skipped })}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition whitespace-nowrap ${
                        draft.skipped
                          ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                          : 'border-[#25467d] bg-[#081530] text-slate-300 hover:text-white'
                      }`}
                    >
                      {draft.skipped ? 'Include Back' : 'Skip Student'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {canEditStudent && filteredStudents.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#1e3d70]">
            <p className="text-xs text-slate-300 tabular-nums">
              Ready for <b>{toSession}</b>: <b>{counts.promoting}</b> promote · <b>{counts.failing}</b> fail (retain)
              {counts.graduating > 0 ? ` · ${counts.graduating} graduate` : ''}
              {counts.skipped > 0 ? ` · ${counts.skipped} skipped` : ''}
            </p>
            <button
              type="button"
              disabled={busy || activeBatchCandidates.length === 0}
              onClick={() => {
                if (validateBeforeConfirm()) setConfirmOpen(true);
              }}
              className="erp-btn-primary text-xs whitespace-nowrap"
            >
              <ArrowUpCircle className="w-4 h-4" />
              {busy ? 'Processing…' : 'Execute Session Promotion'}
            </button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Confirm Student Session Promotion"
        message={`Process session ${fromSession} → ${toSession} for ${activeBatchCandidates.length} student(s)? ${counts.promoting} will be promoted, ${counts.failing} unchecked student(s) will be marked FAILED and retained in their current class${
          counts.graduating > 0 ? `, and ${counts.graduating} will graduate to Alumni` : ''
        }.`}
        confirmLabel="Confirm & Execute"
        busy={busy}
        onConfirm={executePromotion}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
