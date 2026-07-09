# Async Ingest Pipeline + Parser Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the synchronous ingest endpoint with an async pipeline that stores files temporarily in Supabase Storage, processes them in the background, and exposes a polling endpoint — while also adding full parser support for HTML, XLSX, CSV, PPTX, and scanned PDFs (via Docling OCR).

**Architecture:** The `POST /api/ingest` endpoint validates the file, uploads it to a private Supabase Storage bucket (`ingest-staging`), creates a `jobs` row, fires background processing without awaiting, and returns `{job_id}` immediately. The background processor runs the full parse → chunk → embed → extract → DB write pipeline, updates job status as it goes, and deletes the file from storage when done (success or failure). A new `GET /api/jobs/[id]` endpoint lets clients poll status.

**Tech Stack:** Next.js 14 App Router (Node.js runtime), TypeScript strict, Supabase JS v2 (Storage + PostgREST), OpenAI embeddings, OpenRouter LLM, Python FastAPI sidecar (pypdf, python-docx, beautifulsoup4, openpyxl, python-pptx, docling)

**Important constraint:** The Supabase MCP in this environment is connected to a **different** project than the app. Never use MCP `execute_sql` or `apply_migration` for schema changes. Instead use the management API: `POST https://api.supabase.com/v1/projects/<YOUR_PROJECT_REF>/database/query` with `Authorization: Bearer sbp_<YOUR_SUPABASE_ACCESS_TOKEN>`.

---

## File Map

| Action | Path | Responsibility |
|--------|------|---------------|
| **Create** | `lib/jobs/status.ts` | Read/write job rows in Supabase |
| **Create** | `lib/storage/ingest.ts` | Upload / download / delete from `ingest-staging` bucket |
| **Create** | `lib/jobs/processor.ts` | Full async pipeline (parse → chunk → embed → extract → DB write) |
| **Create** | `app/api/jobs/[id]/route.ts` | GET status polling endpoint |
| **Modify** | `app/api/ingest/route.ts` | Thin: validate → upload → create job → fire background → return |
| **Modify** | `lib/supabase/schema.sql` | Add `jobs` table DDL + grant |
| **Modify** | `sidecar/main.py` | Add HTML, XLSX, CSV, PPTX parsers; wire Docling OCR fallback |
| **Modify** | `sidecar/requirements.txt` | Add beautifulsoup4, openpyxl, python-pptx |
| **Create** | `tests/ingestion/jobs.test.ts` | Unit tests for status helpers |
| **Create** | `tests/ingestion/storage.test.ts` | Unit tests for storage helpers |
| **Create** | `tests/ingestion/processor.test.ts` | Unit tests for processor stages |

---

## Task 1: Provision Supabase Storage bucket + jobs table

**Files:**
- Modify: `lib/supabase/schema.sql`

The MCP is on the wrong project — run all SQL via `curl` against the management API.

- [ ] **Step 1: Create the `ingest-staging` storage bucket**

```bash
curl -s -X POST \
  "https://api.supabase.com/v1/projects/<YOUR_PROJECT_REF>/storage/buckets" \
  -H "Authorization: Bearer sbp_<YOUR_SUPABASE_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "ingest-staging",
    "name": "ingest-staging",
    "public": false,
    "file_size_limit": 268435456,
    "allowed_mime_types": [
      "application/pdf",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "text/html",
      "text/markdown",
      "text/plain",
      "text/csv"
    ]
  }'
```

Expected: `{"name":"ingest-staging"}` (or 409 if already exists — both are fine).

- [ ] **Step 2: Create `jobs` table + grant via management API**

