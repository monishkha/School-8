import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Filter,
  ImagePlus,
  Inbox,
  MoreVertical,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AttachmentItem, SchoolEntityDoc } from '../lib/types';
import { usePlatformTheme } from '../lib/useTheme';
import { isoToIndianDisplay, parseIndianDateToIso } from '../lib/dateFormat';
import { EmptyState, SkeletonLoader } from './DesignSystem';

export * from './DesignSystem';

export interface WorkspaceTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: string | number;
}

export function WorkspaceTabs<T extends string>({
  tabs,
  activeTab,
  onChange,
  rightSlot,
  className = '',
}: {
  tabs: Array<WorkspaceTabItem<T>>;
  activeTab: T;
  onChange: (id: T) => void;
  rightSlot?: React.ReactNode;
  className?: string;
}) {
  if (tabs.length === 0) return null;
  return (
    <div
      className={`erp-glass rounded-2xl p-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 print:hidden ${className}`}
    >
      <div
        role="tablist"
        aria-label="Workspace sections"
        className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onChange(tab.id)}
              className={`whitespace-nowrap shrink-0 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                isActive
                  ? 'bg-gradient-to-r from-[#0ea5e9] via-[#3b82f6] to-[#7c3aed] text-white shadow-[0_6px_18px_rgba(14,165,233,0.32)]'
                  : 'text-slate-300 hover:text-white hover:bg-[#102652]/70'
              }`}
            >
              {Icon && <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-white' : 'text-cyan-400'}`} />}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge !== '' && Number(tab.badge) !== 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none tabular-nums ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {rightSlot && <div className="shrink-0 flex items-center gap-2 px-1">{rightSlot}</div>}
    </div>
  );
}

export interface SearchableOption {
  value: string;
  label: string;
  subLabel?: string;
  disabled?: boolean;
}

export function SearchableSelect({
  value,
  onChange,
  options,
  placeholder = 'Select option…',
  searchPlaceholder = 'Type to search…',
  emptyOptionLabel,
  emptyText = 'No matching options',
  disabled = false,
  required = false,
  allowClear = false,
  className = '',
  triggerClassName = '',
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyOptionLabel?: string;
  emptyText?: string;
  disabled?: boolean;
  required?: boolean;
  allowClear?: boolean;
  className?: string;
  triggerClassName?: string;
  ariaLabel?: string;
}) {
  const { theme } = usePlatformTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 240,
    openUp: false,
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const mergedOptions = useMemo(() => {
    if (!emptyOptionLabel || options.some((o) => o.value === '')) return options;
    return [{ value: '', label: emptyOptionLabel }, ...options];
  }, [options, emptyOptionLabel]);

  const selectedOption = useMemo(
    () => mergedOptions.find((o) => o.value === value),
    [mergedOptions, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return mergedOptions;
    return mergedOptions.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.subLabel && o.subLabel.toLowerCase().includes(q)) ||
        o.value.toLowerCase().includes(q),
    );
  }, [mergedOptions, query]);

  function updatePosition() {
    if (!rootRef.current || typeof window === 'undefined') return;
    const rect = rootRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 280 && rect.top > spaceBelow;
    const width = Math.max(rect.width, 220);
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
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [open]);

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
        className="z-[180] rounded-xl border border-[#2b548f] bg-[#081737] shadow-[0_18px_45px_rgba(0,0,0,0.65)] overflow-hidden"
      >
        <div className="p-2 border-b border-[#1c396b]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-[#24497d] bg-[#051026] text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-400"
            />
          </div>
        </div>
        <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-400">{emptyText}</div>
          ) : (
            filtered.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => {
                    if (opt.disabled) return;
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 transition ${
                    opt.disabled
                      ? 'opacity-45 cursor-not-allowed text-slate-500'
                      : active
                        ? 'bg-cyan-500/20 text-white border border-cyan-400/40'
                        : 'text-slate-200 hover:bg-[#112858] hover:text-white'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{opt.label}</div>
                    {opt.subLabel && (
                      <div className="truncate text-[10px] text-slate-400">{opt.subLabel}</div>
                    )}
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-cyan-300 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel || placeholder}
        aria-expanded={open}
        aria-required={required || undefined}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => {
            if (!v) setQuery('');
            return !v;
          });
        }}
        className={`w-full flex items-center justify-between gap-2 text-left transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          triggerClassName ||
          'erp-input text-sm flex items-center justify-between'
        }`}
      >
        <span className={`truncate ${selectedOption ? 'text-white' : 'text-slate-400'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {allowClear && value !== '' && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              aria-label="Clear selection"
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              className="p-0.5 rounded hover:bg-slate-700/60 text-slate-400 hover:text-white"
            >
              <X className="w-3.5 h-3.5" />
            </span>
          )}
          <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${open ? 'rotate-180 text-cyan-300' : ''}`} />
        </span>
      </button>

      {typeof document !== 'undefined' && menuContent ? createPortal(menuContent, document.body) : null}
    </div>
  );
}

export function SearchableMultiSelect({
  values,
  onChange,
  options,
  placeholder = 'Choose items…',
  searchPlaceholder = 'Search items…',
  emptyText = 'No options available',
  disabled = false,
  className = '',
  ariaLabel,
}: {
  values: string[];
  onChange: (nextValues: string[]) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const { theme } = usePlatformTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 260,
    openUp: false,
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const selectedSet = useMemo(() => new Set(values), [values]);
  const selectedLabels = useMemo(
    () =>
      values
        .map((v) => options.find((o) => o.value === v)?.label || v)
        .filter(Boolean),
    [values, options],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.subLabel && o.subLabel.toLowerCase().includes(q)),
    );
  }, [options, query]);

  function updatePosition() {
    if (!rootRef.current || typeof window === 'undefined') return;
    const rect = rootRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 300 && rect.top > spaceBelow;
    const width = Math.max(rect.width, 240);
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
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => searchRef.current?.focus(), 20);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [open]);

  function toggleValue(val: string) {
    if (selectedSet.has(val)) {
      onChange(values.filter((v) => v !== val));
    } else {
      onChange([...values, val]);
    }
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
        className="z-[180] rounded-xl border border-[#2b548f] bg-[#081737] shadow-[0_18px_45px_rgba(0,0,0,0.65)] overflow-hidden"
      >
        <div className="p-2 border-b border-[#1c396b] space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-[#24497d] bg-[#051026] text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-400"
            />
          </div>
          {options.length > 0 && (
            <div className="flex items-center justify-between text-[11px] px-0.5">
              <button
                type="button"
                onClick={() => onChange(options.filter((o) => !o.disabled).map((o) => o.value))}
                className="text-cyan-300 hover:text-cyan-200 font-semibold"
              >
                Select All ({options.filter((o) => !o.disabled).length})
              </button>
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-slate-400 hover:text-white"
              >
                Clear All
              </button>
            </div>
          )}
        </div>
        <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-400">{emptyText}</div>
          ) : (
            filtered.map((opt) => {
              const checked = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => !opt.disabled && toggleValue(opt.value)}
                  className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center gap-2.5 transition ${
                    checked
                      ? 'bg-cyan-500/18 text-white border border-cyan-400/35'
                      : 'text-slate-200 hover:bg-[#112858]'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                      checked
                        ? 'bg-cyan-500 border-cyan-400 text-[#041024]'
                        : 'border-[#335d99] bg-[#061228]'
                    }`}
                  >
                    {checked && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{opt.label}</div>
                    {opt.subLabel && (
                      <div className="truncate text-[10px] text-slate-400">{opt.subLabel}</div>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel || placeholder}
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => {
            if (!v) setQuery('');
            return !v;
          });
        }}
        className="erp-input w-full min-h-[42px] h-auto py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer disabled:opacity-50"
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
          {selectedLabels.length === 0 ? (
            <span className="text-sm text-slate-400 truncate">{placeholder}</span>
          ) : (
            <>
              {selectedLabels.slice(0, 3).map((lbl, idx) => (
                <span
                  key={`${lbl}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/18 border border-cyan-400/35 text-xs text-cyan-100 font-medium max-w-[160px] truncate"
                >
                  {lbl}
                </span>
              ))}
              {selectedLabels.length > 3 && (
                <span className="px-2 py-0.5 rounded-md bg-indigo-500/20 border border-indigo-400/35 text-[11px] font-semibold text-indigo-200">
                  +{selectedLabels.length - 3} more
                </span>
              )}
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {values.length > 0 && (
            <span className="text-[11px] font-bold text-cyan-300 tabular-nums">{values.length}</span>
          )}
          <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${open ? 'rotate-180 text-cyan-300' : ''}`} />
        </div>
      </button>

      {typeof document !== 'undefined' && menuContent ? createPortal(menuContent, document.body) : null}
    </div>
  );
}


export function FilterSelect({
  value,
  onChange,
  options,
  label,
  className = '',
  searchable,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  label: string;
  className?: string;
  searchable?: boolean;
}) {
  const useSearchable = searchable ?? options.length > 5;
  if (useSearchable) {
    return (
      <SearchableSelect
        ariaLabel={label}
        value={value}
        onChange={onChange}
        options={options}
        placeholder={options[0]?.label || label}
        searchPlaceholder={`Search ${label.toLowerCase()}…`}
        className={`min-w-[165px] shrink-0 ${className}`}
        triggerClassName="h-9 rounded-xl border border-[#24497d] bg-[#081530] px-2.5 text-xs font-medium text-slate-200 focus:outline-none focus:border-cyan-400 transition flex items-center justify-between gap-2"
      />
    );
  }
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`h-9 rounded-xl border border-[#24497d] bg-[#081530] px-2.5 text-xs font-medium text-slate-200 focus:outline-none focus:border-cyan-400 transition shrink-0 ${className}`}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function ClearFiltersButton({
  activeCount,
  onClick,
  label = 'Clear Filters',
}: {
  activeCount?: number;
  onClick: () => void;
  label?: string;
}) {
  if (activeCount !== undefined && activeCount <= 0) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-9 inline-flex items-center gap-1.5 px-3 rounded-xl border border-cyan-500/35 bg-cyan-500/10 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 transition whitespace-nowrap shrink-0 cursor-pointer"
    >
      <RotateCcw className="w-3.5 h-3.5" />
      <span>{label}</span>
      {activeCount !== undefined && activeCount > 0 && (
        <span className="px-1.5 py-0.5 rounded-full bg-cyan-400/25 text-[10px] font-bold tabular-nums">
          {activeCount}
        </span>
      )}
    </button>
  );
}

