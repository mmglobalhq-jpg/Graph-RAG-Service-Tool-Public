import { supabase } from "@/lib/supabase/client";

export type JobStatus = "pending" | "processing" | "completed" | "failed";

export interface JobRow {
  id: string;
  status: JobStatus;
  filename: string;
  file_size: number | null;
  doc_type: string | null;
  storage_path: string | null;
  document_id: string | null;
  error: string | null;
  progress: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface CreateJobParams {
  filename: string;
  fileSize: number;
  docType: string;
  storagePath: string;
}

export async function createJob(params: CreateJobParams): Promise<string> {
  const { data, error } = await supabase
    .from("jobs")
    .insert({
      filename: params.filename,
      file_size: params.fileSize,
      doc_type: params.docType,
      storage_path: params.storagePath,
      status: "pending",
    })
    .select("id")
    .single();

  if (error || !data) throw new Error(error?.message ?? "Failed to create job");
  return (data as { id: string }).id;
}

export async function updateJob(
  jobId: string,
  patch: Partial<Omit<JobRow, "id" | "created_at" | "updated_at">>
): Promise<void> {
  if (Object.keys(patch).length === 0) throw new Error("updateJob called with empty patch");
  const { error } = await supabase
    .from("jobs")
    .update(patch)
    .eq("id", jobId);
  if (error) throw new Error(error.message);
}

export async function getJob(jobId: string): Promise<JobRow> {
  const { data, error } = await supabase
    .from("jobs")
    .select("*")
    .eq("id", jobId)
    .single();
  if (error || !data) throw new Error(error?.message ?? "Job not found");
  return data as JobRow;
}
