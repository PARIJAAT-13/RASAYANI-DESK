'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LedgerRecord } from '@rasayani/shared/types';
import {
  ArrowRight,
  BarChart3,
  Bot,
  CalendarClock,
  CalendarDays,
  Home,
  IndianRupee,
  KeyRound,
  MessageSquare,
  PhoneCall,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Star,
  Ticket,
  Users,
} from 'lucide-react';
import type { RailSection } from './AppShell';
import { useUiMode } from '../ui/UiModeProvider';

export interface CommandItem {
  id: string;
  group: 'Navigate' | 'Quick Action' | 'Ledger Record';
  title: string;
  subtitle?: string;
  monoTag?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  records: LedgerRecord[];
  onNavigate: (section: RailSection, subTab?: string) => void;
  onJumpToRecord: (shortCode: string) => void;
  erpEnabled: boolean;
}

export default function CommandPalette({
  open,
  onClose,
  records,
  onNavigate,
  onJumpToRecord,
  erpEnabled,
}: CommandPaletteProps) {
  const { isAdmin } = useUiMode();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const baseItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      {
        id: 'nav-today',
        group: 'Navigate',
        title: 'Today — Clinic Home',
        subtitle: 'Quick desk actions, approvals & today numbers',
        icon: <Home className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('today'),
      },
      {
        id: 'nav-chats',
        group: 'Navigate',
        title: 'Messages — Clinic WhatsApp Inbox',
        subtitle: 'Patient replies & staff-only private notes',
        icon: <MessageSquare className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('chats'),
      },
      {
        id: 'nav-patients-queue',
        group: 'Navigate',
        title: 'Patients — Walk-In Queue',
        subtitle: 'Issue tokens (#01, #02), call in & finish visits',
        icon: <Ticket className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('patients', 'queue'),
      },
      {
        id: 'nav-patients-inquiries',
        group: 'Navigate',
        title: 'Patients — New Inquiries',
        subtitle: 'Confirm slots & reply to new patient requests',
        icon: <Users className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('patients', 'inquiries'),
      },
      {
        id: 'nav-patients-leads',
        group: 'Navigate',
        title: 'Patients — Auto Follow-Ups',
        subtitle: 'Follow-up board, website link & printable QR codes',
        icon: <Star className="h-4 w-4 text-[#D4A74A]" />,
        onSelect: () => onNavigate('patients', 'leads'),
      },
      {
        id: 'nav-patients-answers',
        group: 'Navigate',
        title: 'Patients — Clinic Answers',
        subtitle: 'Prices, timings, who AI replies to & suggested answers',
        icon: <Sparkles className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('patients', 'answers'),
      },
      {
        id: 'nav-schedule-calendar',
        group: 'Navigate',
        title: 'Schedule — Doctor Calendar',
        subtitle: 'Doctor & therapy-room slots (no double-booking)',
        icon: <CalendarDays className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('schedule', 'calendar'),
      },
      {
        id: 'nav-schedule-calls',
        group: 'Navigate',
        title: 'Schedule — Calls to Make',
        subtitle: 'Daily call list, tap to dial & missed-call replies',
        icon: <PhoneCall className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('schedule', 'calls'),
      },
      {
        id: 'nav-schedule-reminders',
        group: 'Navigate',
        title: 'Schedule — Reminders',
        subtitle: 'Text & voice reminders with quiet hours',
        icon: <CalendarClock className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('schedule', 'reminders'),
      },
      {
        id: 'nav-money-approvals',
        group: 'Navigate',
        title: 'Money — Needs Approval',
        subtitle: 'Check and approve payments before adding to totals',
        icon: <IndianRupee className="h-4 w-4 text-[#92400E]" />,
        onSelect: () => onNavigate('billing', 'approvals'),
      },
      {
        id: 'nav-money-cashflow',
        group: 'Navigate',
        title: 'Money — Cashflow',
        subtitle: 'Confirmed payments, pending dues & daily totals',
        icon: <IndianRupee className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('billing', 'cashflow'),
      },
      {
        id: 'nav-money-bills',
        group: 'Navigate',
        title: 'Money — Expenses & Bills',
        subtitle: 'Recurring monthly bills & clinic expenses',
        icon: <IndianRupee className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('billing', 'bills'),
      },
      {
        id: 'nav-tools-checklists',
        group: 'Navigate',
        title: 'Clinic Tools — Checklists & Notes',
        subtitle: 'Shared notes, shopping lists & shift handovers',
        icon: <Sparkles className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('assistant', 'checklists'),
      },
      {
        id: 'nav-tools-staff',
        group: 'Navigate',
        title: 'Clinic Tools — Staff & Leave',
        subtitle: 'Tasks, daily attendance & leave requests',
        icon: <Users className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('assistant', 'staff'),
      },
      {
        id: 'nav-tools-guides',
        group: 'Navigate',
        title: 'Clinic Tools — Clinic Guides',
        subtitle: 'Step-by-step opening & therapy guides',
        icon: <Sparkles className="h-4 w-4 text-[#0F766E]" />,
        onSelect: () => onNavigate('assistant', 'guides'),
      },
      {
        id: 'nav-tools-replies',
        group: 'Navigate',
        title: 'Clinic Tools — Quick Replies',
        subtitle: 'Saved WhatsApp templates for fast replies',
        icon: <MessageSquare className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('assistant', 'replies'),
      },
      {
        id: 'nav-setup-health',
        group: 'Navigate',
        title: 'Setup — Check System Health',
        subtitle: 'Run a 1-click check of database, WhatsApp & AI',
        icon: <ShieldCheck className="h-4 w-4 text-[#0D8A5B]" />,
        onSelect: () => onNavigate('settings', 'health'),
      },
      {
        id: 'nav-setup-connections',
        group: 'Navigate',
        title: 'Setup — Connect WhatsApp & AI',
        subtitle: 'Link WhatsApp lines, AI key & clinic groups',
        icon: <KeyRound className="h-4 w-4 text-[#0F3D33]" />,
        onSelect: () => onNavigate('settings', 'connections'),
      },
      {
        id: 'nav-setup-team',
        group: 'Navigate',
        title: 'Setup — Team',
        subtitle: 'Staff shift hours & online availability',
        icon: <Users className="h-4 w-4 text-[#0F3D33]" />,
        onSelect: () => onNavigate('settings', 'team'),
      },
    ];

    if (isAdmin) {
      items.push(
        {
          id: 'nav-setup-reports',
          group: 'Navigate',
          title: 'Setup — Summary & Broadcasts (Admin)',
          subtitle: 'Response-time stats, CSV export & campaigns',
          icon: <BarChart3 className="h-4 w-4 text-[#0F766E]" />,
          onSelect: () => onNavigate('settings', 'reports'),
        },
        {
          id: 'nav-setup-advanced',
          group: 'Navigate',
          title: 'Setup — Advanced (Admin)',
          subtitle: erpEnabled
            ? 'MCP server, API keys, webhooks, retries & feature switches'
            : 'MCP server, unsent message retries & feature switches',
          icon: <Settings className="h-4 w-4 text-[#0F3D33]" />,
          onSelect: () => onNavigate('settings', 'advanced'),
        },
        {
          id: 'nav-patients-roi',
          group: 'Navigate',
          title: 'Patients — Inquiry Conversion (Admin)',
          subtitle: 'Ad attribution & lead-to-booking funnel',
          icon: <Bot className="h-4 w-4 text-[#0F766E]" />,
          onSelect: () => onNavigate('patients', 'inquiries'),
        }
      );
    }

    return items;
  }, [erpEnabled, isAdmin, onNavigate]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const navMatches = !q
      ? baseItems.slice(0, 9)
      : baseItems.filter(
          (item) =>
            item.title.toLowerCase().includes(q) ||
            (item.subtitle?.toLowerCase().includes(q) ?? false)
        );

    const recordMatches: CommandItem[] = q
      ? records
          .filter(
            (r) =>
              r.short_code.toLowerCase().includes(q) ||
              r.description.toLowerCase().includes(q) ||
              (r.party_name?.toLowerCase().includes(q) ?? false) ||
              (r.utr_or_ref?.toLowerCase().includes(q) ?? false)
          )
          .slice(0, 6)
          .map((r) => ({
            id: `rec-${r.id}`,
            group: 'Ledger Record',
            title: r.description,
            subtitle: `${r.party_name ?? r.record_type} · ${r.status === 'draft_pending_approval' ? 'Needs Your OK' : r.status}`,
            monoTag: r.short_code,
            icon: <IndianRupee className="h-4 w-4 text-[#0D8A5B]" />,
            onSelect: () => onJumpToRecord(r.short_code),
          }))
      : [];

    return [...navMatches, ...recordMatches];
  }, [baseItems, query, records, onJumpToRecord]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[85] flex items-start justify-center bg-[#0F1F1B]/45 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#E6ECE9] bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[#E6ECE9] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[#5B6E68]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a screen, patient, or payment code..."
            className="flex-1 bg-transparent text-sm text-[#0F1F1B] placeholder-[#849690] focus:outline-none"
          />
          <kbd className="rounded border border-[#E6ECE9] bg-[#F2F6F4] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#5B6E68]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-[#5B6E68]">
              No matches for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            <div className="space-y-0.5">
              {filtered.map((item, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.onSelect();
                      onClose();
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                      active ? 'bg-[#EDF7F2]' : 'hover:bg-[#F2F6F4]'
                    }`}
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F2F6F4]">
                      {item.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {item.monoTag && (
                          <span className="rounded bg-[#E7F5EE] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#146C43] tabular-nums">
                            {item.monoTag}
                          </span>
                        )}
                        <span className="truncate text-sm font-semibold text-[#0F1F1B]">
                          {item.title}
                        </span>
                      </div>
                      {item.subtitle && (
                        <p className="truncate text-xs text-[#5B6E68]">
                          {item.subtitle}
                        </p>
                      )}
                    </div>
                    <ArrowRight
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? 'text-[#0D8A5B]' : 'text-[#849690] opacity-40'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E6ECE9] bg-[#F6F8F7] px-4 py-2 text-xs text-[#5B6E68]">
          <span>↑↓ Move · ↵ Open · Esc Close</span>
          <span className="font-mono text-[10px]">Rasayani Desk</span>
        </div>
      </div>
    </div>
  );
}
