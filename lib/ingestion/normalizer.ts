import type { ExtractedEntity } from "./extractor";

export const FUZZY_THRESHOLD = 0.82;

export interface DBEntity {
  id: string;
  canonical_name: string;
  name: string;
  description: string | null;
  source_doc_ids: string[];
}

export interface NormalizedEntity {
  name: string;
  canonical_name: string;
  entity_type: string;
  description: string;
  isDuplicate: boolean;
  mergeTargetCanonical?: string;
  mergeTargetId?: string;
}

export function toCanonical(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, "_")
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function similarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

export function normalizeEntities(
  extracted: ExtractedEntity[],
  existingEntities: DBEntity[]
): NormalizedEntity[] {
  // Step 1: in-batch dedup by canonical name
  const batchMap = new Map<string, ExtractedEntity>();
  for (const entity of extracted) {
    const canonical = toCanonical(entity.name);
    const existing = batchMap.get(canonical);
    if (!existing || entity.description.length > existing.description.length) {
      batchMap.set(canonical, entity);
    }
  }

  const results: NormalizedEntity[] = [];

  for (const [canonical, entity] of batchMap) {
    // Step 2: exact DB match
    const exactMatch = existingEntities.find((e) => e.canonical_name === canonical);
    if (exactMatch) {
      results.push({
        name: entity.name,
        canonical_name: canonical,
        entity_type: entity.type,
        description: entity.description,
        isDuplicate: true,
        mergeTargetCanonical: exactMatch.canonical_name,
        mergeTargetId: exactMatch.id,
      });
      continue;
    }

    // Step 3: fuzzy match against existing canonical names
    let bestMatch: DBEntity | undefined;
    let bestScore = 0;
    for (const dbEntity of existingEntities) {
      const score = similarity(canonical, dbEntity.canonical_name);
      if (score >= FUZZY_THRESHOLD && score > bestScore) {
        bestScore = score;
        bestMatch = dbEntity;
      }
    }

    if (bestMatch) {
      results.push({
        name: entity.name,
        canonical_name: canonical,
        entity_type: entity.type,
        description: entity.description,
        isDuplicate: true,
        mergeTargetCanonical: bestMatch.canonical_name,
        mergeTargetId: bestMatch.id,
      });
    } else {
      results.push({
        name: entity.name,
        canonical_name: canonical,
        entity_type: entity.type,
        description: entity.description,
        isDuplicate: false,
      });
    }
  }

  return results;
}
