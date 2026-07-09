import OpenAI from "openai";

export interface ExtractedEntity {
  name: string;
  type: "PERSON" | "ORG" | "CONCEPT" | "REGULATION" | "PRODUCT" | "EVENT" | "OTHER";
  description: string;
}

export interface ExtractedRelationship {
  source: string;
  target: string;
  type: string;
  confidence: number;
  context: string;
}

export interface ExtractionResult {
  entities: ExtractedEntity[];
  relationships: ExtractedRelationship[];
  source: "local" | "api";
}

const SYSTEM_PROMPT = `You extract entities and relationships from text for a knowledge graph.
Respond ONLY with valid JSON. No prose, no markdown fences.

Schema:
{
  "entities": [
    { "name": "string", "type": "PERSON|ORG|CONCEPT|REGULATION|PRODUCT|EVENT|OTHER", "description": "string" }
  ],
  "relationships": [
    { "source": "string", "target": "string", "type": "string", "confidence": 0.95, "context": "string" }
  ]
}

Rules:
- Only extract entities explicitly present in the text
- Only include relationships with confidence >= 0.6
- description must be specific to this context`;

function isValidResult(obj: unknown): obj is { entities: ExtractedEntity[]; relationships: ExtractedRelationship[] } {
  if (!obj || typeof obj !== "object") return false;
  const o = obj as Record<string, unknown>;
  return Array.isArray(o.entities) && Array.isArray(o.relationships);
}

function getClient(): OpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY not configured");
  return new OpenAI({ apiKey, baseURL: "https://openrouter.ai/api/v1" });
}

export async function extractEntities(chunk: string): Promise<ExtractionResult> {
  const client = getClient();
  const model = process.env.OPENROUTER_MODEL ?? "qwen/qwen3-4b";

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Extract entities and relationships:\n\n${chunk}` },
    ],
    temperature: 0.1,
    response_format: { type: "json_object" },
  });

  const content = response.choices[0].message.content ?? "";
  const parsed: unknown = JSON.parse(content.replace(/```json|```/g, "").trim());
  if (!isValidResult(parsed)) throw new Error("Invalid schema from OpenRouter model");
  console.info("[extractor] routing: api");
  return { ...parsed, source: "api" };
}
