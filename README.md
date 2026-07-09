# Graph RAG Service Tool

A backend-only **Graph RAG (Retrieval-Augmented Generation)** API. It ingests documents
(PDF, DOCX, XLSX, CSV, PPTX, HTML, Markdown, plain text), builds an interrelated knowledge
graph in Supabase, and answers natural-language questions by traversing that graph across
documents. There is no UI — all surface area is HTTP API.

## Architecture

**Ingestion** (async — returns a `job_id` immediately, processes in the background):

```
POST /api/ingest
  → upload to Supabase Storage (ingest-staging bucket)
  → Docling sidecar (parse to Markdown)
  → chunk (parent ~800 tok / child ~200 tok)
  → embed (OpenAI)
  → extract entities + relationships (OpenRouter)
  → normalize (fuzzy dedup)
  → write to Supabase (documents, chunks, entities, edges, chunk_entities)
  → link entities (embedding-based semantic edges)
```

Poll `GET /api/jobs/[id]` for status.

**Query:**

```
POST /api/query
  → hybrid search (pgvector cosine + pg_trgm keyword)
  → graph expansion (recursive CTE, up to 2 hops)
  → rerank (cross-encoder via Python sidecar)
  → generate answer with citations (OpenRouter)
```

## Stack

- **Next.js 14** (App Router, API routes only) + TypeScript strict
- **Supabase** (PostgreSQL + pgvector + pg_trgm)
- **Python FastAPI sidecar** — Docling parsing + cross-encoder reranking
- **OpenAI** (embeddings) + **OpenRouter** (extraction & generation)

## Setup on a new machine

### Prerequisites

- Node.js 18+ and npm
- Python 3.11+
- A Supabase project
- OpenAI and OpenRouter API keys

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env.local
```

Fill in `.env.local` with your own credentials (see comments in `.env.example`).
`.env.local` is gitignored — never commit it.

### 3. Provision the database

Apply the schema to your Supabase project (creates all tables, indexes, and SQL functions):

- Open the Supabase SQL editor for your project
- Paste and run the contents of `lib/supabase/schema.sql`

Also create a private Storage bucket named **`ingest-staging`** (used for async upload staging).

### 4. Start the Python sidecar (required for ingest/query)

```bash
bash scripts/run_sidecar.sh
```

This installs the sidecar's Python deps and serves it on `http://localhost:8000`.

### 5. Start the API

```bash
npm run dev          # http://localhost:3000
```

### 6. Verify

```bash
curl http://localhost:3000/api/health
# -> { "ollama": <bool>, "sidecar": <bool> }
```

## Usage

All endpoints except `GET /api/health` require `Authorization: Bearer <API_SECRET_KEY>`.

```bash
# Ingest a document (returns a job_id)
curl -X POST http://localhost:3000/api/ingest \
  -H "Authorization: Bearer $API_SECRET_KEY" \
  -F "file=@/path/to/document.pdf;type=application/pdf"

# Poll job status
curl http://localhost:3000/api/jobs/<job_id> \
  -H "Authorization: Bearer $API_SECRET_KEY"

# Query
curl -X POST http://localhost:3000/api/query \
  -H "Authorization: Bearer $API_SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query": "What does the document say about X?"}'
```

## Commands

- `npm run dev` — start the Next.js dev server
- `npm run build` — production build
- `npm test` — run the Vitest suite
- `npx tsc --noEmit` — type check
- `bash scripts/run_sidecar.sh` — start the Python sidecar

## Notes

- Background processing is fire-and-forget on local Node.js. A serverless deployment
  (e.g. Vercel) would terminate it early — use a queue or a dedicated worker there.
- See `specs/1-graph-rag-api/` for the full spec, plan, and tasks, and
  `.specify/memory/constitution.md` for project principles.
