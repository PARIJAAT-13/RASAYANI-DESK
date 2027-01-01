import { formatINR, formatIST, getISTDateString, getISTDayBounds } from '@rasayani/shared/parser';
import { maskPhoneNumbers, sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import {
  formatIstShort,
  parseIstDateTimeInput,
} from '@rasayani/shared/reminders';
import {
  computeGstBreakdown,
  evaluateSafeMath,
  formatPnlSnapshot,
  formatReceiptText,
  parsePollCommand,
  renderProgressBar,
  substituteTemplate,
} from '@rasayani/shared/superAssistant';
import type { Organization, StaffMember } from '@rasayani/shared/types';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import type { ReminderRepoInterface } from '../reminders/reminderRepository.js';
import { evaluateAccess } from '../router/roleGuard.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { AssistantRepoInterface } from './assistantRepository.js';

export type AssistantTextLlmFn = (prompt: string) => Promise<string | null>;

export interface SuperAssistantDeps {
  assistantRepo: AssistantRepoInterface;
  reminderRepo?: ReminderRepoInterface;
  reminderEngine?: ReminderEngine;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  llmFn?: AssistantTextLlmFn;
  ocrFn?: (buffer: Buffer, mimeType: string, caption?: string | null) => Promise<string>;
  nowFn?: () => Date;
}

const HELP_CHEAT_SHEET = (prefix: string, pillar?: string): string => {
  const sections: Record<string, string> = {
    '1': [
      '*Pillar 1 — Second Brain & Notes (1–5)*',
      '1. `/remember <topic> <fact>`',
      '2. `/ask <question>`',
      '3. `/list <name> [add|check|clear] [item]`',
      '4. `/contact save <name> <phone> [role]` · `/contact <name>`',
      '5. Send image/PDF with `#note` or `/save` caption',
    ].join('\n'),
    '2': [
      '*Pillar 2 — Communication & Drafting (6–10)*',
      '6. `/draft <context>`',
      '7. `/translate <en|hi|te|hinglish> <text>` (or quote)',
      '8. `/summarize [text]` (or quote long message)',
      '9. `/catchup [hours]`',
      '10. `/template save <name> <body>` · `/template <name> [k=v]`',
    ].join('\n'),
    '3': [
      '*Pillar 3 — Executive Finance & Receipts (11–15)*',
      '11. `/expense <amount> <category> <note>`',
      '12. `/bill add <name> <amount> <day>` · `/bill paid <name>` · `/bills`',
      '13. `/pnl [today|week|month]`',
      '14. `/calc <expr>` · `/gst <amount> [rate%] [inc]`',
      '15. `/receipt <RD-xxxx>`',
    ].join('\n'),
    '4': [
      '*Pillar 4 — Team Ops & SOPs (16–20)*',
      '16. `/assign <name> <task>` · `/my-tasks` · `/task done <TK-xxxx>`',
      '17. `/checkin [note]` · `/checkout [note]` · `/attendance`',
      '18. `/leave <dates> <reason>` (Owner reacts ✅/❌)',
      '19. `/sop save <topic> <steps>` · `/sop <topic>` · `/sops`',
      '20. `/handover <note>` · `/handover`',
    ].join('\n'),
    '5': [
      '*Pillar 5 — Productivity & Control (21–25)*',
      '21. `/habit add <name>` · `/habit done <name>` · `/habits`',
      '22. `/focus <mins> [task]` · `/focus stop`',
      '23. `/poll <q> | <o1> | <o2>` · `/vote <PL-xxxx> <n>`',
      '24. `/goal add <title> | <date>` · `/goal progress <GL-xxxx> <pct>`',
      '25. `/help [1-5]` · `/status` · `/pause-ai <mins>` · `/resume-ai`',
    ].join('\n'),
  };

  if (pillar && sections[pillar]) {
    return `${prefix} ${sections[pillar]}`;
  }
  return [
    `${prefix} 🤖 *Rasayani Desk — 25-Task Super-Assistant*`,
    sections['1'],
    '',
    sections['2'],
    '',
    sections['3'],
    '',
    sections['4'],
    '',
    sections['5'],
  ].join('\n');
};

export class SuperAssistantEngine {
  private readonly aiPausedUntilByOrg = new Map<string, number>();

  constructor(private readonly deps: SuperAssistantDeps) {}

  private now(): Date {
    return this.deps.nowFn ? this.deps.nowFn() : new Date();
  }

  isAiPaused(orgId: string): boolean {
    const until = this.aiPausedUntilByOrg.get(orgId);
    return Boolean(until && until > this.now().getTime());
  }

  private send(
    orgId: string,
    chatJid: string,
    text: string,
    quotedWaMessageId?: string,
    opts: { skipSanitize?: boolean; onSent?: (id: string | null) => Promise<void> } = {}
  ): void {
    this.deps.outboundQueue.enqueue({
      orgId,
      chatJid,
      text: opts.skipSanitize ? text : sanitizeForStaffGroup(text),
      quotedWaMessageId,
      onSent: opts.onSent,
    });
  }

  /**
   * Task 18: Owner/Manager emoji reaction ✅ approves or ❌ rejects a leave request.
   */
  async tryHandleLeaveReaction(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    if (!org.modules?.super_assistant) return false;
    if (!event.targetWaMessageId || !event.reactionEmoji) return false;

    const emoji = event.reactionEmoji.trim();
    if (emoji !== '✅' && emoji !== '❌') return false;

    const leave = await this.deps.assistantRepo.findLeaveByMessageId(
      org.id,
      event.targetWaMessageId
    );
    if (!leave) return false;

    if (!staff || (staff.role !== 'owner' && staff.role !== 'manager')) {
      this.send(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ Only Owner/Manager can approve or reject leave requests.`,
        event.targetWaMessageId
      );
      return true;
    }

    const decision = emoji === '✅' ? 'approved' : 'rejected';
    await this.deps.assistantRepo.decideLeaveRequest(
      org.id,
      leave.id,
      decision,
      staff.display_name
    );
    await this.deps.assistantRepo.writeAudit(
      org.id,
      decision === 'approved' ? 'leave_approved' : 'leave_rejected',
      staff.phone_e164,
      { leave_id: leave.id, staff_name: leave.staff_name, dates: leave.date_range_text },
      `Leave ${decision} via WhatsApp reaction`
    );

    this.send(
      org.id,
      event.chatJid,
      `${this.deps.botReplyPrefix} ${emoji} Leave *${decision.toUpperCase()}* for ${leave.staff_name} (${leave.date_range_text}).`,
      event.targetWaMessageId
    );
    return true;
  }

  /**
   * Task 5: Media / PDF OCR note saving (`#note` or `/save` caption).
   */
  async tryHandleMediaNote(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    buffer?: Buffer;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    if (!org.modules?.super_assistant) return false;
    if (event.messageType !== 'image' && event.messageType !== 'document') {
      return false;
    }

    const caption = event.bodyText?.trim() ?? '';
    if (!/(?:^|\s)(?:#note|\/save)\b/i.test(caption)) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });
    if (!access.allowed || !staff) return false;

    const topicText = caption.replace(/(?:#note|\/save)\b/gi, '').trim() || 'Scanned Note';
    let extractedText = `Saved ${event.messageType} note: ${topicText}`;
    if (ctx.buffer && this.deps.ocrFn) {
      try {
        extractedText = await this.deps.ocrFn(
          ctx.buffer,
          event.mediaMimeType ?? 'image/jpeg',
          topicText
        );
      } catch {
        extractedText = `Saved ${event.messageType} note (OCR fallback): ${topicText}`;
      }
    }

    const note = await this.deps.assistantRepo.saveNote({
      org_id: org.id,
      topic_key: topicText.slice(0, 40),
      category: 'media_note',
      title: topicText.slice(0, 80),
      content: extractedText,
      tags: ['media_note', event.messageType],
      created_by_staff_id: staff.id,
    });

    this.send(
      org.id,
      event.chatJid,
      `${this.deps.botReplyPrefix} 📸 Saved media note *${note.title}*\n${note.content.slice(0, 280)}`,
      event.waMessageId
    );
    return true;
  }

  /**
   * Handles all 25 Super-Assistant slash commands deterministically.
   */
  async tryHandleCommand(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    const raw = event.bodyText?.trim() ?? '';
    if (!raw.startsWith('/')) return false;

    const match = raw.match(/^\/([a-z-]+)(?:\s+([\s\S]*))?$/i);
    if (!match) return false;

    const cmd = match[1].toLowerCase();
    const args = (match[2] ?? '').trim();

    const COMMANDS = new Set([
      'remember',
      'ask',
      'list',
      'contact',
      'draft',
      'translate',
      'summarize',
      'catchup',
      'template',
      'templates',
      'expense',
      'bill',
      'bills',
      'pnl',
      'calc',
      'gst',
      'receipt',
      'assign',
      'my-tasks',
      'task',
      'checkin',
      'checkout',
      'attendance',
      'leave',
      'sop',
      'sops',
      'handover',
      'habit',
      'habits',
      'focus',
      'poll',
      'vote',
      'goal',
      'goals',
      'help',
      'status',
      'pause-ai',
      'resume-ai',
    ]);
    if (!COMMANDS.has(cmd)) return false;

    if (!org.modules?.super_assistant) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });
    if (!access.allowed || !staff) {
      if (!access.suppressReply) {
        this.send(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Permission denied (${access.reason ?? 'restricted'}).`,
          event.waMessageId
        );
      }
      return true;
    }

    const repo = this.deps.assistantRepo;
    const prefix = this.deps.botReplyPrefix;

    switch (cmd) {
      // --- Task 1: /remember ---
      case 'remember': {
        const parts = args.match(/^(\S+)\s+([\s\S]+)$/);
        if (!parts) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /remember <topic> <fact>`, event.waMessageId);
          return true;
        }
        const note = await repo.saveNote({
          org_id: org.id,
          topic_key: parts[1],
          category: 'memory',
          title: parts[1],
          content: parts[2].trim(),
          tags: ['memory', parts[1].toLowerCase()],
          created_by_staff_id: staff.id,
        });
        this.send(org.id, event.chatJid, `${prefix} 🧠 Remembered *${note.topic_key}*: ${note.content}`, event.waMessageId);
        return true;
      }

      // --- Task 2: /ask ---
      case 'ask': {
        if (!args) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /ask <question>`, event.waMessageId);
          return true;
        }
        const bundle = await repo.getAskContext(org.id);
        const contextLines = [
          bundle.clinicTimings ? `Timings: ${bundle.clinicTimings}` : '',
          bundle.notes.length
            ? `Notes: ${bundle.notes.slice(0, 12).map((n) => `[${n.category}:${n.topic_key}] ${n.content}`).join(' | ')}`
            : '',
          bundle.openTasks.length
            ? `Open Tasks: ${bundle.openTasks.map((t) => `${t.short_code} (${t.assignee_name}): ${t.title}`).join(' | ')}`
            : '',
          bundle.lowStockItems.length
            ? `Low Stock: ${bundle.lowStockItems.map((i) => `${i.name} (${i.current_stock} ${i.unit})`).join(', ')}`
            : '',
          bundle.activeBills.length
            ? `Bills: ${bundle.activeBills.map((b) => `${b.bill_name} ${formatINR(b.amount_inr)} (day ${b.due_day_of_month})`).join(', ')}`
            : '',
        ].filter(Boolean);

        let answer: string | null = null;
        if (this.deps.llmFn) {
          answer = await this.deps.llmFn(
            `Answer strictly using the clinic data below (do not invent facts).\nData:\n${contextLines.join('\n')}\n\nQuestion: ${args}`
          );
        }

        if (!answer) {
          const qLower = args.toLowerCase();
          const matchedNotes = bundle.notes.filter(
            (n) =>
              n.topic_key.toLowerCase().includes(qLower) ||
              n.content.toLowerCase().includes(qLower) ||
              qLower.split(/\s+/).some((w) => w.length > 3 && n.content.toLowerCase().includes(w))
          );
          if (matchedNotes.length > 0) {
            answer = matchedNotes
              .slice(0, 3)
              .map((n) => `• *${n.title}*: ${n.content}`)
              .join('\n');
          } else {
            answer = contextLines.length > 0
              ? `Based on live clinic records:\n${contextLines.slice(0, 4).join('\n')}`
              : `No saved notes or records found matching "${args}".`;
          }
        }
        this.send(org.id, event.chatJid, `${prefix} 💡 *Answer:*\n${answer}`, event.waMessageId);
        return true;
      }

      // --- Task 3: /list ---
      case 'list': {
        const parts = args.match(/^(\S+)(?:\s+(add|check|clear)(?:\s+([\s\S]+))?)?$/i);
        if (!parts) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /list <name> [add|check|clear] [item]`, event.waMessageId);
          return true;
        }
        const listName = parts[1];
        const sub = parts[2]?.toLowerCase();
        const item = parts[3]?.trim() ?? '';

        if (sub === 'add' && item) {
          await repo.addChecklistItem(org.id, listName, item, staff.id);
          this.send(org.id, event.chatJid, `${prefix} ☑️ Added to *${listName}*: ${item}`, event.waMessageId);
          return true;
        }
        if (sub === 'check' && item) {
          const updated = await repo.checkChecklistItem(org.id, listName, item);
          this.send(
            org.id,
            event.chatJid,
            updated
              ? `${prefix} ✅ Checked in *${listName}*: ${updated.item_text}`
              : `${prefix} ⚠️ Unchecked item matching "${item}" not found in ${listName}.`,
            event.waMessageId
          );
          return true;
        }
        if (sub === 'clear') {
          const removed = await repo.clearChecklist(org.id, listName);
          this.send(org.id, event.chatJid, `${prefix} 🧹 Cleared ${removed} item(s) from *${listName}*.`, event.waMessageId);
          return true;
        }

        const items = await repo.getChecklist(org.id, listName);
        if (items.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} List *${listName}* is empty.`, event.waMessageId);
          return true;
        }
        const lines = items.map((i) => `${i.is_checked ? '✅' : '⬜'} ${i.item_text}`);
        this.send(org.id, event.chatJid, `${prefix} 📋 *${listName}*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }

      // --- Task 4: /contact (Privacy-Aware!) ---
      case 'contact': {
        const saveMatch = args.match(/^save\s+(\S+)\s+(\+?[\d-]{8,15})(?:\s+(.+))?$/i);
        if (saveMatch) {
          const saved = await repo.saveAssistantContact({
            org_id: org.id,
            display_name: saveMatch[1],
            phone_e164: saveMatch[2],
            role_or_tag: saveMatch[3]?.trim() ?? null,
          });
          this.send(
            org.id,
            event.chatJid,
            `${prefix} 📇 Saved contact *${saved.display_name}*${saved.role_or_tag ? ` (${saved.role_or_tag})` : ''}.`,
            event.waMessageId
          );
          return true;
        }
        if (!args) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /contact save <name> <phone> [role] OR /contact <name>`, event.waMessageId);
          return true;
        }
        const found = await repo.findAssistantContacts(org.id, args);
        if (found.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} No contact found for "${args}".`, event.waMessageId);
          return true;
        }
        const canRevealPhone =
          !event.isGroup ||
          (staff.role === 'owner' && org.owner_group_jid === event.chatJid);
        const lines = found.map((c) => {
          const phoneDisplay = canRevealPhone ? c.phone_e164 : maskPhoneNumbers(c.phone_e164);
          return `• *${c.display_name}* (${c.role_or_tag ?? 'contact'}) — ${phoneDisplay}`;
        });
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 📇 *Contacts*\n${lines.join('\n')}`,
          event.waMessageId,
          { skipSanitize: canRevealPhone }
        );
        return true;
      }

      // --- Task 6: /draft ---
      case 'draft': {
        if (!args) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /draft <context>`, event.waMessageId);
          return true;
        }
        let drafted = this.deps.llmFn
          ? await this.deps.llmFn(
              `Write ONE crisp, polite, ready-to-forward WhatsApp message for the following request. Output ONLY the message text with no preamble.\nRequest: ${args}`
            )
          : null;
        if (!drafted) {
          drafted = `Namaste! Gentle follow-up regarding: ${args}. Please let us know if you need any assistance from ${org.name}.`;
        }
        this.send(org.id, event.chatJid, drafted.trim(), event.waMessageId);
        return true;
      }

      // --- Task 7: /translate ---
      case 'translate': {
        const tMatch = args.match(/^(en|hi|te|hinglish)(?:\s+([\s\S]+))?$/i);
        const lang = tMatch?.[1]?.toLowerCase() ?? 'en';
        const sourceText = (tMatch?.[2] ?? event.quotedText ?? '').trim();
        if (!sourceText) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /translate <en|hi|te|hinglish> <text> (or quote a message)`, event.waMessageId);
          return true;
        }
        let translated = this.deps.llmFn
          ? await this.deps.llmFn(
              `Translate the following text naturally into ${lang}. Output ONLY the translated text.\n\n${sourceText}`
            )
          : null;
        if (!translated) {
          translated = `[${lang.toUpperCase()}] ${sourceText}`;
        }
        this.send(org.id, event.chatJid, `${prefix} 🌐 ${translated.trim()}`, event.waMessageId);
        return true;
      }

      // --- Task 8: /summarize ---
      case 'summarize': {
        const target = (args || event.quotedText || '').trim();
        if (!target) {
          this.send(org.id, event.chatJid, `${prefix} Usage: Quote a long message with /summarize, or pass text inline.`, event.waMessageId);
          return true;
        }
        let summary = this.deps.llmFn
          ? await this.deps.llmFn(
              `Summarize the following message in 3 concise bullet points plus an "Action Items:" line if applicable.\n\n${target}`
            )
          : null;
        if (!summary) {
          const sentences = target
            .split(/[.!?\n]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 3);
          summary = sentences.map((s) => `• ${s}`).join('\n');
        }
        this.send(org.id, event.chatJid, `${prefix} 📝 *Summary:*\n${summary}`, event.waMessageId);
        return true;
      }

      // --- Task 9: /catchup ---
      case 'catchup': {
        const hrs = Math.min(72, Math.max(1, Number(args) || 12));
        const sinceIso = new Date(this.now().getTime() - hrs * 3600_000).toISOString();
        const msgs = await repo.getRecentGroupMessages(org.id, event.chatJid, sinceIso);
        if (msgs.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} No messages recorded in the last ${hrs}h.`, event.waMessageId);
          return true;
        }
        const transcript = msgs.map((m) => m.body_text).join('\n');
        let digest = this.deps.llmFn
          ? await this.deps.llmFn(
              `Summarize this WhatsApp group chat from the last ${hrs}h into concise sections: Key Decisions, Action Items, Financial Mentions, Open Questions.\n\n${transcript}`
            )
          : null;
        if (!digest) {
          const financial = msgs.filter((m) => /₹|\bpaid\b|\bdue\b|\bexpense\b|\bupi\b/i.test(m.body_text)).length;
          const actions = msgs.filter((m) => /\/remind|\/assign|\/followup|\/meeting/i.test(m.body_text)).length;
          digest = [
            `• Total messages: ${msgs.length}`,
            `• Financial mentions: ${financial}`,
            `• Action/reminder commands: ${actions}`,
          ].join('\n');
        }
        this.send(org.id, event.chatJid, `${prefix} ⏪ *Catch-Up (Last ${hrs}h)*\n${digest}`, event.waMessageId);
        return true;
      }

      // --- Task 10: /template & /templates ---
      case 'templates': {
        const list = await repo.findNotes(org.id, 'template');
        const lines = list.length
          ? list.map((t) => `• *${t.topic_key}* — ${t.title}`)
          : ['No templates saved yet.'];
        this.send(org.id, event.chatJid, `${prefix} 📄 *Templates*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'template': {
        const saveM = args.match(/^save\s+(\S+)\s+([\s\S]+)$/i);
        if (saveM) {
          const t = await repo.saveNote({
            org_id: org.id,
            topic_key: saveM[1],
            category: 'template',
            title: saveM[1],
            content: saveM[2].trim(),
            tags: ['template'],
            created_by_staff_id: staff.id,
          });
          this.send(org.id, event.chatJid, `${prefix} 📄 Saved template *${t.topic_key}*.`, event.waMessageId);
          return true;
        }
        const useM = args.match(/^(\S+)(?:\s+([\s\S]+))?$/);
        if (!useM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /template save <name> <body> OR /template <name> key=val`, event.waMessageId);
          return true;
        }
        const found = await repo.findNotes(org.id, 'template', useM[1]);
        if (found.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} Template "${useM[1]}" not found.`, event.waMessageId);
          return true;
        }
        const vars: Record<string, string> = {};
        if (useM[2]) {
          for (const kv of useM[2].matchAll(/(\w+)=("[^"]+"|\S+)/g)) {
            vars[kv[1]] = kv[2].replace(/^"|"$/g, '');
          }
        }
        const rendered = substituteTemplate(found[0].content, vars);
        this.send(org.id, event.chatJid, rendered, event.waMessageId);
        return true;
      }

      // --- Task 11: /expense (Update 1 Hardening Preserved!) ---
      case 'expense': {
        const expM = args.match(/^(\d+(?:\.\d+)?)\s+(\S+)(?:\s+([\s\S]+))?$/);
        if (!expM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /expense <amount> <category> <note>`, event.waMessageId);
          return true;
        }
        const amount = Number(expM[1]);
        const category = expM[2];
        const description = expM[3]?.trim() || category;
        const isPrivileged = staff.role === 'owner' || staff.role === 'manager';
        const status = isPrivileged ? 'open' : 'draft_pending_approval';

        const rec = await repo.logExpenseRecord({
          org_id: org.id,
          amount_inr: amount,
          category,
          description: `[${category}] ${description}`,
          status,
          created_by_phone: staff.phone_e164,
          created_by_role: staff.role,
          source_chat_jid: event.chatJid,
          source_wa_message_id: event.waMessageId,
        });

        const statusMsg = isPrivileged
          ? 'Expense logged'
          : 'Expense Draft (Pending Approval — Owner/Manager react ✅)';
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 💸 ${statusMsg} *${rec.short_code}*: ${formatINR(amount)} (${category}) — ${description}`,
          event.waMessageId
        );
        return true;
      }

      // --- Task 12: /bill & /bills ---
      case 'bills': {
        const bills = await repo.listRecurringBills(org.id);
        if (bills.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} No recurring bills tracked yet.`, event.waMessageId);
          return true;
        }
        const monthKey = getISTDateString(this.now()).slice(0, 7);
        const lines = bills.map(
          (b) =>
            `• *${b.bill_name}*: ${formatINR(b.amount_inr)} (Day ${b.due_day_of_month}) ${b.last_paid_month === monthKey ? '✅ Paid' : '⏳ Due'}`
        );
        this.send(org.id, event.chatJid, `${prefix} 🧾 *Monthly Bills (${monthKey})*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'bill': {
        const addM = args.match(/^add\s+(.+?)\s+(\d+(?:\.\d+)?)\s+(\d{1,2})$/i);
        if (addM) {
          const bill = await repo.addRecurringBill({
            org_id: org.id,
            bill_name: addM[1].trim(),
            amount_inr: Number(addM[2]),
            due_day_of_month: Number(addM[3]),
          });
          this.send(
            org.id,
            event.chatJid,
            `${prefix} 🧾 Tracked monthly bill *${bill.bill_name}*: ${formatINR(bill.amount_inr)} due on day ${bill.due_day_of_month}.`,
            event.waMessageId
          );
          return true;
        }
        const paidM = args.match(/^paid\s+(.+)$/i);
        if (paidM) {
          const monthKey = getISTDateString(this.now()).slice(0, 7);
          const updated = await repo.markBillPaid(org.id, paidM[1], monthKey);
          if (updated) {
            await repo.writeAudit(org.id, 'bill_paid', staff.phone_e164, { bill: updated.bill_name, month: monthKey }, 'Bill marked paid');
          }
          this.send(
            org.id,
            event.chatJid,
            updated
              ? `${prefix} ✅ Marked *${updated.bill_name}* paid for ${monthKey}.`
              : `${prefix} ⚠️ Bill matching "${paidM[1]}" not found.`,
            event.waMessageId
          );
          return true;
        }
        this.send(org.id, event.chatJid, `${prefix} Usage: /bill add <name> <amount> <day> OR /bill paid <name>`, event.waMessageId);
        return true;
      }

      // --- Task 13: /pnl ---
      case 'pnl': {
        const mode = (args || 'month').toLowerCase();
        const now = this.now();
        let sinceIso = getISTDayBounds(now).startIso;
        let label = 'Today';
        if (mode === 'week') {
          sinceIso = new Date(now.getTime() - 7 * 86_400_000).toISOString();
          label = 'Last 7 Days';
        } else if (mode === 'month') {
          sinceIso = new Date(now.getTime() - 30 * 86_400_000).toISOString();
          label = 'Last 30 Days';
        }
        const records = await repo.getLedgerRecordsSince(org.id, sinceIso);
        const snap = formatPnlSnapshot(records, label);
        this.send(org.id, event.chatJid, `${prefix} ${snap.text}`, event.waMessageId);
        return true;
      }

      // --- Task 14: /calc & /gst ---
      case 'calc': {
        if (!args) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /calc (1800*3)+500`, event.waMessageId);
          return true;
        }
        try {
          const val = evaluateSafeMath(args);
          this.send(org.id, event.chatJid, `${prefix} 🧮 \`${args}\` = *${val}*`, event.waMessageId);
        } catch (err) {
          this.send(org.id, event.chatJid, `${prefix} ⚠️ ${err instanceof Error ? err.message : 'Invalid expression'}`, event.waMessageId);
        }
        return true;
      }
      case 'gst': {
        const gM = args.match(/^(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?)%?)?(?:\s+(inc|inclusive))?$/i);
        if (!gM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /gst <amount> [rate%] [inc]`, event.waMessageId);
          return true;
        }
        const br = computeGstBreakdown(Number(gM[1]), gM[2] ? Number(gM[2]) : 18, Boolean(gM[3]));
        const lines = [
          `${prefix} 🧮 *GST Breakdown (${br.ratePct}% ${br.inclusive ? 'Inclusive' : 'Exclusive'})*`,
          `• Base: ${formatINR(br.baseAmount)}`,
          `• CGST (${br.ratePct / 2}%): ${formatINR(br.cgst)}`,
          `• SGST (${br.ratePct / 2}%): ${formatINR(br.sgst)}`,
          `• Total GST: ${formatINR(br.totalGst)}`,
          `• *Grand Total: ${formatINR(br.grandTotal)}*`,
        ];
        this.send(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
        return true;
      }

      // --- Task 15: /receipt ---
      case 'receipt': {
        const code = args.match(/RD-\d+/i)?.[0]?.toUpperCase();
        if (!code) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /receipt RD-1001`, event.waMessageId);
          return true;
        }
        const rec = await repo.findLedgerByShortCode(org.id, code);
        if (!rec) {
          this.send(org.id, event.chatJid, `${prefix} ⚠️ Record ${code} not found.`, event.waMessageId);
          return true;
        }
        this.send(org.id, event.chatJid, formatReceiptText(rec, org.name), event.waMessageId);
        return true;
      }

      // --- Task 16: /assign, /my-tasks, /task done ---
      case 'assign': {
        const aM = args.match(/^(\S+)\s+([\s\S]+)$/);
        if (!aM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /assign <staffName> <task> [due time]`, event.waMessageId);
          return true;
        }
        const assignee = aM[1];
        const nl = parseIstDateTimeInput(aM[2], this.now());
        const title = nl.remainderText || aM[2];
        const task = await repo.createStaffTask({
          org_id: org.id,
          assignee_name: assignee,
          title,
          due_at: nl.dueAt ? nl.dueAt.toISOString() : null,
          created_by_staff_id: staff.id,
        });
        await repo.writeAudit(org.id, 'task_assigned', staff.phone_e164, { short_code: task.short_code, assignee }, `Assigned ${task.short_code}`);

        let remNote = '';
        if (nl.dueAt && this.deps.reminderRepo) {
          const rm = await this.deps.reminderRepo.createReminder({
            org_id: org.id,
            reminder_type: 'reminder',
            title: `[${task.short_code}] ${assignee}: ${title}`,
            party_name: assignee,
            target_chat_jid: event.chatJid,
            due_at: nl.dueAt.toISOString(),
            created_via: 'whatsapp_command',
            created_by_staff_id: staff.id,
          });
          remNote = `\n• Reminder set: ${rm.short_code} · ${formatIstShort(rm.due_at, this.now())}`;
        }
        this.send(org.id, event.chatJid, `${prefix} 📌 Assigned *${task.short_code}* to *${assignee}*: ${title}${remNote}`, event.waMessageId);
        return true;
      }
      case 'my-tasks': {
        const tasks = await repo.listStaffTasks(org.id);
        if (tasks.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} ✅ No open delegated tasks!`, event.waMessageId);
          return true;
        }
        const lines = tasks.slice(0, 12).map((t) => `• [${t.short_code}] *${t.assignee_name}* — ${t.title}`);
        this.send(org.id, event.chatJid, `${prefix} 📌 *Open Tasks (${tasks.length})*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'task': {
        const dM = args.match(/^done\s+(TK-\d+)$/i);
        if (!dM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /task done TK-1001`, event.waMessageId);
          return true;
        }
        const done = await repo.completeStaffTask(org.id, dM[1]);
        if (done) {
          await repo.writeAudit(org.id, 'task_completed', staff.phone_e164, { short_code: done.short_code }, 'Task completed');
        }
        this.send(
          org.id,
          event.chatJid,
          done ? `${prefix} ✅ Task *${done.short_code}* marked done!` : `${prefix} ⚠️ Task ${dM[1]} not found.`,
          event.waMessageId
        );
        return true;
      }

      // --- Task 17: /checkin, /checkout, /attendance ---
      case 'checkin': {
        const now = this.now();
        const dateIst = getISTDateString(now);
        await repo.recordCheckIn(org.id, staff.id, staff.display_name, dateIst, now.toISOString(), args || null);
        this.send(org.id, event.chatJid, `${prefix} 🟢 Checked in: *${staff.display_name}* at ${formatIST(now)}`, event.waMessageId);
        return true;
      }
      case 'checkout': {
        const now = this.now();
        const dateIst = getISTDateString(now);
        const out = await repo.recordCheckOut(org.id, staff.id, dateIst, now.toISOString(), args || null);
        if (!out) {
          this.send(org.id, event.chatJid, `${prefix} ⚠️ No check-in found for today (${dateIst}).`, event.waMessageId);
          return true;
        }
        const hrs = Math.floor((out.total_minutes ?? 0) / 60);
        const mins = (out.total_minutes ?? 0) % 60;
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 🔴 Checked out: *${staff.display_name}* · Shift: ${hrs}h ${mins}m`,
          event.waMessageId
        );
        return true;
      }
      case 'attendance': {
        const dateIst = args === 'month' ? undefined : getISTDateString(this.now());
        const rows = await repo.listAttendance(org.id, dateIst);
        if (rows.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} No attendance logged yet.`, event.waMessageId);
          return true;
        }
        const lines = rows.slice(0, 12).map((a) => {
          const hrs = a.total_minutes ? `${Math.floor(a.total_minutes / 60)}h ${a.total_minutes % 60}m` : 'active';
          return `• ${a.work_date_ist} — *${a.staff_name}* (${hrs})`;
        });
        this.send(org.id, event.chatJid, `${prefix} 🕒 *Attendance*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }

      // --- Task 18: /leave ---
      case 'leave': {
        const lM = args.match(/^(\S+)\s+([\s\S]+)$/);
        if (!lM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /leave <dates> <reason>`, event.waMessageId);
          return true;
        }
        const leave = await repo.createLeaveRequest({
          org_id: org.id,
          staff_id: staff.id,
          staff_name: staff.display_name,
          date_range_text: lM[1],
          reason: lM[2].trim(),
        });
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 🏖️ *Leave Request*\n• Staff: ${leave.staff_name}\n• Dates: ${leave.date_range_text}\n• Reason: ${leave.reason}\n_Owner/Manager: react ✅ to approve or ❌ to reject._`,
          event.waMessageId,
          {
            onSent: async (msgId) => {
              if (msgId) await repo.saveLeaveRequestMessageId(org.id, leave.id, msgId);
            },
          }
        );
        return true;
      }

      // --- Task 19: /sop & /sops ---
      case 'sops': {
        const list = await repo.findNotes(org.id, 'sop');
        const lines = list.length ? list.map((s) => `• *${s.topic_key}* — ${s.title}`) : ['No SOPs saved yet.'];
        this.send(org.id, event.chatJid, `${prefix} 📘 *Clinic SOPs*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'sop': {
        const saveM = args.match(/^save\s+(\S+)\s+([\s\S]+)$/i);
        if (saveM) {
          const sop = await repo.saveNote({
            org_id: org.id,
            topic_key: saveM[1],
            category: 'sop',
            title: saveM[1],
            content: saveM[2].trim(),
            tags: ['sop'],
            created_by_staff_id: staff.id,
          });
          this.send(org.id, event.chatJid, `${prefix} 📘 Saved SOP *${sop.topic_key}*.`, event.waMessageId);
          return true;
        }
        const found = await repo.findNotes(org.id, 'sop', args);
        if (found.length === 0) {
          this.send(org.id, event.chatJid, `${prefix} SOP "${args}" not found.`, event.waMessageId);
          return true;
        }
        this.send(org.id, event.chatJid, `${prefix} 📘 *SOP: ${found[0].title}*\n${found[0].content}`, event.waMessageId);
        return true;
      }

      // --- Task 20: /handover ---
      case 'handover': {
        if (args) {
          await repo.saveNote({
            org_id: org.id,
            topic_key: getISTDateString(this.now()),
            category: 'handover',
            title: `Shift Handover (${staff.display_name})`,
            content: args,
            tags: ['handover'],
            created_by_staff_id: staff.id,
          });
          this.send(org.id, event.chatJid, `${prefix} 🔄 Saved shift handover note.`, event.waMessageId);
          return true;
        }
        const latest = await repo.getLatestNote(org.id, 'handover');
        this.send(
          org.id,
          event.chatJid,
          latest
            ? `${prefix} 🔄 *Latest ${latest.title}*\n${latest.content}`
            : `${prefix} No shift handover note saved yet.`,
          event.waMessageId
        );
        return true;
      }

      // --- Task 21: /habit & /habits ---
      case 'habits': {
        const habits = await repo.listHabits(org.id);
        const lines = habits.length
          ? habits.map((h) => `• *${h.habit_name}* — 🔥 ${h.current_streak}d (Best: ${h.best_streak}d)`)
          : ['No habits yet. Use `/habit add <name>`'];
        this.send(org.id, event.chatJid, `${prefix} 🔥 *Habit Streaks*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'habit': {
        const addM = args.match(/^add\s+(.+)$/i);
        if (addM) {
          const h = await repo.addHabit(org.id, addM[1]);
          this.send(org.id, event.chatJid, `${prefix} 🔥 Added habit *${h.habit_name}*.`, event.waMessageId);
          return true;
        }
        const doneM = args.match(/^done\s+(.+)$/i);
        if (doneM) {
          const res = await repo.completeHabit(org.id, doneM[1], getISTDateString(this.now()));
          if (!res) {
            this.send(org.id, event.chatJid, `${prefix} ⚠️ Habit "${doneM[1]}" not found.`, event.waMessageId);
            return true;
          }
          this.send(
            org.id,
            event.chatJid,
            res.alreadyDoneToday
              ? `${prefix} ✅ *${res.habit.habit_name}* already logged today! Streak: ${res.habit.current_streak}d`
              : `${prefix} 🔥 *${res.habit.habit_name}* done! Streak: *${res.habit.current_streak}d* (Best: ${res.habit.best_streak}d)`,
            event.waMessageId
          );
          return true;
        }
        this.send(org.id, event.chatJid, `${prefix} Usage: /habit add <name> OR /habit done <name>`, event.waMessageId);
        return true;
      }

      // --- Task 22: /focus ---
      case 'focus': {
        if (/^stop$/i.test(args)) {
          const stopped = await repo.stopActiveFocus(org.id, staff.id);
          this.send(
            org.id,
            event.chatJid,
            stopped ? `${prefix} ⏹️ Focus sprint stopped (${stopped.task_label}).` : `${prefix} No active focus sprint.`,
            event.waMessageId
          );
          return true;
        }
        const fM = args.match(/^(\d{1,3})(?:\s+([\s\S]+))?$/);
        if (!fM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /focus <minutes> [task] OR /focus stop`, event.waMessageId);
          return true;
        }
        const mins = Math.min(180, Math.max(1, Number(fM[1])));
        const label = fM[2]?.trim() || 'Deep work';
        const endsAt = new Date(this.now().getTime() + mins * 60_000).toISOString();
        await repo.startFocusSession({
          org_id: org.id,
          staff_id: staff.id,
          target_chat_jid: event.chatJid,
          task_label: label,
          duration_minutes: mins,
          ends_at: endsAt,
        });
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 🎯 Focus sprint started: *${mins}m* (${label}). I'll ping you at ${formatIstShort(endsAt, this.now())}!`,
          event.waMessageId
        );
        return true;
      }

      // --- Task 23: /poll & /vote ---
      case 'poll': {
        const closeM = args.match(/^close\s+(PL-\d+)$/i);
        if (closeM) {
          const closed = await repo.closePoll(org.id, closeM[1]);
          this.send(
            org.id,
            event.chatJid,
            closed ? `${prefix} 🔒 Closed poll *${closed.short_code}*.` : `${prefix} Poll ${closeM[1]} not found.`,
            event.waMessageId
          );
          return true;
        }
        const parsedPoll = parsePollCommand(args);
        if (!parsedPoll) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /poll Question | Option 1 | Option 2`, event.waMessageId);
          return true;
        }
        const poll = await repo.createPoll({
          org_id: org.id,
          chat_jid: event.chatJid,
          question: parsedPoll.question,
          options: parsedPoll.options,
        });
        const optLines = poll.options.map((o, i) => `${i + 1}. ${o}`);
        this.send(
          org.id,
          event.chatJid,
          `${prefix} 📊 *Poll [${poll.short_code}]*\n${poll.question}\n${optLines.join('\n')}\n_Vote: \`/vote ${poll.short_code} <number>\`_`,
          event.waMessageId
        );
        return true;
      }
      case 'vote': {
        const vM = args.match(/^(PL-\d+)\s+(\d+)$/i);
        if (!vM) {
          this.send(org.id, event.chatJid, `${prefix} Usage: /vote PL-1001 1`, event.waMessageId);
          return true;
        }
        const poll = await repo.votePoll(org.id, vM[1], staff.phone_e164, Number(vM[2]));
        if (!poll) {
          this.send(org.id, event.chatJid, `${prefix} ⚠️ Poll ${vM[1]} closed, not found, or invalid option.`, event.waMessageId);
          return true;
        }
        const tallies = poll.options.map((o, idx) => {
          const cnt = Object.values(poll.votes).filter((v) => v === idx + 1).length;
          return `${idx + 1}. ${o} — *${cnt}* vote(s)`;
        });
        this.send(org.id, event.chatJid, `${prefix} 📊 *Poll [${poll.short_code}] Tallies*\n${tallies.join('\n')}`, event.waMessageId);
        return true;
      }

      // --- Task 24: /goal & /goals ---
      case 'goals': {
        const goals = await repo.listGoals(org.id);
        const lines = goals.length
          ? goals.map((g) => `• [${g.short_code}] *${g.title}*\n  ${renderProgressBar(g.progress_pct)}${g.target_date_text ? ` · ${g.target_date_text}` : ''}`)
          : ['No goals yet. Use `/goal add <title> | <targetDate>`'];
        this.send(org.id, event.chatJid, `${prefix} 🎯 *Goals*\n${lines.join('\n')}`, event.waMessageId);
        return true;
      }
      case 'goal': {
        const addM = args.match(/^add\s+([^|]+)(?:\|\s*(.+))?$/i);
        if (addM) {
          const g = await repo.addGoal(org.id, addM[1].trim(), addM[2]?.trim() ?? null);
          this.send(org.id, event.chatJid, `${prefix} 🎯 Added goal *${g.short_code}*: ${g.title}\n${renderProgressBar(0)}`, event.waMessageId);
          return true;
        }
        const progM = args.match(/^progress\s+(GL-\d+)\s+(\d{1,3})%?$/i);
        if (progM) {
          const g = await repo.updateGoalProgress(org.id, progM[1], Number(progM[2]));
          if (!g) {
            this.send(org.id, event.chatJid, `${prefix} Goal ${progM[1]} not found.`, event.waMessageId);
            return true;
          }
          this.send(org.id, event.chatJid, `${prefix} 🎯 *${g.short_code}*: ${g.title}\n${renderProgressBar(g.progress_pct)} (${g.status})`, event.waMessageId);
          return true;
        }
        this.send(org.id, event.chatJid, `${prefix} Usage: /goal add <title> | <targetDate> OR /goal progress GL-1001 60`, event.waMessageId);
        return true;
      }

      // --- Task 25: /help, /status, /pause-ai, /resume-ai ---
      case 'help': {
        this.send(org.id, event.chatJid, HELP_CHEAT_SHEET(prefix, args || undefined), event.waMessageId);
        return true;
      }
      case 'status': {
        const [tasks, bills, focusActive] = await Promise.all([
          repo.listStaffTasks(org.id),
          repo.listRecurringBills(org.id),
          repo.hasActiveFocus(org.id),
        ]);
        const paused = this.isAiPaused(org.id);
        const lines = [
          `${prefix} 🖥️ *System Status (${org.name})*`,
          `• Gateway: Online (IST)`,
          `• AI Auto-Routing: ${paused ? '⏸️ Paused' : '🟢 Active'}`,
          `• Focus Mode: ${focusActive ? '🎯 Active' : 'Idle'}`,
          `• Open Delegated Tasks: ${tasks.length}`,
          `• Active Monthly Bills: ${bills.length}`,
        ];
        this.send(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
        return true;
      }
      case 'pause-ai': {
        const mins = Math.min(1440, Math.max(1, Number(args) || 60));
        this.aiPausedUntilByOrg.set(org.id, this.now().getTime() + mins * 60_000);
        this.send(org.id, event.chatJid, `${prefix} ⏸️ AI auto-replies paused for *${mins} minutes*. Use \`/resume-ai\` anytime.`, event.waMessageId);
        return true;
      }
      case 'resume-ai': {
        this.aiPausedUntilByOrg.delete(org.id);
        this.send(org.id, event.chatJid, `${prefix} ▶️ AI auto-replies resumed!`, event.waMessageId);
        return true;
      }
    }

    return false;
  }
}
