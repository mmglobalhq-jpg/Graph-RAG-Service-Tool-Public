import OpenAI from "openai";
import { supabase } from "../supabase/client";
import { embed } from "../ingestion/embedder";
import type { RankedChunk } from "./reranker";

export interface GenerationResult {
  answer: string;
  sources: string[];
}

function getClient(): OpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY not configured");
  return new OpenAI({ apiKey, baseURL: "https://openrouter.ai/api/v1" });
}

export async function generate(
  query: string,
  rankedChunks: RankedChunk[]
): Promise<GenerationResult> {
  if (rankedChunks.length === 0) {
    return { answer: "No relevant context found in the knowledge base.", sources: [] };
  }

  // Fetch parent chunks for richer context
  const parentIds = [...new Set(rankedChunks.map((c) => c.parent_id).filter(Boolean) as string[])];
  const { data: parentChunks } = parentIds.length > 0
    ? await supabase.from("chunks").select("id, content, document_id").in("id", parentIds)
    : { data: [] };

  // Fetch community summaries for additional context
  const queryEmbedding = await embed(query);
  const { data: communities } = await supabase.rpc("search_communities_vector", {
    query_embedding: queryEmbedding,
    match_count: 3,
  });

  // Assemble context string
  const contextParts: string[] = [];

  const allContextChunks = [
    ...(parentChunks ?? []) as { id: string; content: string; document_id: string }[],
    ...rankedChunks.map((c) => ({ id: c.id, content: c.content, document_id: c.document_id })),
  ];

  const seenDocIds = new Set<string>();
  for (const chunk of allContextChunks) {
    contextParts.push(`[Document: ${chunk.document_id}]\n${chunk.content}`);
    seenDocIds.add(chunk.document_id);
  }

  if (communities && (communities as { summary: string }[]).length > 0) {
    const communitySummaries = (communities as { summary: string }[])
      .map((c) => c.summary)
      .join("\n\n");
    contextParts.push(`[Community Context]\n${communitySummaries}`);
  }

  const context = contextParts.join("\n\n---\n\n");

  const systemPrompt = `You are a knowledge base assistant. Answer the user's question based strictly on the provided context.
For every fact you include in your answer, you MUST cite the document ID in the format [doc: <document_id>].
If the answer requires information from multiple documents, cite each one.
If the context does not contain enough information to answer, say so clearly.`;

  const client = getClient();
  const model = process.env.OPENROUTER_GENERATION_MODEL ?? "anthropic/claude-sonnet-4";

  const response = await client.chat.completions.create({
    model,
    max_tokens: 1024,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: `Context:\n${context}\n\nQuestion: ${query}` },
    ],
  });

  const answer = response.choices[0].message.content ?? "";

  // Extract cited document IDs from the answer
  const citedDocIds = [...answer.matchAll(/\[doc:\s*([a-f0-9-]{36})\]/gi)].map((m) => m[1]);
  const sources = citedDocIds.length > 0
    ? [...new Set(citedDocIds)]
    : [...seenDocIds];

  return { answer, sources };
}
