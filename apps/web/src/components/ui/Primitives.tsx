'use client';

import React from 'react';
import { X } from 'lucide-react';

export type BadgeTone =
  | 'ok'
  | 'warn'
  | 'booking'
  | 'err'
  | 'neutral'
  | 'teal'
  | 'note';

const BADGE_CLASSES: Record<BadgeTone, string> = {
  ok: 'bg-[#E7F5EE] text-[#146C43] border-[#BFE6D0]',
  warn: 'bg-[#FEF3C7] text-[#92400E] border-[#F6D57A]',
  booking: 'bg-[#DCFCE7] text-[#166534] border-[#BBF7D0]',
  err: 'bg-[#FEE2E2] text-[#B91C1C] border-[#FECACA]',
  neutral: 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]',
  teal: 'bg-[#E6F4F3] text-[#0F766E] border-[#BFE2DF]',
  note: 'bg-[#FFF8D6] text-[#92600A] border-[#E8C55A]',
};

export function StatusBadge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-4 tabular-nums ${BADGE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatCard({
  label,
  value,
  sublabel,
  icon,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: string | number;
  sublabel?: string;
  icon?: React.ReactNode;
  tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'teal';
  onClick?: () => void;
}) {
  const valueTone =
    tone === 'emerald'
      ? 'text-[#0D8A5B]'
      : tone === 'amber'
        ? 'text-[#92400E]'
        : tone === 'rose'
          ? 'text-[#B91C1C]'
          : tone === 'teal'
            ? 'text-[#0F766E]'
            : 'text-[#0F1F1B]';

  const Tag = onClick ? 'button' : 'div';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-xl border border-[#E6ECE9] bg-white p-4 text-left transition ${
        onClick ? 'hover:border-[#0D8A5B]/40 hover:bg-[#EDF7F2]/40' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#5B6E68]">
        <span>{label}</span>
        {icon && <span className="shrink-0">{icon}</span>}
      </div>
      <div
        className={`mt-2 text-2xl font-bold tracking-tight tabular-nums ${valueTone}`}
      >
        {value}
      </div>
      {sublabel && (
        <div className="mt-1 text-[11px] text-[#849690]">{sublabel}</div>
      )}
    </Tag>
  );
}

export function SectionHeader({
  title,
  subtitle,
  badge,
  actions,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold tracking-tight text-[#0F1F1B]">
            {title}
          </h2>
          {badge}
        </div>
        {subtitle && (
          <p className="mt-0.5 text-xs text-[#5B6E68]">{subtitle}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}

export interface SubTabItem<T extends string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: number;
  badgeTone?: 'amber' | 'rose' | 'emerald';
}

export function SubTabBar<T extends string>({
  items,
  active,
  onChange,
  className = '',
}: {
  items: SubTabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-[#E6ECE9] bg-[#F2F6F4] p-1 ${className}`}
    >
      {items.map((item) => {
        const isActive = item.id === active;
        const badgeCls =
          item.badgeTone === 'rose'
            ? 'bg-[#B91C1C] text-white'
            : item.badgeTone === 'emerald'
              ? 'bg-[#0D8A5B] text-white'
              : 'bg-[#D97706] text-white';

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              isActive
                ? 'bg-white text-[#0F3D33] shadow-sm ring-1 ring-[#E6ECE9]'
                : 'text-[#5B6E68] hover:text-[#0F1F1B]'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
            {typeof item.badge === 'number' && item.badge > 0 && (
              <span
                className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums ${badgeCls}`}
              >
                {item.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#D1DDD8] bg-white px-6 py-12 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#EDF7F2] text-[#0D8A5B]">
        {icon}
      </div>
      <h3 className="mt-3 text-sm font-semibold text-[#0F1F1B]">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-[#5B6E68]">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5 p-4">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-3 rounded-lg border border-[#E6ECE9] bg-white p-3"
        >
          <div className="h-9 w-9 shrink-0 rounded-full skeleton-shimmer" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-1/3 rounded skeleton-shimmer" />
            <div className="h-2.5 w-2/3 rounded skeleton-shimmer" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DrawerModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidthClass = 'max-w-xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0F1F1B]/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className={`w-full ${maxWidthClass} max-h-[85vh] overflow-hidden rounded-2xl border border-[#E6ECE9] bg-white shadow-2xl flex flex-col`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E6ECE9] px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-[#0F1F1B]">{title}</h3>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[#5B6E68]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#5B6E68] hover:bg-[#F2F6F4] hover:text-[#0F1F1B]"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
