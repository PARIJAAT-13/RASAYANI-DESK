import { NextResponse } from 'next/server';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import {
  aggregateSelfCheckStatus,
  isValidMetaPhoneNumberId,
  type SelfCheckItem,
} from '@rasayani/shared/uxHelpers';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

interface TableProbeSpec {
  table: string;
  label: string;
  migrationFile: string;
  requiredForCore: boolean;
}

const TABLE_PROBES: TableProbeSpec[] = [
  { table: 'ledger_records', label: 'Payments & Ledger', migrationFile: '001_module0_core.sql', requiredForCore: true },
  { table: 'audit_logs', label: 'Activity History', migrationFile: '001_module0_core.sql', requiredForCore: true },
  { table: 'receptionist_conversations', label: 'Patient AI Receptionist', migrationFile: '007_update2_ai_receptionist_core.sql', requiredForCore: false },
  { table: 'booking_requests', label: 'Appointment Requests', migrationFile: '008_update3_booking_bridge_dashboard.sql', requiredForCore: false },
  { table: 'integration_secrets', label: 'Connection Vault', migrationFile: '009_update4_integration_vault.sql', requiredForCore: false },
  { table: 'reminders', label: 'Reminders & Follow-Ups', migrationFile: '010_update5_reminders_followups.sql', requiredForCore: false },
  { table: 'assistant_notes', label: 'Clinic Notes & Guides', migrationFile: '011_update6_super_assistant_25.sql', requiredForCore: false },
  { table: 'inbox_threads', label: 'Unified Messages Inbox', migrationFile: '012_update7_periskope_killer_suite.sql', requiredForCore: false },
  { table: 'broadcast_campaigns', label: 'Safe Broadcasts', migrationFile: '012_update7_periskope_killer_suite.sql', requiredForCore: false },
  { table: 'kb_training_suggestions', label: 'Suggested Answers', migrationFile: '012_update7_periskope_killer_suite.sql', requiredForCore: false },
  { table: 'voice_profiles', label: 'Voice Note Reminders', migrationFile: '013_update9_voice_reminders_escalation.sql', requiredForCore: false },
  { table: 'clinic_queue_tokens', label: 'Walk-In Token Queue', migrationFile: '014_update10_clinic_ops_growth_suite.sql', requiredForCore: false },
  { table: 'clinic_appointments', label: 'Doctor Calendar', migrationFile: '014_update10_clinic_ops_growth_suite.sql', requiredForCore: false },
  { table: 'clinic_leads', label: 'Auto Follow-Ups & Leads', migrationFile: '014_update10_clinic_ops_growth_suite.sql', requiredForCore: false },
  { table: 'hashtag_routes', label: 'Custom Hashtag Rules', migrationFile: '015_update12a_custom_hashtag_router.sql', requiredForCore: false },
  { table: 'desk_rough_drafts', label: 'Rough Drafts Catcher', migrationFile: '016_update12b_smart_followup_rough_drafts.sql', requiredForCore: false },
  { table: 'desk_media_logs', label: 'Photos & Voice Logs', migrationFile: '017_update12c_multimodal_desk_logging.sql', requiredForCore: false },
  { table: 'gateway_heartbeats', label: 'Live Gateway Status', migrationFile: '018_update13_production_hardening.sql', requiredForCore: false },
];

