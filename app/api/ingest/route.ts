import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/auth";
import { uploadToStaging, stagingPath } from "@/lib/storage/ingest";
import { createJob } from "@/lib/jobs/status";
import { processJob } from "@/lib/jobs/processor";
import { supabase } from "@/lib/supabase/client";

export const runtime = "nodejs";

const SUPPORTED_TYPES = ["pdf", "docx", "xlsx", "csv", "pptx", "html", "htm", "md", "txt"] as const;
type DocType = (typeof SUPPORTED_TYPES)[number];
const MAX_FILE_SIZE = 250 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  pdf:  "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  html: "text/html",
  htm:  "text/html",
  md:   "text/markdown",
  txt:  "text/plain",
  csv:  "text/csv",
};

function getDocType(filename: string): DocType | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return (SUPPORTED_TYPES as readonly string[]).includes(ext) ? (ext as DocType) : null;
}

function getMimeType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

export async function POST(request: NextRequest) {
  if (!checkAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let fileBuffer: Buffer;
  let filename: string;
  let contentType: string;

  const ct = request.headers.get("content-type") ?? "";

  if (ct.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Missing required field: file" }, { status: 400 });
    }
    filename = file.name;  // used for extension detection and storage path
    contentType = getMimeType(filename);
    fileBuffer = Buffer.from(await file.arrayBuffer());
  } else if (ct.includes("application/json")) {
    const body = (await request.json()) as { file?: string; filename?: string; title?: string };
    if (!body.file || !body.filename) {
      return NextResponse.json({ error: "Missing required fields: file, filename" }, { status: 400 });
    }
    filename = body.filename;  // used for extension detection and storage path
    // title (body.title) is ignored here — processor uses filename for document title
    contentType = getMimeType(filename);
    fileBuffer = Buffer.from(body.file, "base64");
  } else {
    return NextResponse.json(
      { error: "Content-Type must be multipart/form-data or application/json" },
      { status: 400 }
    );
  }

  if (fileBuffer.length > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: `File too large. Maximum size is ${MAX_FILE_SIZE / 1024 / 1024}MB` },
      { status: 413 }
    );
  }

  const docType = getDocType(filename);
  if (!docType) {
    return NextResponse.json(
      { error: `Unsupported file type. Accepted: ${SUPPORTED_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  try {
    // Create job first to get the real UUID
    const jobId = await createJob({
      filename,
      fileSize: fileBuffer.length,
      docType,
      storagePath: "",
    });

    // Upload to staging using the real job ID
    await uploadToStaging(jobId, filename, fileBuffer, contentType);

    // Update job with actual storage path
    const { error: pathUpdateError } = await supabase
      .from("jobs")
      .update({ storage_path: stagingPath(jobId, filename) })
      .eq("id", jobId);
    if (pathUpdateError) {
      console.warn(`[ingest] Failed to update storage_path for job ${jobId}:`, pathUpdateError.message);
    }

    // Fire background processing — do NOT await
    processJob({ jobId, filename, docType }).catch((err) =>
      console.error(`[ingest] Unhandled processor error for job ${jobId}:`, err)
    );

    return NextResponse.json({ job_id: jobId, status: "pending" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Failed to queue ingest job", detail: message }, { status: 500 });
  }
}
