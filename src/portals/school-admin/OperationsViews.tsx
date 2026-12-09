import React, { useEffect, useMemo, useState } from 'react';
import { User } from '../../lib/authTypes';
import {
  BedDouble,
  BookOpen,
  Bus,
  CalendarDays,
  Download,
  Edit3,
  FileText,
  IndianRupee,
  Package,
  Paperclip,
  Plus,
  Send,
  Sliders,
  Trash2,
  Upload,
  UserCheck,
  Utensils,
  Wallet,
} from 'lucide-react';
import {
  authorizeSchoolExport,
  createSchoolRecord,
  deleteSchoolRecord,
  listSchoolSubcollection,
  tsToIso,
  updateSchoolRecord,
} from '../../lib/erpDb';
import { downloadCsv } from '../../lib/exports';
import { useSchoolModules } from '../../lib/ModuleAccessContext';
import { buildAuditEventTargetModules, isModuleEnabledInList } from '../../lib/moduleCatalog';
import { isCalendarConfigRecord } from '../../lib/attendanceEngine';
import { AttachmentItem, PortalSession, SchoolEntityDoc } from '../../lib/types';
import {
  AttachmentGalleryModal,
  ClearFiltersButton,
  ConfirmDialog,
  CustomFieldInputs,
  DataTable,
  FilterSelect,
  formatMoney,
  Modal,
  MultiAttachmentInput,
  SearchableSelect,
  StatusBadge,
} from '../../components/UiPrimitives';

