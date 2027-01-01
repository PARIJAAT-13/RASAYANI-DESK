import type { SupabaseRepo } from '../db/supabase.js';

export interface DisambiguationResult {
  ambiguous: boolean;
  candidates: string[];
  cappedConfidence: number;
  questionText: string | null;
}

function formatCandidates(names: string[]): string {
  if (names.length === 2) {
    return `${names[0]} or ${names[1]}`;
  }
  const head = names.slice(0, -1).join(', ');
  const tail = names[names.length - 1];
  return `${head}, or ${tail}`;
}

/**
 * Checks whether a single-token entity name (e.g., "Ramesh") matches >= 2 distinct
 * full names in recent `ledger_records` for the org.
 */
export async function disambiguateEntityName(
  repo: Pick<SupabaseRepo, 'findMatchingEntityNames'>,
  params: {
    orgId: string;
    entityName: string | null;
    currentConfidence: number;
  }
): Promise<DisambiguationResult> {
  const { orgId, entityName, currentConfidence } = params;
  const trimmed = entityName?.trim() ?? '';

  // Only disambiguate single short tokens without spaces (e.g. "Ramesh")
  if (!trimmed || trimmed.includes(' ') || trimmed.length < 2) {
    return {
      ambiguous: false,
      candidates: [],
      cappedConfidence: currentConfidence,
      questionText: null,
    };
  }

  const matches = await repo.findMatchingEntityNames(orgId, trimmed);

  // Filter to distinct full names (preferring multi-word names, case-insensitive deduplicated)
  const seen = new Map<string, string>();
  for (const m of matches) {
    const clean = m.trim();
    const key = clean.toLowerCase();
    if (!clean || key === trimmed.toLowerCase()) continue;
    if (!seen.has(key)) {
      seen.set(key, clean);
    }
  }

  const candidates = Array.from(seen.values()).slice(0, 4);
  if (candidates.length >= 2) {
    return {
      ambiguous: true,
      candidates,
      cappedConfidence: Math.min(currentConfidence, 0.72),
      questionText: `[RD] Which ${trimmed} is this — ${formatCandidates(candidates)}?`,
    };
  }

  return {
    ambiguous: false,
    candidates: [],
    cappedConfidence: currentConfidence,
    questionText: null,
  };
}