```bash
curl -s -X POST \
  "https://api.supabase.com/v1/projects/<YOUR_PROJECT_REF>/database/query" \
  -H "Authorization: Bearer sbp_<YOUR_SUPABASE_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "create table if not exists public.jobs (id uuid primary key default gen_random_uuid(), status text not null default '\''pending'\'', filename text not null, file_size bigint, doc_type text, storage_path text, document_id uuid references public.documents(id) on delete set null, error text, progress jsonb default '\''{}\'\'', created_at timestamptz default now(), updated_at timestamptz default now()); grant all on table public.jobs to anon, authenticated, service_role;"
  }'
```

Expected: `[]`

- [ ] **Step 3: Verify via REST**

```bash
curl -s "https://<YOUR_PROJECT_REF>.supabase.co/rest/v1/jobs?limit=1" \
  -H "apikey: <YOUR_SUPABASE_SERVICE_ROLE_KEY>" \
  -H "Authorization: Bearer <YOUR_SUPABASE_SERVICE_ROLE_KEY>"
```

Expected: `[]` (empty array — table exists and is accessible).

- [ ] **Step 4: Update schema.sql with jobs table + grant**

Add to `lib/supabase/schema.sql` after the `communities` table section:

```sql
create table if not exists jobs (
  id           uuid primary key default gen_random_uuid(),
  status       text not null default 'pending',
  filename     text not null,
  file_size    bigint,
  doc_type     text,
  storage_path text,
  document_id  uuid references documents(id) on delete set null,
  error        text,
  progress     jsonb default '{}',
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);
grant all on table public.jobs to anon, authenticated, service_role;
```

- [ ] **Step 5: Commit**

```bash
git add lib/supabase/schema.sql
git commit -m "feat: add jobs table and ingest-staging storage bucket"
```

---

## Task 2: Track 2 — Sidecar parser fixes

**Files:**
- Modify: `sidecar/main.py`
- Modify: `sidecar/requirements.txt`

- [ ] **Step 1: Install new parser dependencies into sidecar venv**

```bash
cd "/Users/heathmaxwell/Projects/RAG Tool/sidecar"
.venv/bin/pip install beautifulsoup4 openpyxl python-pptx lxml -q
```

Expected: packages install without errors.

- [ ] **Step 2: Update `sidecar/requirements.txt`**

```
fastapi
uvicorn
docling
sentence-transformers
python-docx
beautifulsoup4
openpyxl
python-pptx
lxml
```

- [ ] **Step 3: Replace the parse routing block in `sidecar/main.py`**

Find the `@app.post("/parse", ...)` handler and the helper functions, replace entirely with:

