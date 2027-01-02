'use client';

import React, { useEffect, useState } from 'react';
import {
  Bell,
  CalendarClock,
  HelpCircle,
  Home,
  IndianRupee,
  LogOut,
  Menu,
  MessageSquare,
  Search,
  Settings,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { DrawerModal } from '../ui/Primitives';
import { useLiveSync } from '../ui/LiveSyncProvider';
import { useUiMode } from '../ui/UiModeProvider';

export type RailSection =
  | 'today'
  | 'chats'
  | 'patients'
  | 'schedule'
  | 'billing'
  | 'assistant'
  | 'settings';

export interface NotificationAlert {
  id: string;
  tone: 'amber' | 'rose' | 'emerald';
  title: string;
  detail: string;
  onClick: () => void;
}

interface AppShellProps {
  activeSection: RailSection;
  onSelectSection: (section: RailSection) => void;
  onOpenConnections?: () => void;
  orgName: string;
  todayLabel: string;
  connectionStatus: 'connected' | 'setup_needed';
  connectionLabel?: string;
  badges: Partial<Record<RailSection, number>>;
  notifications: NotificationAlert[];
  onOpenSearch: () => void;
  children: React.ReactNode;
}

const RAIL_PRIMARY: Array<{
  id: RailSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'today', label: 'Today', icon: Home },
  { id: 'chats', label: 'Messages', icon: MessageSquare },
  { id: 'patients', label: 'Patients', icon: Users },
  { id: 'schedule', label: 'Schedule', icon: CalendarClock },
  { id: 'billing', label: 'Money', icon: IndianRupee },
  { id: 'assistant', label: 'Clinic Tools', icon: Sparkles },
];

const SHORTCUT_CHEATSHEET = [
  { keys: '⌘K / Ctrl+K', desc: 'Open Global Command Palette' },
  { keys: '/', desc: 'Insert Quick Template inside Chat Composer' },
  { keys: 'Esc', desc: 'Close modal or command palette' },
];

const SLASH_CHEATSHEET = [
  { cmd: '/paid 2500 ramesh upi', desc: 'Log confirmed payment' },
  { cmd: '/due 1800 suresh kal', desc: 'Log pending payment due' },
  { cmd: '/today', desc: 'Today IST collections & pending count' },
  { cmd: '/undo RD-0104', desc: 'Void a ledger record' },
  { cmd: '/remind kal 10am call Ramesh', desc: 'Schedule IST reminder' },
  { cmd: '/assign Kavya follow up LD-1002', desc: 'Create TK-xxxx task' },
  { cmd: '/expense 450 supplies oil', desc: 'Log categorized expense' },
  { cmd: '/pnl month', desc: 'Live IST P&L cashflow' },
  { cmd: '/checkin · /checkout', desc: 'Staff shift attendance' },
  { cmd: '/help', desc: 'List all 25 Super-Assistant tasks' },
];

