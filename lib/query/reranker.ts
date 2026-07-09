import type { ChunkRow } from "./searcher";

export interface RankedChunk extends ChunkRow {
  score: number;
}

export async function rerank(
  query: string,
  candidates: ChunkRow[],
  topK = 5
): Promise<RankedChunk[]> {
  if (candidates.length === 0) return [];

  const sidecarUrl = process.env.SIDECAR_URL ?? "http://localhost:8000";

  try {
    const res = await fetch(`${sidecarUrl}/rerank`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        candidates: candidates.map((c) => ({ id: c.id, content: c.content })),
        top_k: topK,
      }),
    });

    if (!res.ok) throw new Error(`Reranker returned ${res.status}`);

    const data = (await res.json()) as { ranked: { id: string; content: string; score: number }[] };
    const idToChunk = new Map(candidates.map((c) => [c.id, c]));
    return data.ranked
      .map((r) => ({ ...idToChunk.get(r.id)!, score: r.score }))
      .filter((r) => r.id != null);
  } catch (err) {
    console.warn("[reranker] Sidecar unavailable, falling back to vector order:", (err as Error).message);
    // Graceful degradation: return candidates sorted by insertion order (vector score order)
    return candidates.slice(0, topK).map((c, i) => ({ ...c, score: 1 - i * 0.01 }));
  }
}
