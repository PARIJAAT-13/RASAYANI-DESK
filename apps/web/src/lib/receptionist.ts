import {
  GeminiReceptionistClient,
  MetaCloudClient,
  ReceptionistOrchestrator,
  SupabaseReceptionistRepository,
  enqueuePrivacySafeStaffAlert,
  type ReceptionistHookEvent,
} from '@rasayani/receptionist';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from './supabase';

const globalForReceptionist = globalThis as typeof globalThis & {
  __rasayaniReceptionist?: ReceptionistOrchestrator;
  __rasayaniReceptionistFingerprint?: string;
};

function parseBurstBufferMs(rawValue: string | undefined): number {
  const raw = Number(rawValue ?? '7000');
  if (!Number.isFinite(raw) || raw < 1000) return 7000;
  return Math.min(raw, 15000);
}

export async function getResolvedMetaAndGeminiConfig(orgId: string): Promise<{
  values: Record<string, string>;
}> {
  if (!isSupabaseConfigured()) {
    return {
      values: {
        META_WA_PHONE_NUMBER_ID: (process.env.META_WA_PHONE_NUMBER_ID ?? '').trim(),
        META_WA_ACCESS_TOKEN: (process.env.META_WA_ACCESS_TOKEN ?? '').trim(),
        META_WA_VERIFY_TOKEN: (process.env.META_WA_VERIFY_TOKEN ?? '').trim(),
        META_APP_SECRET: (process.env.META_APP_SECRET ?? '').trim(),
        META_GRAPH_API_VERSION: (process.env.META_GRAPH_API_VERSION ?? 'v21.0').trim(),
        RECEPTIONIST_BURST_BUFFER_MS: (process.env.RECEPTIONIST_BURST_BUFFER_MS ?? '7000').trim(),
        GEMINI_API_KEY: (process.env.GEMINI_API_KEY ?? '').trim(),
        GEMINI_MODEL: (process.env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim(),
      },
    };
  }

  const supabase = createServerSupabaseClient();
  const resolved = await resolveIntegrationConfig(
    orgId,
    supabase as unknown as IntegrationDbLike
  );
  return { values: resolved.values };
}

export async function getMetaCloudClientAsync(
  orgId = getOrgId()
): Promise<MetaCloudClient> {
  const { values } = await getResolvedMetaAndGeminiConfig(orgId);
  return new MetaCloudClient({
    phoneNumberId: values.META_WA_PHONE_NUMBER_ID,
    accessToken: values.META_WA_ACCESS_TOKEN,
    graphApiVersion: values.META_GRAPH_API_VERSION || 'v21.0',
  });
}

export async function getReceptionistOrchestratorAsync(
  orgId = getOrgId()
): Promise<ReceptionistOrchestrator> {
  const { values } = await getResolvedMetaAndGeminiConfig(orgId);

  const phoneNumberId = values.META_WA_PHONE_NUMBER_ID ?? '';
  const accessToken = values.META_WA_ACCESS_TOKEN ?? '';
  const graphApiVersion = values.META_GRAPH_API_VERSION || 'v21.0';
  const burstBufferMs = parseBurstBufferMs(values.RECEPTIONIST_BURST_BUFFER_MS);
  const geminiApiKey = (values.GEMINI_API_KEY ?? '').trim();
  const geminiModel = (values.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();

  const fingerprint = JSON.stringify({
    orgId,
    phoneNumberId,
    accessToken,
    graphApiVersion,
    burstBufferMs,
    geminiApiKey,
    geminiModel,
  });

  if (
    globalForReceptionist.__rasayaniReceptionist &&
    globalForReceptionist.__rasayaniReceptionistFingerprint === fingerprint
  ) {
    return globalForReceptionist.__rasayaniReceptionist;
  }

  const supabase = createServerSupabaseClient();
  const repository = new SupabaseReceptionistRepository(supabase);

  const metaClient = new MetaCloudClient({
    phoneNumberId,
    accessToken,
    graphApiVersion,
  });

  const llm = geminiApiKey
    ? new GeminiReceptionistClient(geminiApiKey, geminiModel)
    : null;

  const onReceptionistEscalationOrBooking = async (
    event: ReceptionistHookEvent
  ): Promise<void> => {
    await enqueuePrivacySafeStaffAlert(repository, event);
  };

  const orchestrator = new ReceptionistOrchestrator({
    repository,
    metaClient,
    llm,
    geminiApiKey: geminiApiKey || undefined,
    geminiModel,
    burstBufferMs,
    onReceptionistEscalationOrBooking,
  });

  globalForReceptionist.__rasayaniReceptionist = orchestrator;
  globalForReceptionist.__rasayaniReceptionistFingerprint = fingerprint;
  return orchestrator;
}