```python
def _parse_pdf(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    # Try pypdf first (fast, text-based PDFs)
    try:
        import pypdf
        import io
        reader = pypdf.PdfReader(io.BytesIO(file_bytes))
        pages = [page.extract_text() or "" for page in reader.pages]
        text = "\n\n".join(p.strip() for p in pages if p.strip())
        if text.strip():
            return text, {"page_count": len(reader.pages), "title": filename, "ocr": False}
    except ImportError:
        pass

    # Fallback: Docling (handles scanned PDFs via OCR)
    try:
        from docling.document_converter import DocumentConverter
        suffix = os.path.splitext(filename)[1] or ".pdf"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
            f.write(file_bytes)
            tmp_path = f.name
        try:
            result = DocumentConverter().convert(tmp_path)
            md = result.document.export_to_markdown()
            meta = {
                "page_count": getattr(result.document, "page_count", None),
                "title": getattr(result.document, "title", filename),
                "ocr": True,
            }
            return md, meta
        finally:
            os.unlink(tmp_path)
    except ImportError:
        pass

    raise RuntimeError("No PDF parser available — install pypdf or docling")


def _parse_docx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    from docx import Document
    doc = Document(io.BytesIO(file_bytes))
    paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
    markdown = "\n\n".join(paragraphs)
    return markdown, {"title": filename, "paragraph_count": len(paragraphs)}


def _parse_html(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(file_bytes.decode("utf-8", errors="replace"), "lxml")
    for tag in soup(["script", "style", "nav", "footer", "header"]):
        tag.decompose()
    text = soup.get_text(separator="\n")
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    return "\n\n".join(lines), {"title": filename}


def _parse_xlsx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(file_bytes), read_only=True, data_only=True)
    sections = []
    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) if c is not None else "" for c in row]
            if any(c.strip() for c in cells):
                rows.append("| " + " | ".join(cells) + " |")
        if rows:
            sections.append(f"## {sheet_name}\n\n" + "\n".join(rows))
    return "\n\n".join(sections), {"title": filename, "sheet_count": len(wb.sheetnames)}


def _parse_csv(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    import csv
    text = file_bytes.decode("utf-8", errors="replace")
    reader = csv.reader(io.StringIO(text))
    rows = ["| " + " | ".join(row) + " |" for row in reader if any(c.strip() for c in row)]
    return "\n".join(rows), {"title": filename, "row_count": len(rows)}


def _parse_pptx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    from pptx import Presentation
    prs = Presentation(io.BytesIO(file_bytes))
    slides = []
    for i, slide in enumerate(prs.slides, 1):
        texts = []
        for shape in slide.shapes:
            if hasattr(shape, "text") and shape.text.strip():
                texts.append(shape.text.strip())
        if texts:
            slides.append(f"## Slide {i}\n\n" + "\n\n".join(texts))
    return "\n\n".join(slides), {"title": filename, "slide_count": len(prs.slides)}


def _parse_text(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    text = file_bytes.decode("utf-8", errors="replace")
    return text, {"title": filename}


@app.post("/parse", response_model=ParseResponse)
async def parse_document(req: ParseRequest):
    file_bytes = base64.b64decode(req.file_base64)
    ext = os.path.splitext(req.filename)[1].lower()
    dispatch = {
        ".pdf":  _parse_pdf,
        ".docx": _parse_docx,
        ".html": _parse_html,
        ".htm":  _parse_html,
        ".xlsx": _parse_xlsx,
        ".csv":  _parse_csv,
        ".pptx": _parse_pptx,
        ".md":   _parse_text,
        ".txt":  _parse_text,
    }
    parser = dispatch.get(ext, _parse_text)
    markdown, metadata = parser(file_bytes, req.filename)
    return ParseResponse(markdown=markdown, metadata=metadata)
```

- [ ] **Step 4: Verify sidecar hot-reloads and test each parser**

```bash
# Test HTML
echo '<html><body><h1>Hello</h1><p>World</p></body></html>' | base64 | tr -d '\n' > /tmp/test.b64
curl -s -X POST http://localhost:8000/parse \
  -H "Content-Type: application/json" \
  -d "{\"file_base64\": \"$(cat /tmp/test.b64)\", \"filename\": \"test.html\"}" | python3 -m json.tool

# Test CSV
echo "name,age\nAlice,30\nBob,25" | base64 | tr -d '\n' > /tmp/test.b64
curl -s -X POST http://localhost:8000/parse \
  -H "Content-Type: application/json" \
  -d "{\"file_base64\": \"$(cat /tmp/test.b64)\", \"filename\": \"test.csv\"}" | python3 -m json.tool
```

Expected: `{"markdown": "...", "metadata": {...}}` with clean text (no markup tags).

- [ ] **Step 5: Commit**

```bash
git add sidecar/main.py sidecar/requirements.txt
git commit -m "feat: add HTML, XLSX, CSV, PPTX parsers + Docling OCR fallback to sidecar"
```

---

## Task 3: Storage helpers

**Files:**
- Create: `lib/storage/ingest.ts`
- Create: `tests/ingestion/storage.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/ingestion/storage.test.ts`:

```typescript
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
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
cd "/Users/heathmaxwell/Projects/RAG Tool"
npx vitest run tests/ingestion/storage.test.ts
```

Expected: FAIL — `Cannot find module '@/lib/storage/ingest'`

- [ ] **Step 3: Create `lib/storage/ingest.ts`**

