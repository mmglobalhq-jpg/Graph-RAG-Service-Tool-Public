import { NextResponse } from "next/server";

async function ping(url: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function GET() {
  const [ollama, sidecar] = await Promise.all([
    ping(`${process.env.OLLAMA_BASE_URL ?? "http://localhost:11434"}/api/tags`),
    ping(`${process.env.SIDECAR_URL ?? "http://localhost:8000"}/health`),
  ]);
  return NextResponse.json({ ollama, sidecar }, { status: 200 });
}
