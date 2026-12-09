import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  ClipboardPaste,
  Copy,
  Crown,
  Eye,
  EyeOff,
  GraduationCap,
  HelpCircle,
  KeyRound,
  LogOut,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  UserCheck,
} from 'lucide-react';
import { User } from './lib/authTypes';
import {
  copyTextToClipboard,
  extractEmailFromClipboardText,
  extractPasswordFromClipboardText,
  readTextFromClipboard,
} from './lib/clipboard';
import {
  completeFirstLoginPasswordChange,
  fetchCurrentAuthSession,
  getPlatformSettings,
  isOwnerEmail,
  loginWithPassword,
  logoutFromServer,
  registerServerSession,
  resolvePortalMemberships,
  setActiveAuthUser,
  setActivePortalAccessToken,
} from './lib/erpDb';
import { PlatformSettings, PortalKind, PortalSession, SchoolRecord } from './lib/types';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CampusGlowSvg, GlassCard, GradientButton, IconContainer } from './components/UiPrimitives';
import { usePlatformTheme } from './lib/useTheme';
import { SuperAdminPortal } from './portals/SuperAdminPortal';
import { SuperAdminVaultGate } from './portals/super-admin/SuperAdminVaultGate';
import { SchoolAdminPortal } from './portals/SchoolAdminPortal';
import { StaffPortal } from './portals/StaffPortal';
import { clearSuperAdminVaultToken } from './lib/superAdminVault';

const SESSION_TOKEN_STORAGE_KEY = 'erp_session_token';

function parsePortalFromHash(): PortalKind {
  const h = (window.location.hash || '').toLowerCase();
  if (h.includes('super-admin')) return 'super';
  if (h.includes('school-admin')) return 'school';
  if (h.includes('staff')) return 'staff';
  return 'launcher';
}

function parseLoginRoleFromHash(): 'school' | 'staff' | 'super' {
  const h = (window.location.hash || '').toLowerCase();
  if (h.includes('super-admin')) return 'super';
  if (h.includes('staff')) return 'staff';
  return 'school';
}

function setHashForPortal(portal: PortalKind) {
  const map: Record<PortalKind, string> = {
    launcher: '#/',
    super: '#/super-admin',
    school: '#/school-admin',
    staff: '#/staff',
  };
  if (window.location.hash !== map[portal]) {
    window.location.hash = map[portal];
  }
}

