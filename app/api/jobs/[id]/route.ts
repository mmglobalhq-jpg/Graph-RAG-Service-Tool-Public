import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/auth";
import { getJob } from "@/lib/jobs/status";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!checkAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const job = await getJob(params.id);
    return NextResponse.json(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      message.toLowerCase().includes("not found") ||
      message.toLowerCase().includes("no rows") ||
      message.toLowerCase().includes("multiple (or no) rows") ||
      message.toLowerCase().includes("cannot coerce the result to a single json object") ||
      message.toLowerCase().includes("invalid input syntax for type uuid")
    ) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    return NextResponse.json({ error: "Failed to fetch job", detail: message }, { status: 500 });
  }
}