```typescript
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
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
npx vitest run tests/ingestion/storage.test.ts
```

Expected: all 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/storage/ingest.ts tests/ingestion/storage.test.ts
git commit -m "feat: add Supabase Storage helpers for ingest-staging bucket"
```

---

## Task 4: Job status helpers

**Files:**
- Create: `lib/jobs/status.ts`
- Create: `tests/ingestion/jobs.test.ts`

- [ ] **Step 1: Write failing tests**

Create `tests/ingestion/jobs.test.ts`:

```typescript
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
  it("updates status and sets updated_at", async () => {
    const chain = mockChain({ data: {}, error: null });
    await updateJob("job-abc", { status: "completed", document_id: "doc-1" });

    expect(chain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", document_id: "doc-1", updated_at: expect.any(String) })
    );
    expect(chain.eq).toHaveBeenCalledWith("id", "job-abc");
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
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
npx vitest run tests/ingestion/jobs.test.ts
```

Expected: FAIL — `Cannot find module '@/lib/jobs/status'`

- [ ] **Step 3: Create `lib/jobs/status.ts`**

```typescript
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

interface CreateJobParams {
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
  const { error } = await supabase
    .from("jobs")
    .update({ ...patch, updated_at: new Date().toISOString() })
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
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
npx vitest run tests/ingestion/jobs.test.ts
```

Expected: all 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/jobs/status.ts tests/ingestion/jobs.test.ts
git commit -m "feat: add job status helpers"
```

---

## Task 5: Background processor

**Files:**
- Create: `lib/jobs/processor.ts`
- Create: `tests/ingestion/processor.test.ts`

This extracts the pipeline logic from `app/api/ingest/route.ts` and adapts it to work with a file buffer from storage rather than an in-memory upload.

- [ ] **Step 1: Write failing tests**

Create `tests/ingestion/processor.test.ts`:

```typescript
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
    parents: [{ content: "Parent", chunkIndex: 0, tokenCount: 10 }],
    children: [{ content: "Child", chunkIndex: 0, parentIndex: 0, tokenCount: 5 }],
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
    // Mock DB chain: entities select, document insert, chunks insert x2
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
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
npx vitest run tests/ingestion/processor.test.ts
```

Expected: FAIL — `Cannot find module '@/lib/jobs/processor'`

- [ ] **Step 3: Create `lib/jobs/processor.ts`**

This is the pipeline logic extracted from `app/api/ingest/route.ts`, adapted to accept a `jobId` and load the file from storage:

```typescript
import { parseDocument } from "@/lib/ingestion/docling";
import { chunkDocument } from "@/lib/ingestion/chunker";
import { embedBatch } from "@/lib/ingestion/embedder";
import { extractEntities } from "@/lib/ingestion/extractor";
import { normalizeEntities } from "@/lib/ingestion/normalizer";
import { linkEntities } from "@/lib/ingestion/linker";
import { supabase } from "@/lib/supabase/client";
import { downloadFromStaging, deleteFromStaging } from "@/lib/storage/ingest";
import { updateJob } from "@/lib/jobs/status";

interface ProcessJobParams {
  jobId: string;
  filename: string;
  docType: string;
}

export async function processJob(params: ProcessJobParams): Promise<void> {
  const { jobId, filename, docType } = params;

  await updateJob(jobId, { status: "processing", progress: { stage: "downloading" } });

  let documentId: string | null = null;

  try {
    // Stage 1: Download from storage + parse
    const fileBuffer = await downloadFromStaging(jobId, filename);
    await updateJob(jobId, { progress: { stage: "parsing" } });
    const { markdown, metadata } = await parseDocument(fileBuffer, filename);

    // Stage 2: Chunk
    await updateJob(jobId, { progress: { stage: "chunking" } });
    const { parents, children } = chunkDocument(markdown);

    // Stage 3: Embed all chunks
    await updateJob(jobId, { progress: { stage: "embedding" } });
    const allContents = [...parents.map((c) => c.content), ...children.map((c) => c.content)];
    const allEmbeddings = await embedBatch(allContents);
    const parentEmbeddings = allEmbeddings.slice(0, parents.length);
    const childEmbeddings = allEmbeddings.slice(parents.length);

    // Stage 4: Extract entities per child chunk
    await updateJob(jobId, { progress: { stage: "extracting" } });
    const extractionResults = await Promise.allSettled(
      children.map((child) => extractEntities(child.content))
    );
    const successfulExtractions = extractionResults.filter((r) => r.status === "fulfilled");
    if (successfulExtractions.length === 0 && children.length > 0) {
      throw new Error("All entity extraction attempts failed");
    }

    // Stage 5: Normalize entities
    const { data: existingEntities } = await supabase
      .from("entities")
      .select("id, canonical_name, name, description, source_doc_ids");

    const allExtracted = successfulExtractions.flatMap(
      (r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof extractEntities>>>).value.entities
    );
    const allRelationships = successfulExtractions.flatMap(
      (r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof extractEntities>>>).value.relationships
    );
    const normalized = normalizeEntities(allExtracted, existingEntities ?? []);

    // ===== DB WRITES =====
    await updateJob(jobId, { progress: { stage: "writing" } });

    // Insert document
    const { data: docRow, error: docError } = await supabase
      .from("documents")
      .insert({ title: filename, source: filename, doc_type: docType, metadata })
      .select("id")
      .single();
    if (docError || !docRow) throw new Error(`Failed to insert document: ${docError?.message}`);
    documentId = (docRow as { id: string }).id;

    // Insert parent chunks
    const parentRows = parents.map((p, i) => ({
      document_id: documentId,
      parent_id: null,
      content: p.content,
      embedding: parentEmbeddings[i],
      chunk_index: p.chunkIndex,
      is_parent: true,
      token_count: p.tokenCount,
    }));
    const { data: insertedParents, error: parentsError } = await supabase
      .from("chunks")
      .insert(parentRows)
      .select("id, chunk_index");
    if (parentsError) throw new Error(`Failed to insert parent chunks: ${parentsError.message}`);

    const parentIdByIndex = new Map<number, string>(
      (insertedParents ?? []).map((p: { id: string; chunk_index: number }) => [p.chunk_index, p.id])
    );

    // Insert child chunks
    const childRows = children.map((c, i) => ({
      document_id: documentId,
      parent_id: c.parentIndex !== undefined ? (parentIdByIndex.get(c.parentIndex) ?? null) : null,
      content: c.content,
      embedding: childEmbeddings[i],
      chunk_index: c.chunkIndex,
      is_parent: false,
      token_count: c.tokenCount,
    }));
    const { data: insertedChildren, error: childrenError } = await supabase
      .from("chunks")
      .insert(childRows)
      .select("id, chunk_index");
    if (childrenError) throw new Error(`Failed to insert child chunks: ${childrenError.message}`);

    const childIdByIndex = new Map<number, string>(
      (insertedChildren ?? []).map((c: { id: string; chunk_index: number }) => [c.chunk_index, c.id])
    );

    // Upsert entities
    const newEntities = normalized.filter((e) => !e.isDuplicate);
    const entityIdByCanonical = new Map<string, string>();

    if (newEntities.length > 0) {
      const entityRows = newEntities.map((e) => ({
        name: e.name,
        canonical_name: e.canonical_name,
        entity_type: e.entity_type,
        description: e.description,
        source_doc_ids: [documentId],
      }));
      const { data: insertedEntities, error: entityError } = await supabase
        .from("entities")
        .insert(entityRows)
        .select("id, canonical_name");
      if (entityError) throw new Error(`Failed to insert entities: ${entityError.message}`);
      for (const e of insertedEntities ?? []) {
        entityIdByCanonical.set(
          (e as { id: string; canonical_name: string }).canonical_name,
          (e as { id: string; canonical_name: string }).id
        );
      }
    }

    // Update merged entities
    const mergedEntities = normalized.filter((e) => e.isDuplicate && e.mergeTargetId);
    for (const merged of mergedEntities) {
      if (!merged.mergeTargetId) continue;
      const { data: existing } = await supabase
        .from("entities")
        .select("source_doc_ids")
        .eq("id", merged.mergeTargetId)
        .single();
      const updatedIds = [
        ...new Set([...((existing as { source_doc_ids: string[] } | null)?.source_doc_ids ?? []), documentId!]),
      ];
      await supabase.from("entities").update({ source_doc_ids: updatedIds }).eq("id", merged.mergeTargetId);
      entityIdByCanonical.set(merged.mergeTargetCanonical!, merged.mergeTargetId);
    }

    // Insert edges
    let edgesInserted = 0;
    for (const rel of allRelationships) {
      const sourceCanonical = normalized.find((e) => e.name.toLowerCase() === rel.source.toLowerCase())?.canonical_name;
      const targetCanonical = normalized.find((e) => e.name.toLowerCase() === rel.target.toLowerCase())?.canonical_name;
      const sourceId = sourceCanonical ? entityIdByCanonical.get(sourceCanonical) : undefined;
      const targetId = targetCanonical ? entityIdByCanonical.get(targetCanonical) : undefined;
      if (!sourceId || !targetId || sourceId === targetId) continue;
      const { error: edgeError } = await supabase.from("edges").insert({
        source_entity_id: sourceId,
        target_entity_id: targetId,
        relationship_type: rel.type,
        weight: rel.confidence,
        context: rel.context,
        source_doc_id: documentId,
      });
      if (!edgeError) edgesInserted++;
    }

    // Insert chunk_entities
    const chunkEntityRows: { chunk_id: string; entity_id: string }[] = [];
    for (let ci = 0; ci < children.length; ci++) {
      const chunkId = childIdByIndex.get(children[ci].chunkIndex);
      if (!chunkId) continue;
      const chunkResult = extractionResults[ci];
      if (chunkResult.status !== "fulfilled") continue;
      for (const entity of chunkResult.value.entities) {
        const canonical = normalized.find((n) => n.name.toLowerCase() === entity.name.toLowerCase())?.canonical_name;
        const entityId = canonical ? entityIdByCanonical.get(canonical) : undefined;
        if (entityId) chunkEntityRows.push({ chunk_id: chunkId, entity_id: entityId });
      }
    }
    if (chunkEntityRows.length > 0) {
      const { error: junctionError } = await supabase.from("chunk_entities").insert(chunkEntityRows);
      if (junctionError) throw new Error(`Failed to insert chunk_entities: ${junctionError.message}`);
    }

    // Stage 6: Semantic linking
    await updateJob(jobId, { progress: { stage: "linking" } });
    await linkEntities(documentId);

    // Success
    await updateJob(jobId, {
      status: "completed",
      document_id: documentId,
      progress: {
        stage: "done",
        parents: parents.length,
        children: children.length,
        entities: normalized.length,
        relationships: edgesInserted,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[processor] Job ${jobId} failed:`, message);

    // Rollback document if it was created
    if (documentId) {
      await supabase.from("documents").delete().eq("id", documentId);
      await supabase.from("entities").delete().eq("source_doc_ids", "{}");
    }

    await updateJob(jobId, { status: "failed", error: message });
  } finally {
    // Always clean up staging file
    await deleteFromStaging(jobId, filename).catch((e) =>
      console.warn(`[processor] Failed to delete staging file for job ${jobId}:`, e)
    );
  }
}
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
npx vitest run tests/ingestion/processor.test.ts
```

Expected: all 2 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/jobs/processor.ts tests/ingestion/processor.test.ts
git commit -m "feat: add background job processor (extracted pipeline logic)"
```