export function TransportView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [buses, setBuses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [drivers, setDrivers] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [routes, setRoutes] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [assignments, setAssignments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [maintenance, setMaintenance] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [customFields, setCustomFields] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [departments, setDepartments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundRequests, setFundRequests] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundDisbursements, setFundDisbursements] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundExpenses, setFundExpenses] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [driverForm, setDriverForm] = useState({ name: '', phone: '', licenseNo: '', licenseExpiry: '', experienceYears: '3' });
  const [editingDriver, setEditingDriver] = useState<SchoolEntityDoc<any> | null>(null);
  const [busForm, setBusForm] = useState({ busNumber: '', driverId: '', driverName: '', driverPhone: '', capacity: '40', routeId: '', custom: {} as Record<string, any> });
  const [editingBus, setEditingBus] = useState<SchoolEntityDoc<any> | null>(null);
  const [routeForm, setRouteForm] = useState({ name: '', stops: '', monthlyFee: '1500' });
  const [editingRoute, setEditingRoute] = useState<SchoolEntityDoc<any> | null>(null);
  const [assignForm, setAssignForm] = useState({ studentId: '', busId: '', stopName: '' });
  const [maintForm, setMaintForm] = useState<{ busId: string; description: string; cost: string; attachments: AttachmentItem[] }>({
    busId: '',
    description: '',
    cost: '2500',
    attachments: [],
  });
  const [galleryTarget, setGalleryTarget] = useState<{ title: string; items: AttachmentItem[] } | null>(null);
  const [delTarget, setDelTarget] = useState<{ subcollection: string; id: string; title: string; label: string } | null>(null);
  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [moneyReqForm, setMoneyReqForm] = useState({ purpose: 'Diesel / Monthly Fleet Fuel & Service', requestedAmount: '15000' });
  const [riderBusFilter, setRiderBusFilter] = useState('');
  const [maintBusFilter, setMaintBusFilter] = useState('');
  const [maintStatusFilter, setMaintStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);

  const filteredAssignments = useMemo(
    () => (riderBusFilter ? assignments.filter((a) => a.payload?.busId === riderBusFilter) : assignments),
    [assignments, riderBusFilter],
  );
  const filteredMaintenance = useMemo(
    () =>
      maintenance.filter((m) => {
        if (maintBusFilter && m.payload?.busId !== maintBusFilter) return false;
        if (maintStatusFilter && (m.status || 'PENDING') !== maintStatusFilter) return false;
        return true;
      }),
    [maintenance, maintBusFilter, maintStatusFilter],
  );

  const { isModuleEnabled, isSubcollectionEnabled, enabledModules } = useSchoolModules();
  const driversEnabled = isModuleEnabled('drivers');

  async function load() {
    try {
      const [bs, dr, rt, as, mn, stu, cf, dep, fr, fd, fe] = await Promise.all([
        isSubcollectionEnabled('buses') ? listSchoolSubcollection(session.schoolId, 'buses', authUser).catch(() => []) : Promise.resolve([]),
        driversEnabled ? listSchoolSubcollection(session.schoolId, 'drivers', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('transport_routes') ? listSchoolSubcollection(session.schoolId, 'transport_routes', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('transport_assignments') ? listSchoolSubcollection(session.schoolId, 'transport_assignments', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('transport_maintenance') ? listSchoolSubcollection(session.schoolId, 'transport_maintenance', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('custom_fields') ? listSchoolSubcollection(session.schoolId, 'custom_fields', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('departments') ? listSchoolSubcollection(session.schoolId, 'departments', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fund_requests') ? listSchoolSubcollection(session.schoolId, 'fund_requests', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fund_disbursements') ? listSchoolSubcollection(session.schoolId, 'fund_disbursements', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('fund_expenses') ? listSchoolSubcollection(session.schoolId, 'fund_expenses', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setBuses(bs);
      setDrivers(dr);
      setRoutes(rt);
      setAssignments(as);
      setMaintenance(mn);
      setStudents(stu.filter((s) => s.status === 'ACTIVE'));
      setCustomFields(cf);
      setDepartments(dep);
      setFundRequests(fr);
      setFundDisbursements(fd);
      setFundExpenses(fe);
    } catch (err: any) {
      notify(err?.message || 'Failed to load transport operations.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  const transportDept = departments.find((d) => /transport|bus|fleet/i.test(String(d.payload?.name || '')));
  const transportRequests = fundRequests.filter(
    (r) =>
      (transportDept && r.payload?.departmentId === transportDept.id) ||
      /transport|bus|fleet/i.test(String(r.payload?.departmentName || '')),
  );
  const transportReqIds = new Set(transportRequests.map((r) => r.id));
  const transportDisbursements = fundDisbursements.filter((d) => transportReqIds.has(d.payload?.requestId));
  const moneyReceived = transportDisbursements
    .filter((d) => d.status === 'CONFIRMED')
    .reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
  const pendingConfirmCount = transportDisbursements.filter((d) => d.status === 'TRANSFERRED').length;
  const totalMaintSpend =
    maintenance.reduce((s, m) => s + Number(m.payload?.cost || 0), 0) +
    fundExpenses.filter((x) => transportReqIds.has(x.payload?.requestId)).reduce((s, x) => s + Number(x.payload?.amount || 0), 0);
  const transportBalance = moneyReceived - totalMaintSpend;

  async function saveDriver(e: React.FormEvent) {
    e.preventDefault();
    if (!driverForm.name.trim()) return;
    setBusy(true);
    try {
      const payload = {
        name: driverForm.name.trim(),
        phone: driverForm.phone.trim(),
        licenseNo: driverForm.licenseNo.trim(),
        licenseExpiry: driverForm.licenseExpiry,
        experienceYears: Math.max(0, Number(driverForm.experienceYears) || 0),
      };
      if (editingDriver) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'drivers',
          docId: editingDriver.id,
          payloadPatch: payload,
          authUser,
          auditAction: 'DRIVER_UPDATED',
          actorName: session.name,
        });
        notify('Driver details updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'drivers',
          recordType: 'driver',
          status: 'ACTIVE',
          payload,
          authUser,
          auditAction: 'DRIVER_ADDED',
          actorName: session.name,
        });
        notify('Bus driver registered.');
      }
      setEditingDriver(null);
      setDriverForm({ name: '', phone: '', licenseNo: '', licenseExpiry: '', experienceYears: '3' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save driver details.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function submitMoneyRequest(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(moneyReqForm.requestedAmount) || 0;
    if (amt <= 0) {
      notify('Enter a valid amount to request.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        recordType: 'fund_request',
        status: 'PENDING',
        payload: {
          departmentId: transportDept?.id || session.departmentId || 'transport',
          departmentName: transportDept?.payload?.name || 'Transport',
          purpose: moneyReqForm.purpose.trim(),
          requestedAmount: amt,
          approvedAmount: 0,
          requestedByName: session.name,
          requestedByEmail: session.memberEmail,
        },
        authUser,
        auditAction: 'FUND_REQUEST_CREATED',
        actorName: session.name,
      });
      setReqModalOpen(false);
      setMoneyReqForm({ purpose: 'Diesel / Monthly Fleet Fuel & Service', requestedAmount: '15000' });
      await load();
      notify('Money request sent to Accounts & School Admin.');
    } catch (err: any) {
      notify(err?.message || 'Unable to send money request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveRoute(e: React.FormEvent) {
    e.preventDefault();
    if (!routeForm.name.trim()) return;
    if ((Number(routeForm.monthlyFee) || 0) < 0) {
      notify('Monthly route fee cannot be negative.', 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = { ...routeForm, name: routeForm.name.trim(), monthlyFee: Number(routeForm.monthlyFee) || 0 };
      if (editingRoute) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'transport_routes',
          docId: editingRoute.id,
          fullPayload: payload,
          authUser,
          auditAction: 'ROUTE_UPDATED',
          actorName: session.name,
        });
        notify('Transport route updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'transport_routes',
          recordType: 'route',
          payload,
          authUser,
        });
        notify('Transport route added.');
      }
      setEditingRoute(null);
      setRouteForm({ name: '', stops: '', monthlyFee: '1500' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save transport route.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveBus(e: React.FormEvent) {
    e.preventDefault();
    if (!busForm.busNumber.trim()) return;
    const cap = Number(busForm.capacity);
    if (!Number.isFinite(cap) || cap <= 0) {
      notify('Bus capacity must be at least 1 seat.', 'error');
      return;
    }
    setBusy(true);
    try {
      const rt = routes.find((r) => r.id === busForm.routeId);
      const drv = drivers.find((d) => d.id === busForm.driverId);
      const payload = {
        ...busForm,
        busNumber: busForm.busNumber.trim(),
        driverName: drv?.payload?.name || busForm.driverName.trim(),
        driverPhone: drv?.payload?.phone || busForm.driverPhone.trim(),
        capacity: cap,
        routeName: rt?.payload?.name || 'Unassigned',
      };
      if (editingBus) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'buses',
          docId: editingBus.id,
          fullPayload: payload,
          authUser,
          auditAction: 'BUS_UPDATED',
          actorName: session.name,
        });
        notify('Bus details updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'buses',
          recordType: 'bus',
          payload,
          authUser,
          auditAction: 'BUS_ADDED',
          actorName: session.name,
        });
        notify('Bus added to fleet.');
      }
      setEditingBus(null);
      setBusForm({ busNumber: '', driverId: '', driverName: '', driverPhone: '', capacity: '40', routeId: '', custom: {} });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save bus.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function assignStudent(e: React.FormEvent) {
    e.preventDefault();
    const bus = buses.find((b) => b.id === assignForm.busId);
    const stu = students.find((s) => s.id === assignForm.studentId);
    if (!bus || !stu) return;
    const used = assignments.filter((a) => a.payload?.busId === bus.id && a.status === 'ACTIVE').length;
    if (used >= Number(bus.payload?.capacity || 0)) {
      notify(`Bus ${bus.payload?.busNumber} is at full capacity (${bus.payload?.capacity} seats).`, 'error');
      return;
    }
    const rt = routes.find((r) => r.id === bus.payload?.routeId);
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'transport_assignments',
        recordType: 'transport_assignment',
        payload: {
          studentId: stu.id,
          studentName: stu.payload?.name,
          busId: bus.id,
          busNumber: bus.payload?.busNumber,
          routeName: bus.payload?.routeName || rt?.payload?.name || '',
          monthlyFee: Number(rt?.payload?.monthlyFee || 0),
          stopName: assignForm.stopName.trim(),
        },
        authUser,
      });
      setAssignForm({ studentId: '', busId: '', stopName: '' });
      await load();
      notify(`${stu.payload?.name} assigned to ${bus.payload?.busNumber}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to assign student to bus.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function addMaintenance(e: React.FormEvent) {
    e.preventDefault();
    const bus = buses.find((b) => b.id === maintForm.busId);
    if (!bus) return;
    const cost = Number(maintForm.cost);
    if (!Number.isFinite(cost) || cost <= 0) {
      notify('Maintenance / fuel cost must be greater than ₹0.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'transport_maintenance',
        recordType: 'transport_maintenance',
        status: 'PENDING',
        payload: {
          busId: bus.id,
          busNumber: bus.payload?.busNumber,
          description: maintForm.description.trim(),
          category: maintForm.description.trim(),
          cost,
          attachments: maintForm.attachments,
          date: new Date().toISOString().slice(0, 10),
        },
        authUser,
      });
      setMaintForm({ busId: '', description: '', cost: '2500', attachments: [] });
      await load();
      notify('Maintenance / fuel expense logged with bills.');
    } catch (err: any) {
      notify(err?.message || 'Unable to log maintenance expense.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function completeMaintenance(m: SchoolEntityDoc<any>) {
    setBusy(true);
    try {
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'transport_maintenance',
        docId: m.id,
        status: 'PAID_COMPLETED',
        authUser,
      });
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'ledger_entries',
        recordType: 'ledger',
        status: 'POSTED',
        payload: {
          entryType: 'EXPENSE',
          category: 'Transport Maintenance',
          reference: m.payload?.busNumber,
          amount: Number(m.payload?.cost || 0),
          description: m.payload?.description,
          entryDate: m.payload?.date,
        },
        authUser,
      });
      await load();
      notify('Maintenance completed & posted to ledger.');
    } catch (err: any) {
      notify(err?.message || 'Unable to complete maintenance payment.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteTransportRecord() {
    if (!delTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: delTarget.subcollection,
        docId: delTarget.id,
        authUser,
      });
      const label = delTarget.label;
      setDelTarget(null);
      await load();
      notify(`${label} deleted.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to delete record.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Transport Cashflow & Money Request Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="erp-glass-emerald rounded-2xl p-4">
          <span className="text-xs text-emerald-300 font-semibold flex items-center gap-1.5">
            <Wallet className="w-4 h-4" /> Money Received (Accounts)
          </span>
          <p className="text-2xl font-extrabold text-white tabular-nums mt-1">{formatMoney(moneyReceived)}</p>
          <p className="text-[11px] text-slate-300 mt-0.5">
            {pendingConfirmCount > 0
              ? `${pendingConfirmCount} transfer awaiting confirmation`
              : driversEnabled
                ? `${drivers.length} drivers · ${buses.length} buses`
                : `${buses.length} active buses`}
          </p>
        </div>
        <div className="erp-glass-amber rounded-2xl p-4">
          <span className="text-xs text-amber-300 font-semibold flex items-center gap-1.5">
            <IndianRupee className="w-4 h-4" /> Fuel &amp; Repair Spend
          </span>
          <p className="text-2xl font-extrabold text-white tabular-nums mt-1">{formatMoney(totalMaintSpend)}</p>
          <p className="text-[11px] text-slate-300 mt-0.5">{maintenance.length} service &amp; fuel logs</p>
        </div>
        <div className="erp-glass-cyan rounded-2xl p-4">
          <span className="text-xs text-cyan-300 font-semibold">Department Cash Balance</span>
          <p className={`text-2xl font-extrabold tabular-nums mt-1 ${transportBalance >= 0 ? 'text-white' : 'text-rose-300'}`}>
            {formatMoney(transportBalance)}
          </p>
          <p className="text-[11px] text-slate-300 mt-0.5">Received minus logged fleet spend</p>
        </div>
        <div className="erp-glass rounded-2xl p-4 flex flex-col justify-between gap-2">
          <div>
            <p className="text-xs text-slate-300 font-semibold">Need Fuel or Repair Budget?</p>
            <p className="text-[11px] text-slate-400">Request goes directly to Accounts / Admin.</p>
          </div>
          <button type="button" onClick={() => setReqModalOpen(true)} className="erp-btn-primary text-xs w-full">
            <Send className="w-3.5 h-3.5" /> Request Money
          </button>
        </div>
      </div>

      {/* Pending Disbursement Confirmations for Transport */}
      {transportDisbursements.some((d) => d.status === 'TRANSFERRED') && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/35 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-emerald-300">Incoming Fund Transfer Ready to Confirm</p>
            <p className="text-xs text-slate-300">Confirm receipt so Accounts and Transport balances stay reconciled.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {transportDisbursements
              .filter((d) => d.status === 'TRANSFERRED')
              .map((d) => (
                <button
                  key={d.id}
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await updateSchoolRecord({
                        schoolId: session.schoolId,
                        subcollection: 'fund_disbursements',
                        docId: d.id,
                        status: 'CONFIRMED',
                        payloadPatch: { confirmedBy: session.name, confirmedAt: new Date().toISOString() },
                        authUser,
                      });
                      await load();
                      notify(`Confirmed receipt of ${formatMoney(d.payload?.amount)} (UTR: ${d.payload?.utr}).`);
                    } catch (err: any) {
                      notify(err?.message || 'Unable to confirm transfer.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="erp-btn-primary text-xs"
                >
                  Confirm {formatMoney(d.payload?.amount)} ({d.payload?.utr})
                </button>
              ))}
          </div>
        </div>
      )}

      {/* Drivers Registry + Route + Bus + Assign Rider */}
      <div className={`grid grid-cols-1 lg:grid-cols-2 ${driversEnabled ? 'xl:grid-cols-4' : 'xl:grid-cols-3'} gap-4`}>
        {driversEnabled && (
        <form onSubmit={saveDriver} className="erp-glass rounded-2xl p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-400" /> {editingDriver ? 'Edit Driver' : 'Add Bus Driver'}
          </h3>
          <input className="erp-input" required placeholder="Driver Full Name *" value={driverForm.name} onChange={(e) => setDriverForm({ ...driverForm, name: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <input className="erp-input" required placeholder="Phone *" value={driverForm.phone} onChange={(e) => setDriverForm({ ...driverForm, phone: e.target.value })} />
            <input type="number" className="erp-input" placeholder="Exp (yrs)" value={driverForm.experienceYears} onChange={(e) => setDriverForm({ ...driverForm, experienceYears: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input className="erp-input" required placeholder="DL Number *" value={driverForm.licenseNo} onChange={(e) => setDriverForm({ ...driverForm, licenseNo: e.target.value })} />
            <input type="date" className="erp-input" title="License Expiry" value={driverForm.licenseExpiry} onChange={(e) => setDriverForm({ ...driverForm, licenseExpiry: e.target.value })} />
          </div>
          <div className="flex gap-2">
            {editingDriver && (
              <button
                type="button"
                onClick={() => {
                  setEditingDriver(null);
                  setDriverForm({ name: '', phone: '', licenseNo: '', licenseExpiry: '', experienceYears: '3' });
                }}
                className="erp-btn-secondary flex-1 text-xs"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1 text-xs">
              {editingDriver ? 'Update Driver' : 'Save Driver'}
            </button>
          </div>
        </form>
        )}

        <form onSubmit={saveRoute} className="erp-glass rounded-2xl p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Bus className="w-4 h-4 text-cyan-400" /> {editingRoute ? 'Edit Route' : 'Add Route'}
          </h3>
          <input className="erp-input" required placeholder="Route Name" value={routeForm.name} onChange={(e) => setRouteForm({ ...routeForm, name: e.target.value })} />
          <input className="erp-input" placeholder="Stops (comma separated)" value={routeForm.stops} onChange={(e) => setRouteForm({ ...routeForm, stops: e.target.value })} />
          <input type="number" min={0} className="erp-input" placeholder="Monthly Fee ₹" value={routeForm.monthlyFee} onChange={(e) => setRouteForm({ ...routeForm, monthlyFee: e.target.value })} />
          <div className="flex gap-2">
            {editingRoute && (
              <button
                type="button"
                onClick={() => {
                  setEditingRoute(null);
                  setRouteForm({ name: '', stops: '', monthlyFee: '1500' });
                }}
                className="erp-btn-secondary flex-1 text-xs"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1 text-xs">
              {editingRoute ? 'Update Route' : 'Save Route'}
            </button>
          </div>
        </form>

        <form onSubmit={saveBus} className="erp-glass rounded-2xl p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-white">{editingBus ? 'Edit Bus' : driversEnabled ? 'Register Bus & Assign Driver' : 'Register Bus'}</h3>
          <input className="erp-input" required placeholder="Bus Number (e.g. RJ14-PB-1024)" value={busForm.busNumber} onChange={(e) => setBusForm({ ...busForm, busNumber: e.target.value })} />
          {driversEnabled && (
            <SearchableSelect
              value={busForm.driverId}
              placeholder="Select Registered Driver (optional)"
              emptyOptionLabel="Select Registered Driver (or type below)"
              searchPlaceholder="Search driver name or license…"
              options={drivers
                .filter((d) => d.status === 'ACTIVE')
                .map((d) => ({
                  value: d.id,
                  label: String(d.payload?.name || d.id),
                  subLabel: d.payload?.licenseNo ? `DL: ${d.payload.licenseNo}` : undefined,
                }))}
              onChange={(id) => {
                const drv = drivers.find((d) => d.id === id);
                setBusForm({
                  ...busForm,
                  driverId: id,
                  driverName: drv?.payload?.name || busForm.driverName,
                  driverPhone: drv?.payload?.phone || busForm.driverPhone,
                });
              }}
            />
          )}
          <div className="grid grid-cols-2 gap-2">
            <input className="erp-input" required placeholder="Driver Name" value={busForm.driverName} onChange={(e) => setBusForm({ ...busForm, driverName: e.target.value })} />
            <input className="erp-input" placeholder="Driver Phone" value={busForm.driverPhone} onChange={(e) => setBusForm({ ...busForm, driverPhone: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input type="number" min={1} className="erp-input" placeholder="Seats" value={busForm.capacity} onChange={(e) => setBusForm({ ...busForm, capacity: e.target.value })} />
            <SearchableSelect
              value={busForm.routeId}
              placeholder="Route…"
              emptyOptionLabel="No Route"
              searchPlaceholder="Search route…"
              options={routes.map((r) => ({ value: r.id, label: String(r.payload?.name || r.id) }))}
              onChange={(val) => setBusForm({ ...busForm, routeId: val })}
            />
          </div>
          <CustomFieldInputs fields={customFields} entityType="bus" values={busForm.custom} onChange={(custom) => setBusForm({ ...busForm, custom })} />
          <div className="flex gap-2">
            {editingBus && (
              <button
                type="button"
                onClick={() => {
                  setEditingBus(null);
                  setBusForm({ busNumber: '', driverId: '', driverName: '', driverPhone: '', capacity: '40', routeId: '', custom: {} });
                }}
                className="erp-btn-secondary flex-1 text-xs"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1 text-xs">
              {editingBus ? 'Update Bus' : 'Add Bus'}
            </button>
          </div>
        </form>

        <form onSubmit={assignStudent} className="erp-glass rounded-2xl p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-white">Assign Student to Bus</h3>
          <SearchableSelect
            required
            value={assignForm.studentId}
            placeholder="Select Student *"
            emptyOptionLabel="Select Student *"
            searchPlaceholder="Search student name or class…"
            options={students.map((s) => ({
              value: s.id,
              label: String(s.payload?.name || s.id),
              subLabel: String(s.payload?.className || ''),
            }))}
            onChange={(val) => setAssignForm({ ...assignForm, studentId: val })}
          />
          <SearchableSelect
            required
            value={assignForm.busId}
            placeholder="Select Bus *"
            emptyOptionLabel="Select Bus *"
            searchPlaceholder="Search bus number…"
            options={buses.map((b) => ({
              value: b.id,
              label: String(b.payload?.busNumber || b.id),
              subLabel: `Cap: ${b.payload?.capacity}`,
            }))}
            onChange={(val) => setAssignForm({ ...assignForm, busId: val })}
          />
          <input className="erp-input" required placeholder="Pickup Stop" value={assignForm.stopName} onChange={(e) => setAssignForm({ ...assignForm, stopName: e.target.value })} />
          <button type="submit" disabled={busy} className="erp-btn-primary w-full text-xs">Assign Rider</button>
        </form>
      </div>

      {/* Drivers Table + Fleet Table */}
      <div className={`grid grid-cols-1 ${driversEnabled ? 'lg:grid-cols-2' : ''} gap-4`}>
        {driversEnabled && (
        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Driver Registry ({drivers.length})</h3>
          <DataTable
            data={drivers}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingDriver(r);
              setDriverForm({
                name: r.payload?.name || '',
                phone: r.payload?.phone || '',
                licenseNo: r.payload?.licenseNo || '',
                licenseExpiry: r.payload?.licenseExpiry || '',
                experienceYears: String(r.payload?.experienceYears ?? 3),
              });
            }}
            columns={[
              {
                key: 'drv',
                header: 'Driver',
                render: (r) => (
                  <div>
                    <b className="text-white">{r.payload?.name}</b>
                    <p className="text-[11px] text-slate-400">{r.payload?.phone} · {r.payload?.experienceYears || 0} yrs exp</p>
                  </div>
                ),
              },
              {
                key: 'dl',
                header: 'License #',
                render: (r) => (
                  <div>
                    <span className="font-mono text-xs text-cyan-300">{r.payload?.licenseNo || '—'}</span>
                    {r.payload?.licenseExpiry && <p className="text-[10px] text-slate-400">Exp: {r.payload.licenseExpiry}</p>}
                  </div>
                ),
              },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingDriver(r);
                        setDriverForm({
                          name: r.payload?.name || '',
                          phone: r.payload?.phone || '',
                          licenseNo: r.payload?.licenseNo || '',
                          licenseExpiry: r.payload?.licenseExpiry || '',
                          experienceYears: String(r.payload?.experienceYears ?? 3),
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Driver"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'drivers',
                          id: r.id,
                          title: 'Delete Driver?',
                          label: `Driver "${r.payload?.name}"`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Driver"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
            emptyTitle="No drivers added yet"
            emptyDescription="Add bus drivers with phone and DL details to assign them to buses."
          />
        </div>
        )}

        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Fleet &amp; Capacity ({buses.length})</h3>
          <DataTable
            data={buses}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingBus(r);
              setBusForm({
                busNumber: r.payload?.busNumber || '',
                driverId: r.payload?.driverId || '',
                driverName: r.payload?.driverName || '',
                driverPhone: r.payload?.driverPhone || '',
                capacity: String(r.payload?.capacity ?? 40),
                routeId: r.payload?.routeId || '',
                custom: r.payload?.custom || {},
              });
            }}
            columns={[
              { key: 'num', header: 'Bus', render: (r) => <b>{r.payload?.busNumber}</b> },
              { key: 'drv', header: 'Driver', render: (r) => `${r.payload?.driverName} (${r.payload?.driverPhone || ''})` },
              { key: 'rt', header: 'Route', render: (r) => r.payload?.routeName },
              {
                key: 'cap',
                header: 'Occupancy',
                render: (r) => `${assignments.filter((a) => a.payload?.busId === r.id && a.status === 'ACTIVE').length} / ${r.payload?.capacity}`,
              },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingBus(r);
                        setBusForm({
                          busNumber: r.payload?.busNumber || '',
                          driverId: r.payload?.driverId || '',
                          driverName: r.payload?.driverName || '',
                          driverPhone: r.payload?.driverPhone || '',
                          capacity: String(r.payload?.capacity ?? 40),
                          routeId: r.payload?.routeId || '',
                          custom: r.payload?.custom || {},
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Bus"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'buses',
                          id: r.id,
                          title: 'Delete Bus?',
                          label: `Bus "${r.payload?.busNumber}"`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Bus"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>

      {/* Routes Directory & Student Bus Riders */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Routes &amp; Tariffs ({routes.length})</h3>
          <DataTable
            data={routes}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingRoute(r);
              setRouteForm({
                name: r.payload?.name || '',
                stops: r.payload?.stops || '',
                monthlyFee: String(r.payload?.monthlyFee ?? 1500),
              });
            }}
            columns={[
              { key: 'name', header: 'Route', render: (r) => <b>{r.payload?.name}</b> },
              { key: 'stops', header: 'Stops', render: (r) => <span className="text-xs text-slate-300">{r.payload?.stops || '—'}</span> },
              { key: 'fee', header: 'Monthly Fee', render: (r) => <span className="tabular-nums text-emerald-300">{formatMoney(r.payload?.monthlyFee)}</span> },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRoute(r);
                        setRouteForm({
                          name: r.payload?.name || '',
                          stops: r.payload?.stops || '',
                          monthlyFee: String(r.payload?.monthlyFee ?? 1500),
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Route"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'transport_routes',
                          id: r.id,
                          title: 'Delete Route?',
                          label: `Route "${r.payload?.name}"`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Route"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>

        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Assigned Student Riders ({filteredAssignments.length})</h3>
          <DataTable
            data={filteredAssignments}
            rowKey={(r) => r.id}
            searchPlaceholder="Search student, bus, pickup stop…"
            filters={
              <>
                <FilterSelect
                  label="Filter riders by bus"
                  value={riderBusFilter}
                  onChange={setRiderBusFilter}
                  options={[
                    { value: '', label: 'All Buses' },
                    ...buses.map((b) => ({
                      value: b.id,
                      label: b.payload?.busNumber || b.id,
                    })),
                  ]}
                />
                <ClearFiltersButton
                  activeCount={riderBusFilter ? 1 : 0}
                  onClick={() => setRiderBusFilter('')}
                />
              </>
            }
            columns={[
              { key: 'stu', header: 'Student', render: (r) => <b>{r.payload?.studentName}</b> },
              { key: 'bus', header: 'Bus / Route', render: (r) => `${r.payload?.busNumber} · ${r.payload?.routeName || ''}` },
              { key: 'stop', header: 'Pickup Stop', render: (r) => r.payload?.stopName || '—' },
              {
                key: 'act',
                header: '',
                render: (r) => (
                  <button
                    type="button"
                    onClick={() =>
                      setDelTarget({
                        subcollection: 'transport_assignments',
                        id: r.id,
                        title: 'Remove Bus Rider?',
                        label: `Bus assignment for "${r.payload?.studentName}"`,
                      })
                    }
                    className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                    title="Remove rider"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ),
              },
            ]}
          />
        </div>
      </div>

      {/* Fuel / Repair Expense Form with Multi-Bill Upload + Maintenance Table */}
      <div className="erp-glass rounded-2xl p-4 space-y-4">
        <form onSubmit={addMaintenance} className="space-y-3">
          <h3 className="text-sm font-bold text-white">Log Fuel / Repair Expense with Bills</h3>
          <div className="flex flex-wrap gap-2">
            <div className="w-full sm:w-48">
              <SearchableSelect
                required
                value={maintForm.busId}
                placeholder="Select Bus *"
                emptyOptionLabel="Select Bus *"
                searchPlaceholder="Search bus…"
                options={buses.map((b) => ({ value: b.id, label: String(b.payload?.busNumber || b.id) }))}
                onChange={(val) => setMaintForm({ ...maintForm, busId: val })}
              />
            </div>
            <input className="erp-input w-full sm:!flex-1 sm:min-w-[180px]" required placeholder="Fuel / Repair / Tyre Service Note *" value={maintForm.description} onChange={(e) => setMaintForm({ ...maintForm, description: e.target.value })} />
            <input type="number" min={1} className="erp-input w-full sm:!w-28" required placeholder="Cost ₹" value={maintForm.cost} onChange={(e) => setMaintForm({ ...maintForm, cost: e.target.value })} />
            <button type="submit" disabled={busy} className="erp-btn-primary text-xs w-full sm:w-auto">Log Expense</button>
          </div>
          <MultiAttachmentInput
            attachments={maintForm.attachments}
            onChange={(attachments) => setMaintForm({ ...maintForm, attachments })}
            presetCategories={['Fuel Bill', 'Repair Invoice', 'Toll / Permit', 'Receipt']}
            title="Attach Fuel / Repair Bills"
          />
        </form>

        <DataTable
          data={filteredMaintenance}
          rowKey={(r) => r.id}
          onRowClick={(r) => {
            const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
            if (atts.length > 0) {
              setGalleryTarget({ title: `${r.payload?.busNumber} — Fuel / Repair Bills`, items: atts });
            }
          }}
          searchPlaceholder="Search bus or repair note…"
          filters={
            <>
              <FilterSelect
                label="Filter logs by bus"
                value={maintBusFilter}
                onChange={setMaintBusFilter}
                options={[
                  { value: '', label: 'All Buses' },
                  ...buses.map((b) => ({
                    value: b.id,
                    label: b.payload?.busNumber || b.id,
                  })),
                ]}
              />
              <FilterSelect
                label="Filter logs by status"
                value={maintStatusFilter}
                onChange={setMaintStatusFilter}
                options={[
                  { value: '', label: 'All Statuses' },
                  { value: 'PENDING', label: 'Pending' },
                  { value: 'PAID_COMPLETED', label: 'Paid & Completed' },
                ]}
              />
              <ClearFiltersButton
                activeCount={(maintBusFilter ? 1 : 0) + (maintStatusFilter ? 1 : 0)}
                onClick={() => {
                  setMaintBusFilter('');
                  setMaintStatusFilter('');
                }}
              />
            </>
          }
          columns={[
            { key: 'bus', header: 'Bus', render: (r) => <b>{r.payload?.busNumber}</b> },
            { key: 'desc', header: 'Work / Fuel', render: (r) => r.payload?.description },
            { key: 'cost', header: 'Cost', render: (r) => <b className="tabular-nums text-amber-300">{formatMoney(r.payload?.cost)}</b> },
            {
              key: 'bills',
              header: 'Bills',
              render: (r) => {
                const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
                return atts.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setGalleryTarget({ title: `${r.payload?.busNumber} — Fuel / Repair Bills`, items: atts })}
                    className="inline-flex items-center gap-1 text-xs text-cyan-300 underline"
                  >
                    <Paperclip className="w-3 h-3" /> {atts.length} bill(s)
                  </button>
                ) : (
                  <span className="text-xs text-slate-500">—</span>
                );
              },
            },
            {
              key: 'act',
              header: 'Status & Actions',
              render: (r) => (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {r.status === 'PENDING' ? (
                    <button type="button" disabled={busy} onClick={() => completeMaintenance(r)} className="erp-btn-primary text-[11px] !py-1 !px-2">
                      Pay &amp; Complete
                    </button>
                  ) : (
                    <StatusBadge status={r.status || 'COMPLETED'} />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDelTarget({
                        subcollection: 'transport_maintenance',
                        id: r.id,
                        title: 'Delete Maintenance Log?',
                        label: `Maintenance log "${r.payload?.description}"`,
                      })
                    }
                    className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                    title="Delete log"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ),
            },
          ]}
        />
      </div>

      <Modal open={reqModalOpen} title="Request Transport Funds" subtitle="Sent to Accounts & School Admin" onClose={() => setReqModalOpen(false)} maxWidth="max-w-md">
        <form onSubmit={submitMoneyRequest} className="space-y-3">
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Purpose / Requirement *</span>
            <input required className="erp-input" value={moneyReqForm.purpose} onChange={(e) => setMoneyReqForm({ ...moneyReqForm, purpose: e.target.value })} />
          </label>
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Requested Amount (₹) *</span>
            <input type="number" required min={100} className="erp-input" value={moneyReqForm.requestedAmount} onChange={(e) => setMoneyReqForm({ ...moneyReqForm, requestedAmount: e.target.value })} />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setReqModalOpen(false)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Send Request</button>
          </div>
        </form>
      </Modal>

      <AttachmentGalleryModal
        open={Boolean(galleryTarget)}
        title={galleryTarget?.title || 'Bills'}
        attachments={galleryTarget?.items || []}
        onClose={() => setGalleryTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(delTarget)}
        title={delTarget?.title || 'Confirm Delete'}
        message={`Permanently delete ${delTarget?.label}?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={confirmDeleteTransportRecord}
        onCancel={() => setDelTarget(null)}
      />
    </div>
  );
}

export function HostelView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [buildings, setBuildings] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [rooms, setRooms] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [allocations, setAllocations] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [complaints, setComplaints] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [students, setStudents] = useState<Array<SchoolEntityDoc<any>>>([]);

  const [bldName, setBldName] = useState('');
  const [roomForm, setRoomForm] = useState({ buildingId: '', roomNo: '', capacity: '4', monthlyFee: '4500' });
  const [editingRoom, setEditingRoom] = useState<SchoolEntityDoc<any> | null>(null);
  const [allocForm, setAllocForm] = useState({ studentId: '', roomId: '' });
  const [compForm, setCompForm] = useState({ title: '', roomNo: '' });
  const [delTarget, setDelTarget] = useState<{ subcollection: string; id: string; title: string; label: string } | null>(null);
  const [roomBuildingFilter, setRoomBuildingFilter] = useState('');
  const [residentBuildingFilter, setResidentBuildingFilter] = useState('');
  const [complaintStatusFilter, setComplaintStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);

  const hostelBuildingNames = useMemo(
    () =>
      Array.from(
        new Set([
          ...buildings.map((b) => String(b.payload?.name || '').trim()),
          ...rooms.map((r) => String(r.payload?.buildingName || '').trim()),
        ].filter(Boolean)),
      ).sort((a, b) => a.localeCompare(b)),
    [buildings, rooms],
  );
  const filteredRooms = useMemo(
    () => (roomBuildingFilter ? rooms.filter((r) => String(r.payload?.buildingName || '').trim() === roomBuildingFilter) : rooms),
    [rooms, roomBuildingFilter],
  );
  const filteredAllocations = useMemo(
    () => (residentBuildingFilter ? allocations.filter((a) => String(a.payload?.buildingName || '').trim() === residentBuildingFilter) : allocations),
    [allocations, residentBuildingFilter],
  );
  const filteredComplaints = useMemo(
    () => (complaintStatusFilter ? complaints.filter((c) => (c.status || 'OPEN') === complaintStatusFilter) : complaints),
    [complaints, complaintStatusFilter],
  );

  const { isSubcollectionEnabled, enabledModules } = useSchoolModules();

  async function load() {
    try {
      const [bl, rm, al, cm, stu] = await Promise.all([
        isSubcollectionEnabled('hostel_buildings') ? listSchoolSubcollection(session.schoolId, 'hostel_buildings', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('hostel_rooms') ? listSchoolSubcollection(session.schoolId, 'hostel_rooms', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('hostel_allocations') ? listSchoolSubcollection(session.schoolId, 'hostel_allocations', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('hostel_complaints') ? listSchoolSubcollection(session.schoolId, 'hostel_complaints', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('students') ? listSchoolSubcollection(session.schoolId, 'students', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setBuildings(bl);
      setRooms(rm);
      setAllocations(al);
      setComplaints(cm);
      setStudents(stu.filter((s) => s.status === 'ACTIVE'));
    } catch (err: any) {
      notify(err?.message || 'Failed to load hostel data.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  async function addBuilding(e: React.FormEvent) {
    e.preventDefault();
    if (!bldName.trim()) return;
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'hostel_buildings',
        recordType: 'hostel_building',
        payload: { name: bldName.trim() },
        authUser,
      });
      setBldName('');
      await load();
      notify('Hostel building added.');
    } catch (err: any) {
      notify(err?.message || 'Unable to add hostel building.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveRoom(e: React.FormEvent) {
    e.preventDefault();
    const cap = Number(roomForm.capacity);
    const fee = Number(roomForm.monthlyFee);
    if (!Number.isFinite(cap) || cap <= 0) {
      notify('Room bed capacity must be at least 1.', 'error');
      return;
    }
    if (!Number.isFinite(fee) || fee < 0) {
      notify('Monthly room fee cannot be negative.', 'error');
      return;
    }
    setBusy(true);
    try {
      const bld = buildings.find((b) => b.id === roomForm.buildingId);
      const payload = {
        ...roomForm,
        roomNo: roomForm.roomNo.trim(),
        buildingName: bld?.payload?.name || 'Main Block',
        capacity: cap,
        monthlyFee: fee,
      };
      if (editingRoom) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'hostel_rooms',
          docId: editingRoom.id,
          fullPayload: payload,
          authUser,
        });
        notify('Hostel room updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'hostel_rooms',
          recordType: 'hostel_room',
          payload,
          authUser,
        });
        notify('Hostel room added.');
      }
      setEditingRoom(null);
      setRoomForm({ buildingId: '', roomNo: '', capacity: '4', monthlyFee: '4500' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save hostel room.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function allocateBed(e: React.FormEvent) {
    e.preventDefault();
    const rm = rooms.find((r) => r.id === allocForm.roomId);
    const stu = students.find((s) => s.id === allocForm.studentId);
    if (!rm || !stu) return;
    const occupied = allocations.filter((a) => a.payload?.roomId === rm.id && a.status === 'ACTIVE').length;
    if (occupied >= Number(rm.payload?.capacity || 0)) {
      notify(`Room ${rm.payload?.roomNo} is full (${rm.payload?.capacity} beds).`, 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'hostel_allocations',
        recordType: 'hostel_allocation',
        payload: {
          studentId: stu.id,
          studentName: stu.payload?.name,
          roomId: rm.id,
          roomNo: rm.payload?.roomNo,
          buildingName: rm.payload?.buildingName,
          monthlyFee: rm.payload?.monthlyFee,
          guardianEmail: stu.payload?.guardianEmail || '',
        },
        authUser,
      });
      setAllocForm({ studentId: '', roomId: '' });
      await load();
      notify(`${stu.payload?.name} allocated to Room ${rm.payload?.roomNo}.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to allocate hostel bed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function generateMonthlyCharges() {
    const active = allocations.filter((a) => a.status === 'ACTIVE');
    if (!active.length) {
      notify('No active hostel residents to charge.', 'error');
      return;
    }
    setBusy(true);
    try {
      const month = new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      for (const a of active) {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'fees',
          recordType: 'fee',
          status: 'PENDING',
          userEmail: a.payload?.guardianEmail || null,
          payload: {
            studentId: a.payload?.studentId,
            studentName: a.payload?.studentName,
            guardianEmail: a.payload?.guardianEmail || '',
            title: `Hostel Fee (${month}) — Room ${a.payload?.roomNo}`,
            amount: Number(a.payload?.monthlyFee || 0),
            paidAmount: 0,
            dueDate: new Date().toISOString().slice(0, 10),
          },
          authUser,
        });
      }
      notify(`Generated hostel fee demands for ${active.length} residents.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to generate hostel fee demands.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function addComplaint(e: React.FormEvent) {
    e.preventDefault();
    if (!compForm.title.trim()) return;
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'hostel_complaints',
        recordType: 'hostel_complaint',
        status: 'OPEN',
        payload: { ...compForm, title: compForm.title.trim(), reportedBy: session.name },
        authUser,
      });
      setCompForm({ title: '', roomNo: '' });
      await load();
      notify('Hostel complaint logged.');
    } catch (err: any) {
      notify(err?.message || 'Unable to log complaint.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteHostelRecord() {
    if (!delTarget) return;
    setBusy(true);
    try {
      await deleteSchoolRecord({
        schoolId: session.schoolId,
        subcollection: delTarget.subcollection,
        docId: delTarget.id,
        authUser,
      });
      const label = delTarget.label;
      setDelTarget(null);
      await load();
      notify(`${label} removed.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to remove record.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <form onSubmit={addBuilding} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2"><BedDouble className="w-4 h-4 text-violet-400" /> Add Building</h3>
          <input className="erp-input" required placeholder="Building Name (e.g. Boys Block A)" value={bldName} onChange={(e) => setBldName(e.target.value)} />
          <button type="submit" disabled={busy} className="erp-btn-primary w-full">Save Building</button>
          <p className="text-xs text-slate-400">{buildings.length} buildings configured</p>
        </form>

        <form onSubmit={saveRoom} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">{editingRoom ? 'Edit Room & Beds' : 'Add Room & Beds'}</h3>
          <SearchableSelect
            value={roomForm.buildingId}
            placeholder="Main Block"
            emptyOptionLabel="Main Block"
            searchPlaceholder="Search building…"
            options={buildings.map((b) => ({ value: b.id, label: String(b.payload?.name || b.id) }))}
            onChange={(val) => setRoomForm({ ...roomForm, buildingId: val })}
          />
          <div className="grid grid-cols-3 gap-2">
            <input className="erp-input" required placeholder="Room #" value={roomForm.roomNo} onChange={(e) => setRoomForm({ ...roomForm, roomNo: e.target.value })} />
            <input type="number" min={1} className="erp-input" placeholder="Beds" value={roomForm.capacity} onChange={(e) => setRoomForm({ ...roomForm, capacity: e.target.value })} />
            <input type="number" min={0} className="erp-input" placeholder="Fee ₹" value={roomForm.monthlyFee} onChange={(e) => setRoomForm({ ...roomForm, monthlyFee: e.target.value })} />
          </div>
          <div className="flex gap-2">
            {editingRoom && (
              <button
                type="button"
                onClick={() => {
                  setEditingRoom(null);
                  setRoomForm({ buildingId: '', roomNo: '', capacity: '4', monthlyFee: '4500' });
                }}
                className="erp-btn-secondary flex-1 text-xs"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">{editingRoom ? 'Update Room' : 'Add Room'}</button>
          </div>
        </form>

        <form onSubmit={allocateBed} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">Allocate Bed</h3>
          <SearchableSelect
            required
            value={allocForm.studentId}
            placeholder="Select Student *"
            emptyOptionLabel="Select Student *"
            searchPlaceholder="Search student…"
            options={students.map((s) => ({
              value: s.id,
              label: String(s.payload?.name || s.id),
              subLabel: String(s.payload?.className || ''),
            }))}
            onChange={(val) => setAllocForm({ ...allocForm, studentId: val })}
          />
          <SearchableSelect
            required
            value={allocForm.roomId}
            placeholder="Select Room *"
            emptyOptionLabel="Select Room *"
            searchPlaceholder="Search building or room…"
            options={rooms.map((r) => ({
              value: r.id,
              label: `${r.payload?.buildingName || 'Block'} — Room ${r.payload?.roomNo}`,
              subLabel: `${r.payload?.capacity} beds`,
            }))}
            onChange={(val) => setAllocForm({ ...allocForm, roomId: val })}
          />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">Allocate</button>
            <button type="button" disabled={busy} onClick={generateMonthlyCharges} className="erp-btn-secondary text-xs">Bill All</button>
          </div>
        </form>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Hostel Rooms ({filteredRooms.length})</h3>
          <DataTable
            data={filteredRooms}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingRoom(r);
              setRoomForm({
                buildingId: r.payload?.buildingId || '',
                roomNo: r.payload?.roomNo || '',
                capacity: String(r.payload?.capacity ?? 4),
                monthlyFee: String(r.payload?.monthlyFee ?? 4500),
              });
            }}
            searchPlaceholder="Search room or building…"
            filters={
              hostelBuildingNames.length > 0 ? (
                <>
                  <FilterSelect
                    label="Filter rooms by building"
                    value={roomBuildingFilter}
                    onChange={setRoomBuildingFilter}
                    options={[
                      { value: '', label: 'All Buildings' },
                      ...hostelBuildingNames.map((b) => ({ value: b, label: b })),
                    ]}
                  />
                  <ClearFiltersButton
                    activeCount={roomBuildingFilter ? 1 : 0}
                    onClick={() => setRoomBuildingFilter('')}
                  />
                </>
              ) : undefined
            }
            columns={[
              { key: 'bld', header: 'Building', render: (r) => r.payload?.buildingName },
              { key: 'rm', header: 'Room', render: (r) => <b>{r.payload?.roomNo}</b> },
              { key: 'fee', header: 'Monthly Fee', render: (r) => formatMoney(r.payload?.monthlyFee) },
              {
                key: 'occ',
                header: 'Beds Used',
                render: (r) => `${allocations.filter((a) => a.payload?.roomId === r.id && a.status === 'ACTIVE').length} / ${r.payload?.capacity}`,
              },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRoom(r);
                        setRoomForm({
                          buildingId: r.payload?.buildingId || '',
                          roomNo: r.payload?.roomNo || '',
                          capacity: String(r.payload?.capacity ?? 4),
                          monthlyFee: String(r.payload?.monthlyFee ?? 4500),
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Room"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'hostel_rooms',
                          id: r.id,
                          title: 'Delete Hostel Room?',
                          label: `Room ${r.payload?.roomNo}`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Room"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>

        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Hostel Residents ({filteredAllocations.length})</h3>
          <DataTable
            data={filteredAllocations}
            rowKey={(r) => r.id}
            searchPlaceholder="Search student, room, building…"
            filters={
              hostelBuildingNames.length > 0 ? (
                <>
                  <FilterSelect
                    label="Filter residents by building"
                    value={residentBuildingFilter}
                    onChange={setResidentBuildingFilter}
                    options={[
                      { value: '', label: 'All Buildings' },
                      ...hostelBuildingNames.map((b) => ({ value: b, label: b })),
                    ]}
                  />
                  <ClearFiltersButton
                    activeCount={residentBuildingFilter ? 1 : 0}
                    onClick={() => setResidentBuildingFilter('')}
                  />
                </>
              ) : undefined
            }
            columns={[
              { key: 'stu', header: 'Student', render: (r) => <b>{r.payload?.studentName}</b> },
              { key: 'rm', header: 'Room', render: (r) => `${r.payload?.buildingName || ''} · ${r.payload?.roomNo}` },
              { key: 'fee', header: 'Fee', render: (r) => <span className="tabular-nums">{formatMoney(r.payload?.monthlyFee)}</span> },
              {
                key: 'act',
                header: '',
                render: (r) => (
                  <button
                    type="button"
                    onClick={() =>
                      setDelTarget({
                        subcollection: 'hostel_allocations',
                        id: r.id,
                        title: 'Vacate Hostel Bed?',
                        label: `Bed allocation for "${r.payload?.studentName}"`,
                      })
                    }
                    className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                    title="Vacate bed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                ),
              },
            ]}
          />
        </div>
      </div>

      <div className="erp-glass rounded-2xl p-4 space-y-3">
        <form onSubmit={addComplaint} className="flex flex-wrap sm:flex-nowrap gap-2">
          <input className="erp-input w-full sm:!w-28" placeholder="Room #" value={compForm.roomNo} onChange={(e) => setCompForm({ ...compForm, roomNo: e.target.value })} />
          <input className="erp-input w-full sm:flex-1" required placeholder="Maintenance / Hostel Complaint…" value={compForm.title} onChange={(e) => setCompForm({ ...compForm, title: e.target.value })} />
          <button type="submit" disabled={busy} className="erp-btn-primary text-xs w-full sm:w-auto">Log Complaint</button>
        </form>
        <DataTable
          data={filteredComplaints}
          rowKey={(r) => r.id}
          searchPlaceholder="Search room or issue…"
          filters={
            <>
              <FilterSelect
                label="Filter complaints by status"
                value={complaintStatusFilter}
                onChange={setComplaintStatusFilter}
                options={[
                  { value: '', label: 'All Statuses' },
                  { value: 'OPEN', label: 'Open' },
                  { value: 'RESOLVED', label: 'Resolved' },
                ]}
              />
              <ClearFiltersButton
                activeCount={complaintStatusFilter ? 1 : 0}
                onClick={() => setComplaintStatusFilter('')}
              />
            </>
          }
          columns={[
            { key: 'rm', header: 'Room', render: (r) => r.payload?.roomNo || '—' },
            { key: 'title', header: 'Issue', render: (r) => r.payload?.title },
            {
              key: 'act',
              header: 'Status & Actions',
              render: (r) => (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {r.status === 'OPEN' ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await updateSchoolRecord({ schoolId: session.schoolId, subcollection: 'hostel_complaints', docId: r.id, status: 'RESOLVED', authUser });
                          await load();
                          notify('Complaint marked resolved.');
                        } catch (err: any) {
                          notify(err?.message || 'Unable to resolve complaint.', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="erp-btn-primary text-[11px] !py-1 !px-2"
                    >
                      Resolve
                    </button>
                  ) : (
                    <StatusBadge status="RESOLVED" />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDelTarget({
                        subcollection: 'hostel_complaints',
                        id: r.id,
                        title: 'Delete Complaint?',
                        label: `Complaint "${r.payload?.title}"`,
                      })
                    }
                    className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                    title="Delete complaint"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ),
            },
          ]}
        />
      </div>

      <ConfirmDialog
        open={Boolean(delTarget)}
        title={delTarget?.title || 'Confirm Remove'}
        message={`Permanently remove ${delTarget?.label}?`}
        confirmLabel="Remove"
        danger
        busy={busy}
        onConfirm={confirmDeleteHostelRecord}
        onCancel={() => setDelTarget(null)}
      />
    </div>
  );
}

export function InventoryVendorsView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [items, setItems] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [vendors, setVendors] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [customFields, setCustomFields] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [itemForm, setItemForm] = useState({ name: '', sku: '', currentStock: '20', minStock: '5', unitPrice: '200', custom: {} as Record<string, any> });
  const [editingItem, setEditingItem] = useState<SchoolEntityDoc<any> | null>(null);
  const [txForm, setTxForm] = useState({ itemId: '', type: 'PURCHASE', qty: '5' });
  const [vendorForm, setVendorForm] = useState({ name: '', category: 'Supplies', phone: '', email: '', custom: {} as Record<string, any> });
  const [editingVendor, setEditingVendor] = useState<SchoolEntityDoc<any> | null>(null);
  const [delTarget, setDelTarget] = useState<{ subcollection: string; id: string; title: string; label: string } | null>(null);
  const [stockLevelFilter, setStockLevelFilter] = useState<'' | 'LOW_STOCK' | 'IN_STOCK'>('');
  const [vendorCatFilter, setVendorCatFilter] = useState('');
  const [busy, setBusy] = useState(false);

  const filteredItems = useMemo(
    () =>
      items.filter((i) => {
        const isLow = Number(i.payload?.currentStock || 0) <= Number(i.payload?.minStock || 5);
        if (stockLevelFilter === 'LOW_STOCK' && !isLow) return false;
        if (stockLevelFilter === 'IN_STOCK' && isLow) return false;
        return true;
      }),
    [items, stockLevelFilter],
  );

  const vendorCategories = useMemo(
    () =>
      Array.from(new Set(vendors.map((v) => String(v.payload?.category || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [vendors],
  );

  const filteredVendors = useMemo(
    () => (vendorCatFilter ? vendors.filter((v) => String(v.payload?.category || '').trim() === vendorCatFilter) : vendors),
    [vendors, vendorCatFilter],
  );

  const { isModuleEnabled, isSubcollectionEnabled } = useSchoolModules();
  const canVendors = isModuleEnabled('purchase') || isSubcollectionEnabled('vendors');
  const canCustomFields = isModuleEnabled('office') && isSubcollectionEnabled('custom_fields');

  async function load() {
    try {
      const [it, vn, cf] = await Promise.all([
        listSchoolSubcollection(session.schoolId, 'inventory_items', authUser),
        canVendors ? listSchoolSubcollection(session.schoolId, 'vendors', authUser).catch(() => []) : Promise.resolve([]),
        canCustomFields ? listSchoolSubcollection(session.schoolId, 'custom_fields', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setItems(it);
      setVendors(vn);
      setCustomFields(cf);
    } catch (err: any) {
      notify(err?.message || 'Failed to load inventory and vendors.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, canVendors, canCustomFields]);

  async function saveItem(e: React.FormEvent) {
    e.preventDefault();
    const currentStock = Number(itemForm.currentStock) || 0;
    const minStock = Number(itemForm.minStock) || 0;
    const unitPrice = Number(itemForm.unitPrice) || 0;
    if (currentStock < 0 || minStock < 0 || unitPrice < 0) {
      notify('Stock quantities and unit price cannot be negative.', 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        ...itemForm,
        name: itemForm.name.trim(),
        currentStock,
        minStock,
        unitPrice,
      };
      if (editingItem) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'inventory_items',
          docId: editingItem.id,
          fullPayload: payload,
          authUser,
        });
        notify('Inventory item updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'inventory_items',
          recordType: 'inventory_item',
          payload,
          authUser,
        });
        notify('Inventory item added.');
      }
      setEditingItem(null);
      setItemForm({ name: '', sku: '', currentStock: '20', minStock: '5', unitPrice: '200', custom: {} });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save inventory item.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function runStockTx(e: React.FormEvent) {
    e.preventDefault();
    const item = items.find((i) => i.id === txForm.itemId);
    if (!item) return;
    const qty = Number(txForm.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      notify('Quantity must be greater than 0.', 'error');
      return;
    }
    const cur = Number(item.payload?.currentStock || 0);
    if (txForm.type === 'ISSUE' && qty > cur) {
      notify(`Cannot issue ${qty} units: only ${cur} in stock.`, 'error');
      return;
    }
    setBusy(true);
    try {
      const next = txForm.type === 'ISSUE' ? cur - qty : cur + qty;
      await updateSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'inventory_items',
        docId: item.id,
        payloadPatch: { currentStock: next },
        authUser,
      });
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'inventory_transactions',
        recordType: 'inventory_tx',
        payload: { itemId: item.id, itemName: item.payload?.name, type: txForm.type, qty, by: session.name },
        authUser,
      });
      await load();
      notify(`Stock ${txForm.type.toLowerCase()} recorded.`);
    } catch (err: any) {
      notify(err?.message || 'Unable to update stock movement.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function saveVendor(e: React.FormEvent) {
    e.preventDefault();
    if (!vendorForm.name.trim()) return;
    setBusy(true);
    try {
      const payload = { ...vendorForm, name: vendorForm.name.trim() };
      if (editingVendor) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'vendors',
          docId: editingVendor.id,
          fullPayload: payload,
          authUser,
        });
        notify('Vendor updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'vendors',
          recordType: 'vendor',
          payload,
          authUser,
        });
        notify('Vendor added.');
      }
      setEditingVendor(null);
      setVendorForm({ name: '', category: 'Supplies', phone: '', email: '', custom: {} });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save vendor.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <form onSubmit={saveItem} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Package className="w-4 h-4 text-cyan-400" /> {editingItem ? 'Edit Inventory Item' : 'Add Inventory Item'}
          </h3>
          <input className="erp-input" required placeholder="Item Name" value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} />
          <div className="grid grid-cols-3 gap-2">
            <input type="number" min={0} className="erp-input" placeholder="Qty" value={itemForm.currentStock} onChange={(e) => setItemForm({ ...itemForm, currentStock: e.target.value })} />
            <input type="number" min={0} className="erp-input" placeholder="Min" value={itemForm.minStock} onChange={(e) => setItemForm({ ...itemForm, minStock: e.target.value })} />
            <input type="number" min={0} className="erp-input" placeholder="Price ₹" value={itemForm.unitPrice} onChange={(e) => setItemForm({ ...itemForm, unitPrice: e.target.value })} />
          </div>
          <CustomFieldInputs fields={customFields} entityType="inventory" values={itemForm.custom} onChange={(custom) => setItemForm({ ...itemForm, custom })} />
          <div className="flex gap-2">
            {editingItem && (
              <button
                type="button"
                onClick={() => {
                  setEditingItem(null);
                  setItemForm({ name: '', sku: '', currentStock: '20', minStock: '5', unitPrice: '200', custom: {} });
                }}
                className="erp-btn-secondary flex-1"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">{editingItem ? 'Update Item' : 'Save Item'}</button>
          </div>
        </form>

        <form onSubmit={runStockTx} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">Stock In / Issue</h3>
          <SearchableSelect
            required
            value={txForm.itemId}
            placeholder="Select Item *"
            emptyOptionLabel="Select Item *"
            searchPlaceholder="Search inventory item…"
            options={items.map((i) => ({
              value: i.id,
              label: String(i.payload?.name || i.id),
              subLabel: `${i.payload?.currentStock} avail`,
            }))}
            onChange={(val) => setTxForm({ ...txForm, itemId: val })}
          />
          <div className="grid grid-cols-2 gap-2">
            <select className="erp-input" value={txForm.type} onChange={(e) => setTxForm({ ...txForm, type: e.target.value })}>
              <option value="PURCHASE">Stock Purchase (+)</option>
              <option value="ISSUE">Issue Stock (-)</option>
              <option value="RETURN">Return (+)</option>
            </select>
            <input type="number" min={1} className="erp-input" value={txForm.qty} onChange={(e) => setTxForm({ ...txForm, qty: e.target.value })} />
          </div>
          <button type="submit" disabled={busy} className="erp-btn-primary w-full">Post Stock Movement</button>
        </form>

        <form onSubmit={saveVendor} className="erp-glass rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-white">{editingVendor ? 'Edit Vendor' : 'Add Vendor'}</h3>
          <input className="erp-input" required placeholder="Vendor Name" value={vendorForm.name} onChange={(e) => setVendorForm({ ...vendorForm, name: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <input className="erp-input" placeholder="Category" value={vendorForm.category} onChange={(e) => setVendorForm({ ...vendorForm, category: e.target.value })} />
            <input className="erp-input" placeholder="Phone" value={vendorForm.phone} onChange={(e) => setVendorForm({ ...vendorForm, phone: e.target.value })} />
          </div>
          <CustomFieldInputs fields={customFields} entityType="vendor" values={vendorForm.custom} onChange={(custom) => setVendorForm({ ...vendorForm, custom })} />
          <div className="flex gap-2">
            {editingVendor && (
              <button
                type="button"
                onClick={() => {
                  setEditingVendor(null);
                  setVendorForm({ name: '', category: 'Supplies', phone: '', email: '', custom: {} });
                }}
                className="erp-btn-secondary flex-1"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">{editingVendor ? 'Update Vendor' : 'Save Vendor'}</button>
          </div>
        </form>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Inventory &amp; Low-Stock Alerts</h3>
          <DataTable
            data={filteredItems}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingItem(r);
              setItemForm({
                name: r.payload?.name || '',
                sku: r.payload?.sku || '',
                currentStock: String(r.payload?.currentStock ?? 0),
                minStock: String(r.payload?.minStock ?? 5),
                unitPrice: String(r.payload?.unitPrice ?? 0),
                custom: r.payload?.custom || {},
              });
            }}
            searchPlaceholder="Search inventory item…"
            filters={
              <>
                <FilterSelect
                  label="Filter inventory by stock alert"
                  value={stockLevelFilter}
                  onChange={(v) => setStockLevelFilter(v as any)}
                  options={[
                    { value: '', label: 'All Stock Levels' },
                    { value: 'LOW_STOCK', label: 'Low Stock Alert' },
                    { value: 'IN_STOCK', label: 'Healthy Stock' },
                  ]}
                />
                <ClearFiltersButton
                  activeCount={stockLevelFilter ? 1 : 0}
                  onClick={() => setStockLevelFilter('')}
                />
              </>
            }
            columns={[
              { key: 'n', header: 'Item', render: (r) => <b>{r.payload?.name}</b> },
              { key: 'q', header: 'Stock', render: (r) => <b className="tabular-nums">{r.payload?.currentStock}</b> },
              {
                key: 'st',
                header: 'Alert',
                render: (r) =>
                  Number(r.payload?.currentStock || 0) <= Number(r.payload?.minStock || 5) ? (
                    <StatusBadge status="LOW STOCK" />
                  ) : (
                    <StatusBadge status="OK" />
                  ),
              },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItem(r);
                        setItemForm({
                          name: r.payload?.name || '',
                          sku: r.payload?.sku || '',
                          currentStock: String(r.payload?.currentStock ?? 0),
                          minStock: String(r.payload?.minStock ?? 5),
                          unitPrice: String(r.payload?.unitPrice ?? 0),
                          custom: r.payload?.custom || {},
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Item"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'inventory_items',
                          id: r.id,
                          title: 'Delete Inventory Item?',
                          label: `Item "${r.payload?.name}"`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Item"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
        <div className="erp-glass rounded-2xl p-4">
          <h3 className="text-sm font-bold text-white mb-3">Vendors ({filteredVendors.length})</h3>
          <DataTable
            data={filteredVendors}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setEditingVendor(r);
              setVendorForm({
                name: r.payload?.name || '',
                category: r.payload?.category || 'Supplies',
                phone: r.payload?.phone || '',
                email: r.payload?.email || '',
                custom: r.payload?.custom || {},
              });
            }}
            searchPlaceholder="Search vendor name, category, phone…"
            filters={
              vendorCategories.length > 0 ? (
                <>
                  <FilterSelect
                    label="Filter vendors by category"
                    value={vendorCatFilter}
                    onChange={setVendorCatFilter}
                    options={[
                      { value: '', label: 'All Categories' },
                      ...vendorCategories.map((c) => ({ value: c, label: c })),
                    ]}
                  />
                  <ClearFiltersButton
                    activeCount={vendorCatFilter ? 1 : 0}
                    onClick={() => setVendorCatFilter('')}
                  />
                </>
              ) : undefined
            }
            columns={[
              { key: 'n', header: 'Vendor', render: (r) => <b>{r.payload?.name}</b> },
              { key: 'c', header: 'Category', render: (r) => r.payload?.category },
              { key: 'p', header: 'Phone', render: (r) => r.payload?.phone || '—' },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingVendor(r);
                        setVendorForm({
                          name: r.payload?.name || '',
                          category: r.payload?.category || 'Supplies',
                          phone: r.payload?.phone || '',
                          email: r.payload?.email || '',
                          custom: r.payload?.custom || {},
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit Vendor"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDelTarget({
                          subcollection: 'vendors',
                          id: r.id,
                          title: 'Delete Vendor?',
                          label: `Vendor "${r.payload?.name}"`,
                        })
                      }
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete Vendor"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(delTarget)}
        title={delTarget?.title || 'Confirm Delete'}
        message={`Permanently delete ${delTarget?.label}?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={async () => {
          if (!delTarget) return;
          setBusy(true);
          try {
            await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: delTarget.subcollection, docId: delTarget.id, authUser });
            const label = delTarget.label;
            setDelTarget(null);
            await load();
            notify(`${label} deleted.`);
          } catch (err: any) {
            notify(err?.message || 'Unable to delete record.', 'error');
          } finally {
            setBusy(false);
          }
        }}
        onCancel={() => setDelTarget(null)}
      />
    </div>
  );
}

export function MessView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [purchases, setPurchases] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [allocationsCount, setAllocationsCount] = useState(0);
  const [departments, setDepartments] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundRequests, setFundRequests] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundDisbursements, setFundDisbursements] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [fundExpenses, setFundExpenses] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [form, setForm] = useState<{ item: string; amount: string; date: string; attachments: AttachmentItem[] }>({
    item: '',
    amount: '1200',
    date: new Date().toISOString().slice(0, 10),
    attachments: [],
  });
  const [editingPurchase, setEditingPurchase] = useState<SchoolEntityDoc<any> | null>(null);
  const [delPurchase, setDelPurchase] = useState<SchoolEntityDoc<any> | null>(null);
  const [galleryTarget, setGalleryTarget] = useState<{ title: string; items: AttachmentItem[] } | null>(null);
  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [moneyReqForm, setMoneyReqForm] = useState({ purpose: 'Weekly Kitchen Groceries & Milk Supply', requestedAmount: '12000' });
  const [messMonthFilter, setMessMonthFilter] = useState('');
  const { isModuleEnabled, isSubcollectionEnabled, enabledModules } = useSchoolModules();
  const hostelEnabled = isModuleEnabled('hostel');
  const fundRequestsEnabled = isModuleEnabled('fund_requests');
  const expensesEnabled = isModuleEnabled('expenses');
  const [busy, setBusy] = useState(false);

  const messMonths = useMemo(
    () =>
      Array.from(new Set(purchases.map((p) => String(p.payload?.date || '').slice(0, 7)).filter(Boolean)))
        .sort()
        .reverse(),
    [purchases],
  );
  const filteredPurchases = useMemo(
    () => (messMonthFilter ? purchases.filter((p) => String(p.payload?.date || '').startsWith(messMonthFilter)) : purchases),
    [purchases, messMonthFilter],
  );

  async function load() {
    try {
      const [mp, al, dep, fr, fd, fe] = await Promise.all([
        isSubcollectionEnabled('mess_purchases') ? listSchoolSubcollection(session.schoolId, 'mess_purchases', authUser).catch(() => []) : Promise.resolve([]),
        hostelEnabled ? listSchoolSubcollection(session.schoolId, 'hostel_allocations', authUser).catch(() => []) : Promise.resolve([]),
        isSubcollectionEnabled('departments') ? listSchoolSubcollection(session.schoolId, 'departments', authUser).catch(() => []) : Promise.resolve([]),
        fundRequestsEnabled ? listSchoolSubcollection(session.schoolId, 'fund_requests', authUser).catch(() => []) : Promise.resolve([]),
        fundRequestsEnabled ? listSchoolSubcollection(session.schoolId, 'fund_disbursements', authUser).catch(() => []) : Promise.resolve([]),
        expensesEnabled ? listSchoolSubcollection(session.schoolId, 'fund_expenses', authUser).catch(() => []) : Promise.resolve([]),
      ]);
      setPurchases(mp);
      setAllocationsCount(al.filter((a) => a.status === 'ACTIVE').length);
      setDepartments(dep);
      setFundRequests(fr);
      setFundDisbursements(fd);
      setFundExpenses(fe);
    } catch (err: any) {
      notify(err?.message || 'Failed to load mess operations.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId, enabledModules.join(',')]);

  const messDept = departments.find((d) => /hostel|mess|canteen/i.test(String(d.payload?.name || '')));
  const messRequests = fundRequests.filter(
    (r) =>
      (messDept && r.payload?.departmentId === messDept.id) ||
      /hostel|mess|canteen/i.test(String(r.payload?.departmentName || '')),
  );
  const messReqIds = new Set(messRequests.map((r) => r.id));
  const messDisbursements = fundDisbursements.filter((d) => messReqIds.has(d.payload?.requestId));
  const moneyReceived = messDisbursements
    .filter((d) => d.status === 'CONFIRMED')
    .reduce((s, d) => s + Number(d.payload?.amount || 0), 0);
  const totalCost =
    purchases.reduce((s, p) => s + Number(p.payload?.amount || 0), 0) +
    fundExpenses.filter((x) => messReqIds.has(x.payload?.requestId)).reduce((s, x) => s + Number(x.payload?.amount || 0), 0);
  const messBalance = moneyReceived - totalCost;
  const perStudent = allocationsCount > 0 ? Math.round(totalCost / allocationsCount) : totalCost;

  async function savePurchase(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(form.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      notify('Purchase amount must be greater than ₹0.', 'error');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        item: form.item.trim(),
        amount: amt,
        date: form.date,
        attachments: form.attachments,
        recordedBy: session.name,
      };
      if (editingPurchase) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'mess_purchases',
          docId: editingPurchase.id,
          fullPayload: payload,
          authUser,
        });
        notify('Mess purchase updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'mess_purchases',
          recordType: 'mess_purchase',
          payload,
          authUser,
        });
        notify('Mess purchase & bills logged.');
      }
      setEditingPurchase(null);
      setForm({ item: '', amount: '1200', date: new Date().toISOString().slice(0, 10), attachments: [] });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save mess purchase.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function submitMoneyRequest(e: React.FormEvent) {
    e.preventDefault();
    const amt = Number(moneyReqForm.requestedAmount) || 0;
    if (amt <= 0) {
      notify('Enter a valid amount to request.', 'error');
      return;
    }
    setBusy(true);
    try {
      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'fund_requests',
        recordType: 'fund_request',
        status: 'PENDING',
        payload: {
          departmentId: messDept?.id || session.departmentId || 'hostel_mess',
          departmentName: messDept?.payload?.name || 'Hostel & Mess',
          purpose: moneyReqForm.purpose.trim(),
          requestedAmount: amt,
          approvedAmount: 0,
          requestedByName: session.name,
          requestedByEmail: session.memberEmail,
        },
        authUser,
        auditAction: 'FUND_REQUEST_CREATED',
        actorName: session.name,
      });
      setReqModalOpen(false);
      setMoneyReqForm({ purpose: 'Weekly Kitchen Groceries & Milk Supply', requestedAmount: '12000' });
      await load();
      notify('Mess fund request sent to Accounts & Admin.');
    } catch (err: any) {
      notify(err?.message || 'Unable to send mess fund request.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="erp-glass-emerald rounded-2xl p-4">
          <span className="text-xs text-emerald-300 font-semibold">Money Received</span>
          <p className="text-2xl font-bold text-white tabular-nums mt-1">{formatMoney(moneyReceived)}</p>
          <p className="text-[11px] text-slate-300 mt-0.5">Confirmed from Accounts</p>
        </div>
        <div className="erp-glass-amber rounded-2xl p-4">
          <span className="text-xs text-amber-300 font-semibold">Total Mess Spend</span>
          <p className="text-2xl font-bold text-white tabular-nums mt-1">{formatMoney(totalCost)}</p>
          <p className="text-[11px] text-slate-300 mt-0.5">
            {hostelEnabled
              ? `${allocationsCount} diners · ${formatMoney(perStudent)}/student`
              : `${purchases.length} logged mess entries`}
          </p>
        </div>
        <div className="erp-glass-cyan rounded-2xl p-4">
          <span className="text-xs text-cyan-300 font-semibold">Mess Cash Balance</span>
          <p className={`text-2xl font-bold tabular-nums mt-1 ${messBalance >= 0 ? 'text-white' : 'text-rose-300'}`}>
            {formatMoney(messBalance)}
          </p>
          <p className="text-[11px] text-slate-300 mt-0.5">Received minus mess spend</p>
        </div>
        {fundRequestsEnabled && (
          <div className="erp-glass rounded-2xl p-4 flex flex-col justify-between gap-2">
            <div>
              <p className="text-xs text-slate-300 font-semibold">Request Ration / Mess Budget</p>
              <p className="text-[11px] text-slate-400">Sent to Accountant / Admin for approval.</p>
            </div>
            <button type="button" onClick={() => setReqModalOpen(true)} className="erp-btn-primary text-xs w-full">
              <Send className="w-3.5 h-3.5" /> Request Money
            </button>
          </div>
        )}
      </div>

      {messDisbursements.some((d) => d.status === 'TRANSFERRED') && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/35 p-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-bold text-emerald-300">Confirm Received Mess Funds</p>
          <div className="flex flex-wrap gap-2">
            {messDisbursements
              .filter((d) => d.status === 'TRANSFERRED')
              .map((d) => (
                <button
                  key={d.id}
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await updateSchoolRecord({
                        schoolId: session.schoolId,
                        subcollection: 'fund_disbursements',
                        docId: d.id,
                        status: 'CONFIRMED',
                        payloadPatch: { confirmedBy: session.name, confirmedAt: new Date().toISOString() },
                        authUser,
                      });
                      await load();
                      notify(`Confirmed receipt of ${formatMoney(d.payload?.amount)}.`);
                    } catch (err: any) {
                      notify(err?.message || 'Unable to confirm mess funds.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="erp-btn-primary text-xs"
                >
                  Confirm {formatMoney(d.payload?.amount)} ({d.payload?.utr})
                </button>
              ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onSubmit={savePurchase} className="erp-glass rounded-2xl p-4 lg:col-span-5 space-y-3 h-fit">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Utensils className="w-4 h-4 text-cyan-400" /> {editingPurchase ? 'Edit Mess Purchase' : 'Record Mess Purchase & Bills'}
          </h3>
          <input className="erp-input" required placeholder="Groceries / Gas / Milk / Vendor Item *" value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <input type="number" min={1} className="erp-input" required placeholder="Amount ₹" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            <input type="date" className="erp-input" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <MultiAttachmentInput
            attachments={form.attachments}
            onChange={(attachments) => setForm({ ...form, attachments })}
            presetCategories={['Grocery Bill', 'Gas / Milk Bill', 'Vendor Invoice']}
            title="Attach Purchase Bills"
          />
          <div className="flex gap-2">
            {editingPurchase && (
              <button
                type="button"
                onClick={() => {
                  setEditingPurchase(null);
                  setForm({ item: '', amount: '1200', date: new Date().toISOString().slice(0, 10), attachments: [] });
                }}
                className="erp-btn-secondary flex-1"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">{editingPurchase ? 'Update Purchase' : 'Save Purchase'}</button>
          </div>
        </form>
        <div className="erp-glass rounded-2xl p-4 lg:col-span-7">
          <DataTable
            data={filteredPurchases}
            rowKey={(r) => r.id}
            searchPlaceholder="Search grocery item, vendor, date…"
            filters={
              messMonths.length > 0 ? (
                <>
                  <FilterSelect
                    label="Filter purchases by month"
                    value={messMonthFilter}
                    onChange={setMessMonthFilter}
                    options={[
                      { value: '', label: 'All Months' },
                      ...messMonths.map((m) => ({ value: m, label: m })),
                    ]}
                  />
                  <ClearFiltersButton
                    activeCount={messMonthFilter ? 1 : 0}
                    onClick={() => setMessMonthFilter('')}
                  />
                </>
              ) : undefined
            }
            columns={[
              { key: 'd', header: 'Date', render: (r) => r.payload?.date },
              { key: 'i', header: 'Item', render: (r) => <b>{r.payload?.item}</b> },
              { key: 'a', header: 'Amount', render: (r) => <b className="tabular-nums text-emerald-300">{formatMoney(r.payload?.amount)}</b> },
              {
                key: 'bills',
                header: 'Bills',
                render: (r) => {
                  const atts: AttachmentItem[] = Array.isArray(r.payload?.attachments) ? r.payload.attachments : [];
                  return atts.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setGalleryTarget({ title: `${r.payload?.item} — Bills`, items: atts })}
                      className="inline-flex items-center gap-1 text-xs text-cyan-300 underline"
                    >
                      <Paperclip className="w-3 h-3" /> {atts.length} bill(s)
                    </button>
                  ) : (
                    <span className="text-xs text-slate-500">—</span>
                  );
                },
              },
              {
                key: 'act',
                header: 'Actions',
                render: (r) => (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPurchase(r);
                        setForm({
                          item: r.payload?.item || '',
                          amount: String(r.payload?.amount ?? 1200),
                          date: r.payload?.date || new Date().toISOString().slice(0, 10),
                          attachments: Array.isArray(r.payload?.attachments) ? r.payload.attachments : [],
                        });
                      }}
                      className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                      title="Edit purchase"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDelPurchase(r)}
                      className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                      title="Delete purchase"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>

      <Modal open={reqModalOpen} title="Request Mess / Kitchen Funds" subtitle="Sent to Accounts & School Admin" onClose={() => setReqModalOpen(false)} maxWidth="max-w-md">
        <form onSubmit={submitMoneyRequest} className="space-y-3">
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Purpose / Ration Details *</span>
            <input required className="erp-input" value={moneyReqForm.purpose} onChange={(e) => setMoneyReqForm({ ...moneyReqForm, purpose: e.target.value })} />
          </label>
          <label className="block text-xs text-slate-300 space-y-1">
            <span>Requested Amount (₹) *</span>
            <input type="number" required min={100} className="erp-input" value={moneyReqForm.requestedAmount} onChange={(e) => setMoneyReqForm({ ...moneyReqForm, requestedAmount: e.target.value })} />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setReqModalOpen(false)} className="erp-btn-secondary">Cancel</button>
            <button type="submit" disabled={busy} className="erp-btn-primary">Send Request</button>
          </div>
        </form>
      </Modal>

      <AttachmentGalleryModal
        open={Boolean(galleryTarget)}
        title={galleryTarget?.title || 'Bills'}
        attachments={galleryTarget?.items || []}
        onClose={() => setGalleryTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(delPurchase)}
        title="Delete Mess Purchase?"
        message={`Delete purchase "${delPurchase?.payload?.item}" (${formatMoney(delPurchase?.payload?.amount)})?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={async () => {
          if (!delPurchase) return;
          setBusy(true);
          try {
            await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: 'mess_purchases', docId: delPurchase.id, authUser });
            setDelPurchase(null);
            await load();
            notify('Mess purchase deleted.');
          } catch (err: any) {
            notify(err?.message || 'Unable to delete mess purchase.', 'error');
          } finally {
            setBusy(false);
          }
        }}
        onCancel={() => setDelPurchase(null)}
      />
    </div>
  );
}

export function CustomFieldsView({
  session,
  authUser,
  notify,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
}) {
  const { isModuleEnabled, isAnyModuleEnabled } = useSchoolModules();
  const enabledEntityOptions = [
    { value: 'student', label: 'Students', enabled: isModuleEnabled('students') },
    { value: 'staff', label: 'Staff', enabled: isModuleEnabled('staff') },
    { value: 'admission', label: 'Admissions', enabled: isModuleEnabled('admissions') },
    { value: 'vendor', label: 'Vendors', enabled: isAnyModuleEnabled(['purchase', 'inventory']) },
    { value: 'inventory', label: 'Inventory', enabled: isModuleEnabled('inventory') },
    { value: 'bus', label: 'Buses / Transport', enabled: isModuleEnabled('transport') },
  ].filter((opt) => opt.enabled);
  const allowedEntityKeys = new Set(enabledEntityOptions.map((o) => o.value));

  const [fields, setFields] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [editing, setEditing] = useState<SchoolEntityDoc<any> | null>(null);
  const [delTarget, setDelTarget] = useState<SchoolEntityDoc<any> | null>(null);
  const [form, setForm] = useState({ entityType: enabledEntityOptions[0]?.value || 'student', label: '', fieldType: 'text', options: '', required: false });
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setFields(await listSchoolSubcollection(session.schoolId, 'custom_fields', authUser));
    } catch (err: any) {
      notify(err?.message || 'Failed to load custom fields.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId]);

  useEffect(() => {
    if (enabledEntityOptions.length > 0 && !allowedEntityKeys.has(form.entityType)) {
      setForm((prev) => ({ ...prev, entityType: enabledEntityOptions[0].value }));
    }
  }, [form.entityType, enabledEntityOptions.map((o) => o.value).join(',')]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.label.trim() || !allowedEntityKeys.has(form.entityType)) return;
    setBusy(true);
    try {
      const payload = {
        ...form,
        label: form.label.trim(),
        fieldKey: form.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      };
      if (editing) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'custom_fields',
          docId: editing.id,
          fullPayload: payload,
          authUser,
          auditAction: 'CUSTOM_FIELD_UPDATED',
          actorName: session.name,
        });
        notify('Custom field updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'custom_fields',
          recordType: 'custom_field',
          status: 'ACTIVE',
          payload,
          authUser,
        });
        notify('Custom field created and wired into module forms.');
      }
      setEditing(null);
      setForm({ entityType: enabledEntityOptions[0]?.value || 'student', label: '', fieldType: 'text', options: '', required: false });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save custom field.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const visibleFields = fields.filter((f) => allowedEntityKeys.has(String(f.payload?.entityType || '')));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <form onSubmit={save} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Sliders className="w-4 h-4 text-cyan-400" /> {editing ? 'Edit Custom Field' : 'Create Custom Field'}
        </h3>
        <select className="erp-input" value={form.entityType} onChange={(e) => setForm({ ...form, entityType: e.target.value })}>
          {enabledEntityOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input className="erp-input" required placeholder="Field Label (e.g. Blood Group)" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
        <select className="erp-input" value={form.fieldType} onChange={(e) => setForm({ ...form, fieldType: e.target.value })}>
          <option value="text">Text</option>
          <option value="number">Number</option>
          <option value="date">Date</option>
          <option value="select">Dropdown Select</option>
        </select>
        {form.fieldType === 'select' && (
          <input className="erp-input" placeholder="Options (comma separated, e.g. A+,B+,O+)" value={form.options} onChange={(e) => setForm({ ...form, options: e.target.value })} />
        )}
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={form.required} onChange={(e) => setForm({ ...form, required: e.target.checked })} />
          Required field
        </label>
        <div className="flex gap-2">
          {editing && (
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setForm({ entityType: enabledEntityOptions[0]?.value || 'student', label: '', fieldType: 'text', options: '', required: false });
              }}
              className="erp-btn-secondary flex-1"
            >
              Cancel
            </button>
          )}
          <button type="submit" disabled={busy || enabledEntityOptions.length === 0} className="erp-btn-primary flex-1">
            {editing ? 'Update Field' : 'Add Field'}
          </button>
        </div>
      </form>

      <div className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-8">
        <DataTable
          data={visibleFields}
          rowKey={(r) => r.id}
          columns={[
            { key: 'ent', header: 'Module', render: (r) => <span className="capitalize text-cyan-300 font-semibold">{r.payload?.entityType}</span> },
            { key: 'lbl', header: 'Label', render: (r) => <b>{r.payload?.label}</b> },
            { key: 'typ', header: 'Type', render: (r) => r.payload?.fieldType },
            { key: 'st', header: 'Status', render: (r) => <StatusBadge status={r.status || 'ACTIVE'} /> },
            {
              key: 'act',
              header: 'Actions',
              render: (r) => (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(r);
                      setForm({
                        entityType: r.payload?.entityType || 'student',
                        label: r.payload?.label || '',
                        fieldType: r.payload?.fieldType || 'text',
                        options: r.payload?.options || '',
                        required: Boolean(r.payload?.required),
                      });
                    }}
                    className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                    title="Edit"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await updateSchoolRecord({
                          schoolId: session.schoolId,
                          subcollection: 'custom_fields',
                          docId: r.id,
                          status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                          authUser,
                        });
                        await load();
                      } catch (err: any) {
                        notify(err?.message || 'Unable to toggle custom field.', 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="erp-btn-secondary text-[11px] !py-1 !px-2"
                  >
                    {r.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDelTarget(r)}
                    className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300"
                    title="Delete"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ),
            },
          ]}
        />
      </div>

      <ConfirmDialog
        open={Boolean(delTarget)}
        title="Delete Custom Field?"
        message={`Remove custom field "${delTarget?.payload?.label}" from ${delTarget?.payload?.entityType} forms?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={async () => {
          if (!delTarget) return;
          setBusy(true);
          try {
            await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: 'custom_fields', docId: delTarget.id, authUser });
            setDelTarget(null);
            await load();
            notify('Custom field deleted.');
          } catch (err: any) {
            notify(err?.message || 'Unable to delete custom field.', 'error');
          } finally {
            setBusy(false);
          }
        }}
        onCancel={() => setDelTarget(null)}
      />
    </div>
  );
}

export function DocumentsView({
  session,
  authUser,
  notify,
  ownerOnly = false,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  ownerOnly?: boolean;
}) {
  const { isModuleEnabled, isAnyModuleEnabled } = useSchoolModules();
  const ownerTypeOptions = [
    { value: 'school', label: 'School Record', enabled: true },
    { value: 'student', label: 'Student Document', enabled: isModuleEnabled('students') },
    { value: 'staff', label: 'Staff Document', enabled: isModuleEnabled('staff') },
    { value: 'expense', label: 'Expense / Bill', enabled: isAnyModuleEnabled(['expenses', 'finance']) },
  ].filter((o) => o.enabled);

  const [docs, setDocs] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [ownerType, setOwnerType] = useState('school');
  const [docCatFilter, setDocCatFilter] = useState('');
  const [docTypeFilter, setDocTypeFilter] = useState<'' | 'PDF' | 'IMAGE'>('');
  const [delDoc, setDelDoc] = useState<SchoolEntityDoc<any> | null>(null);
  const [busy, setBusy] = useState(false);

  const filteredDocs = useMemo(
    () =>
      docs.filter((d) => {
        if (docCatFilter && String(d.payload?.ownerType || '') !== docCatFilter) return false;
        const mime = String(d.payload?.contentType || '');
        if (docTypeFilter === 'PDF' && mime !== 'application/pdf') return false;
        if (docTypeFilter === 'IMAGE' && !mime.startsWith('image/')) return false;
        return true;
      }),
    [docs, docCatFilter, docTypeFilter],
  );

  useEffect(() => {
    if (!ownerTypeOptions.some((o) => o.value === ownerType)) {
      setOwnerType('school');
    }
  }, [ownerType, ownerTypeOptions.map((o) => o.value).join(',')]);

  async function load() {
    try {
      const all = await listSchoolSubcollection(session.schoolId, 'documents', authUser);
      setDocs(ownerOnly ? all.filter((d) => d.userEmail === session.memberEmail || d.createdByUid === authUser.uid) : all);
    } catch (err: any) {
      notify(err?.message || 'Failed to load documents.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId]);

  async function handleUpload(file: File | undefined) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      notify('File rejected: size must be 10 MB or smaller.', 'error');
      return;
    }
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
      notify('Invalid format: only PDF, JPG, and PNG files are allowed.', 'error');
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
      if ((file.type === 'application/pdf' && !isPdf) || (file.type === 'image/png' && !isPng) || (file.type === 'image/jpeg' && !isJpg)) {
        notify('Security check failed: file content does not match its extension signature.', 'error');
        return;
      }
      const hashBuf = await crypto.subtle.digest('SHA-256', buf);
      const sha256 = Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Read failed'));
        reader.readAsDataURL(file);
      });

      await createSchoolRecord({
        schoolId: session.schoolId,
        subcollection: 'documents',
        recordType: 'document',
        userEmail: session.memberEmail,
        payload: {
          fileName: file.name,
          contentType: file.type,
          sizeBytes: file.size,
          ownerType,
          sha256,
          dataUrl: dataUrl.length < 750_000 ? dataUrl : '',
          storedInline: dataUrl.length < 750_000,
          uploadedBy: session.name,
        },
        authUser,
        auditAction: 'DOCUMENT_UPLOADED',
        actorName: session.name,
      });
      await load();
      notify(`Document "${file.name}" verified (SHA-256) and stored.`);
    } catch (err: any) {
      notify(err?.message || 'Document upload failed.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function downloadDoc(docItem: SchoolEntityDoc<any>) {
    if (!docItem.payload?.dataUrl) {
      notify('Large binary file metadata verified (SHA-256: ' + docItem.payload?.sha256?.slice(0, 12) + '…).', 'success');
      return;
    }
    const a = document.createElement('a');
    a.href = docItem.payload.dataUrl;
    a.download = docItem.payload.fileName || 'document';
    a.click();
  }

  return (
    <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2"><FileText className="w-5 h-5 text-cyan-400" /> Secure Document Center</h3>
          <p className="text-xs text-slate-400">Signature-verified PDF, JPEG, and PNG files (max 10 MB)</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <select className="erp-input w-full sm:!w-auto" value={ownerType} onChange={(e) => setOwnerType(e.target.value)}>
            {ownerTypeOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <label className="erp-btn-primary cursor-pointer w-full sm:w-auto">
            <Upload className="w-4 h-4" /> {busy ? 'Validating…' : 'Upload Document'}
            <input type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden" disabled={busy} onChange={(e) => handleUpload(e.target.files?.[0])} />
          </label>
        </div>
      </div>

      <DataTable
        data={filteredDocs}
        rowKey={(r) => r.id}
        searchPlaceholder="Search file name, uploader, SHA-256…"
        filters={
          <>
            <FilterSelect
              label="Filter documents by category"
              value={docCatFilter}
              onChange={setDocCatFilter}
              options={[
                { value: '', label: 'All Categories' },
                ...ownerTypeOptions.map((o) => ({ value: o.value, label: o.label })),
              ]}
            />
            <FilterSelect
              label="Filter documents by file format"
              value={docTypeFilter}
              onChange={(v) => setDocTypeFilter(v as any)}
              options={[
                { value: '', label: 'All Formats' },
                { value: 'PDF', label: 'PDF Only' },
                { value: 'IMAGE', label: 'Images (JPG/PNG)' },
              ]}
            />
            <ClearFiltersButton
              activeCount={(docCatFilter ? 1 : 0) + (docTypeFilter ? 1 : 0)}
              onClick={() => {
                setDocCatFilter('');
                setDocTypeFilter('');
              }}
            />
          </>
        }
        columns={[
          { key: 'name', header: 'File Name', render: (r) => <b>{r.payload?.fileName}</b> },
          { key: 'cat', header: 'Category', render: (r) => <span className="capitalize">{r.payload?.ownerType}</span> },
          { key: 'sha', header: 'SHA-256', render: (r) => <span className="font-mono text-[11px] text-cyan-300">{String(r.payload?.sha256 || '').slice(0, 16)}…</span> },
          { key: 'by', header: 'Uploaded By', render: (r) => r.payload?.uploadedBy },
          {
            key: 'dl',
            header: 'Actions',
            render: (r) => (
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => downloadDoc(r)} className="erp-btn-secondary text-xs !py-1 !px-2.5">
                  <Download className="w-3.5 h-3.5" /> Download
                </button>
                <button
                  type="button"
                  onClick={() => setDelDoc(r)}
                  className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                  title="Delete Document"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ),
          },
        ]}
      />

      <ConfirmDialog
        open={Boolean(delDoc)}
        title="Delete Document?"
        message={`Remove "${delDoc?.payload?.fileName}" from the document vault?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={async () => {
          if (!delDoc) return;
          setBusy(true);
          try {
            await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: 'documents', docId: delDoc.id, authUser });
            setDelDoc(null);
            await load();
            notify('Document removed.');
          } catch (err: any) {
            notify(err?.message || 'Unable to delete document.', 'error');
          } finally {
            setBusy(false);
          }
        }}
        onCancel={() => setDelDoc(null)}
      />
    </div>
  );
}

export function CalendarView({
  session,
  authUser,
  notify,
  readOnly = false,
}: {
  session: PortalSession;
  authUser: User;
  notify: (msg: string, type?: 'success' | 'error') => void;
  readOnly?: boolean;
}) {
  const [events, setEvents] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [form, setForm] = useState({ title: '', eventDate: new Date().toISOString().slice(0, 10), category: 'Academic', description: '' });
  const [editing, setEditing] = useState<SchoolEntityDoc<any> | null>(null);
  const [delEvent, setDelEvent] = useState<SchoolEntityDoc<any> | null>(null);
  const [calCatFilter, setCalCatFilter] = useState('');
  const [calMonthFilter, setCalMonthFilter] = useState('');
  const [busy, setBusy] = useState(false);

  const eventMonths = useMemo(
    () =>
      Array.from(new Set(events.map((e) => String(e.payload?.eventDate || '').slice(0, 7)).filter(Boolean)))
        .sort()
        .reverse(),
    [events],
  );
  const filteredEvents = useMemo(
    () =>
      events.filter((e) => {
        if (calCatFilter && String(e.payload?.category || '') !== calCatFilter) return false;
        if (calMonthFilter && !String(e.payload?.eventDate || '').startsWith(calMonthFilter)) return false;
        return true;
      }),
    [events, calCatFilter, calMonthFilter],
  );

  async function load() {
    try {
      const allEvents = await listSchoolSubcollection(session.schoolId, 'calendar_events', authUser);
      setEvents(allEvents.filter((ev) => !isCalendarConfigRecord(ev)));
    } catch (err: any) {
      notify(err?.message || 'Failed to load calendar events.', 'error');
    }
  }

  useEffect(() => {
    load();
  }, [session.schoolId]);

  async function saveEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) return;
    setBusy(true);
    try {
      const payload = { ...form, title: form.title.trim() };
      if (editing) {
        await updateSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'calendar_events',
          docId: editing.id,
          fullPayload: payload,
          authUser,
        });
        notify('Calendar event updated.');
      } else {
        await createSchoolRecord({
          schoolId: session.schoolId,
          subcollection: 'calendar_events',
          recordType: 'calendar_event',
          payload,
          authUser,
        });
        notify('Calendar event published.');
      }
      setEditing(null);
      setForm({ title: '', eventDate: new Date().toISOString().slice(0, 10), category: 'Academic', description: '' });
      await load();
    } catch (err: any) {
      notify(err?.message || 'Unable to save calendar event.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {!readOnly && (
        <form onSubmit={saveEvent} className="erp-glass rounded-2xl p-4 sm:p-5 lg:col-span-4 space-y-3 h-fit">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-cyan-400" /> {editing ? 'Edit School Event' : 'Add School Event'}
          </h3>
          <input className="erp-input" required placeholder="Event Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input type="date" className="erp-input" required value={form.eventDate} onChange={(e) => setForm({ ...form, eventDate: e.target.value })} />
          <select className="erp-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
            <option>Academic</option>
            <option>Holiday</option>
            <option>Sports / Cultural</option>
          </select>
          <input className="erp-input" placeholder="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <div className="flex gap-2">
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setForm({ title: '', eventDate: new Date().toISOString().slice(0, 10), category: 'Academic', description: '' });
                }}
                className="erp-btn-secondary flex-1"
              >
                Cancel
              </button>
            )}
            <button type="submit" disabled={busy} className="erp-btn-primary flex-1">
              {editing ? 'Update Event' : 'Publish Event'}
            </button>
          </div>
        </form>
      )}
      <div className={`erp-glass rounded-2xl p-4 sm:p-5 ${readOnly ? 'lg:col-span-12' : 'lg:col-span-8'}`}>
        <DataTable
          data={filteredEvents}
          rowKey={(r) => r.id}
          searchPlaceholder="Search event title or details…"
          filters={
            <>
              <FilterSelect
                label="Filter events by category"
                value={calCatFilter}
                onChange={setCalCatFilter}
                options={[
                  { value: '', label: 'All Categories' },
                  { value: 'Academic', label: 'Academic' },
                  { value: 'Holiday', label: 'Holiday' },
                  { value: 'Sports / Cultural', label: 'Sports / Cultural' },
                ]}
              />
              {eventMonths.length > 0 && (
                <FilterSelect
                  label="Filter events by month"
                  value={calMonthFilter}
                  onChange={setCalMonthFilter}
                  options={[
                    { value: '', label: 'All Months' },
                    ...eventMonths.map((m) => ({ value: m, label: m })),
                  ]}
                />
              )}
              <ClearFiltersButton
                activeCount={(calCatFilter ? 1 : 0) + (calMonthFilter ? 1 : 0)}
                onClick={() => {
                  setCalCatFilter('');
                  setCalMonthFilter('');
                }}
              />
            </>
          }
          columns={[
            { key: 'd', header: 'Date', render: (r) => <b className="text-cyan-300">{r.payload?.eventDate}</b> },
            { key: 't', header: 'Event', render: (r) => <b>{r.payload?.title}</b> },
            { key: 'c', header: 'Category', render: (r) => <StatusBadge status={r.payload?.category || 'EVENT'} /> },
            { key: 'desc', header: 'Details', render: (r) => r.payload?.description || '—' },
            ...(!readOnly
              ? [
                  {
                    key: 'act',
                    header: 'Actions',
                    render: (r: SchoolEntityDoc<any>) => (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(r);
                            setForm({
                              title: r.payload?.title || '',
                              eventDate: r.payload?.eventDate || new Date().toISOString().slice(0, 10),
                              category: r.payload?.category || 'Academic',
                              description: r.payload?.description || '',
                            });
                          }}
                          className="p-1.5 rounded-lg border border-[#2a528a] text-sky-300"
                          title="Edit Event"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDelEvent(r)}
                          className="p-1.5 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15"
                          title="Delete Event"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>

      <ConfirmDialog
        open={Boolean(delEvent)}
        title="Delete Calendar Event?"
        message={`Remove event "${delEvent?.payload?.title}" on ${delEvent?.payload?.eventDate}?`}
        confirmLabel="Delete"
        danger
        busy={busy}
        onConfirm={async () => {
          if (!delEvent) return;
          setBusy(true);
          try {
            await deleteSchoolRecord({ schoolId: session.schoolId, subcollection: 'calendar_events', docId: delEvent.id, authUser });
            setDelEvent(null);
            await load();
            notify('Calendar event deleted.');
          } catch (err: any) {
            notify(err?.message || 'Unable to delete event.', 'error');
          } finally {
            setBusy(false);
          }
        }}
        onCancel={() => setDelEvent(null)}
      />
    </div>
  );
}

export function ReportsAuditView({
  session,
  authUser,
}: {
  session: PortalSession;
  authUser: User;
}) {
  const { enabledModules } = useSchoolModules();
  const [audits, setAudits] = useState<Array<SchoolEntityDoc<any>>>([]);
  const [loadError, setLoadError] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditEntityFilter, setAuditEntityFilter] = useState('');
  const [auditFromDate, setAuditFromDate] = useState('');
  const [auditToDate, setAuditToDate] = useState('');

  useEffect(() => {
    listSchoolSubcollection(session.schoolId, 'school_audit_logs', authUser)
      .then((rows) => {
        setLoadError('');
        setAudits(rows);
      })
      .catch((err: any) => setLoadError(err?.message || 'Unable to load school audit logs.'));
  }, [session.schoolId]);

  const moduleAllowedAudits = useMemo(
    () =>
      audits.filter((a) => {
        const targetMod = buildAuditEventTargetModules(a);
        return !targetMod || isModuleEnabledInList(enabledModules, targetMod);
      }),
    [audits, enabledModules],
  );

  const auditActionOptions = useMemo(
    () =>
      Array.from(new Set(moduleAllowedAudits.map((a) => String(a.payload?.action || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [moduleAllowedAudits],
  );

  const auditEntityOptions = useMemo(
    () =>
      Array.from(new Set(moduleAllowedAudits.map((a) => String(a.payload?.entityType || '').trim()).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [moduleAllowedAudits],
  );

  const filteredAudits = useMemo(
    () =>
      moduleAllowedAudits.filter((a) => {
        if (auditActionFilter && String(a.payload?.action || '').trim() !== auditActionFilter) return false;
        if (auditEntityFilter && String(a.payload?.entityType || '').trim() !== auditEntityFilter) return false;
        if (auditFromDate || auditToDate) {
          const day = tsToIso(a.createdAt).slice(0, 10);
          if (auditFromDate && day < auditFromDate) return false;
          if (auditToDate && day > auditToDate) return false;
        }
        return true;
      }),
    [moduleAllowedAudits, auditActionFilter, auditEntityFilter, auditFromDate, auditToDate],
  );

  async function handleExportAudit() {
    try {
      await authorizeSchoolExport(authUser, session.schoolId, 'reports', {
        format: 'CSV',
        recordCount: filteredAudits.length,
      });
      downloadCsv(
        'school-audit-logs',
        ['Time', 'Actor', 'Action', 'Entity', 'Record ID'],
        filteredAudits.map((a) => [tsToIso(a.createdAt), a.payload?.actorName, a.payload?.action, a.payload?.entityType, a.payload?.entityId]),
      );
    } catch (err: any) {
      setLoadError(err?.message || 'Export blocked because Reports module is disabled.');
    }
  }

  return (
    <div className="erp-glass rounded-2xl p-4 sm:p-5 space-y-3">
      {loadError && (
        <div className="rounded-xl border border-rose-500/45 bg-rose-950/70 px-3.5 py-2.5 text-xs text-rose-200">
          {loadError}
        </div>
      )}
      <DataTable
        data={filteredAudits}
        rowKey={(r) => r.id}
        searchPlaceholder="Search actor, action, module, record ID…"
        filters={
          <>
            {auditActionOptions.length > 0 && (
              <FilterSelect
                label="Filter audit logs by action"
                value={auditActionFilter}
                onChange={setAuditActionFilter}
                options={[
                  { value: '', label: 'All Actions' },
                  ...auditActionOptions.map((act) => ({ value: act, label: act })),
                ]}
              />
            )}
            {auditEntityOptions.length > 0 && (
              <FilterSelect
                label="Filter audit logs by module"
                value={auditEntityFilter}
                onChange={setAuditEntityFilter}
                options={[
                  { value: '', label: 'All Modules' },
                  ...auditEntityOptions.map((ent) => ({ value: ent, label: ent })),
                ]}
              />
            )}
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
              <span className="text-[11px] text-slate-400">From:</span>
              <input
                type="date"
                aria-label="Filter audit logs from date"
                value={auditFromDate}
                onChange={(e) => setAuditFromDate(e.target.value)}
                className="h-9 rounded-xl border border-[#24497d] bg-[#081530] px-2.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
              <span className="text-[11px] text-slate-400">To:</span>
              <input
                type="date"
                aria-label="Filter audit logs to date"
                value={auditToDate}
                onChange={(e) => setAuditToDate(e.target.value)}
                className="h-9 rounded-xl border border-[#24497d] bg-[#081530] px-2.5 text-xs text-slate-200 focus:outline-none focus:border-cyan-400"
              />
            </label>
            <ClearFiltersButton
              activeCount={
                (auditActionFilter ? 1 : 0) +
                (auditEntityFilter ? 1 : 0) +
                (auditFromDate ? 1 : 0) +
                (auditToDate ? 1 : 0)
              }
              onClick={() => {
                setAuditActionFilter('');
                setAuditEntityFilter('');
                setAuditFromDate('');
                setAuditToDate('');
              }}
            />
          </>
        }
        actions={
          <button
            type="button"
            onClick={handleExportAudit}
            className="erp-btn-secondary text-xs"
          >
            <Download className="w-3.5 h-3.5" /> Export Audit CSV
          </button>
        }
        columns={[
          { key: 'time', header: 'Timestamp', render: (r) => new Date(tsToIso(r.createdAt)).toLocaleString('en-IN') },
          { key: 'actor', header: 'Actor', render: (r) => <b>{r.payload?.actorName}</b> },
          { key: 'act', header: 'Action', render: (r) => <span className="text-cyan-300">{r.payload?.action}</span> },
          { key: 'ent', header: 'Module', render: (r) => r.payload?.entityType },
          { key: 'id', header: 'Record', render: (r) => <span className="font-mono text-xs">{r.payload?.entityId}</span> },
        ]}
      />
    </div>
  );
}
