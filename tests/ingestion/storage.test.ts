import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock supabase before importing module under test
vi.mock("@/lib/supabase/client", () => ({
  supabase: {
    storage: {
      from: vi.fn(),
    },
  },
}));

import { supabase } from "@/lib/supabase/client";
import { uploadToStaging, downloadFromStaging, deleteFromStaging, stagingPath } from "@/lib/storage/ingest";

const mockFrom = vi.mocked(supabase.storage.from);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stagingPath", () => {
  it("returns {jobId}/{filename}", () => {
    expect(stagingPath("abc-123", "report.pdf")).toBe("abc-123/report.pdf");
  });
});

describe("uploadToStaging", () => {
  it("calls storage.from with ingest-staging bucket", async () => {
    const mockUpload = vi.fn().mockResolvedValue({ error: null });
    mockFrom.mockReturnValue({ upload: mockUpload } as never);

    const buf = Buffer.from("hello");
    await uploadToStaging("job-1", "file.pdf", buf, "application/pdf");

    expect(mockFrom).toHaveBeenCalledWith("ingest-staging");
    expect(mockUpload).toHaveBeenCalledWith(
      "job-1/file.pdf",
      buf,
      { contentType: "application/pdf", upsert: false }
    );
  });

  it("throws if upload returns an error", async () => {
    const mockUpload = vi.fn().mockResolvedValue({ error: { message: "quota exceeded" } });
    mockFrom.mockReturnValue({ upload: mockUpload } as never);

    await expect(
      uploadToStaging("job-1", "file.pdf", Buffer.from("x"), "application/pdf")
    ).rejects.toThrow("quota exceeded");
  });
});

describe("downloadFromStaging", () => {
  it("returns buffer from blob", async () => {
    const fakeBlob = new Blob(["content"]);
    const mockDownload = vi.fn().mockResolvedValue({ data: fakeBlob, error: null });
    mockFrom.mockReturnValue({ download: mockDownload } as never);

    const result = await downloadFromStaging("job-1", "file.pdf");
    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.toString()).toBe("content");
  });

  it("throws if download returns an error", async () => {
    const mockDownload = vi.fn().mockResolvedValue({ data: null, error: { message: "not found" } });
    mockFrom.mockReturnValue({ download: mockDownload } as never);

    await expect(downloadFromStaging("job-1", "file.pdf")).rejects.toThrow("not found");
  });
});

describe("deleteFromStaging", () => {
  it("removes the correct path", async () => {
    const mockRemove = vi.fn().mockResolvedValue({ error: null });
    mockFrom.mockReturnValue({ remove: mockRemove } as never);

    await deleteFromStaging("job-1", "file.pdf");
    expect(mockRemove).toHaveBeenCalledWith(["job-1/file.pdf"]);
  });
});