---

## Task 6: Refactor ingest route to thin upload handler

**Files:**
- Modify: `app/api/ingest/route.ts`

The route becomes: validate → upload to storage → create job record → fire processor (no await) → return `{job_id}`.

- [ ] **Step 1: Replace `app/api/ingest/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/auth";
import { uploadToStaging, stagingPath } from "@/lib/storage/ingest";
import { createJob } from "@/lib/jobs/status";
import { processJob } from "@/lib/jobs/processor";

export const maxDuration = 30; // Just for upload, not processing

const SUPPORTED_TYPES = ["pdf", "docx", "xlsx", "csv", "pptx", "html", "md", "txt"] as const;
type DocType = (typeof SUPPORTED_TYPES)[number];
const MAX_FILE_SIZE = 250 * 1024 * 1024; // 250 MB

function getDocType(filename: string): DocType | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return (SUPPORTED_TYPES as readonly string[]).includes(ext) ? (ext as DocType) : null;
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
    filename = (form.get("title") as string | null) ?? file.name;
    contentType = file.type || "application/octet-stream";
    fileBuffer = Buffer.from(await file.arrayBuffer());
  } else if (ct.includes("application/json")) {
    const body = (await request.json()) as { file?: string; filename?: string; title?: string };
    if (!body.file || !body.filename) {
      return NextResponse.json({ error: "Missing required fields: file, filename" }, { status: 400 });
    }
    filename = body.title ?? body.filename;
    contentType = "application/octet-stream";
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

  // Create a placeholder job ID for the storage path
  const tempJobId = crypto.randomUUID();
  const path = stagingPath(tempJobId, filename);

  try {
    // Upload to staging storage
    await uploadToStaging(tempJobId, filename, fileBuffer, contentType);

    // Create job record (uses the same ID we used for the storage path)
    const jobId = await createJob({
      filename,
      fileSize: fileBuffer.length,
      docType,
      storagePath: path,
    });

    // If jobId differs from tempJobId (shouldn't happen, but guard), rename not needed —
    // createJob uses its own gen_random_uuid. We need to re-upload with the real jobId.
    // Simpler: pass jobId into upload. Restructure: create job first, then upload.
    // NOTE: the above flow has a subtle ordering bug — see implementation note below.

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
```