export default function AppShell({
  activeSection,
  onSelectSection,
  onOpenConnections,
  orgName,
  todayLabel,
  connectionStatus,
  connectionLabel,
  badges,
  notifications,
  onOpenSearch,
  children,
}: AppShellProps) {
  const { isAdmin, toggleMode } = useUiMode();
  const { status: liveStatus } = useLiveSync();
  const [notifOpen, setNotifOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onOpenSearch]);

  const handleNav = (section: RailSection) => {
    onSelectSection(section);
    setMobileRailOpen(false);
  };

  const totalNotifs = notifications.length;

  const renderRailContent = () => (
    <div className="flex h-full flex-col items-center justify-between py-3">
      <div className="flex w-full flex-col items-center gap-1.5">
        {/* Brand Logo Mark */}
        <button
          type="button"
          onClick={() => handleNav('today')}
          title="Rasayani Ayurveda — Today"
          className="mb-3 flex h-11 w-11 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-sm ring-1 ring-[#D4A74A]/50 transition hover:scale-105"
        >
          <img
            src="/rasayani-logo.png"
            alt="Rasayani Ayurveda"
            className="h-full w-full object-contain"
          />
        </button>

        {RAIL_PRIMARY.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          const badgeCount = badges[item.id] ?? 0;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              title={item.label}
              className={`group relative flex w-[58px] flex-col items-center justify-center gap-1 rounded-xl py-2 transition ${
                active
                  ? 'bg-[#1C574A] text-white shadow-sm'
                  : 'text-[#C7DFD7] hover:bg-[#164C40] hover:text-white'
              }`}
            >
              {active && (
                <span className="absolute -left-[7px] top-2.5 h-5 w-[3px] rounded-r-full bg-[#D4A74A]" />
              )}
              <div className="relative">
                <Icon className="h-[19px] w-[19px]" />
                {badgeCount > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full bg-[#0D8A5B] px-1 text-[9px] font-bold leading-4 text-white ring-2 ring-[#0F3D33] tabular-nums">
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                )}
              </div>
              <span className="text-[10px] font-medium leading-none">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Bottom Mode Toggle + Setup */}
      <div className="flex w-full flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={toggleMode}
          title={
            isAdmin
              ? 'Switch back to Clinic Simple Mode'
              : 'Switch to Admin / Developer Mode'
          }
          className={`flex w-[58px] flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[9px] font-semibold transition ${
            isAdmin
              ? 'bg-[#D4A74A]/25 text-[#FDE68A] ring-1 ring-[#D4A74A]/50'
              : 'text-[#C7DFD7]/80 hover:bg-[#164C40] hover:text-white'
          }`}
        >
          <Shield className="h-3.5 w-3.5" />
          <span>{isAdmin ? 'Admin' : 'Simple'}</span>
        </button>

        <button
          type="button"
          onClick={() => handleNav('settings')}
          title="Setup"
          className={`relative flex w-[58px] flex-col items-center justify-center gap-1 rounded-xl py-2 transition ${
            activeSection === 'settings'
              ? 'bg-[#1C574A] text-white shadow-sm'
              : 'text-[#C7DFD7] hover:bg-[#164C40] hover:text-white'
          }`}
        >
          {activeSection === 'settings' && (
            <span className="absolute -left-[7px] top-2.5 h-5 w-[3px] rounded-r-full bg-[#D4A74A]" />
          )}
          <Settings className="h-[19px] w-[19px]" />
          <span className="text-[10px] font-medium leading-none">Setup</span>
        </button>

        <button
          type="button"
          onClick={async () => {
            try {
              await fetch('/api/auth/logout', { method: 'POST' });
            } finally {
              window.location.href = '/login';
            }
          }}
          title="Sign Out"
          className="mt-1 flex w-[58px] flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[9px] font-medium text-[#C7DFD7]/70 transition hover:bg-[#164C40] hover:text-white"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F6F8F7]">
      {/* Top Global Header (h-14) */}
      <header className="z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#E6ECE9] bg-white px-3 sm:px-4">
        {/* Left: Mobile Menu + Brand + Status Pill */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileRailOpen(true)}
            className="rounded-lg p-1.5 text-[#5B6E68] hover:bg-[#F2F6F4] lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>

          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E6ECE9] bg-white p-0.5 shadow-sm">
              <img
                src="/rasayani-logo.png"
                alt="Rasayani Ayurveda"
                className="h-full w-full object-contain"
              />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-sm font-bold tracking-tight text-[#0F3D33]">
                Rasayani Desk
              </div>
              <div className="text-[10px] text-[#849690] tabular-nums">
                IST · {todayLabel}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => (onOpenConnections ? onOpenConnections() : handleNav('settings'))}
            title="Open WhatsApp QR Pairing & Connections"
            className={`hidden xl:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
              connectionStatus === 'connected'
                ? 'border-[#BFE6D0] bg-[#E7F5EE] text-[#146C43] hover:bg-[#DCFCE7]'
                : 'border-[#F6D57A] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connectionStatus === 'connected' ? 'bg-[#0D8A5B]' : 'bg-[#D97706]'
              }`}
            />
            {connectionLabel ??
              (connectionStatus === 'connected'
                ? 'All Systems Working'
                : 'Needs Setup')}
          </button>

          <span
            title={
              liveStatus === 'live'
                ? 'Live sync active — updates appear automatically'
                : liveStatus === 'offline'
                  ? 'Reconnecting live sync...'
                  : liveStatus === 'paused'
                    ? 'Live sync paused while tab is hidden'
                    : 'Starting live sync...'
            }
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              liveStatus === 'live'
                ? 'border-[#BFE6D0] bg-[#EDF7F2] text-[#146C43]'
                : liveStatus === 'offline'
                  ? 'border-[#F6D57A] bg-[#FEF3C7] text-[#92400E]'
                  : 'border-[#E6ECE9] bg-[#F2F6F4] text-[#5B6E68]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                liveStatus === 'live'
                  ? 'bg-[#0D8A5B] animate-pulse'
                  : liveStatus === 'offline'
                    ? 'bg-[#D97706]'
                    : 'bg-[#849690]'
              }`}
            />
            {liveStatus === 'live'
              ? 'Live'
              : liveStatus === 'offline'
                ? 'Reconnecting...'
                : liveStatus === 'paused'
                  ? 'Paused'
                  : 'Syncing...'}
          </span>
        </div>

        {/* Center: Global Command Search (icon button on mobile so logo never overlaps) */}
        <button
          type="button"
          onClick={onOpenSearch}
          aria-label="Search patients, tags, or chats"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] text-[#5B6E68] transition hover:border-[#D1DDD8] hover:bg-white md:w-full md:max-w-md md:justify-between md:gap-2 md:px-3 md:text-xs"
        >
          <span className="flex items-center gap-2 md:truncate">
            <Search className="h-4 w-4 shrink-0 text-[#849690] md:h-3.5 md:w-3.5" />
            <span className="hidden truncate md:inline">
              Search patients, tags, or chats...
            </span>
          </span>
          <kbd className="hidden shrink-0 rounded border border-[#D1DDD8] bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#5B6E68] md:inline-block">
            ⌘K
          </kbd>
        </button>

        {/* Right: Bell, Operator, Clinic Pill, Help */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Notification Bell */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-[#E6ECE9] bg-white text-[#5B6E68] transition hover:bg-[#F2F6F4] hover:text-[#0F1F1B]"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
              {totalNotifs > 0 && (
                <span className="absolute -right-1 -top-1 inline-flex min-w-[17px] items-center justify-center rounded-full bg-[#B91C1C] px-1 text-[9px] font-bold leading-4 text-white tabular-nums">
                  {totalNotifs}
                </span>
              )}
            </button>

            {notifOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setNotifOpen(false)}
                />
                <div className="absolute right-0 top-11 z-50 w-80 overflow-hidden rounded-2xl border border-[#E6ECE9] bg-white shadow-xl">
                  <div className="flex items-center justify-between border-b border-[#E6ECE9] px-4 py-2.5">
                    <span className="text-xs font-bold text-[#0F1F1B]">
                      Attention Needed ({totalNotifs})
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="rounded p-0.5 text-[#849690] hover:text-[#0F1F1B]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#E6ECE9]">
                    {notifications.length === 0 ? (
                      <div className="px-4 py-8 text-center text-xs text-[#5B6E68]">
                        All clear — no pending approvals, bookings, or waiting patients.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            n.onClick();
                            setNotifOpen(false);
                          }}
                          className="flex w-full items-start gap-2.5 px-4 py-3 text-left hover:bg-[#EDF7F2]/60 transition"
                        >
                          <span
                            className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                              n.tone === 'rose'
                                ? 'bg-[#B91C1C]'
                                : n.tone === 'amber'
                                  ? 'bg-[#D97706]'
                                  : 'bg-[#0D8A5B]'
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-[#0F1F1B]">
                              {n.title}
                            </div>
                            <div className="text-[11px] text-[#5B6E68]">
                              {n.detail}
                            </div>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Operator Chip */}
          <div className="hidden items-center gap-2 rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] px-2.5 py-1 md:flex">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#0F3D33] text-[10px] font-bold text-white">
              OP
            </div>
            <div className="leading-tight">
              <div className="text-[11px] font-semibold text-[#0F1F1B]">
                Clinic Operator
              </div>
              <div className="text-[9px] font-medium uppercase tracking-wide text-[#0D8A5B]">
                Owner
              </div>
            </div>
          </div>

          {/* Clinic Context Pill */}
          <div className="hidden rounded-xl border border-[#E6ECE9] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#5B6E68] 2xl:block">
            {orgName}
          </div>

          {/* Help (?) */}
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#E6ECE9] bg-white text-[#5B6E68] transition hover:bg-[#F2F6F4] hover:text-[#0F1F1B]"
            aria-label="Shortcuts & WhatsApp Commands"
          >
            <HelpCircle className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Body Row: Slim Rail + Main Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Rail */}
        <aside className="hidden w-[72px] shrink-0 bg-[#0F3D33] lg:block">
          {renderRailContent()}
        </aside>

        {/* Mobile Slide-Over Rail */}
        {mobileRailOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div
              className="fixed inset-0 bg-[#0F1F1B]/50"
              onClick={() => setMobileRailOpen(false)}
            />
            <aside className="relative z-10 w-[84px] bg-[#0F3D33] shadow-2xl">
              {renderRailContent()}
            </aside>
          </div>
        )}

        {/* Main Content Area */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {children}
        </div>
      </div>

      {/* Help Modal */}
      <DrawerModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="Keyboard Shortcuts & WhatsApp Slash Commands"
        subtitle="Fast reference for Rasayani Desk operators"
      >
        <div className="space-y-5">
          <div>
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
              Workspace Shortcuts
            </h4>
            <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9]">
              {SHORTCUT_CHEATSHEET.map((s) => (
                <div
                  key={s.keys}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <span className="text-[#0F1F1B]">{s.desc}</span>
                  <kbd className="rounded border border-[#D1DDD8] bg-[#F2F6F4] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#0F3D33]">
                    {s.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-[#5B6E68]">
              WhatsApp Staff Group Commands
            </h4>
            <div className="divide-y divide-[#E6ECE9] rounded-xl border border-[#E6ECE9]">
              {SLASH_CHEATSHEET.map((c) => (
                <div
                  key={c.cmd}
                  className="flex flex-col justify-between gap-1 px-3.5 py-2 text-xs sm:flex-row sm:items-center"
                >
                  <code className="font-mono text-[11px] font-semibold text-[#0D8A5B]">
                    {c.cmd}
                  </code>
                  <span className="text-[#5B6E68]">{c.desc}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </DrawerModal>
    </div>
  );
}
