import { supabase } from "@/lib/supabase/client";

const BUCKET = "ingest-staging";

export function stagingPath(jobId: string, filename: string): string {
  return `${jobId}/${filename}`;
}

export async function uploadToStaging(
  jobId: string,
  filename: string,
  data: Buffer,
  contentType: string
): Promise<void> {
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(stagingPath(jobId, filename), data, { contentType, upsert: false });
  if (error) throw new Error(error.message);
}

export async function downloadFromStaging(jobId: string, filename: string): Promise<Buffer> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .download(stagingPath(jobId, filename));
  if (error || !data) throw new Error(error?.message ?? "Download returned no data");
  return Buffer.from(await data.arrayBuffer());
}

export async function deleteFromStaging(jobId: string, filename: string): Promise<void> {
  const { error } = await supabase.storage
    .from(BUCKET)
    .remove([stagingPath(jobId, filename)]);
  if (error) throw new Error(error.message);
}
