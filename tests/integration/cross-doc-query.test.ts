import { describe, it, expect, beforeAll } from "vitest";

/**
 * Integration test: requires live Supabase + Ollama + sidecar.
 * Run with: npx vitest run tests/integration/
 *
 * Fixtures: two short text docs both mentioning "Acme Corp"
 */

const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3000";
const API_KEY = process.env.API_SECRET_KEY ?? "";

async function ingestText(content: string, filename: string): Promise<string> {
  const fileBase64 = Buffer.from(content).toString("base64");
  const res = await fetch(`${BASE_URL}/api/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({ file: fileBase64, filename }),
  });
  if (!res.ok) throw new Error(`Ingest failed: ${res.status} ${await res.text()}`);
  const { job_id } = (await res.json()) as { job_id: string };

  // Poll until terminal state (max 3 minutes)
  const deadline = Date.now() + 3 * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const poll = await fetch(`${BASE_URL}/api/jobs/${job_id}`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    if (!poll.ok) throw new Error(`Job poll failed: ${poll.status}`);
    const job = (await poll.json()) as { status: string; document_id: string | null; error: string | null };
    if (job.status === "completed") {
      if (!job.document_id) throw new Error("Job completed but document_id is null");
      return job.document_id;
    }
    if (job.status === "failed") {
      throw new Error(`Ingest job failed: ${job.error}`);
    }
  }
  throw new Error("Ingest job timed out after 3 minutes");
}

describe.skipIf(!process.env.INTEGRATION_TESTS)(
  "Cross-document query with graph expansion",
  () => {
    let docIdA: string;
    let docIdB: string;

    beforeAll(async () => {
      docIdA = await ingestText(
        "Acme Corp is a technology company founded in 1990. It specializes in enterprise software.",
        "doc-a.txt"
      );
      docIdB = await ingestText(
        "Acme Corp reported record revenues in Q3 2024. The CEO stated growth was driven by cloud products.",
        "doc-b.txt"
      );
    }, 240_000);

    it("AC-4: query returns both document IDs in sources", async () => {
      const res = await fetch(`${BASE_URL}/api/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({ query: "Tell me about Acme Corp" }),
      });
      expect(res.ok).toBe(true);
      const data = (await res.json()) as { sources: string[]; debug: { graph_chunks: number; vector_chunks: number } };
      expect(data.sources).toContain(docIdA);
      expect(data.sources).toContain(docIdB);
    }, 60_000);

    it("AC-5: debug.graph_chunks > 0 when entity matches graph", async () => {
      const res = await fetch(`${BASE_URL}/api/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({ query: "Tell me about Acme Corp" }),
      });
      const data = (await res.json()) as { debug: { graph_chunks: number } };
      expect(data.debug.graph_chunks).toBeGreaterThan(0);
    }, 60_000);

    it("AC-6: debug.vector_chunks > 0 for any query against non-empty KB", async () => {
      const res = await fetch(`${BASE_URL}/api/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({ query: "enterprise software" }),
      });
      const data = (await res.json()) as { debug: { vector_chunks: number } };
      expect(data.debug.vector_chunks).toBeGreaterThan(0);
    }, 60_000);
  }
);
