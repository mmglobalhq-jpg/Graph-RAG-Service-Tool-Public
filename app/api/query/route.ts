import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/auth";
import { embed } from "@/lib/ingestion/embedder";
import { hybridSearch } from "@/lib/query/searcher";
import { expandGraph, DEFAULT_MAX_HOPS } from "@/lib/query/expander";
import { rerank } from "@/lib/query/reranker";
import { generate } from "@/lib/query/generator";
import type { ChunkRow } from "@/lib/query/searcher";

export async function POST(request: NextRequest) {
  if (!checkAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    query?: string;
    options?: { max_hops?: number; top_k?: number };
  };

  if (!body.query || typeof body.query !== "string" || body.query.trim() === "") {
    return NextResponse.json({ error: "Missing required field: query" }, { status: 400 });
  }

  const query = body.query.trim();
  const maxHops = body.options?.max_hops ?? DEFAULT_MAX_HOPS;
  const topK = body.options?.top_k ?? 5;

  try {
    // Embed query
    const queryEmbedding = await embed(query);

    // Hybrid search (vector + keyword)
    const vectorChunks = await hybridSearch(queryEmbedding, query, topK * 2);

    // Graph expansion
    const { chunks: graphChunks, entityNames } = await expandGraph(queryEmbedding, maxHops);

    // Merge and deduplicate
    const seen = new Set<string>(vectorChunks.map((c) => c.id));
    const mergedChunks: ChunkRow[] = [...vectorChunks];
    for (const chunk of graphChunks) {
      if (!seen.has(chunk.id)) {
        seen.add(chunk.id);
        mergedChunks.push(chunk);
      }
    }

    // Rerank (with graceful degradation if sidecar is down)
    const ranked = await rerank(query, mergedChunks, topK);

    // Generate answer
    const { answer, sources } = await generate(query, ranked);

    return NextResponse.json({
      answer,
      sources,
      debug: {
        vector_chunks: vectorChunks.length,
        graph_chunks: graphChunks.length,
        reranked_results: ranked.length,
        entities_used: entityNames,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[query] Pipeline failed:", message);
    return NextResponse.json(
      { error: "Query pipeline failed", detail: message },
      { status: 500 }
    );
  }
}