**Implementation note — correct job creation order:** The above has an ordering issue: `tempJobId` is used for storage but `createJob` generates its own UUID. Fix this by creating the job record first (to get the real `jobId`), then uploading with that ID. Replace the try block:

```typescript
  try {
    // Create job record first to get the real UUID
    const jobId = await createJob({
      filename,
      fileSize: fileBuffer.length,
      docType,
      storagePath: "", // placeholder — updated after upload
    });

    // Upload to staging storage using the real job ID
    await uploadToStaging(jobId, filename, fileBuffer, contentType);

    // Update storage path now that we have it
    const { supabase } = await import("@/lib/supabase/client");
    await supabase.from("jobs").update({ storage_path: stagingPath(jobId, filename) }).eq("id", jobId);

    // Fire background processing — do NOT await
    processJob({ jobId, filename, docType }).catch((err) =>
      console.error(`[ingest] Unhandled processor error for job ${jobId}:`, err)
    );

    return NextResponse.json({ job_id: jobId, status: "pending" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Failed to queue ingest job", detail: message }, { status: 500 });
  }
```

- [ ] **Step 2: Type-check**

```bash
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 3: Smoke test — upload a small file and check immediate response**

```bash
curl -s -X POST "http://localhost:3000/api/ingest" \
  -H "Authorization: Bearer <API_SECRET_KEY>" \
  -F "file=@/tmp/roast-chicken.pdf;type=application/pdf"