function ErpRoot() {
  const { theme, toggleTheme } = usePlatformTheme();
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => {
    try {
      return Boolean(window.sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY));
    } catch {
      return false;
    }
  });
  const [, setResolvingPortal] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [showAuthPassword, setShowAuthPassword] = useState(false);
  const [loginRoleMode, setLoginRoleMode] = useState<'school' | 'staff' | 'super'>(() => parseLoginRoleFromHash());
  const [loginHelpOpen, setLoginHelpOpen] = useState(false);
  const [rememberEmail, setRememberEmail] = useState<boolean>(() => {
    try {
      return Boolean(window.localStorage.getItem('erp_remember_auth_email'));
    } catch {
      return false;
    }
  });
  const [loginForm, setLoginForm] = useState(() => {
    let savedEmail = '';
    try {
      savedEmail = window.localStorage.getItem('erp_remember_auth_email') || '';
    } catch {
      // ignore storage errors
    }
    return { email: savedEmail, password: '' };
  });

  const [portal, setPortal] = useState<PortalKind>(() => parsePortalFromHash());
  const [schools, setSchools] = useState<SchoolRecord[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings | null>(null);
  const [activeSession, setActiveSession] = useState<PortalSession | null>(null);
  const [availableSessions, setAvailableSessions] = useState<PortalSession[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const authEmailInputRef = useRef<HTMLInputElement | null>(null);
  const authPasswordInputRef = useRef<HTMLInputElement | null>(null);

  // Mandatory First-Login / Post-Reset Password Change enforcement (kept in memory only)
  const [pendingPasswordChange, setPendingPasswordChange] = useState<{
    session: PortalSession;
    targetPortal: PortalKind;
    currentPassword: string;
    schoolsList: SchoolRecord[];
  } | null>(null);
  const [pwChangeForm, setPwChangeForm] = useState({ newPassword: '', confirmPassword: '' });
  const [showNewPw, setShowNewPw] = useState(false);
  const [pwChangeBusy, setPwChangeBusy] = useState(false);
  const [pwChangeError, setPwChangeError] = useState('');

  useEffect(() => {
    const onHash = () => {
      setPortal(parsePortalFromHash());
      setLoginRoleMode(parseLoginRoleFromHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let savedToken = '';
    try {
      savedToken = window.sessionStorage.getItem(SESSION_TOKEN_STORAGE_KEY) || '';
    } catch {
      // ignore storage errors
    }
    if (!savedToken) {
      setRestoringSession(false);
      return;
    }
    (async () => {
      try {
        const res = await fetchCurrentAuthSession(savedToken);
        if (cancelled) return;
        setAuthUser(res.authUser);
        setActiveAuthUser(res.authUser);
        const loadedSettings = await getPlatformSettings(res.authUser).catch(() => null);
        if (cancelled) return;
        setPlatformSettings(loadedSettings);
        if (res.portalKind === 'super') {
          setSchools(res.schools || []);
          setActiveSession(null);
          setAvailableSessions([]);
          setPortal('super');
          setHashForPortal('super');
        } else if (res.session && res.school) {
          setSchools([res.school]);
          setAvailableSessions([res.session]);
          setActiveSession(res.session);
          setPortal(res.portalKind);
          setHashForPortal(res.portalKind);
        }
      } catch {
        try {
          window.sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
        } catch {
          // ignore
        }
        clearSuperAdminVaultToken();
        setActivePortalAccessToken(null);
        setActiveAuthUser(null);
      } finally {
        if (!cancelled) setRestoringSession(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleCopyField(key: string, value: string) {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    }
  }

  async function handlePasteField(
    kind: 'email' | 'password',
    apply: (val: string) => void,
    inputRef: React.RefObject<HTMLInputElement | null>,
    setErrFn?: (msg: string) => void,
  ) {
    const raw = await readTextFromClipboard();
    if (raw === null) {
      inputRef.current?.focus();
      setErrFn?.('Clipboard permission was blocked — click the field and press Ctrl+V (or Cmd+V).');
      return;
    }
    const nextVal = kind === 'email' ? extractEmailFromClipboardText(raw) : extractPasswordFromClipboardText(raw);
    if (nextVal) {
      apply(nextVal);
      setErrFn?.('');
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (authBusy) return;
    const email = loginForm.email.trim().toLowerCase();
    const password = loginForm.password;
    if (!email) {
      setAuthError('Please enter your email address.');
      return;
    }
    if (!password) {
      setAuthError('Please enter your password.');
      return;
    }

    setAuthBusy(true);
    setAuthError('');
    try {
      if (rememberEmail) {
        try {
          window.localStorage.setItem('erp_remember_auth_email', email);
        } catch {
          // ignore
        }
      } else {
        try {
          window.localStorage.removeItem('erp_remember_auth_email');
        } catch {
          // ignore
        }
      }

      const res = await loginWithPassword(email, password, loginRoleMode);
      try {
        window.sessionStorage.setItem(SESSION_TOKEN_STORAGE_KEY, res.token);
      } catch {
        // ignore storage errors
      }
      setAuthUser(res.authUser);
      setActiveAuthUser(res.authUser);

      const loadedSettings = await getPlatformSettings(res.authUser).catch(() => null);
      setPlatformSettings(loadedSettings);

      if (res.portalKind === 'super') {
        setSchools(res.schools || []);
        setActiveSession(null);
        setAvailableSessions([]);
        setLoginForm((prev) => ({ ...prev, password: '' }));
        setLoginRoleMode('super');
        setPortal('super');
        setHashForPortal('super');
        return;
      }

      if (loadedSettings?.maintenanceMode && !isOwnerEmail(res.authUser.email, res.authUser)) {
        setAuthError(
          loadedSettings.maintenanceMessage ||
            'Platform maintenance mode is active. School portals are temporarily paused by Super Admin.',
        );
        try {
          window.sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
        } catch {
          // ignore
        }
        await logoutFromServer(res.authUser);
        setAuthUser(null);
        return;
      }

      if (res.session && res.school) {
        const scopedSchools = [res.school];
        setSchools(scopedSchools);
        if (res.session.mustChangePassword) {
          setAvailableSessions([res.session]);
          setPendingPasswordChange({
            session: res.session,
            targetPortal: res.portalKind,
            currentPassword: password,
            schoolsList: scopedSchools,
          });
          setPwChangeForm({ newPassword: '', confirmPassword: '' });
          setPwChangeError('');
          setLoginForm((prev) => ({ ...prev, password: '' }));
          setPortal(res.portalKind);
          setHashForPortal(res.portalKind);
          return;
        }
        setAvailableSessions([res.session]);
        setActiveSession(res.session);
        setLoginForm((prev) => ({ ...prev, password: '' }));
        setLoginRoleMode(res.portalKind === 'staff' ? 'staff' : 'school');
        setPortal(res.portalKind);
        setHashForPortal(res.portalKind);
        return;
      }

      setSchools(res.schools || []);
      setPortal(res.portalKind);
      setHashForPortal(res.portalKind);
    } catch (err: any) {
      setAuthError(err?.message || 'Sign-in failed. Please verify your email and password.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleLogout() {
    const userToLogout = authUser;
    const prevPortalMode: 'school' | 'staff' | 'super' =
      portal === 'super' || isOwnerEmail(userToLogout?.email, userToLogout)
        ? 'super'
        : portal === 'staff' || activeSession?.portal === 'staff'
          ? 'staff'
          : 'school';
    try {
      window.sessionStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    clearSuperAdminVaultToken();
    setActivePortalAccessToken(null);
    setPendingPasswordChange(null);
    setAuthError('');
    await logoutFromServer(userToLogout);
    setAuthUser(null);
    setSchools([]);
    setActiveSession(null);
    setAvailableSessions([]);
    setLoginRoleMode(prevPortalMode);
    setPortal(prevPortalMode);
    setHashForPortal(prevPortalMode);
  }

  async function openPortal(target: PortalKind, preferredSchoolId?: string) {
    if (!authUser) return;
    setActivePortalAccessToken(null);
    if (target !== 'super') {
      clearSuperAdminVaultToken();
    }
    if (target === 'launcher') {
      setAvailableSessions([]);
      setActiveSession(null);
      setPortal('launcher');
      setHashForPortal('launcher');
      return;
    }
    if (target === 'super') {
      if (!isOwnerEmail(authUser.email, authUser)) {
        setAuthError('Super Admin portal is restricted to the platform owner.');
        return;
      }
      setActiveSession(null);
      setAvailableSessions([]);
      registerServerSession(authUser, {
        email: authUser.email || '',
        schoolId: 'platform',
        roleKey: 'super_admin',
        portalKind: 'super',
      }).catch(() => undefined);
      setPortal('super');
      setHashForPortal('super');
      return;
    }

    if (platformSettings?.maintenanceMode && !isOwnerEmail(authUser.email, authUser)) {
      setAuthError(
        platformSettings.maintenanceMessage ||
          'Platform maintenance mode is active. School portals are temporarily paused by Super Admin.',
      );
      setPortal('launcher');
      setHashForPortal('launcher');
      return;
    }

    setResolvingPortal(true);
    setAuthError('');
    try {
      const res = await resolvePortalMemberships(authUser, target, preferredSchoolId);
      const uniqueSchoolIds = new Set(res.sessions.map((s) => s.schoolId));
      const canAutoEnter =
        res.sessions.length > 0 && (Boolean(preferredSchoolId) || uniqueSchoolIds.size === 1);

      if (canAutoEnter) {
        const picked =
          (preferredSchoolId && res.sessions.find((s) => s.schoolId === preferredSchoolId)) ||
          res.sessions[0];
        const pickedSchool = res.schools.find((s) => s.id === picked.schoolId);
        const scopedSchools = pickedSchool ? [pickedSchool] : [];
        const sameSchoolSessions = res.sessions.filter((s) => s.schoolId === picked.schoolId);

        const reg = await registerServerSession(authUser, {
          email: picked.memberEmail || authUser.email || '',
          schoolId: picked.schoolId,
          roleKey: picked.roleKey,
          portalKind: target,
        }).catch(() => null);
        const pickedWithToken = reg
          ? { ...picked, sessionId: reg.sessionId, accessToken: reg.accessToken }
          : picked;
        if (reg?.accessToken) {
          setActivePortalAccessToken(reg.accessToken);
        }

        setSchools(scopedSchools);
        setAvailableSessions(sameSchoolSessions);
        setActiveSession(pickedWithToken);
        setPortal(target);
        setHashForPortal(target);
      } else {
        setAuthError(
          target === 'school'
            ? 'No School Admin membership was found for this school.'
            : 'No Staff membership was found for this school.',
        );
      }
    } catch (err: any) {
      setAuthError(err?.message || 'Could not resolve school access.');
    } finally {
      setResolvingPortal(false);
    }
  }

  async function handleMandatoryPasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!authUser || !pendingPasswordChange) return;
    const minLen = Math.max(6, Number(platformSettings?.passwordMinLength || 6));
    if (pwChangeForm.newPassword.length < minLen) {
      setPwChangeError(`New password must be at least ${minLen} characters.`);
      return;
    }
    if (pwChangeForm.newPassword !== pwChangeForm.confirmPassword) {
      setPwChangeError('Passwords do not match.');
      return;
    }
    setPwChangeBusy(true);
    setPwChangeError('');
    try {
      const { session, targetPortal, currentPassword, schoolsList } = pendingPasswordChange;
      await completeFirstLoginPasswordChange({
        authUser,
        schoolId: session.schoolId,
        memberId: session.memberId,
        memberEmail: session.memberEmail,
        currentPassword,
        newPassword: pwChangeForm.newPassword,
        actorName: session.name,
      });
      const updatedSession: PortalSession = { ...session, mustChangePassword: false };
      setSchools(schoolsList);
      setAvailableSessions((prev) =>
        prev.map((s) => (s.memberId === updatedSession.memberId ? updatedSession : s)),
      );
      setActiveSession(updatedSession);
      setPendingPasswordChange(null);
      setPortal(targetPortal);
      setHashForPortal(targetPortal);
    } catch (err: any) {
      setPwChangeError(err?.message || 'Could not update password. Please try again.');
    } finally {
      setPwChangeBusy(false);
    }
  }

  if (restoringSession && !authUser) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-6 bg-[radial-gradient(ellipse_at_top,#102a63_0%,#061029_45%,#040917_90%)] text-slate-100 ${theme === 'light' ? 'erp-theme-scope' : ''}`}>
        <GlassCard tone="cyan" className="max-w-sm w-full p-8 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-400 via-blue-500 to-violet-600 mx-auto flex items-center justify-center animate-pulse">
            <GraduationCap className="w-6 h-6 text-white" />
          </div>
          <p className="text-sm font-bold text-white">Loading EduStream ERP…</p>
          <p className="text-xs text-slate-400">Opening your portal workspace</p>
        </GlassCard>
      </div>
    );
  }

  // Unauthenticated Sign-In Screen
  if (!authUser) {
    return (
      <div className={`relative min-h-screen flex items-center justify-center p-4 sm:p-6 overflow-hidden bg-[radial-gradient(ellipse_at_top,#102a63_0%,#061029_45%,#040917_90%)] ${theme === 'light' ? 'erp-theme-scope' : ''}`}>
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 -left-24 w-96 h-96 rounded-full bg-cyan-500/15 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-24 -right-24 w-96 h-96 rounded-full bg-violet-600/15 blur-3xl" />

        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
          className="relative z-10 max-w-5xl w-full grid grid-cols-1 lg:grid-cols-12 gap-6 erp-glass rounded-3xl p-6 sm:p-8"
        >
          <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-lg border border-cyan-400/35 bg-cyan-500/10 text-cyan-300 text-xs font-semibold">
                  <Sparkles className="w-3.5 h-3.5" /> Multi-School Enterprise ERP
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="erp-btn-secondary !px-2.5 !py-1.5 text-xs"
                  title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} theme`}
                  aria-label="Toggle theme"
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              </div>
              <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight">
                EduStream ERP
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed max-w-xl">
                Complete campus command center for multi-school governance, student session promotions, TC workflows, fee ledgers, faculty &amp; staff payroll.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { icon: Crown, label: 'Super Admin Console', desc: 'Create schools & assign School Admins', tone: 'violet' as const },
                { icon: Building2, label: 'School Admin', desc: 'Staff onboarding, sessions, fees & TC', tone: 'cyan' as const },
                { icon: UserCheck, label: 'Department Heads', desc: 'Office, Finance, HR & Academic control', tone: 'emerald' as const },
                { icon: GraduationCap, label: 'Teachers & Staff', desc: 'Attendance, classes & monthly payslips', tone: 'blue' as const },
              ].map((item) => (
                <div key={item.label} className="rounded-xl border border-[#1f3e71] bg-[#07132c]/70 p-3 flex items-center gap-3">
                  <IconContainer icon={item.icon} tone={item.tone} size="sm" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">{item.label}</p>
                    <p className="text-[11px] text-slate-400 truncate">{item.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-[#1f3e71] bg-[#07132c]/80 p-4 flex items-center justify-center">
              <CampusGlowSvg className="w-full max-w-[260px] h-auto" />
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col justify-center space-y-4 rounded-2xl border border-[#22477d] bg-[#081533]/85 p-6 sm:p-7">
            <div className="space-y-1.5">
              <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-cyan-400 via-blue-500 to-violet-600 flex items-center justify-center shadow-[0_0_24px_rgba(34,211,238,0.35)] mb-2">
                <ShieldCheck className="w-6 h-6 text-white" />
              </div>
              <h2 className="text-xl font-extrabold text-white tracking-tight">Sign in to EduStream ERP</h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Select your portal role and sign in with your registered email and password.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-[#1f3e71] bg-[#050d22] p-1 text-[11px] font-semibold">
              {[
                { id: 'school' as const, label: 'School Admin' },
                { id: 'staff' as const, label: 'Staff / Teacher' },
                { id: 'super' as const, label: 'Super Admin' },
              ].map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setLoginRoleMode(mode.id);
                    setAuthError('');
                    setHashForPortal(mode.id);
                  }}
                  className={`py-2 px-2 rounded-lg transition-all cursor-pointer ${
                    loginRoleMode === mode.id
                      ? 'bg-gradient-to-r from-cyan-500/25 to-violet-500/25 text-cyan-200 border border-cyan-400/40 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            {authError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="space-y-3">
              <div className="space-y-1 text-xs text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="auth-login-email">Email Address *</label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyField('auth-email', loginForm.email)}
                      disabled={!loginForm.email.trim()}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#284f86] bg-[#081530] text-[10px] text-cyan-200 hover:border-cyan-400/50 disabled:opacity-40"
                    >
                      {copiedKey === 'auth-email' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === 'auth-email' ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handlePasteField(
                          'email',
                          (val) => setLoginForm((p) => ({ ...p, email: val })),
                          authEmailInputRef,
                          setAuthError,
                        )
                      }
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#284f86] bg-[#081530] text-[10px] text-cyan-200 hover:border-cyan-400/50"
                    >
                      <ClipboardPaste className="w-3 h-3" /> Paste
                    </button>
                  </div>
                </div>
                <input
                  id="auth-login-email"
                  ref={authEmailInputRef}
                  type="email"
                  required
                  autoComplete="email"
                  placeholder={loginRoleMode === 'super' ? 'Admin@gmail.com' : 'name@school.edu'}
                  className="erp-input"
                  value={loginForm.email}
                  onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                  onPaste={(e) => {
                    const text = e.clipboardData?.getData('text') || '';
                    if (text.includes('\n') || /^.*email\s*:/im.test(text)) {
                      e.preventDefault();
                      setLoginForm((p) => ({ ...p, email: extractEmailFromClipboardText(text) }));
                    }
                  }}
                />
              </div>

              <div className="space-y-1 text-xs text-slate-300">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="auth-login-password">Password *</label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyField('auth-pw', loginForm.password)}
                      disabled={!loginForm.password}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#284f86] bg-[#081530] text-[10px] text-cyan-200 hover:border-cyan-400/50 disabled:opacity-40"
                    >
                      {copiedKey === 'auth-pw' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === 'auth-pw' ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handlePasteField(
                          'password',
                          (val) => setLoginForm((p) => ({ ...p, password: val })),
                          authPasswordInputRef,
                          setAuthError,
                        )
                      }
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#284f86] bg-[#081530] text-[10px] text-cyan-200 hover:border-cyan-400/50"
                    >
                      <ClipboardPaste className="w-3 h-3" /> Paste
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <input
                    id="auth-login-password"
                    ref={authPasswordInputRef}
                    type={showAuthPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    className="erp-input pr-10"
                    value={loginForm.password}
                    onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                    onPaste={(e) => {
                      const text = e.clipboardData?.getData('text') || '';
                      if (text.includes('\n') || /^.*password\s*:/im.test(text)) {
                        e.preventDefault();
                        setLoginForm((p) => ({ ...p, password: extractPasswordFromClipboardText(text) }));
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowAuthPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white"
                    aria-label={showAuthPassword ? 'Hide password' : 'Show password'}
                  >
                    {showAuthPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberEmail}
                    onChange={(e) => setRememberEmail(e.target.checked)}
                    className="rounded border-[#315d99] bg-[#071530] text-cyan-400"
                  />
                  <span>Remember email</span>
                </label>
                <button
                  type="button"
                  onClick={() => setLoginHelpOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-cyan-300 hover:underline font-medium"
                >
                  <HelpCircle className="w-3.5 h-3.5" /> Forgot password?
                </button>
              </div>

              {loginHelpOpen && (
                <div className="rounded-xl border border-cyan-500/35 bg-cyan-950/35 px-3 py-2.5 text-[11px] text-cyan-100 leading-relaxed">
                  {loginRoleMode === 'staff'
                    ? 'Staff & Teacher passwords can be reset only by your School Admin. Once signed in, you can change your own password from the profile menu.'
                    : loginRoleMode === 'school'
                      ? 'School Admin temporary passwords are issued or reset by the Platform Super Admin. You can update your own password anytime inside the School Admin portal.'
                      : 'Super Admin credentials are managed strictly via server .env configuration.'}
                </div>
              )}

              <GradientButton
                type="submit"
                disabled={authBusy}
                size="lg"
                className="w-full justify-center"
              >
                <KeyRound className="w-4 h-4" />
                {authBusy ? 'Signing in…' : 'Sign In'} <ArrowRight className="w-4 h-4" />
              </GradientButton>
            </form>
          </div>
        </motion.div>
      </div>
    );
  }

  const owner = isOwnerEmail(authUser.email, authUser);

  if (pendingPasswordChange) {
    return (
      <div className={`min-h-screen flex items-center justify-center p-4 sm:p-6 bg-[radial-gradient(ellipse_at_top,#102a63_0%,#061029_45%,#040917_90%)] text-slate-100 ${theme === 'light' ? 'erp-theme-scope' : ''}`}>
        <GlassCard tone="cyan" className="max-w-md w-full p-6 sm:p-7 space-y-4">
          <div>
            <h2 className="text-lg font-extrabold text-white">Password Update Required</h2>
            <p className="text-xs text-slate-300 mt-1">
              {pendingPasswordChange.session.schoolName} · {pendingPasswordChange.session.memberEmail}
            </p>
          </div>
          <form onSubmit={handleMandatoryPasswordUpdate} className="space-y-3.5">
            <div className="rounded-xl border border-cyan-500/35 bg-cyan-950/40 px-3.5 py-2.5 text-xs text-cyan-100">
              For security, please set your own personal password before entering your portal for the first time (or after a credential reset).
            </div>

            {pwChangeError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
                {pwChangeError}
              </div>
            )}

            <label className="block text-xs text-slate-300 space-y-1">
              <span>New Password (min {Math.max(6, Number(platformSettings?.passwordMinLength || 6))} chars) *</span>
              <div className="relative">
                <input
                  type={showNewPw ? 'text' : 'password'}
                  required
                  minLength={Math.max(6, Number(platformSettings?.passwordMinLength || 6))}
                  placeholder="Choose a strong personal password"
                  className="erp-input pr-10"
                  value={pwChangeForm.newPassword}
                  onChange={(e) => setPwChangeForm({ ...pwChangeForm, newPassword: e.target.value })}
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white"
                  aria-label={showNewPw ? 'Hide password' : 'Show password'}
                >
                  {showNewPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            <label className="block text-xs text-slate-300 space-y-1">
              <span>Confirm New Password *</span>
              <input
                type={showNewPw ? 'text' : 'password'}
                required
                minLength={Math.max(6, Number(platformSettings?.passwordMinLength || 6))}
                placeholder="Re-enter your new password"
                className="erp-input"
                value={pwChangeForm.confirmPassword}
                onChange={(e) => setPwChangeForm({ ...pwChangeForm, confirmPassword: e.target.value })}
              />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={handleLogout}
                className="erp-btn-secondary"
              >
                Sign Out
              </button>
              <button type="submit" disabled={pwChangeBusy} className="erp-btn-primary">
                {pwChangeBusy ? 'Updating…' : 'Update Password & Enter Portal'}
              </button>
            </div>
          </form>
        </GlassCard>
      </div>
    );
  }

  // Active Portal Renderers — each account opens its own dedicated portal directly
  if ((portal === 'super' || (owner && !activeSession && !pendingPasswordChange)) && owner) {
    return (
      <SuperAdminVaultGate
        authUser={authUser}
        onSwitchToLauncher={() => openPortal('super')}
        onLogout={handleLogout}
      >
        <SuperAdminPortal
          authUser={authUser}
          onLogout={handleLogout}
          onSwitchPortal={(target, schoolId) => openPortal(target, schoolId)}
        />
      </SuperAdminVaultGate>
    );
  }

  if ((portal === 'school' || activeSession?.portal === 'school') && activeSession) {
    const activeSchool = schools.find((s) => s.id === activeSession.schoolId);
    return (
      <SchoolAdminPortal
        authUser={authUser}
        session={activeSession}
        availableSessions={[activeSession]}
        schools={activeSchool ? [activeSchool] : []}
        onSelectSession={(next) => setActiveSession(next)}
        onSwitchPortal={owner ? () => openPortal('super') : undefined}
        onLogout={handleLogout}
      />
    );
  }

  if ((portal === 'staff' || activeSession?.portal === 'staff') && activeSession) {
    const activeSchool = schools.find((s) => s.id === activeSession.schoolId);
    return (
      <StaffPortal
        authUser={authUser}
        session={activeSession}
        school={activeSchool}
        availableSessions={availableSessions.filter((s) => s.schoolId === activeSession.schoolId)}
        onSelectSession={(next) => setActiveSession(next)}
        onSwitchPortal={owner ? () => openPortal('super') : undefined}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className={`min-h-screen flex items-center justify-center p-4 sm:p-6 bg-[radial-gradient(ellipse_at_top,#102a63_0%,#061029_45%,#040917_90%)] text-slate-100 ${theme === 'light' ? 'erp-theme-scope' : ''}`}>
      <GlassCard tone="cyan" className="max-w-md w-full p-6 sm:p-7 space-y-4 text-center">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-cyan-400 via-blue-500 to-violet-600 mx-auto flex items-center justify-center">
          <GraduationCap className="w-6 h-6 text-white" />
        </div>
        <h2 className="text-lg font-extrabold text-white">EduStream ERP</h2>
        <p className="text-xs text-slate-300">
          Signed in as <b className="text-cyan-300">{authUser.email}</b>
        </p>
        {authError && (
          <div className="rounded-xl border border-rose-500/45 bg-rose-950/70 px-3.5 py-2.5 text-xs text-rose-200 flex items-center gap-2 text-left">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{authError}</span>
          </div>
        )}
        <div className="flex items-center justify-center gap-2 pt-2">
          <button type="button" onClick={handleLogout} className="erp-btn-primary text-xs">
            <LogOut className="w-4 h-4" /> Sign Out &amp; Re-enter Portal
          </button>
        </div>
      </GlassCard>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ErpRoot />
    </ErrorBoundary>
  );
}
