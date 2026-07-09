import { supabase } from "../supabase/client";
import type { ChunkRow } from "./searcher";

export const DEFAULT_MAX_HOPS = 2;

export interface GraphExpansionResult {
  chunks: ChunkRow[];
  entityIds: string[];
  entityNames: string[];
}

export async function expandGraph(
  queryEmbedding: number[],
  maxHops: number = DEFAULT_MAX_HOPS
): Promise<GraphExpansionResult> {
  // Find seed entity IDs via vector search
  const { data: seedEntities, error: seedError } = await supabase.rpc("search_entities_vector", {
    query_embedding: queryEmbedding,
    match_count: 10,
  });

  if (seedError || !seedEntities || (seedEntities as { id: string }[]).length === 0) {
    return { chunks: [], entityIds: [], entityNames: [] };
  }

  const seeds = seedEntities as { id: string; name: string }[];
  const seedIds = seeds.map((e) => e.id);
  const seedNames = seeds.map((e) => e.name);

  // Expand graph from seeds
  const { data: reachableData, error: expandError } = await supabase.rpc("expand_entity_graph", {
    seed_ids: seedIds,
    max_hops: maxHops,
  });

  if (expandError || !reachableData) {
    return { chunks: [], entityIds: seedIds, entityNames: seedNames };
  }

  const reachableIds = (reachableData as { entity_id: string }[]).map((r) => r.entity_id);
  const allEntityIds = [...new Set([...seedIds, ...reachableIds])];

  // Fetch chunks linked to all reachable entities
  const { data: chunkEntityRows, error: ceError } = await supabase
    .from("chunk_entities")
    .select("chunk_id")
    .in("entity_id", allEntityIds);

  if (ceError || !chunkEntityRows || chunkEntityRows.length === 0) {
    return { chunks: [], entityIds: allEntityIds, entityNames: seedNames };
  }

  const chunkIds = [...new Set((chunkEntityRows as { chunk_id: string }[]).map((r) => r.chunk_id))];

  const { data: chunks, error: chunksError } = await supabase
    .from("chunks")
    .select("*")
    .in("id", chunkIds)
    .eq("is_parent", false);

  if (chunksError) {
    return { chunks: [], entityIds: allEntityIds, entityNames: seedNames };
  }

  return {
    chunks: (chunks as ChunkRow[]) ?? [],
    entityIds: allEntityIds,
    entityNames: seedNames,
  };
}
