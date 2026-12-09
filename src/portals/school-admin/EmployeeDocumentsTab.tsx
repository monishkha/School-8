import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { User } from '../../lib/authTypes';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  Eye,
  FileCheck2,
  FileText,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  DocumentVerificationStatus,
  EMPLOYEE_DOCUMENT_CATEGORIES,
  EmployeeDocumentRecord,
} from '../../lib/types';
import {
  deleteEmployeeDocument,
  updateEmployeeDocument,
  uploadEmployeeDocument,
} from '../../lib/erpDb';
import { formatFileSize, prepareEmployeeUploadFile } from './employeeFileHelper';
import { Modal } from '../../components/UiPrimitives';
import { usePlatformTheme } from '../../lib/useTheme';

export interface DraftEmployeeDocumentItem {
  id: string;
  categoryKey: string;
  categoryLabel: string;
  customCategory?: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  dataUrl: string;
  verificationStatus: DocumentVerificationStatus;
  verificationNotes?: string;
  uploadedAt: string;
}

export interface CustomDocCategory {
  key: string;
  label: string;
  description: string;
}

interface PendingDocumentRow {
  rowId: string;
  categoryKey: string;
  categoryLabel: string;
}

const DOC_CATEGORY_STORAGE_PREFIX = 'educore_custom_doc_categories_';