export function FilterBar({
  children,
  resultCount,
  totalCount,
  onReset,
  activeFilterCount = 0,
  className = '',
}: {
  children: React.ReactNode;
  resultCount?: number;
  totalCount?: number;
  onReset?: () => void;
  activeFilterCount?: number;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl border border-[#1d3a6a]/80 bg-[#07132c]/60 px-3 py-2 flex flex-wrap items-center gap-2 ${className}`}
    >
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1 shrink-0">
        <Filter className="w-3.5 h-3.5 text-cyan-400" />
        Filters
      </span>
      {children}
      {onReset && activeFilterCount > 0 && (
        <ClearFiltersButton activeCount={activeFilterCount} onClick={onReset} />
      )}
      {resultCount !== undefined && totalCount !== undefined && (
        <span className="ml-auto text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
          {resultCount === totalCount
            ? `${totalCount} record${totalCount === 1 ? '' : 's'}`
            : `Showing ${resultCount} of ${totalCount}`}
        </span>
      )}
    </div>
  );
}

export function MotionSection({
  children,
  className = '',
  delay = 0,
}: {
  children: React.ReactNode;
  className?: string;
  delay?: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, delay, ease: [0.22, 1, 0.36, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function formatMoney(amount: number | string | null | undefined): string {
  if (amount == null || amount === '') return '—';
  const num = Number(amount);
  if (Number.isNaN(num)) return '—';
  return `₹${num.toLocaleString('en-IN')}`;
}

export function CampusGlowSvg({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 360 220"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="campusGlow" cx="50%" cy="62%" r="55%">
          <stop offset="0%" stopColor="#1de2ff" stopOpacity="0.45" />
          <stop offset="52%" stopColor="#3b63ff" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#050b1d" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="roofGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#20d9ff" />
          <stop offset="50%" stopColor="#5e64ff" />
          <stop offset="100%" stopColor="#a855f7" />
        </linearGradient>
        <linearGradient id="wallGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#16356b" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#081533" stopOpacity="0.98" />
        </linearGradient>
      </defs>
      <ellipse cx="180" cy="148" rx="158" ry="62" fill="url(#campusGlow)" />
      <ellipse cx="180" cy="176" rx="135" ry="18" stroke="#22c8ff" strokeOpacity="0.35" strokeWidth="1.2" />
      <ellipse cx="180" cy="176" rx="95" ry="11" stroke="#8b5cf6" strokeOpacity="0.4" strokeWidth="1" />
      {/* Left wing */}
      <rect x="44" y="106" width="76" height="62" rx="6" fill="url(#wallGrad)" stroke="#3b82f6" strokeOpacity="0.55" />
      <path d="M38 108L82 88L124 108Z" fill="#0d2350" stroke="url(#roofGrad)" strokeWidth="1.5" />
      {/* Right wing */}
      <rect x="240" y="106" width="76" height="62" rx="6" fill="url(#wallGrad)" stroke="#3b82f6" strokeOpacity="0.55" />
      <path d="M236 108L278 88L322 108Z" fill="#0d2350" stroke="url(#roofGrad)" strokeWidth="1.5" />
      {/* Main central campus hall */}
      <rect x="114" y="72" width="132" height="98" rx="8" fill="url(#wallGrad)" stroke="#38bdf8" strokeOpacity="0.7" strokeWidth="1.4" />
      <path d="M106 74L180 38L254 74Z" fill="#10295c" stroke="url(#roofGrad)" strokeWidth="2" />
      {/* Clock tower */}
      <rect x="163" y="24" width="34" height="30" rx="5" fill="#13316b" stroke="#38bdf8" strokeWidth="1.3" />
      <circle cx="180" cy="39" r="8" fill="#081533" stroke="#22d3ee" strokeWidth="1.5" />
      <path d="M180 35V39L183 41" stroke="#38bdf8" strokeWidth="1.5" strokeLinecap="round" />
      {/* Windows */}
      {[128, 152, 194, 218].map((x) => (
        <React.Fragment key={x}>
          <rect x={x} y="88" width="14" height="16" rx="3" fill="#22d3ee" fillOpacity="0.55" />
          <rect x={x} y="114" width="14" height="16" rx="3" fill="#818cf8" fillOpacity="0.45" />
        </React.Fragment>
      ))}
      {[56, 80, 254, 278].map((x) => (
        <React.Fragment key={x}>
          <rect x={x} y="118" width="14" height="14" rx="2.5" fill="#38bdf8" fillOpacity="0.48" />
          <rect x={x} y="140" width="14" height="14" rx="2.5" fill="#6366f1" fillOpacity="0.42" />
        </React.Fragment>
      ))}
      {/* Entrance arch */}
      <path d="M162 170V140C162 130.059 170.059 122 180 122C189.941 122 198 130.059 198 140V170H162Z" fill="#07122b" stroke="#22d3ee" strokeWidth="1.5" />
      <line x1="180" y1="122" x2="180" y2="170" stroke="#22d3ee" strokeOpacity="0.4" />
    </svg>
  );
}

export function TransportBusSvg({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 220 118" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="busBody" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1e56a0" />
          <stop offset="100%" stopColor="#0f2554" />
        </linearGradient>
        <linearGradient id="busStripe" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#818cf8" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="102" rx="92" ry="9" fill="#0ea5e9" fillOpacity="0.2" />
      <path d="M26 32C26 24.268 32.268 18 40 18H170C181.046 18 190.8 25.1 194 35.6L201 60C202.3 64.2 203 68.6 203 73V83C203 87.418 199.418 91 195 91H30C25.582 91 22 87.418 22 83V38C22 35 23.5 32 26 32Z" fill="url(#busBody)" stroke="#38bdf8" strokeWidth="1.6" />
      <rect x="34" y="28" width="28" height="24" rx="4" fill="#081533" stroke="#38bdf8" strokeOpacity="0.7" />
      <rect x="68" y="28" width="28" height="24" rx="4" fill="#081533" stroke="#38bdf8" strokeOpacity="0.7" />
      <rect x="102" y="28" width="28" height="24" rx="4" fill="#081533" stroke="#38bdf8" strokeOpacity="0.7" />
      <rect x="136" y="28" width="24" height="24" rx="4" fill="#081533" stroke="#38bdf8" strokeOpacity="0.7" />
      <path d="M166 28H182C186 28 189 31 190 35L195 52H166V28Z" fill="#0ea5e9" fillOpacity="0.28" stroke="#67e8f9" />
      <rect x="26" y="61" width="170" height="6" rx="3" fill="url(#busStripe)" />
      <circle cx="60" cy="91" r="14" fill="#07122b" stroke="#38bdf8" strokeWidth="2.5" />
      <circle cx="60" cy="91" r="6" fill="#22d3ee" />
      <circle cx="164" cy="91" r="14" fill="#07122b" stroke="#38bdf8" strokeWidth="2.5" />
      <circle cx="164" cy="91" r="6" fill="#818cf8" />
      <rect x="196" y="72" width="7" height="6" rx="2" fill="#fde047" />
    </svg>
  );
}

export function HostelBuildingSvg({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 220 118" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="hostelWall" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#372b7c" />
          <stop offset="100%" stopColor="#121840" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="105" rx="92" ry="9" fill="#8b5cf6" fillOpacity="0.24" />
      <rect x="44" y="34" width="132" height="68" rx="6" fill="url(#hostelWall)" stroke="#8b5cf6" strokeWidth="1.6" />
      <path d="M36 36L110 10L184 36H36Z" fill="#1b2458" stroke="#a78bfa" strokeWidth="1.6" />
      {[58, 86, 120, 148].map((x) => (
        <React.Fragment key={x}>
          <rect x={x} y="46" width="14" height="14" rx="3" fill="#22d3ee" fillOpacity="0.58" />
          <rect x={x} y="68" width="14" height="14" rx="3" fill="#c084fc" fillOpacity="0.52" />
        </React.Fragment>
      ))}
      <rect x="98" y="74" width="24" height="28" rx="4" fill="#091330" stroke="#a78bfa" strokeWidth="1.4" />
    </svg>
  );
}

export function SparklineSvg({
  values,
  color = '#22d3ee',
  kind = 'line',
}: {
  values: number[];
  color?: string;
  kind?: 'line' | 'bars';
}) {
  const safe = values.length >= 2 ? values : [12, 18, 16, 24, 22, 30];
  const min = Math.min(...safe);
  const max = Math.max(...safe, min + 1);

  if (kind === 'bars') {
    return (
      <svg viewBox="0 0 88 34" className="w-20 h-8 shrink-0" aria-hidden="true">
        {safe.slice(-7).map((v, i) => {
          const h = Math.max(5, Math.round(((v - min) / (max - min)) * 26) + 4);
          return (
            <rect
              key={i}
              x={i * 12 + 3}
              y={32 - h}
              width="7"
              height={h}
              rx="2.5"
              fill={color}
              fillOpacity={0.45 + (i / 7) * 0.55}
            />
          );
        })}
      </svg>
    );
  }

  const pts = safe
    .map((v, i) => {
      const x = (i / Math.max(1, safe.length - 1)) * 84 + 2;
      const y = 30 - ((v - min) / (max - min)) * 24;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox="0 0 88 34" className="w-20 h-8 shrink-0" aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
        style={{ filter: `drop-shadow(0 0 6px ${color}88)` }}
      />
    </svg>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const s = String(status || 'ACTIVE').toUpperCase();
  let cls = 'bg-sky-500/12 text-sky-300 border-sky-400/30';
  let dot = 'bg-sky-400';
  if (
    [
      'ACTIVE',
      'VERIFIED',
      'APPROVED',
      'PAID',
      'COMPLETED',
      'PRESENT',
      'SETTLED',
      'RESOLVED',
      'RETURNED',
      'COVERED',
      'READ',
      'CONFIRMED',
      'LOCKED',
      'FINALIZED',
      'FINAL LOCKED',
    ].includes(s)
  ) {
    cls = 'bg-emerald-500/12 text-emerald-300 border-emerald-400/35';
    dot = 'bg-emerald-400';
  } else if (
    [
      'PENDING',
      'UNDER_REVIEW',
      'SUBMITTED',
      'PENDING_APPROVAL',
      'LATE',
      'PARTIAL',
      'OPEN',
      'ISSUED',
      'IN_PROGRESS',
      'EXPIRING SOON',
      'TRIALING',
      'TRIAL',
      'DRAFT',
      'UNREAD',
      'UNLOCKED_FOR_CORRECTION',
      'REOPENED',
    ].includes(s)
  ) {
    cls = 'bg-amber-500/12 text-amber-300 border-amber-400/35';
    dot = 'bg-amber-400';
  } else if (
    [
      'REJECTED',
      'RETURNED_FOR_CORRECTION',
      'SUSPENDED',
      'ARCHIVED',
      'ABSENT',
      'EXPIRED',
      'OVERDUE',
      'CANCELLED',
      'WITHDRAWN',
      'URGENT',
      'HIGH',
    ].includes(s)
  ) {
    cls = 'bg-rose-500/12 text-rose-300 border-rose-400/35';
    dot = 'bg-rose-400';
  }
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-[11px] font-semibold border whitespace-nowrap ${cls}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} />
      <span>{status}</span>
    </span>
  );
}

export function FeedbackToast({
  message,
  type = 'success',
  onClose,
}: {
  message: string;
  type?: 'success' | 'error';
  onClose: () => void;
}) {
  const { theme } = usePlatformTheme();
  if (!message) return null;
  const isError = type === 'error';
  const toastNode = (
    <div className={theme === 'light' ? 'erp-theme-scope' : ''}>
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.96 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        role={isError ? 'alert' : 'status'}
        aria-live="polite"
        className={`fixed bottom-4 left-3 right-3 sm:left-auto sm:right-5 sm:bottom-5 z-[140] max-w-md flex items-center gap-3 px-4 py-3 rounded-xl border shadow-2xl backdrop-blur-xl text-sm font-medium ${
          isError
            ? 'bg-rose-950/95 border-rose-500/50 text-rose-100'
            : 'bg-emerald-950/95 border-emerald-500/50 text-emerald-100'
        }`}
      >
        {isError ? <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" /> : <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
        <span className="flex-1">{message}</span>
        <button type="button" onClick={onClose} aria-label="Dismiss message" className="text-white/60 hover:text-white">
          <X className="w-4 h-4" />
        </button>
      </motion.div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(toastNode, document.body) : toastNode;
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidth = 'max-w-3xl',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  const { theme } = usePlatformTheme();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const modalTree = (
    <div className={theme === 'light' ? 'erp-theme-scope' : ''}>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-[120] flex items-start sm:items-center justify-center p-2.5 sm:p-4 bg-[#020612]/80 backdrop-blur-md overflow-y-auto"
            onMouseDown={onClose}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className={`my-auto w-full ${maxWidth} max-h-[calc(100dvh-1.25rem)] sm:max-h-[90dvh] flex flex-col rounded-2xl border overflow-hidden ${
                theme === 'light'
                  ? 'border-slate-200 bg-white text-slate-900 shadow-[0_24px_64px_rgba(15,23,42,0.18)]'
                  : 'border-[#2c5a97] bg-gradient-to-br from-[#0e2249] to-[#08132d] text-white shadow-[0_24px_80px_rgba(0,0,0,0.65)]'
              }`}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div
                className={`shrink-0 flex items-start justify-between gap-4 px-4 sm:px-6 pt-4 sm:pt-5 pb-3 border-b ${
                  theme === 'light' ? 'border-slate-200 bg-slate-50/75' : 'border-[#1c396b]'
                }`}
              >
                <div className="min-w-0">
                  {subtitle && (
                    <p
                      className={`text-[11px] font-semibold uppercase tracking-wider truncate ${
                        theme === 'light' ? 'text-sky-700' : 'text-cyan-400'
                      }`}
                    >
                      {subtitle}
                    </p>
                  )}
                  <h2
                    className={`text-base sm:text-lg font-bold mt-0.5 truncate ${
                      theme === 'light' ? 'text-slate-900' : 'text-white'
                    }`}
                  >
                    {title}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close modal"
                  className={`shrink-0 p-2 rounded-lg border transition cursor-pointer ${
                    theme === 'light'
                      ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      : 'border-[#284e84] bg-[#0b1b3d] text-slate-300 hover:text-white'
                  }`}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5">
                {children}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalTree, document.body) : modalTree;
}

export const ModalDialog = Modal;

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal open={open} title={title} onClose={onCancel} maxWidth="max-w-md">
      <p className="text-sm text-slate-300 leading-relaxed mb-6">{message}</p>
      <div className="flex justify-end gap-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="px-4 py-2 rounded-xl border border-[#2a4f83] bg-[#0c1d40] text-slate-200 text-sm font-medium hover:bg-[#132a57]"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className={`px-4 py-2 rounded-xl text-sm font-semibold text-white shadow-lg ${
            danger
              ? 'bg-gradient-to-r from-rose-600 to-pink-600'
              : 'bg-gradient-to-r from-[#0ba7ff] to-[#7347f5]'
          } disabled:opacity-50`}
        >
          {busy ? 'Processing…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export interface DataColumn<T> {
  key: string;
  header: string;
  sortValue?: (row: T) => string | number;
  render: (row: T) => React.ReactNode;
  hideOnMobileCard?: boolean;
}

export function DataTable<T>({
  data,
  columns,
  rowKey,
  searchPlaceholder = 'Search records…',
  searchText,
  pageSize = 10,
  emptyTitle = 'No records found',
  emptyDescription = 'Add a new record or adjust your search filters.',
  actions,
  filters,
  loading = false,
  selectable = false,
  selectedKeys,
  onSelectionChange,
  bulkActions,
  onRowClick,
}: {
  data: T[];
  columns: Array<DataColumn<T>>;
  rowKey: (row: T) => string;
  searchPlaceholder?: string;
  searchText?: (row: T) => string;
  pageSize?: number;
  emptyTitle?: string;
  emptyDescription?: string;
  actions?: React.ReactNode;
  filters?: React.ReactNode;
  loading?: boolean;
  selectable?: boolean;
  selectedKeys?: string[];
  onSelectionChange?: (keys: string[]) => void;
  bulkActions?: React.ReactNode;
  onRowClick?: (row: T) => void;
}) {
  const [query, setQuery] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = !q
      ? data
      : data.filter((row) =>
          (searchText ? searchText(row) : JSON.stringify(row)).toLowerCase().includes(q),
        );
    if (sortCol) {
      const col = columns.find((c) => c.key === sortCol);
      if (col?.sortValue) {
        list = [...list].sort((a, b) => {
          const av = col.sortValue!(a);
          const bv = col.sortValue!(b);
          const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return list;
  }, [data, query, sortCol, sortDir, columns, searchText]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const selectedSet = useMemo(() => new Set(selectedKeys || []), [selectedKeys]);
  const allPageSelected =
    selectable && pageRows.length > 0 && pageRows.every((r) => selectedSet.has(rowKey(r)));

  const toggleSelectAllPage = () => {
    if (!onSelectionChange) return;
    const next = new Set(selectedSet);
    if (allPageSelected) {
      pageRows.forEach((r) => next.delete(rowKey(r)));
    } else {
      pageRows.forEach((r) => next.add(rowKey(r)));
    }
    onSelectionChange(Array.from(next));
  };

  const toggleSelectRow = (id: string) => {
    if (!onSelectionChange) return;
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectionChange(Array.from(next));
  };

  if (loading) {
    return <SkeletonLoader variant="table" rows={Math.min(6, pageSize)} />;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[200px] sm:max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder={searchPlaceholder}
              className="w-full h-10 pl-9 pr-3 rounded-xl border border-[#24497d] bg-[#081530] text-sm text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-400/20 transition"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions}
          </div>
        </div>
        {filters && (
          <div className="flex flex-wrap items-center gap-2">
            {filters}
          </div>
        )}
      </div>

      {selectable && selectedSet.size > 0 && (
        <div className="rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-cyan-200 tabular-nums">
            {selectedSet.size} record(s) selected
          </span>
          <div className="flex items-center gap-2">
            {bulkActions}
            {onSelectionChange && (
              <button
                type="button"
                onClick={() => onSelectionChange([])}
                className="px-2.5 py-1 rounded-lg border border-cyan-400/35 text-cyan-200 hover:bg-cyan-500/20"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      )}

      {pageRows.length === 0 ? (
        <EmptyState icon={Inbox} title={emptyTitle} description={emptyDescription} tone="cyan" />
      ) : (
        <>
          {/* Desktop / Tablet Table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-[#1f3e6e]">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-[#0c2047] border-b border-[#1f3e6e] text-slate-300">
                  {selectable && (
                    <th className="w-10 px-3.5 py-3">
                      <input
                        type="checkbox"
                        checked={allPageSelected}
                        onChange={toggleSelectAllPage}
                        aria-label="Select all visible rows"
                        className="rounded border-[#315d99] bg-[#071530] text-cyan-400"
                      />
                    </th>
                  )}
                  {columns.map((col) => {
                    const isSorted = sortCol === col.key;
                    return (
                      <th
                        key={col.key}
                        onClick={() => {
                          if (!col.sortValue) return;
                          if (sortCol === col.key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                          else {
                            setSortCol(col.key);
                            setSortDir('asc');
                          }
                        }}
                        className={`px-3.5 py-3 font-semibold text-[11px] uppercase tracking-wider whitespace-nowrap select-none ${
                          col.sortValue ? 'cursor-pointer hover:text-cyan-300 transition-colors' : ''
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <span>{col.header}</span>
                          {col.sortValue && (
                            isSorted ? (
                              sortDir === 'asc' ? (
                                <ArrowUp className="w-3 h-3 text-cyan-400" />
                              ) : (
                                <ArrowDown className="w-3 h-3 text-cyan-400" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-45" />
                            )
                          )}
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#173059] bg-[#07132b]/70">
                {pageRows.map((row) => {
                  const id = rowKey(row);
                  const isSelected = selectable && selectedSet.has(id);
                  const isClickable = Boolean(onRowClick);
                  return (
                    <tr
                      key={id}
                      onClick={(e) => {
                        if (!onRowClick) return;
                        const target = e.target as HTMLElement | null;
                        if (target?.closest('button, a, input, select, textarea, label, [data-no-row-click]')) return;
                        onRowClick(row);
                      }}
                      className={`hover:bg-[#0e2349]/75 transition-colors ${
                        isSelected ? 'bg-cyan-500/10' : ''
                      } ${isClickable ? 'cursor-pointer' : ''}`}
                    >
                      {selectable && (
                        <td className="px-3.5 py-3 align-middle">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectRow(id)}
                            aria-label="Select row"
                            className="rounded border-[#315d99] bg-[#071530] text-cyan-400"
                          />
                        </td>
                      )}
                      {columns.map((col) => (
                        <td key={col.key} className="px-3.5 py-3 text-slate-200 align-middle">
                          {col.render(row)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Responsive Card View */}
          <div className="grid grid-cols-1 gap-3 md:hidden">
            {pageRows.map((row) => {
              const id = rowKey(row);
              const isSelected = selectable && selectedSet.has(id);
              const isClickable = Boolean(onRowClick);
              return (
                <div
                  key={id}
                  onClick={(e) => {
                    if (!onRowClick) return;
                    const target = e.target as HTMLElement | null;
                    if (target?.closest('button, a, input, select, textarea, label, [data-no-row-click]')) return;
                    onRowClick(row);
                  }}
                  className={`rounded-xl border p-3.5 space-y-2 transition-colors ${
                    isSelected
                      ? 'border-cyan-400/60 bg-cyan-500/10'
                      : 'border-[#22477c] bg-[#091838]/90'
                  } ${isClickable ? 'cursor-pointer hover:border-cyan-400/50' : ''}`}
                >
                  {selectable && (
                    <div className="flex items-center justify-between pb-1.5 border-b border-[#1b3665] text-xs">
                      <span className="text-slate-400">Select</span>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectRow(id)}
                        aria-label="Select row"
                        className="rounded border-[#315d99] bg-[#071530] text-cyan-400"
                      />
                    </div>
                  )}
                  {columns
                    .filter((c) => !c.hideOnMobileCard)
                    .map((col) => (
                      <div key={col.key} className="flex items-start justify-between gap-3 text-xs">
                        <span className="text-slate-400 font-medium shrink-0">{col.header}</span>
                        <div className="text-right text-slate-100">{col.render(row)}</div>
                      </div>
                    ))}
                </div>
              );
            })}
          </div>

          {/* Pagination & Count */}
          {(totalPages > 1 || query.trim() !== '') && (
            <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
              <span className="tabular-nums">
                Showing {(safePage - 1) * pageSize + 1}–{Math.min(filtered.length, safePage * pageSize)} of{' '}
                {filtered.length}
                {query.trim() && filtered.length !== data.length ? ` (filtered from ${data.length})` : ''}
              </span>
              {totalPages > 1 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 rounded-lg border border-[#23487d] bg-[#091734] hover:border-cyan-400/50 disabled:opacity-40 transition"
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="px-2 tabular-nums">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="p-1.5 rounded-lg border border-[#23487d] bg-[#091734] hover:border-cyan-400/50 disabled:opacity-40 transition"
                    aria-label="Next page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const PremiumTable = DataTable;

export function IndianDateInput({
  value,
  onChange,
  required = false,
  disabled = false,
  min,
  max,
  placeholder = 'DD/MM/YYYY',
  className = '',
  ariaLabel,
  id,
  title,
}: {
  value: string;
  onChange: (isoDate: string) => void;
  required?: boolean;
  disabled?: boolean;
  min?: string;
  max?: string;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  id?: string;
  title?: string;
}) {
  const [text, setText] = useState(() => isoToIndianDisplay(value));

  useEffect(() => {
    setText(isoToIndianDisplay(value));
  }, [value]);

  function handleTextChange(raw: string) {
    // Strip non-digit/slash chars and auto-format DD/MM/YYYY as user types
    const cleaned = raw.replace(/[^\d/]/g, '');
    const digits = cleaned.replace(/\//g, '').slice(0, 8);
    let formatted = cleaned;
    if (!cleaned.includes('/') || digits.length >= 3) {
      if (digits.length <= 2) formatted = digits;
      else if (digits.length <= 4) formatted = `${digits.slice(0, 2)}/${digits.slice(2)}`;
      else formatted = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
    }
    setText(formatted);
    if (!formatted.trim()) {
      if (!required) onChange('');
      return;
    }
    const iso = parseIndianDateToIso(formatted);
    if (iso) {
      if (min && iso < min) return;
      if (max && iso > max) return;
      onChange(iso);
    }
  }

  return (
    <div
      className={`erp-input flex items-center gap-1.5 !pr-1.5 ${disabled ? 'opacity-60 cursor-not-allowed' : ''} ${className}`}
      title={title}
    >
      <input
        id={id}
        type="text"
        inputMode="numeric"
        maxLength={10}
        required={required}
        disabled={disabled}
        aria-label={ariaLabel || placeholder}
        placeholder={placeholder}
        value={text}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={() => {
          if (!text.trim()) {
            if (required) setText(isoToIndianDisplay(value));
            return;
          }
          const iso = parseIndianDateToIso(text);
          if (!iso) {
            setText(isoToIndianDisplay(value));
          } else {
            setText(isoToIndianDisplay(iso));
          }
        }}
        className="w-full min-w-0 bg-transparent text-inherit placeholder:text-slate-400 focus:outline-none tabular-nums"
      />
      <span
        className="relative inline-flex items-center justify-center w-7 h-7 rounded-lg hover:bg-cyan-500/15 text-cyan-400 shrink-0"
        title="Choose date from calendar"
      >
        <Calendar className="w-3.5 h-3.5 pointer-events-none" />
        <input
          type="date"
          tabIndex={-1}
          disabled={disabled}
          min={min}
          max={max}
          value={/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : ''}
          aria-label={`${ariaLabel || 'Date'} picker`}
          onChange={(e) => {
            const nextIso = e.target.value;
            if (nextIso) {
              onChange(nextIso);
              setText(isoToIndianDisplay(nextIso));
            }
          }}
          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full disabled:cursor-not-allowed"
        />
      </span>
    </div>
  );
}

export interface KebabMenuItem {
  key?: string;
  label: string;
  onClick: () => void;
  variant?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
  danger?: boolean;
  disabled?: boolean;
  hidden?: boolean;
}

export function KebabActionMenu({
  items,
  actions,
  ariaLabel,
  label,
  align = 'right',
}: {
  items?: KebabMenuItem[];
  actions?: KebabMenuItem[];
  ariaLabel?: string;
  label?: string;
  align?: 'left' | 'right';
}) {
  const effectiveAriaLabel = ariaLabel ?? label ?? 'More actions';
  const { theme } = usePlatformTheme();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const visibleItems = useMemo(
    () => (items ?? actions ?? []).filter((i) => !i.hidden),
    [items, actions],
  );

  function updatePosition() {
    if (!btnRef.current || typeof window === 'undefined') return;
    const rect = btnRef.current.getBoundingClientRect();
    const menuWidth = 210;
    const estimatedHeight = Math.min(340, visibleItems.length * 38 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    const rawLeft = align === 'right' ? rect.right - menuWidth : rect.left;
    const left = Math.min(Math.max(8, rawLeft), Math.max(8, window.innerWidth - menuWidth - 8));
    setCoords({
      top: openUp ? rect.top - 6 : rect.bottom + 6,
      left,
      openUp,
    });
  }

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onResizeOrScroll = () => updatePosition();
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, visibleItems.length]);

  if (visibleItems.length === 0) return null;

  const menuNode = open ? (
    <div className={theme === 'light' ? 'erp-theme-scope' : ''} data-no-row-click="true">
      <div
        ref={menuRef}
        role="menu"
        data-no-row-click="true"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left: coords.left,
          width: 210,
          top: coords.openUp ? undefined : coords.top,
          bottom: coords.openUp && typeof window !== 'undefined' ? window.innerHeight - coords.top : undefined,
        }}
        className="z-[195] rounded-xl border border-[#2b548f] bg-[#081737] shadow-[0_18px_45px_rgba(2,6,23,0.45)] p-1.5 space-y-0.5"
      >
        {visibleItems.map((item, idx) => {
          const effectiveVariant = item.variant ?? item.tone ?? (item.danger ? 'danger' : 'default');
          const variantCls =
            effectiveVariant === 'danger'
              ? 'text-rose-300 hover:bg-rose-500/15'
              : effectiveVariant === 'success'
                ? 'text-emerald-300 hover:bg-emerald-500/15'
                : effectiveVariant === 'warning'
                  ? 'text-amber-300 hover:bg-amber-500/15'
                  : effectiveVariant === 'accent'
                    ? 'text-cyan-300 hover:bg-cyan-500/15'
                    : 'text-slate-200 hover:bg-[#112858]';
          return (
            <button
              key={item.key || `${idx}-${item.label}`}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                setOpen(false);
                item.onClick();
              }}
              className={`w-full px-3 py-2 rounded-lg text-left text-xs font-semibold transition flex items-center justify-between gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${variantCls}`}
            >
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div className="inline-flex justify-end" data-no-row-click="true">
      <button
        ref={btnRef}
        type="button"
        aria-label={effectiveAriaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        data-no-row-click="true"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition cursor-pointer ${
          theme === 'light'
            ? 'border-slate-300 bg-white text-slate-700 hover:border-sky-500 hover:bg-sky-50 hover:text-sky-700'
            : 'border-[#284f86] bg-[#091838] text-slate-300 hover:border-cyan-400 hover:text-cyan-300'
        }`}
        title={effectiveAriaLabel}
      >
        <MoreVertical className="w-4 h-4" />
      </button>
      {typeof document !== 'undefined' && menuNode ? createPortal(menuNode, document.body) : null}
    </div>
  );
}

export function CustomFieldInputs({
  fields,
  entityType,
  values,
  onChange,
  excludeFieldKeys = [],
}: {
  fields: Array<SchoolEntityDoc<any>>;
  entityType: string;
  values: Record<string, any>;
  onChange: (next: Record<string, any>) => void;
  excludeFieldKeys?: string[];
}) {
  const excluded = new Set(excludeFieldKeys.map((k) => k.toLowerCase()));
  const activeFields = fields.filter((f) => {
    if (f.status !== 'ACTIVE') return false;
    if (String(f.payload?.entityType || '').toLowerCase() !== entityType.toLowerCase()) return false;
    const key = String(f.payload?.fieldKey || f.id).toLowerCase();
    return !excluded.has(key);
  });
  if (!activeFields.length) return null;

  return (
    <div className="col-span-full pt-3 mt-2 border-t border-[#1e3d72]">
      <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400 mb-3">Custom Fields</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {activeFields.map((field) => {
          const f = field.payload || {};
          const key = f.fieldKey || field.id;
          const val = values[key] ?? '';
          const rawLabel = String(f.label || '').trim();
          const displayLabel =
            key === 'apaar_pen_id' || rawLabel.toUpperCase() === 'APAAR / PEN ID'
              ? 'Aadhaar Number (Optional)'
              : rawLabel;
          return (
            <label key={field.id} className="block text-xs text-slate-300 space-y-1">
              <span>
                {displayLabel} {f.required ? '*' : ''}
              </span>
              {f.fieldType === 'select' ? (
                <select
                  required={Boolean(f.required)}
                  value={val}
                  onChange={(e) => onChange({ ...values, [key]: e.target.value })}
                  className="erp-input"
                >
                  <option value="">Select {displayLabel}</option>
                  {String(f.options || '')
                    .split(',')
                    .map((o) => o.trim())
                    .filter(Boolean)
                    .map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                </select>
              ) : f.fieldType === 'date' ? (
                <IndianDateInput
                  required={Boolean(f.required)}
                  value={String(val || '')}
                  onChange={(iso) => onChange({ ...values, [key]: iso })}
                  ariaLabel={displayLabel}
                />
              ) : (
                <input
                  type={f.fieldType === 'number' ? 'number' : 'text'}
                  required={Boolean(f.required)}
                  value={val}
                  onChange={(e) => onChange({ ...values, [key]: e.target.value })}
                  placeholder={f.placeholder || `Enter ${displayLabel}`}
                  className="erp-input"
                />
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}

export async function compressAttachmentFile(file: File): Promise<{
  mimeType: string;
  dataUrl: string;
}> {
  if (file.type.startsWith('image/')) {
    const rawUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unsupported image format.'));
      el.src = rawUrl;
    });
    const maxDim = 720;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return {
        mimeType: 'image/jpeg',
        dataUrl: canvas.toDataURL('image/jpeg', 0.72),
      };
    }
    return { mimeType: file.type, dataUrl: rawUrl };
  }

  if (file.size > 200 * 1024) {
    throw new Error(`"${file.name}" exceeds 200 KB for non-image files. Upload an image or smaller PDF.`);
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
  return { mimeType: file.type || 'application/octet-stream', dataUrl };
}

function AttachmentCategoryDropdown({
  value,
  categories,
  presetSet,
  onSelect,
  onCreateCustom,
  onRemoveCustom,
}: {
  value: string;
  categories: string[];
  presetSet: Set<string>;
  onSelect: (cat: string) => void;
  onCreateCustom: (label: string) => void;
  onRemoveCustom: (label: string) => void;
}) {
  const { theme } = usePlatformTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 0,
    width: 270,
    openUp: false,
  });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function updatePosition() {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 280 && rect.top > spaceBelow;
    const width = Math.max(rect.width, 270);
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
    return categories.filter((c) => c.toLowerCase().includes(q));
  }, [categories, search]);

  const customCats = filtered.filter((c) => !presetSet.has(c.toLowerCase()));
  const defaultCats = filtered.filter((c) => presetSet.has(c.toLowerCase()));
  const exactExists = categories.some((c) => c.trim().toLowerCase() === search.trim().toLowerCase());

  function commitCustom() {
    const clean = search.trim();
    if (!clean) {
      inputRef.current?.focus();
      return;
    }
    onCreateCustom(clean);
    setSearch('');
    setOpen(false);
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
        className={`z-[220] rounded-xl border shadow-2xl overflow-hidden ${
          theme === 'light'
            ? 'border-slate-200 bg-white text-slate-900'
            : 'border-[#2a5492] bg-[#081530] text-slate-100'
        }`}
      >
        <div
          className={`p-2 border-b space-y-1.5 ${
            theme === 'light' ? 'border-slate-200 bg-slate-50' : 'border-[#1c396b] bg-[#0b1c40]'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitCustom();
                }
              }}
              placeholder="Search or add custom type…"
              className="erp-input !h-8 !text-xs flex-1"
            />
            <button
              type="button"
              onClick={commitCustom}
              className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1 shrink-0 transition cursor-pointer ${
                theme === 'light'
                  ? 'border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100'
                  : 'border-cyan-400/45 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
          {search.trim() && !exactExists && (
            <p className={`text-[10px] px-0.5 ${theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}`}>
              Click <b>+ Add</b> to create &ldquo;{search.trim()}&rdquo; as a document type.
            </p>
          )}
        </div>

        <div className={`max-h-56 overflow-y-auto divide-y ${theme === 'light' ? 'divide-slate-100' : 'divide-[#132952]'}`}>
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-400">
              No matching document type. Click <b>+ Add</b> above to create &ldquo;{search.trim()}&rdquo;.
            </div>
          ) : (
            <>
              {customCats.length > 0 && (
                <div>
                  <div
                    className={`px-3 py-1 text-[10px] font-semibold uppercase tracking-wider ${
                      theme === 'light' ? 'bg-indigo-50 text-indigo-700' : 'bg-[#0c1d42]/80 text-indigo-300'
                    }`}
                  >
                    Custom Document Types
                  </div>
                  {customCats.map((cat) => {
                    const selected = cat === value;
                    return (
                      <div
                        key={cat}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 text-xs transition ${
                          selected
                            ? theme === 'light'
                              ? 'bg-sky-50 text-sky-900 font-semibold'
                              : 'bg-cyan-500/15 text-white'
                            : theme === 'light'
                              ? 'text-slate-700 hover:bg-slate-50'
                              : 'text-slate-200 hover:bg-[#102652]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelect(cat);
                            setOpen(false);
                          }}
                          className="flex-1 text-left flex items-center gap-2 min-w-0 cursor-pointer"
                        >
                          <Check
                            className={`w-3.5 h-3.5 shrink-0 ${
                              selected ? (theme === 'light' ? 'text-sky-600' : 'text-cyan-400') : 'opacity-0'
                            }`}
                          />
                          <span className="truncate">{cat}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveCustom(cat);
                          }}
                          title={`Remove custom type ${cat}`}
                          className="p-1 rounded hover:bg-rose-500/15 text-rose-500 shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {defaultCats.length > 0 && (
                <div>
                  {customCats.length > 0 && (
                    <div
                      className={`px-3 py-1 text-[10px] font-semibold uppercase tracking-wider ${
                        theme === 'light' ? 'bg-slate-50 text-slate-500' : 'bg-[#0c1d42]/80 text-slate-400'
                      }`}
                    >
                      Standard Document Types
                    </div>
                  )}
                  {defaultCats.map((cat) => {
                    const selected = cat === value;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          onSelect(cat);
                          setOpen(false);
                        }}
                        className={`w-full flex items-center gap-2 px-2.5 py-2 text-xs text-left transition cursor-pointer ${
                          selected
                            ? theme === 'light'
                              ? 'bg-sky-50 text-sky-900 font-semibold'
                              : 'bg-cyan-500/15 text-white'
                            : theme === 'light'
                              ? 'text-slate-700 hover:bg-slate-50'
                              : 'text-slate-200 hover:bg-[#102652]'
                        }`}
                      >
                        <Check
                          className={`w-3.5 h-3.5 shrink-0 ${
                            selected ? (theme === 'light' ? 'text-sky-600' : 'text-cyan-400') : 'opacity-0'
                          }`}
                        />
                        <span className="truncate">{cat}</span>
                      </button>
                    );
                  })}
                </div>
              )}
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
        onClick={() => setOpen((o) => !o)}
        aria-label="Select document type"
        aria-expanded={open}
        className={`w-full h-9 rounded-lg border px-2.5 text-xs flex items-center justify-between gap-2 text-left transition cursor-pointer ${
          theme === 'light'
            ? 'border-slate-300 bg-white text-slate-900 hover:border-sky-400'
            : 'border-[#284f84] bg-[#0a1a3a] text-white hover:border-cyan-400'
        }`}
      >
        <span className="truncate font-medium">{value || 'Select Document Type'}</span>
        <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {typeof document !== 'undefined' && menuContent ? createPortal(menuContent, document.body) : menuContent}
    </>
  );
}

export function MultiAttachmentInput({
  attachments,
  onChange,
  presetCategories = ['Passport Photo', 'Aadhaar Card', 'ID Proof', 'Certificate', 'Bill / Receipt', 'Other'],
  title = 'Photos, Certificates & Bills',
  maxTotalBytes = 440000,
  storageKey = 'default',
}: {
  attachments: AttachmentItem[];
  onChange: (next: AttachmentItem[]) => void;
  presetCategories?: string[];
  title?: string;
  maxTotalBytes?: number;
  storageKey?: string;
}) {
  const { theme } = usePlatformTheme();
  const lsKey = `educore_custom_multi_doc_${storageKey}`;
  const [customCategories, setCustomCategories] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem(lsKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [uploadSlots, setUploadSlots] = useState<Array<{ rowId: string; category: string; label: string }>>(() => [
    { rowId: 'slot_1', category: presetCategories[0] || 'Other', label: '' },
  ]);
  const [err, setErr] = useState('');
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<AttachmentItem | null>(null);

  const presetSet = useMemo(() => new Set(presetCategories.map((c) => c.toLowerCase())), [presetCategories]);

  const allCategories = useMemo(() => {
    const existing = attachments.map((a) => a.category).filter(Boolean);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of [...presetCategories, ...customCategories, ...existing]) {
      const k = item.trim();
      if (!k || seen.has(k.toLowerCase())) continue;
      seen.add(k.toLowerCase());
      out.push(k);
    }
    return out;
  }, [presetCategories, customCategories, attachments]);

  function persistCustom(next: string[]) {
    setCustomCategories(next);
    try {
      window.localStorage.setItem(lsKey, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }

  function handleCreateCustomForSlot(slotId: string, label: string) {
    const clean = label.trim();
    if (!clean) return;
    if (!allCategories.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      persistCustom([...customCategories, clean]);
    }
    setUploadSlots((prev) => prev.map((s) => (s.rowId === slotId ? { ...s, category: clean } : s)));
  }

  function handleRemoveCustomType(label: string) {
    persistCustom(customCategories.filter((c) => c.toLowerCase() !== label.toLowerCase()));
  }

  function addUploadSlot() {
    const used = new Set([...attachments.map((a) => a.category), ...uploadSlots.map((s) => s.category)]);
    const nextSuggested = allCategories.find((c) => !used.has(c)) || allCategories[0] || 'Other';
    setUploadSlots((prev) => [
      ...prev,
      {
        rowId: `slot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        category: nextSuggested,
        label: '',
      },
    ]);
  }

  async function handleFilesForSlot(slotId: string, files: FileList | null) {
    if (!files?.length) return;
    const slot = uploadSlots.find((s) => s.rowId === slotId);
    if (!slot) return;
    setErr('');
    setBusySlotId(slotId);
    try {
      const next = [...attachments];
      let runningBytes = next.reduce((sum, a) => sum + (a.dataUrl?.length || 0), 0);
      for (const file of Array.from(files)) {
        const compressed = await compressAttachmentFile(file);
        if (runningBytes + compressed.dataUrl.length > maxTotalBytes) {
          throw new Error('Total attachment size limit reached for this record (max ~450 KB). Remove an older file or upload fewer images.');
        }
        runningBytes += compressed.dataUrl.length;
        next.push({
          id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          category: slot.category,
          label: slot.label.trim() || slot.category,
          fileName: file.name,
          mimeType: compressed.mimeType,
          dataUrl: compressed.dataUrl,
          uploadedAt: new Date().toISOString(),
        });
      }
      onChange(next);
      // Advance this slot smoothly to the next unused category so user can keep uploading one after another
      const nextUsed = new Set(next.map((a) => a.category));
      const suggestedNext = allCategories.find((c) => !nextUsed.has(c)) || slot.category;
      setUploadSlots((prev) =>
        prev.map((s) => (s.rowId === slotId ? { ...s, category: suggestedNext, label: '' } : s)),
      );
    } catch (e: any) {
      setErr(e?.message || 'Could not attach file.');
    } finally {
      setBusySlotId(null);
    }
  }

  return (
    <div
      className={`col-span-full pt-3 mt-1 border-t space-y-3 ${
        theme === 'light' ? 'border-slate-200' : 'border-[#1e3d72]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p
            className={`text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 ${
              theme === 'light' ? 'text-sky-700' : 'text-cyan-300'
            }`}
          >
            <ImagePlus className="w-3.5 h-3.5" /> {title}
          </p>
          <p className={`text-[11px] ${theme === 'light' ? 'text-slate-600' : 'text-slate-400'}`}>
            Pick a document type or add your own custom type inside the dropdown, upload sequentially, or delete anytime.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={addUploadSlot}
            className="erp-btn-secondary !py-1 !px-2.5 text-[11px]"
          >
            <Plus className="w-3.5 h-3.5" /> Add Document Row
          </button>
          <span className={`text-[11px] font-semibold tabular-nums ${theme === 'light' ? 'text-slate-600' : 'text-slate-400'}`}>
            {attachments.length} attached
          </span>
        </div>
      </div>

      <div className="space-y-2">
        {uploadSlots.map((slot, idx) => (
          <div
            key={slot.rowId}
            className={`grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-xl border p-2.5 ${
              theme === 'light' ? 'border-slate-200 bg-slate-50/90' : 'border-[#24497d] bg-[#07132c]'
            }`}
          >
            <div className="sm:col-span-4">
              <AttachmentCategoryDropdown
                value={slot.category}
                categories={allCategories}
                presetSet={presetSet}
                onSelect={(cat) =>
                  setUploadSlots((prev) => prev.map((s) => (s.rowId === slot.rowId ? { ...s, category: cat } : s)))
                }
                onCreateCustom={(lbl) => handleCreateCustomForSlot(slot.rowId, lbl)}
                onRemoveCustom={handleRemoveCustomType}
              />
            </div>
            <input
              value={slot.label}
              onChange={(e) =>
                setUploadSlots((prev) => prev.map((s) => (s.rowId === slot.rowId ? { ...s, label: e.target.value } : s)))
              }
              placeholder="Optional title (e.g. Front & Back)"
              className="erp-input !h-9 sm:col-span-5 text-xs"
            />
            <div className="sm:col-span-3 flex items-center gap-1.5">
              <label className="flex-1 h-9 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-gradient-to-r from-[#0ba7ff] to-[#6366f1] text-white text-xs font-semibold cursor-pointer hover:brightness-110 transition whitespace-nowrap">
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>{busySlotId === slot.rowId ? 'Adding…' : 'Upload Photo / Doc'}</span>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  multiple
                  disabled={busySlotId === slot.rowId}
                  onChange={(e) => {
                    handleFilesForSlot(slot.rowId, e.target.files);
                    e.currentTarget.value = '';
                  }}
                  className="hidden"
                />
              </label>
              {uploadSlots.length > 1 && idx > 0 && (
                <button
                  type="button"
                  onClick={() => setUploadSlots((prev) => prev.filter((s) => s.rowId !== slot.rowId))}
                  title="Remove empty row"
                  aria-label="Remove empty upload row"
                  className="h-9 px-2 rounded-lg border border-rose-400/40 text-rose-500 hover:bg-rose-500/10 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {err && <p className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-1.5">{err}</p>}

      {attachments.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
          {attachments.map((att) => {
            const isImg = att.mimeType.startsWith('image/') || att.dataUrl.startsWith('data:image/');
            return (
              <div
                key={att.id}
                onClick={() => setPreviewItem(att)}
                className={`flex items-center gap-2.5 rounded-xl border p-2.5 cursor-pointer transition ${
                  theme === 'light'
                    ? 'border-slate-200 bg-white hover:border-sky-400 shadow-xs'
                    : 'border-[#23487d] bg-[#091736] hover:border-cyan-400/60'
                }`}
              >
                {isImg ? (
                  <img
                    src={att.dataUrl}
                    alt={att.label}
                    className={`w-11 h-11 rounded-lg object-cover border shrink-0 ${
                      theme === 'light' ? 'border-slate-200' : 'border-[#315f9e]'
                    }`}
                  />
                ) : (
                  <div
                    className={`w-11 h-11 rounded-lg border flex items-center justify-center shrink-0 ${
                      theme === 'light'
                        ? 'bg-indigo-50 border-indigo-200 text-indigo-600'
                        : 'bg-indigo-500/15 border-indigo-400/30 text-indigo-300'
                    }`}
                  >
                    <FileText className="w-5 h-5" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className={`text-xs font-semibold truncate ${theme === 'light' ? 'text-slate-900' : 'text-white'}`}>
                    {att.label || att.category}
                  </p>
                  <p className={`text-[10px] font-medium truncate ${theme === 'light' ? 'text-sky-700' : 'text-cyan-300'}`}>
                    {att.category}
                  </p>
                  <p className={`text-[10px] truncate ${theme === 'light' ? 'text-slate-500' : 'text-slate-400'}`}>
                    {att.fileName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(attachments.filter((a) => a.id !== att.id));
                  }}
                  title="Delete document"
                  aria-label={`Delete ${att.label || att.category}`}
                  className="p-1.5 rounded-lg bg-rose-500/15 text-rose-500 hover:bg-rose-500/25 shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <Modal open={Boolean(previewItem)} title={previewItem?.label || 'Attachment Preview'} subtitle={previewItem?.category} onClose={() => setPreviewItem(null)} maxWidth="max-w-2xl">
        {previewItem && (
          <div className="space-y-3">
            {previewItem.mimeType.startsWith('image/') || previewItem.dataUrl.startsWith('data:image/') ? (
              <img src={previewItem.dataUrl} alt={previewItem.label} className="w-full max-h-[65vh] object-contain rounded-xl border border-slate-200 bg-slate-50" />
            ) : (
              <iframe src={previewItem.dataUrl} title={previewItem.label} className="w-full h-[60vh] rounded-xl border border-slate-200 bg-white" />
            )}
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>{previewItem.fileName}</span>
              <a href={previewItem.dataUrl} download={previewItem.fileName} className="erp-btn-secondary !py-1.5 !px-3 text-xs">
                Download File
              </a>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function AttachmentGalleryModal({
  open,
  title,
  attachments,
  onClose,
}: {
  open: boolean;
  title: string;
  attachments: AttachmentItem[];
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<AttachmentItem | null>(null);
  return (
    <Modal open={open} title={title} subtitle={`${attachments.length} uploaded file(s)`} onClose={onClose} maxWidth="max-w-3xl">
      {attachments.length === 0 ? (
        <p className="text-sm text-slate-400 py-6 text-center">No photos or documents attached yet.</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {attachments.map((att) => {
              const isImg = att.mimeType.startsWith('image/') || att.dataUrl.startsWith('data:image/');
              return (
                <div key={att.id} className="rounded-xl border border-[#23487d] bg-[#081634] p-2.5 space-y-2">
                  {isImg ? (
                    <img
                      src={att.dataUrl}
                      alt={att.label}
                      onClick={() => setSelected(att)}
                      className="w-full h-36 object-cover rounded-lg border border-[#2b548f] cursor-pointer"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSelected(att)}
                      className="w-full h-36 rounded-lg bg-indigo-500/10 border border-indigo-400/30 flex flex-col items-center justify-center text-indigo-300 gap-2"
                    >
                      <FileText className="w-8 h-8" />
                      <span className="text-xs">Preview Document</span>
                    </button>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{att.label || att.category}</p>
                      <p className="text-[10px] text-cyan-300 truncate">{att.category}</p>
                    </div>
                    <a href={att.dataUrl} download={att.fileName} className="px-2 py-1 rounded bg-[#0e2249] text-[11px] text-cyan-200 border border-[#2a4f83]">
                      Save
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
          {selected && (
            <div className="pt-3 border-t border-[#1e3d72] space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-cyan-300">{selected.label} · {selected.fileName}</p>
                <button type="button" onClick={() => setSelected(null)} className="text-xs text-slate-400 hover:text-white">Close Preview</button>
              </div>
              {selected.mimeType.startsWith('image/') || selected.dataUrl.startsWith('data:image/') ? (
                <img src={selected.dataUrl} alt={selected.label} className="w-full max-h-[55vh] object-contain rounded-xl bg-[#050d20]" />
              ) : (
                <iframe src={selected.dataUrl} title={selected.label} className="w-full h-[50vh] rounded-xl bg-white" />
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