```

Expected: `{"job_id":"<uuid>","status":"pending"}` returned within 2-3 seconds (upload time).

- [ ] **Step 4: Commit**

```bash
git add app/api/ingest/route.ts
git commit -m "feat: make ingest async — upload to storage, return job_id immediately"
```

---

## Task 7: Job status polling endpoint

**Files:**
- Create: `app/api/jobs/[id]/route.ts`

- [ ] **Step 1: Create the endpoint**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/auth";
import { getJob } from "@/lib/jobs/status";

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
  } catch {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }
}
```

- [ ] **Step 2: Type-check**

```bash
npx tsc --noEmit
```

Expected: 0 errors.

- [ ] **Step 3: End-to-end smoke test**

```bash
# Upload a file and capture the job ID
JOB_ID=$(curl -s -X POST "http://localhost:3000/api/ingest" \
  -H "Authorization: Bearer <API_SECRET_KEY>" \
  -F "file=@/tmp/roast-chicken.pdf;type=application/pdf" | python3 -c "import sys,json; print(json.load(sys.stdin)['job_id'])")

echo "Job ID: $JOB_ID"

# Poll status a few times
for i in 1 2 3 4 5; do
  sleep 5
  STATUS=$(curl -s "http://localhost:3000/api/jobs/$JOB_ID" \
    -H "Authorization: Bearer <API_SECRET_KEY>" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['status'], d.get('progress',''))")
  echo "Poll $i: $STATUS"
  if echo "$STATUS" | grep -qE "^completed|^failed"; then break; fi
done
```

