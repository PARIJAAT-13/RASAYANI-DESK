import type {
  LedgerRecord,
  Organization,
  StaffMember,
  StaffRole,
} from '@rasayani/shared/types';

export type GuardedAction =
  | 'create_record'
  | 'read_today'
  | 'read_digest'
  | 'mark_done_or_paid'
  | 'escalate'
  | 'edit_record'
  | 'undo_record'
  | 'void_record';

export interface RoleGuardDecision {
  allowed: boolean;
  suppressReply: boolean;
  reason: string | null;
}

export function isPatientFacingChat(
  org: Organization,
  chatJid: string
): boolean {
  return org.patient_group_jids.includes(chatJid);
}

export function isOpsGroupChat(org: Organization, chatJid: string): boolean {
  return org.ops_group_jids.includes(chatJid);
}

/**
 * Enforces:
 * 1. Ops vs Patient privacy boundary: never allow internal ledger operations or financial replies in patient groups.
 * 2. Registered clinic staff check.
 * 3. Owner / Manager / Staff action permissions.
 */
export function evaluateAccess(params: {
  org: Organization;
  chatJid: string;
  isGroup: boolean;
  staff: StaffMember | null;
  action: GuardedAction;
  targetRecord?: LedgerRecord | null;
}): RoleGuardDecision {
  const { org, chatJid, isGroup, staff, action, targetRecord } = params;

  // Hard privacy wall: never leak clinic ledger ops or financial data into patient groups
  if (isPatientFacingChat(org, chatJid)) {
    return {
      allowed: false,
      suppressReply: true,
      reason: 'patient_group_privacy_guard',
    };
  }

  if (!staff || !staff.is_active) {
    return {
      allowed: false,
      suppressReply: true,
      reason: 'unregistered_sender',
    };
  }

  // If group is not in ops_group_jids when ops_group_jids is configured, block internal ops replies
  if (
    isGroup &&
    org.ops_group_jids.length > 0 &&
    !isOpsGroupChat(org, chatJid)
  ) {
    return {
      allowed: false,
      suppressReply: true,
      reason: 'non_ops_group_guard',
    };
  }

  const allowed = hasRolePermission(
    staff.role,
    action,
    staff.phone_e164,
    targetRecord
  );

  if (!allowed) {
    return {
      allowed: false,
      suppressReply: false,
      reason: `role_denied:${staff.role}:${action}`,
    };
  }

  return {
    allowed: true,
    suppressReply: false,
    reason: null,
  };
}

/**
 * Only Owner / Manager may approve AI-extracted financial drafts
 * (`status = 'draft_pending_approval'`).
 */
export function canApproveFinancialDraft(role: StaffRole): boolean {
  return role === 'owner' || role === 'manager';
}

export function hasRolePermission(
  role: StaffRole,
  action: GuardedAction,
  actorPhone: string,
  targetRecord?: LedgerRecord | null
): boolean {
  if (role === 'owner' || role === 'manager') {
    return true;
  }

  // Staff role permissions
  switch (action) {
    case 'create_record':
    case 'read_today':
    case 'mark_done_or_paid':
    case 'escalate':
      return true;
    case 'edit_record':
    case 'undo_record':
    case 'void_record':
      if (!targetRecord) return false;
      return targetRecord.created_by_phone === actorPhone;
    case 'read_digest':
      return false;
    default:
      return false;
  }
}
