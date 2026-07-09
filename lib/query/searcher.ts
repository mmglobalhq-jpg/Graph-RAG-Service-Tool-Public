import { supabase } from "../supabase/client";

export interface ChunkRow {
  id: string;
  document_id: string;
  parent_id: string | null;
  content: string;
  embedding: number[] | null;
  chunk_index: number;
  is_parent: boolean;
  token_count: number | null;
}

export async function hybridSearch(
  queryEmbedding: number[],
  queryText: string,
  topK = 10
): Promise<ChunkRow[]> {
  const [vectorResult, keywordResult] = await Promise.all([
    // Vector search via SQL function
    supabase.rpc("search_chunks_vector", {
      query_embedding: queryEmbedding,
      match_count: topK,
    }),
    // Keyword search via pg_trgm similarity on chunks.content
    supabase
      .from("chunks")
      .select("*")
      .eq("is_parent", false)
      .textSearch("content", queryText.split(" ").join(" | "), {
        type: "websearch",
        config: "english",
      })
      .limit(topK),
  ]);

  const vectorChunks: ChunkRow[] = (vectorResult.data as ChunkRow[] | null) ?? [];
  const keywordChunks: ChunkRow[] = (keywordResult.data as ChunkRow[] | null) ?? [];

  // Merge and deduplicate by chunk ID
  const seen = new Set<string>();
  const merged: ChunkRow[] = [];
  for (const chunk of [...vectorChunks, ...keywordChunks]) {
    if (!seen.has(chunk.id)) {
      seen.add(chunk.id);
      merged.push(chunk);
    }
  }

  return merged;
}