Expected: status transitions `pending` → `processing` → `completed` with `progress.stage` updating.

- [ ] **Step 4: Run full test suite**

```bash
npx vitest run
```

Expected: all existing tests + new tests pass.

- [ ] **Step 5: Commit**

```bash
git add app/api/jobs/
git commit -m "feat: add GET /api/jobs/[id] status polling endpoint"
```

---

## Task 8: Large file validation + Node.js memory note

**Files:**
- Modify: `next.config.mjs`

For files >100MB, Node.js may need more heap. The ingest route buffers the whole body in RAM.

- [ ] **Step 1: Update `next.config.mjs`**

```javascript
/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    serverActions: {
      bodySizeLimit: "250mb",
    },
  },
};

export default nextConfig;
```

- [ ] **Step 2: Update dev script in `package.json` to allow more heap for large file testing**

Change:
```json
"dev": "next dev"
```

To:
```json
"dev": "NODE_OPTIONS=--max-old-space-size=4096 next dev"
```

- [ ] **Step 3: Restart the dev server and verify health**

```bash
# Kill existing Next.js process
pkill -f "next dev" 2>/dev/null
sleep 2

cd "/Users/heathmaxwell/Projects/RAG Tool"
npm run dev > /tmp/nextjs.log 2>&1 &
sleep 6
curl -s http://localhost:3000/api/health
```

Expected: `{"ollama":false,"sidecar":true}`

- [ ] **Step 4: Commit**

```bash
git add next.config.mjs package.json
git commit -m "config: increase body size limit and Node.js heap for large file ingestion"
```

---

## Self-Review

**Spec coverage:**
- ✅ Async pipeline with job_id return
- ✅ Supabase Storage temp bucket (`ingest-staging`, private, auto-deleted after processing)
- ✅ `jobs` table with status/progress/error/document_id
- ✅ Status polling endpoint
- ✅ HTML parser (beautifulsoup4)
- ✅ XLSX parser (openpyxl)
- ✅ CSV parser (stdlib)
- ✅ PPTX parser (python-pptx)
- ✅ Scanned PDF OCR (Docling fallback in `_parse_pdf`)
- ✅ File size validation (250MB cap, 413 response)
- ✅ File deleted from storage after processing (success and failure via `finally`)

**Known limitations documented:**
- Fire-and-forget background processing works on local Node.js but would terminate early on Vercel serverless — would need Vercel Queues or a separate worker process for production cloud deployment
- 200MB files will consume ~200MB of RAM per concurrent ingest — fine for local single-user dev
