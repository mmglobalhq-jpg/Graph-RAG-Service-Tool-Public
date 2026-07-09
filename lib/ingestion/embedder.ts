import OpenAI from "openai";

export class EmbeddingDimensionError extends Error {
  constructor(got: number) {
    super(`Expected embedding dimension 768, got ${got}`);
    this.name = "EmbeddingDimensionError";
  }
}

function getClient(): OpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY not configured");
  // OpenRouter doesn't support embeddings — use OpenAI directly
  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? apiKey, baseURL: "https://api.openai.com/v1" });
}

export async function embed(text: string): Promise<number[]> {
  const client = getClient();
  const response = await client.embeddings.create({
    model: "text-embedding-3-small",
    input: text,
    dimensions: 768,
  });
  const embedding = response.data[0].embedding;
  if (embedding.length !== 768) {
    throw new EmbeddingDimensionError(embedding.length);
  }
  return embedding;
}

export async function embedBatch(texts: string[], concurrency = 4): Promise<number[][]> {
  const results: number[][] = [];
  for (let i = 0; i < texts.length; i += concurrency) {
    const batch = texts.slice(i, i + concurrency);
    const embeddings = await Promise.all(batch.map(embed));
    results.push(...embeddings);
  }
  return results;
}