export async function GET() {
  const checkedAt = new Date().toISOString();
  const orgId = getOrgId();
  const items: SelfCheckItem[] = [];

  if (!isSupabaseConfigured()) {
    items.push({
      id: 'database',
      label: 'Clinic Database',
      status: 'error',
      summary: 'Database details are not configured yet.',
      fixHint: 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your .env file and restart the app.',
    });
    const aggregate = aggregateSelfCheckStatus(items);
    return NextResponse.json(
      {
        checkedAt,
        orgId,
        ...aggregate,
        items,
        pending: { drafts: 0, unansweredThreads: 0, dueReminders: 0 },
        features: [],
      },
      { status: 200 }
    );
  }

  try {
    const supabase = createServerSupabaseClient();

    // 1. Database Connection & Organization check
    const { data: orgRow, error: orgErr } = await supabase
      .from('organizations')
      .select('id, name, ops_group_jids, owner_group_jid, admin_alert_jid, modules')
      .eq('id', orgId)
      .maybeSingle();

    if (orgErr || !orgRow) {
      items.push({
        id: 'database',
        label: 'Clinic Database',
        status: 'error',
        summary: orgErr
          ? 'Could not reach the clinic database.'
          : 'Clinic profile not found in the database yet.',
        fixHint: orgErr
          ? 'Check your Supabase URL/key and internet connection.'
          : 'Run 001_module0_core.sql in the Supabase SQL Editor to create the clinic profile.',
      });
    } else {
      items.push({
        id: 'database',
        label: 'Clinic Database',
        status: 'ok',
        summary: `Connected to ${orgRow.name}.`,
      });
    }

    // 2. Probe tables across Migrations 001–014 (read-only head count)
    const probeResults = await Promise.all(
      TABLE_PROBES.map(async (spec) => {
        const { error } = await supabase
          .from(spec.table)
          .select('*', { count: 'exact', head: true });
        const missing =
          Boolean(error) &&
          (error?.code === '42P01' || /does not exist|schema cache/i.test(error?.message ?? ''));
        return { ...spec, ready: !missing && !error };
      })
    );

    const missingCore = probeResults.filter((r) => !r.ready && r.requiredForCore);
    const missingOptional = probeResults.filter((r) => !r.ready && !r.requiredForCore);
    const missingFiles = Array.from(new Set(missingOptional.map((r) => r.migrationFile)));

    if (missingCore.length > 0) {
      items.push({
        id: 'tables',
        label: 'Clinic Records Setup',
        status: 'error',
        summary: 'Core database tables are missing.',
        fixHint: `Run ${Array.from(new Set(missingCore.map((m) => m.migrationFile))).join(', ')} in the Supabase SQL Editor.`,
      });
    } else if (missingOptional.length > 0) {
      items.push({
        id: 'tables',
        label: 'Clinic Features Setup',
        status: 'warning',
        summary: `${probeResults.length - missingOptional.length} of ${probeResults.length} clinic features are ready.`,
        fixHint: `To turn on the rest, run these files in Supabase SQL Editor: ${missingFiles.join(', ')}.`,
      });
    } else {
      items.push({
        id: 'tables',
        label: 'Clinic Features Setup',
        status: 'ok',
        summary: `All ${probeResults.length} clinic features are set up and ready.`,
      });
    }

    // 3. AI Brain status (booleans only — zero secret leakage)
    let geminiReady = Boolean(process.env.GEMINI_API_KEY?.trim());
    let groqReady = Boolean(process.env.GROQ_API_KEY?.trim());
    let metaReady = Boolean(
      isValidMetaPhoneNumberId(process.env.META_WA_PHONE_NUMBER_ID) &&
        process.env.META_WA_ACCESS_TOKEN?.trim()
    );

    try {
      const resolved = await resolveIntegrationConfig(
        orgId,
        supabase as unknown as IntegrationDbLike
      );
      geminiReady = Boolean(resolved.values.GEMINI_API_KEY?.trim());
      groqReady = Boolean(resolved.values.GROQ_API_KEY?.trim());
      metaReady = Boolean(
        isValidMetaPhoneNumberId(resolved.values.META_WA_PHONE_NUMBER_ID) &&
          resolved.values.META_WA_ACCESS_TOKEN?.trim()
      );
    } catch {
      // Env fallback already applied above
    }

    if (geminiReady || groqReady) {
      items.push({
        id: 'ai_brain',
        label: 'AI Assistant',
        status: 'ok',
        summary: geminiReady
          ? 'Smart replies & voice reading are connected.'
          : 'Backup AI key is connected.',
      });
    } else {
      items.push({
        id: 'ai_brain',
        label: 'AI Assistant',
        status: 'warning',
        summary: 'AI key is not added yet (basic WhatsApp shortcuts still work).',
        fixHint: 'Open Setup → Connect WhatsApp & AI and paste your Gemini key.',
      });
    }

    // 4. WhatsApp Connections
    const opsGroups = Array.isArray(orgRow?.ops_group_jids)
      ? (orgRow!.ops_group_jids as string[]).filter(Boolean)
      : [];
    const staffGroupReady = Boolean(opsGroups.length > 0 || orgRow?.owner_group_jid);

    if (metaReady && staffGroupReady) {
      items.push({
        id: 'whatsapp',
        label: 'WhatsApp Connections',
        status: 'ok',
        summary: 'Both Patient WhatsApp and Staff WhatsApp Group are connected.',
      });
    } else if (staffGroupReady || metaReady) {
      items.push({
        id: 'whatsapp',
        label: 'WhatsApp Connections',
        status: 'warning',
        summary: staffGroupReady
          ? 'Staff WhatsApp Group is connected; Patient WhatsApp is not linked yet.'
          : 'Patient WhatsApp is connected; Staff WhatsApp Group is not linked yet.',
        fixHint: 'Finish linking the other WhatsApp channel in Setup → Connect WhatsApp & AI.',
      });
    } else {
      items.push({
        id: 'whatsapp',
        label: 'WhatsApp Connections',
        status: 'warning',
        summary: 'No WhatsApp groups or patient line are linked yet.',
        fixHint: 'Open Setup → Connect WhatsApp & AI to connect your clinic WhatsApp.',
      });
    }

    // 5. Live Gateway Heartbeat (Update 13) with fallback to recent activity
    const { data: hb, error: hbErr } = await supabase
      .from('gateway_heartbeats')
      .select('status, wa_connected, bot_phone_masked, uptime_sec, memory_mb, last_seen_at')
      .eq('org_id', orgId)
      .maybeSingle();

    if (!hbErr && hb?.last_seen_at) {
      const secsAgo = Math.max(
        0,
        Math.floor((Date.now() - new Date(hb.last_seen_at).getTime()) / 1000)
      );
      const isFresh = secsAgo <= 120;
      const ageLabel =
        secsAgo < 60
          ? `${secsAgo}s ago`
          : secsAgo < 3600
            ? `${Math.floor(secsAgo / 60)}m ago`
            : `${Math.floor(secsAgo / 3600)}h ago`;

      if (isFresh && hb.status === 'online' && hb.wa_connected) {
        items.push({
          id: 'gateway',
          label: 'WhatsApp Bot Status',
          status: 'ok',
          summary: `Online • Last seen ${ageLabel} • WhatsApp Connected${hb.bot_phone_masked ? ` (${hb.bot_phone_masked})` : ''}.`,
        });
      } else if (isFresh && hb.status !== 'offline') {
        items.push({
          id: 'gateway',
          label: 'WhatsApp Bot Status',
          status: 'warning',
          summary: `Gateway ${hb.status} • Last seen ${ageLabel} • WhatsApp not connected yet.`,
          fixHint: 'Check the gateway terminal or Docker logs to scan the WhatsApp QR code.',
        });
      } else {
        items.push({
          id: 'gateway',
          label: 'WhatsApp Bot Status',
          status: 'warning',
          summary: `Gateway Offline • Last seen ${ageLabel}.`,
          fixHint: 'Start apps/gateway (Docker, PM2, or npm --workspace=@rasayani/gateway run dev).',
        });
      }
    } else {
      const { data: lastAudit } = await supabase
        .from('audit_logs')
        .select('created_at, actor_type')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const { data: lastRaw } = await supabase
        .from('raw_messages')
        .select('created_at')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const latestTs = [lastRaw?.created_at, lastAudit?.created_at]
        .filter(Boolean)
        .sort()
        .at(-1);

      if (latestTs) {
        const minsAgo = Math.floor((Date.now() - new Date(latestTs).getTime()) / 60_000);
        const friendlyAge =
          minsAgo < 2
            ? 'just now'
            : minsAgo < 60
              ? `${minsAgo} min ago`
              : minsAgo < 1440
                ? `${Math.floor(minsAgo / 60)} hr ago`
                : `${Math.floor(minsAgo / 1440)} day(s) ago`;

        items.push({
          id: 'gateway',
          label: 'WhatsApp Bot Activity',
          status: minsAgo <= 24 * 60 ? 'ok' : 'warning',
          summary: `Last clinic activity recorded ${friendlyAge}.`,
          fixHint:
            minsAgo > 24 * 60
              ? 'If you are expecting WhatsApp messages, make sure Terminal 1 (gateway) is running.'
              : undefined,
        });
      } else {
        items.push({
          id: 'gateway',
          label: 'WhatsApp Bot Activity',
          status: 'warning',
          summary: 'No WhatsApp activity recorded yet.',
          fixHint: 'Start Terminal 1 (npm --workspace=@rasayani/gateway run dev) and send a test message.',
        });
      }
    }

    // 6. Pending Items Summary
    const [draftRes, threadRes, remRes] = await Promise.all([
      supabase
        .from('ledger_records')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .eq('status', 'draft_pending_approval'),
      supabase
        .from('inbox_threads')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .eq('is_unanswered', true),
      supabase
        .from('reminders')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .in('status', ['scheduled', 'fired', 'snoozed']),
    ]);

    const pending = {
      drafts: draftRes.count ?? 0,
      unansweredThreads: threadRes.count ?? 0,
      dueReminders: remRes.count ?? 0,
    };

    const aggregate = aggregateSelfCheckStatus(items);
    return NextResponse.json(
      {
        checkedAt,
        orgId,
        ...aggregate,
        items,
        pending,
        features: probeResults.map((p) => ({
          label: p.label,
          table: p.table,
          ready: p.ready,
          migrationFile: p.migrationFile,
        })),
      },
      { status: 200 }
    );
  } catch {
    items.push({
      id: 'unexpected',
      label: 'System Check',
      status: 'error',
      summary: 'Could not finish checking the clinic system.',
      fixHint: 'Please verify your internet connection and Supabase settings, then click Try Again.',
    });
    const aggregate = aggregateSelfCheckStatus(items);
    return NextResponse.json(
      {
        checkedAt,
        orgId,
        ...aggregate,
        items,
        pending: { drafts: 0, unansweredThreads: 0, dueReminders: 0 },
        features: [],
      },
      { status: 200 }
    );
  }
}
