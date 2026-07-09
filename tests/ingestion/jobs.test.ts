import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/client", () => ({
  supabase: {
    from: vi.fn(),
  },
}));

import { supabase } from "@/lib/supabase/client";
import { createJob, updateJob, getJob, type JobStatus } from "@/lib/jobs/status";

const mockFrom = vi.mocked(supabase.from);

function mockChain(returnVal: unknown) {
  const chain = {
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(returnVal),
  };
  mockFrom.mockReturnValue(chain as never);
  return chain;
}

beforeEach(() => vi.clearAllMocks());

describe("createJob", () => {
  it("inserts a job row and returns its id", async () => {
    const fakeJob = { id: "job-abc", status: "pending" };
    mockChain({ data: fakeJob, error: null });

    const id = await createJob({
      filename: "report.pdf",
      fileSize: 1024,
      docType: "pdf",
      storagePath: "job-abc/report.pdf",
    });

    expect(mockFrom).toHaveBeenCalledWith("jobs");
    expect(id).toBe("job-abc");
  });

  it("throws on insert error", async () => {
    mockChain({ data: null, error: { message: "constraint violation" } });
    await expect(
      createJob({ filename: "f.pdf", fileSize: 1, docType: "pdf", storagePath: "x" })
    ).rejects.toThrow("constraint violation");
  });
});

describe("updateJob", () => {
  it("updates status fields", async () => {
    const mockEq = vi.fn().mockResolvedValue({ error: null });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mockFrom.mockReturnValue({ update: mockUpdate } as never);

    await updateJob("job-abc", { status: "completed", document_id: "doc-1" });

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", document_id: "doc-1" })
    );
    expect(mockEq).toHaveBeenCalledWith("id", "job-abc");
  });

  it("throws on update error", async () => {
    const mockEq = vi.fn().mockResolvedValue({ error: { message: "update failed" } });
    const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
    mockFrom.mockReturnValue({ update: mockUpdate } as never);

    await expect(updateJob("job-abc", { status: "failed" })).rejects.toThrow("update failed");
  });

  it("throws when patch is empty", async () => {
    await expect(updateJob("job-abc", {})).rejects.toThrow("updateJob called with empty patch");
  });
});

describe("getJob", () => {
  it("returns job row", async () => {
    const fakeJob = { id: "job-abc", status: "processing" as JobStatus };
    mockChain({ data: fakeJob, error: null });

    const job = await getJob("job-abc");
    expect(job.id).toBe("job-abc");
    expect(job.status).toBe("processing");
  });

  it("throws if job not found", async () => {
    mockChain({ data: null, error: { message: "not found" } });
    await expect(getJob("missing")).rejects.toThrow("not found");
  });
});
