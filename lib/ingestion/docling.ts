export async function parseDocument(
  fileBuffer: Buffer,
  filename: string
): Promise<{ markdown: string; metadata: Record<string, unknown> }> {
  const base64 = fileBuffer.toString("base64");
  const sidecarUrl = process.env.SIDECAR_URL ?? "http://localhost:8000";
  const res = await fetch(`${sidecarUrl}/parse`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_base64: base64, filename }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Docling parse failed (${res.status}): ${body || res.statusText}`);
  }
  return res.json() as Promise<{ markdown: string; metadata: Record<string, unknown> }>;
}