function loadStoredCustomCategories(schoolId?: string): CustomDocCategory[] {
  if (!schoolId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`${DOC_CATEGORY_STORAGE_PREFIX}${schoolId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((c) => c && typeof c.key === 'string' && typeof c.label === 'string')
      : [];
  } catch {
    return [];
  }
}

function saveStoredCustomCategories(schoolId: string | undefined, list: CustomDocCategory[]): void {
  if (!schoolId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${DOC_CATEGORY_STORAGE_PREFIX}${schoolId}`, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

interface DocumentTypeDropdownProps {
  valueKey: string;
  valueLabel: string;
  categories: CustomDocCategory[];
  baseKeySet: Set<string>;
  onSelect: (cat: CustomDocCategory) => void;
  onAddNewRowWithCategory: (cat: CustomDocCategory) => void;
  onCreateCustomCategory: (label: string, action: 'select' | 'append_row') => void;
  onRemoveCustomCategory: (key: string, label: string) => void;
  disabled?: boolean;
}

function DocumentTypeDropdown({
  valueKey,
  valueLabel,
  categories,
  baseKeySet,
  onSelect,
  onAddNewRowWithCategory,
  onCreateCustomCategory,
  onRemoveCustomCategory,
  disabled = false,
}: DocumentTypeDropdownProps) {
  const { theme } = usePlatformTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 280,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function updatePosition() {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 300 && rect.top > spaceBelow;
    const width = Math.max(rect.width, 280);
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    setCoords({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left: Math.min(Math.max(8, rect.left), maxLeft),
      width: Math.min(width, window.innerWidth - 16),
      openUp,
    });
  }

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onResizeOrScroll = () => updatePosition();
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) => c.label.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
    );
  }, [categories, search]);

  const customCats = filtered.filter((c) => !baseKeySet.has(c.key));
  const defaultCats = filtered.filter((c) => baseKeySet.has(c.key));
  const exactExists = categories.some((c) => c.label.trim().toLowerCase() === search.trim().toLowerCase());

  function handleQuickCreate(action: 'select' | 'append_row') {
    const clean = search.trim();
    if (!clean) {
      inputRef.current?.focus();
      return;
    }
    onCreateCustomCategory(clean, action);
    setSearch('');
    if (action === 'select') setOpen(false);
  }

  const menuContent = open ? (
    <div className={theme === 'light' ? 'erp-theme-scope' : ''}>
      <div
        ref={menuRef}
        style={{
          position: 'fixed',
          left: coords.left,
          width: coords.width,
          top: coords.openUp ? undefined : coords.top,
          bottom: coords.openUp && typeof window !== 'undefined' ? window.innerHeight - coords.top : undefined,
        }}
        onMouseDown={(e) => e.stopPropagation()}
        className="z-[180] rounded-xl border border-[#2a5492] bg-[#081530] shadow-2xl overflow-hidden"
      >
        <div className="p-2 border-b border-[#1c396b] bg-[#0b1c40] space-y-1.5">
          <div className="flex items-center gap-1.5">
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleQuickCreate('select');
                }
              }}
              placeholder="Search or type custom document…"
              className="erp-input !h-8 !text-xs flex-1"
            />
            <button
              type="button"
              onClick={() => handleQuickCreate(valueKey ? 'append_row' : 'select')}
              className="h-8 px-2.5 rounded-lg border border-cyan-400/45 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30 text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
          {search.trim() && !exactExists && (
            <p className="text-[10px] text-cyan-300 px-0.5">
              Click <b>+ Add</b> to create &ldquo;{search.trim()}&rdquo; as a document category.
            </p>
          )}
        </div>

        <div className="max-h-60 overflow-y-auto divide-y divide-[#132952]">
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-400">
              No matching document type. Click <b>+ Add</b> above to create &ldquo;{search.trim()}&rdquo;.
            </div>
          ) : (
            <>
              {customCats.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-300 bg-[#0c1d42]/80">
                    Custom Document Types
                  </div>
                  {customCats.map((cat) => {
                    const selected = cat.key === valueKey;
                    return (
                      <div
                        key={cat.key}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs transition ${
                          selected ? 'bg-cyan-500/15 text-white' : 'text-slate-200 hover:bg-[#102652]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelect(cat);
                            setOpen(false);
                          }}
                          className="flex-1 text-left flex items-center gap-2 min-w-0"
                        >
                          <Check className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-cyan-400 opacity-100' : 'opacity-0'}`} />
                          <span className="truncate font-medium">{cat.label}</span>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddNewRowWithCategory(cat);
                              setOpen(false);
                            }}
                            title={`Add another ${cat.label} row`}
                            className="w-6 h-6 rounded-md border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/30 flex items-center justify-center transition"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveCustomCategory(cat.key, cat.label);
                            }}
                            title={`Remove custom category "${cat.label}"`}
                            className="w-6 h-6 rounded-md border border-slate-700 text-slate-400 hover:text-rose-300 hover:border-rose-500/40 flex items-center justify-center transition"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div>
                <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 bg-[#0c1d42]/60">
                  Standard KYC &amp; Document Types
                </div>
                {defaultCats.map((cat) => {
                  const selected = cat.key === valueKey;
                  return (
                    <div
                      key={cat.key}
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs transition ${
                        selected ? 'bg-cyan-500/15 text-white' : 'text-slate-200 hover:bg-[#102652]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(cat);
                          setOpen(false);
                        }}
                        className="flex-1 text-left flex items-center gap-2 min-w-0"
                      >
                        <Check className={`w-3.5 h-3.5 shrink-0 ${selected ? 'text-cyan-400 opacity-100' : 'opacity-0'}`} />
                        <div className="min-w-0">
                          <div className="truncate font-medium">{cat.label}</div>
                          <div className="truncate text-[10px] text-slate-400">{cat.description}</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddNewRowWithCategory(cat);
                          setOpen(false);
                        }}
                        title={`Add new row with ${cat.label}`}
                        className="w-6 h-6 rounded-md border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/30 flex items-center justify-center shrink-0 transition"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className="erp-input w-full h-10 text-sm flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
      >
        <span className={`truncate ${valueLabel ? 'text-white font-medium' : 'text-slate-400'}`}>
          {valueLabel || 'Select Document Type…'}
        </span>
        <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180 text-cyan-300' : ''}`} />
      </button>
      {typeof document !== 'undefined' && menuContent ? createPortal(menuContent, document.body) : null}
    </>
  );
}

interface EmployeeDocumentsTabProps {
  mode: 'draft' | 'live';
  draftDocs?: DraftEmployeeDocumentItem[];
  onDraftChange?: (nextDocs: DraftEmployeeDocumentItem[]) => void;
  customCategories?: CustomDocCategory[];
  onCustomCategoriesChange?: (next: CustomDocCategory[]) => void;
  schoolId?: string;
  employeeId?: string;
  authUser?: User;
  liveDocs?: EmployeeDocumentRecord[];
  onLiveRefresh?: () => Promise<void> | void;
  canManage?: boolean;
  canVerify?: boolean;
  documentsRestricted?: boolean;
  notify: (msg: string, type?: 'success' | 'error') => void;
}

export function EmployeeDocumentsTab({
  mode,
  draftDocs = [],
  onDraftChange,
  customCategories: controlledCustomCategories,
  onCustomCategoriesChange,
  schoolId,
  employeeId,
  authUser,
  liveDocs = [],
  onLiveRefresh,
  canManage = true,
  canVerify = true,
  documentsRestricted = false,
  notify,
}: EmployeeDocumentsTabProps) {
  const [internalCustomCategories, setInternalCustomCategories] = useState<CustomDocCategory[]>(() =>
    loadStoredCustomCategories(schoolId),
  );
  const customCategories = controlledCustomCategories ?? internalCustomCategories;
  const setCustomCategories = (updater: (prev: CustomDocCategory[]) => CustomDocCategory[]) => {
    const next = updater(customCategories);
    saveStoredCustomCategories(schoolId, next);
    if (onCustomCategoriesChange) {
      onCustomCategoriesChange(next);
    } else {
      setInternalCustomCategories(next);
    }
  };

  // Pending rows hold newly created document slots before a file is picked
  const [pendingRows, setPendingRows] = useState<PendingDocumentRow[]>([]);
  const [previewDoc, setPreviewDoc] = useState<{
    fileName: string;
    mimeType: string;
    dataUrl: string;
    categoryLabel: string;
    verificationStatus: DocumentVerificationStatus;
  } | null>(null);
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<{
    id: string;
    categoryKey: string;
    categoryLabel: string;
  } | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  const items: Array<DraftEmployeeDocumentItem | EmployeeDocumentRecord> =
    mode === 'draft' ? draftDocs : liveDocs;

  const baseKeySet = useMemo(() => new Set<string>(EMPLOYEE_DOCUMENT_CATEGORIES.map((c) => c.key)), []);

  const allCategories = useMemo(() => {
    const discoveredCustom = items
      .filter((d) => d.categoryKey && !baseKeySet.has(d.categoryKey))
      .map((d) => ({
        key: d.categoryKey,
        label: d.customCategory || d.categoryLabel || d.categoryKey,
        description: 'Custom document type',
      }));
    const mergedMap = new Map<string, CustomDocCategory>();
    for (const c of [...customCategories, ...discoveredCustom]) {
      if (!mergedMap.has(c.key) && !baseKeySet.has(c.key)) {
        mergedMap.set(c.key, c);
      }
    }
    for (const c of EMPLOYEE_DOCUMENT_CATEGORIES) {
      mergedMap.set(c.key, { key: c.key, label: c.label, description: c.description });
    }
    return Array.from(mergedMap.values());
  }, [items, customCategories, baseKeySet]);

  // Show one default starter pending row only when there are 0 uploaded docs & 0 pending rows
  useEffect(() => {
    if (canManage && items.length === 0 && pendingRows.length === 0) {
      const starter = EMPLOYEE_DOCUMENT_CATEGORIES[0];
      setPendingRows([
        {
          rowId: `docrow_${Date.now()}`,
          categoryKey: starter.key,
          categoryLabel: starter.label,
        },
      ]);
    }
  }, [canManage, items.length, pendingRows.length]);

  if (documentsRestricted) {
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200 flex items-center gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0" />
        <div>
          <div className="font-semibold">Document Access Restricted</div>
          <div className="text-xs text-amber-200/80 mt-0.5">
            Your current role does not have permission to view or manage employee KYC &amp; qualification documents.
          </div>
        </div>
      </div>
    );
  }

  function createCustomCategoryEntry(label: string): CustomDocCategory | null {
    const clean = label.trim();
    if (!clean) return null;
    const existing = allCategories.find((c) => c.label.trim().toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    const asciiSlug = clean
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    let key = asciiSlug ? `custom_${asciiSlug}` : `custom_${Date.now().toString(36)}`;
    if (allCategories.some((c) => c.key === key)) {
      key = `${key}_${Date.now().toString(36).slice(-4)}`;
    }
    const created: CustomDocCategory = {
      key,
      label: clean,
      description: 'School-defined custom document type',
    };
    setCustomCategories((prev) => [created, ...prev]);
    notify(`Added custom document type "${clean}".`);
    return created;
  }

  function addBlankPendingRow(preset?: CustomDocCategory) {
    const defaultCat = preset || allCategories[0] || EMPLOYEE_DOCUMENT_CATEGORIES[0];
    setPendingRows((prev) => [
      ...prev,
      {
        rowId: `docrow_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        categoryKey: defaultCat.key,
        categoryLabel: defaultCat.label,
      },
    ]);
  }

  async function handleFileUploadForRow(
    rowId: string,
    categoryKey: string,
    categoryLabel: string,
    fileList: FileList | null,
  ) {
    if (!fileList || !fileList.length) return;
    setBusyRowId(rowId);
    try {
      const files = Array.from(fileList);
      if (mode === 'draft') {
        const added: DraftEmployeeDocumentItem[] = [];
        for (const f of files) {
          const encoded = await prepareEmployeeUploadFile(f);
          added.push({
            id: `draftdoc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            categoryKey,
            categoryLabel,
            customCategory: EMPLOYEE_DOCUMENT_CATEGORIES.some((c) => c.key === categoryKey) ? '' : categoryLabel,
            fileName: encoded.fileName,
            mimeType: encoded.mimeType,
            fileSize: encoded.fileSize,
            dataUrl: encoded.dataUrl,
            verificationStatus: 'Pending',
            uploadedAt: new Date().toISOString(),
          });
        }
        onDraftChange?.([...draftDocs, ...added]);
        setPendingRows((prev) => prev.filter((r) => r.rowId !== rowId));
        notify(`Uploaded ${added.length} file${added.length > 1 ? 's' : ''} under ${categoryLabel}.`);
      } else if (authUser && schoolId && employeeId) {
        for (const f of files) {
          const encoded = await prepareEmployeeUploadFile(f);
          await uploadEmployeeDocument(authUser, schoolId, employeeId, {
            categoryKey,
            categoryLabel,
            customCategory: EMPLOYEE_DOCUMENT_CATEGORIES.some((c) => c.key === categoryKey) ? '' : categoryLabel,
            fileName: encoded.fileName,
            mimeType: encoded.mimeType,
            dataUrl: encoded.dataUrl,
            verificationStatus: 'Pending',
          });
        }
        setPendingRows((prev) => prev.filter((r) => r.rowId !== rowId));
        await onLiveRefresh?.();
        notify(`Uploaded ${files.length} document${files.length > 1 ? 's' : ''} under ${categoryLabel}.`);
      }
    } catch (err: any) {
      notify(err?.message || 'Unable to upload selected file.', 'error');
    } finally {
      setBusyRowId(null);
    }
  }

  async function handleChangeSavedDocCategory(docId: string, cat: CustomDocCategory) {
    setBusyRowId(docId);
    try {
      if (mode === 'draft') {
        onDraftChange?.(
          draftDocs.map((d) =>
            d.id === docId
              ? {
                  ...d,
                  categoryKey: cat.key,
                  categoryLabel: cat.label,
                  customCategory: baseKeySet.has(cat.key) ? '' : cat.label,
                }
              : d,
          ),
        );
      } else if (authUser && schoolId && employeeId) {
        if (docId.startsWith('legacy_att_')) {
          notify('Re-upload legacy attachment to reassign category.', 'error');
          return;
        }
        await updateEmployeeDocument(authUser, schoolId, employeeId, docId, {
          categoryLabel: cat.label,
        });
        await onLiveRefresh?.();
      }
      notify(`Document type updated to ${cat.label}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to update document category.', 'error');
    } finally {
      setBusyRowId(null);
    }
  }

  async function handleReplaceFile(file: File | null) {
    if (!file || !replaceTarget) return;
    setBusyRowId(replaceTarget.id);
    try {
      const encoded = await prepareEmployeeUploadFile(file);
      if (mode === 'draft') {
        onDraftChange?.(
          draftDocs.map((d) =>
            d.id === replaceTarget.id
              ? {
                  ...d,
                  fileName: encoded.fileName,
                  mimeType: encoded.mimeType,
                  fileSize: encoded.fileSize,
                  dataUrl: encoded.dataUrl,
                  verificationStatus: 'Pending',
                  uploadedAt: new Date().toISOString(),
                }
              : d,
          ),
        );
        notify(`Replaced file in ${replaceTarget.categoryLabel}.`);
      } else if (authUser && schoolId && employeeId) {
        if (replaceTarget.id.startsWith('legacy_att_')) {
          await uploadEmployeeDocument(authUser, schoolId, employeeId, {
            categoryKey: replaceTarget.categoryKey,
            categoryLabel: replaceTarget.categoryLabel,
            fileName: encoded.fileName,
            mimeType: encoded.mimeType,
            dataUrl: encoded.dataUrl,
          });
          await deleteEmployeeDocument(authUser, schoolId, employeeId, replaceTarget.id).catch(() => undefined);
        } else {
          await updateEmployeeDocument(authUser, schoolId, employeeId, replaceTarget.id, {
            fileName: encoded.fileName,
            mimeType: encoded.mimeType,
            dataUrl: encoded.dataUrl,
          });
        }
        await onLiveRefresh?.();
        notify(`Replaced "${encoded.fileName}".`);
      }
    } catch (err: any) {
      notify(err?.message || 'Unable to replace document.', 'error');
    } finally {
      setBusyRowId(null);
      setReplaceTarget(null);
    }
  }

  async function handleDeleteSavedDoc(docId: string) {
    setBusyRowId(docId);
    try {
      if (mode === 'draft') {
        onDraftChange?.(draftDocs.filter((d) => d.id !== docId));
        notify('Document removed.');
      } else if (authUser && schoolId && employeeId) {
        await deleteEmployeeDocument(authUser, schoolId, employeeId, docId);
        await onLiveRefresh?.();
        notify('Document deleted.');
      }
    } catch (err: any) {
      notify(err?.message || 'Unable to delete document.', 'error');
    } finally {
      setBusyRowId(null);
    }
  }

  async function handleVerifyStatus(docId: string, nextStatus: DocumentVerificationStatus) {
    if (!canVerify) return;
    setBusyRowId(docId);
    try {
      if (mode === 'draft') {
        onDraftChange?.(
          draftDocs.map((d) => (d.id === docId ? { ...d, verificationStatus: nextStatus } : d)),
        );
      } else if (authUser && schoolId && employeeId) {
        if (docId.startsWith('legacy_att_')) {
          notify('Re-upload legacy attachment to store verification status.', 'error');
          return;
        }
        await updateEmployeeDocument(authUser, schoolId, employeeId, docId, {
          verificationStatus: nextStatus,
        });
        await onLiveRefresh?.();
        notify(`Verification status updated to ${nextStatus}.`);
      }
    } catch (err: any) {
      notify(err?.message || 'Unable to update verification status.', 'error');
    } finally {
      setBusyRowId(null);
    }
  }

  function renderVerificationBadge(status: DocumentVerificationStatus) {
    if (status === 'Verified') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 shrink-0">
          <CheckCircle2 className="w-3 h-3" /> Verified
        </span>
      );
    }
    if (status === 'Rejected') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 shrink-0">
          <XCircle className="w-3 h-3" /> Rejected
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200 shrink-0">
        <Clock3 className="w-3 h-3" /> Pending
      </span>
    );
  }

  const totalUploaded = items.length;
  const verifiedCount = items.filter((i) => i.verificationStatus === 'Verified').length;

  return (
    <div className="space-y-3.5">
      {/* Header bar with + Add Document button */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#24497d] bg-[#081530]/80 p-3.5">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
            <FileCheck2 className="w-4 h-4 text-cyan-300" />
            {totalUploaded} Document{totalUploaded === 1 ? '' : 's'} Uploaded
          </span>
          <span className="text-emerald-300 font-medium">{verifiedCount} Verified</span>
          <span className="text-slate-400">Accepted: PDF, JPG, JPEG, PNG</span>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => addBlankPendingRow()}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-cyan-400/45 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25 text-xs font-semibold transition shrink-0"
          >
            <Plus className="w-3.5 h-3.5" /> Add Document
          </button>
        )}
      </div>

      {/* Hidden replace input */}
      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          e.target.value = '';
          handleReplaceFile(f);
        }}
      />

      {/* Dynamic Row List (modeled on SalaryComponentsEditor) */}
      <div className="space-y-2.5">
        {items.map((doc) => {
          const isPdf = doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.fileName);
          const isBusy = busyRowId === doc.id;
          return (
            <div
              key={doc.id}
              className="rounded-xl border border-[#24497d] bg-[#081530]/75 p-3 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center"
            >
              {/* Column 1: Document Type Selector */}
              <div className="lg:col-span-4 min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                  Document Type
                </div>
                <DocumentTypeDropdown
                  valueKey={doc.categoryKey}
                  valueLabel={doc.customCategory || doc.categoryLabel}
                  categories={allCategories}
                  baseKeySet={baseKeySet}
                  disabled={!canManage || isBusy}
                  onSelect={(cat) => handleChangeSavedDocCategory(doc.id, cat)}
                  onAddNewRowWithCategory={(cat) => addBlankPendingRow(cat)}
                  onCreateCustomCategory={(label, action) => {
                    const created = createCustomCategoryEntry(label);
                    if (!created) return;
                    if (action === 'append_row') {
                      addBlankPendingRow(created);
                    } else {
                      handleChangeSavedDocCategory(doc.id, created);
                    }
                  }}
                  onRemoveCustomCategory={(key, label) => {
                    setCustomCategories((prev) => prev.filter((c) => c.key !== key));
                    notify(`Removed custom type "${label}".`);
                  }}
                />
              </div>

              {/* Column 2: Uploaded File + Actions */}
              <div className="lg:col-span-7 min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                  Uploaded File &amp; Verification
                </div>
                <div className="rounded-xl border border-[#24497d] bg-[#051026] p-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg border border-slate-700 bg-slate-900 flex items-center justify-center shrink-0 overflow-hidden">
                      {isPdf ? (
                        <FileText className="w-4 h-4 text-rose-300" />
                      ) : doc.dataUrl ? (
                        <img src={doc.dataUrl} alt={doc.fileName} className="w-full h-full object-cover" />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-cyan-300" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate" title={doc.fileName}>
                        {doc.fileName}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {formatFileSize(doc.fileSize)} · {isPdf ? 'PDF' : 'Image'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {renderVerificationBadge(doc.verificationStatus)}

                    <button
                      type="button"
                      onClick={() =>
                        setPreviewDoc({
                          fileName: doc.fileName,
                          mimeType: doc.mimeType,
                          dataUrl: doc.dataUrl,
                          categoryLabel: doc.customCategory || doc.categoryLabel,
                          verificationStatus: doc.verificationStatus,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-slate-800/80 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <Eye className="w-3 h-3" /> Preview
                    </button>

                    <a
                      href={doc.dataUrl}
                      download={doc.fileName}
                      className="inline-flex items-center gap-1 rounded-md bg-slate-800/80 hover:bg-slate-700 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <Download className="w-3 h-3" /> Download
                    </a>

                    {canManage && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setReplaceTarget({
                            id: doc.id,
                            categoryKey: doc.categoryKey,
                            categoryLabel: doc.customCategory || doc.categoryLabel,
                          });
                          replaceInputRef.current?.click();
                        }}
                        className="inline-flex items-center gap-1 rounded-md bg-slate-800/80 hover:bg-slate-700 px-2 py-1 text-[11px] text-cyan-200 disabled:opacity-50"
                      >
                        <RefreshCw className="w-3 h-3" /> Replace
                      </button>
                    )}

                    {canVerify && (
                      <select
                        aria-label="Document verification status"
                        disabled={isBusy}
                        value={doc.verificationStatus}
                        onChange={(e) =>
                          handleVerifyStatus(doc.id, e.target.value as DocumentVerificationStatus)
                        }
                        className="rounded-md border border-[#24497d] bg-[#081530] px-2 py-0.5 text-[11px] text-slate-200"
                      >
                        <option value="Pending">Pending</option>
                        <option value="Verified">Verified</option>
                        <option value="Rejected">Rejected</option>
                      </select>
                    )}
                  </div>
                </div>
              </div>

              {/* Column 3: Delete Row */}
              <div className="lg:col-span-1 flex lg:justify-end">
                {canManage && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleDeleteSavedDoc(doc.id)}
                    title="Delete document"
                    aria-label="Delete document"
                    className="h-10 w-10 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 flex items-center justify-center transition disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {/* Pending / New Empty Upload Rows */}
        {canManage &&
          pendingRows.map((row) => {
            const isBusy = busyRowId === row.rowId;
            return (
              <div
                key={row.rowId}
                className="rounded-xl border border-dashed border-cyan-500/40 bg-[#081530]/55 p-3 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center"
              >
                <div className="lg:col-span-4 min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300 mb-1">
                    Document Type
                  </div>
                  <DocumentTypeDropdown
                    valueKey={row.categoryKey}
                    valueLabel={row.categoryLabel}
                    categories={allCategories}
                    baseKeySet={baseKeySet}
                    disabled={isBusy}
                    onSelect={(cat) =>
                      setPendingRows((prev) =>
                        prev.map((r) =>
                          r.rowId === row.rowId
                            ? { ...r, categoryKey: cat.key, categoryLabel: cat.label }
                            : r,
                        ),
                      )
                    }
                    onAddNewRowWithCategory={(cat) => addBlankPendingRow(cat)}
                    onCreateCustomCategory={(label, action) => {
                      const created = createCustomCategoryEntry(label);
                      if (!created) return;
                      if (action === 'append_row') {
                        addBlankPendingRow(created);
                      } else {
                        setPendingRows((prev) =>
                          prev.map((r) =>
                            r.rowId === row.rowId
                              ? { ...r, categoryKey: created.key, categoryLabel: created.label }
                              : r,
                          ),
                        );
                      }
                    }}
                    onRemoveCustomCategory={(key, label) => {
                      setCustomCategories((prev) => prev.filter((c) => c.key !== key));
                      notify(`Removed custom type "${label}".`);
                    }}
                  />
                </div>

                <div className="lg:col-span-7 min-w-0">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300 mb-1">
                    Upload PDF or Image
                  </div>
                  <label
                    className={`h-10 rounded-xl border border-cyan-400/45 bg-cyan-500/12 hover:bg-cyan-500/20 px-3 flex items-center justify-center gap-2 text-xs font-semibold text-cyan-100 cursor-pointer transition ${
                      isBusy ? 'opacity-60 pointer-events-none' : ''
                    }`}
                  >
                    <Upload className="w-4 h-4 text-cyan-300" />
                    <span>{isBusy ? 'Uploading file…' : `Choose ${row.categoryLabel} (PDF / JPG / PNG)`}</span>
                    <input
                      type="file"
                      multiple
                      accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                      className="hidden"
                      onChange={(e) => {
                        const files = e.target.files;
                        handleFileUploadForRow(row.rowId, row.categoryKey, row.categoryLabel, files).finally(() => {
                          e.target.value = '';
                        });
                      }}
                    />
                  </label>
                </div>

                <div className="lg:col-span-1 flex lg:justify-end">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setPendingRows((prev) => prev.filter((r) => r.rowId !== row.rowId))}
                    title="Remove row"
                    aria-label="Remove row"
                    className="h-10 w-10 rounded-xl border border-slate-700 bg-slate-900/50 text-slate-400 hover:text-rose-300 hover:border-rose-500/40 flex items-center justify-center transition"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}

        {items.length === 0 && (!canManage || pendingRows.length === 0) && (
          <div className="rounded-xl border border-dashed border-[#24497d] bg-[#061126] p-5 text-center text-xs text-slate-400">
            No employee documents uploaded yet.
            {canManage && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => addBlankPendingRow()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Document
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Document Preview Modal */}
      <Modal
        open={Boolean(previewDoc)}
        onClose={() => setPreviewDoc(null)}
        title={previewDoc ? `${previewDoc.categoryLabel} — ${previewDoc.fileName}` : 'Preview Document'}
        maxWidth="max-w-3xl"
      >
        {previewDoc && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-300">
              {renderVerificationBadge(previewDoc.verificationStatus)}
              <a
                href={previewDoc.dataUrl}
                download={previewDoc.fileName}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                <Download className="w-3.5 h-3.5" /> Download File
              </a>
            </div>
            <div className="rounded-xl border border-[#24497d] bg-[#050d21] p-2 flex items-center justify-center min-h-[340px]">
              {previewDoc.mimeType === 'application/pdf' || /\.pdf$/i.test(previewDoc.fileName) ? (
                <iframe
                  title={previewDoc.fileName}
                  src={previewDoc.dataUrl}
                  className="w-full h-[500px] rounded-lg bg-white"
                />
              ) : (
                <img
                  src={previewDoc.dataUrl}
                  alt={previewDoc.fileName}
                  className="max-h-[520px] w-auto object-contain rounded-lg"
                />
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
