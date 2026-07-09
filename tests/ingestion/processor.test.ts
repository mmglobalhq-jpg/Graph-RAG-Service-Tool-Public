import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock("@/lib/storage/ingest", () => ({
  downloadFromStaging: vi.fn(),
  deleteFromStaging: vi.fn(),
}));
vi.mock("@/lib/jobs/status", () => ({
  updateJob: vi.fn(),
}));
vi.mock("@/lib/ingestion/docling", () => ({
  parseDocument: vi.fn(),
}));
vi.mock("@/lib/ingestion/chunker", () => ({
  chunkDocument: vi.fn(),
}));
vi.mock("@/lib/ingestion/embedder", () => ({
  embedBatch: vi.fn(),
}));
vi.mock("@/lib/ingestion/extractor", () => ({
  extractEntities: vi.fn(),
}));
vi.mock("@/lib/ingestion/normalizer", () => ({
  normalizeEntities: vi.fn(),
}));
vi.mock("@/lib/ingestion/linker", () => ({
  linkEntities: vi.fn(),
}));

import { downloadFromStaging, deleteFromStaging } from "@/lib/storage/ingest";
import { updateJob } from "@/lib/jobs/status";
import { parseDocument } from "@/lib/ingestion/docling";
import { chunkDocument } from "@/lib/ingestion/chunker";
import { embedBatch } from "@/lib/ingestion/embedder";
import { extractEntities } from "@/lib/ingestion/extractor";
import { normalizeEntities } from "@/lib/ingestion/normalizer";
import { linkEntities } from "@/lib/ingestion/linker";
import { supabase } from "@/lib/supabase/client";
import { processJob } from "@/lib/jobs/processor";

const mockDownload = vi.mocked(downloadFromStaging);
const mockDelete = vi.mocked(deleteFromStaging);
const mockUpdateJob = vi.mocked(updateJob);
const mockParse = vi.mocked(parseDocument);
const mockChunk = vi.mocked(chunkDocument);
const mockEmbed = vi.mocked(embedBatch);
const mockExtract = vi.mocked(extractEntities);
const mockNormalize = vi.mocked(normalizeEntities);
const mockLink = vi.mocked(linkEntities);
const mockFrom = vi.mocked(supabase.from);

function makeInsertChain(returnData: unknown) {
  const chain = {
    insert: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: returnData, error: null }),
  };
  return chain;
}

function makeSelectChain(returnData: unknown) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: returnData, error: null }),
    contains: vi.fn().mockResolvedValue({ data: returnData, error: null }),
    in: vi.fn().mockReturnThis(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDownload.mockResolvedValue(Buffer.from("file content"));
  mockParse.mockResolvedValue({ markdown: "Some text", metadata: {} });
  mockChunk.mockReturnValue({
    parents: [{ content: "Parent", chunkIndex: 0, tokenCount: 10, isParent: true }],
    children: [{ content: "Child", chunkIndex: 0, parentIndex: 0, tokenCount: 5, isParent: false }],
  });
  mockEmbed.mockResolvedValue([[0.1, 0.2], [0.3, 0.4]]);
  mockExtract.mockResolvedValue({ entities: [], relationships: [], source: "api" });
  mockNormalize.mockReturnValue([]);
  mockLink.mockResolvedValue(0);
  mockDelete.mockResolvedValue(undefined);
  mockUpdateJob.mockResolvedValue(undefined);
});

describe("processJob", () => {
  it("sets status to processing then completed on success", async () => {
    mockFrom
      .mockReturnValueOnce(makeSelectChain([]) as never)  // entities select
      .mockReturnValueOnce(makeInsertChain({ id: "doc-1" }) as never)  // documents insert
      .mockReturnValueOnce({ insert: vi.fn().mockReturnThis(), select: vi.fn().mockResolvedValue({ data: [{ id: "c1", chunk_index: 0 }], error: null }) } as never)  // parent chunks
      .mockReturnValueOnce({ insert: vi.fn().mockReturnThis(), select: vi.fn().mockResolvedValue({ data: [{ id: "c2", chunk_index: 0 }], error: null }) } as never); // child chunks

    await processJob({
      jobId: "job-1",
      filename: "report.pdf",
      docType: "pdf",
    });

    expect(mockUpdateJob).toHaveBeenCalledWith("job-1", expect.objectContaining({ status: "processing" }));
    expect(mockUpdateJob).toHaveBeenCalledWith("job-1", expect.objectContaining({ status: "completed" }));
    expect(mockDelete).toHaveBeenCalledWith("job-1", "report.pdf");
    expect(mockLink).toHaveBeenCalledWith("doc-1");
  });

  it("sets status to failed and still deletes file on error", async () => {
    mockDownload.mockRejectedValue(new Error("storage error"));

    await processJob({ jobId: "job-1", filename: "report.pdf", docType: "pdf" });

    expect(mockUpdateJob).toHaveBeenCalledWith(
      "job-1",
      expect.objectContaining({ status: "failed", error: "storage error" })
    );
    expect(mockDelete).toHaveBeenCalledWith("job-1", "report.pdf");
  });
});
