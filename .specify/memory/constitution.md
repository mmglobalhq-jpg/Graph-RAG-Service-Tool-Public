<!--
SYNC IMPACT REPORT
==================
Version change: 1.0.0 → 2.0.0 (MAJOR — full project pivot; all principles replaced)
Modified principles:
  - P1 Schema Fidelity → P1 Schema-Bound Storage (renamed, redefined for new domain)
  - P2 Recipe-First Execution → P2 Pipeline Atomicity (replaced)
  - P3 Validated Extraction → P3 Local-First Model Routing (replaced)
  - P4 Transparent Ambiguity Escalation → P4 Graph-Augmented Retrieval (replaced)
  - P5 Tool Selection by Source Type → P5 Authenticated API Access (replaced)
Added sections:
  - Architecture Overview (replaces Data Schema)
  - SQL Functions Registry (new subsection of Architecture Overview)
Modified sections:
  - Identity & Objective — rewritten for Graph RAG API
  - Technology Constraints — updated stack (Next.js 14 / TypeScript / Python sidecar)
  - Data Schema → Architecture Overview
Templates requiring updates:
  ✅ .specify/templates/spec-template.md (Constitution Check table updated)
  ✅ .specify/templates/plan-template.md (Constitution Check checklist updated)
  ✅ .specify/templates/tasks-template.md (task categories and principle tags updated)
  ⚠ .specify/templates/commands/*.md — review for any fund_tracker-specific references
Deferred TODOs:
  - None
-->

# Graph RAG Knowledge Base API — Project Constitution

**Version:** 2.0.0
**Ratification Date:** 2026-05-01
**Last Amended:** 2026-05-01

---

## Identity & Objective

The Graph RAG Knowledge Base API is a document ingestion and knowledge retrieval system.
It accepts arbitrary documents (PDF, DOCX, HTML, Markdown, plain text) via a REST API,
extracts structured entities and relationships, builds an interrelated knowledge graph in
Supabase, and answers natural-language queries by traversing that graph across documents.

The system is called by a separate external product. It exposes two primary endpoints:
`POST /api/ingest` and `POST /api/query`. There is no UI; all surface area is API.

The system MUST be reliable enough that a single ingestion run fully populates the graph
such that subsequent queries can synthesize answers across multiple ingested documents
without re-ingestion.

---

## Principles

### 1. Schema-Bound Storage

All data written to Supabase MUST conform exactly to the defined table schemas.
Embeddings MUST be 768-dimensional vectors produced by `nomic-embed-text`. Entity types
MUST be one of: `PERSON`, `ORG`, `CONCEPT`, `REGULATION`, `PRODUCT`, `EVENT`, `OTHER`.
Numeric fields MUST be stored as numbers; string fields MUST NOT contain unparsed
formatting. Records that cannot be mapped to a valid schema MUST be rejected — silent
best-guess insertion is prohibited.

**Rationale:** Downstream query logic depends on strict column types, vector dimensions,
and enum constraints. Schema drift silently degrades retrieval quality.

### 2. Pipeline Atomicity

Each stage of the ingestion pipeline — parse → chunk → embed → extract → normalize →
link — MUST either complete fully or fail explicitly with an error response. Partial
writes that leave orphaned documents, chunks without embeddings, or entities without
`source_doc_ids` are prohibited. If any stage fails, the API MUST return a 500 with a
descriptive error; it MUST NOT return a partial success response.

**Rationale:** Orphaned records pollute vector indexes and graph traversal. A clean
failure is always preferable to silent partial state.

### 3. Local-First Model Routing

Entity and relationship extraction MUST first attempt the local Ollama model
(`qwen3:4b`) up to two times before escalating to the DeepSeek API. Embeddings MUST
always use the local `nomic-embed-text` model — no cloud embedding fallback is
permitted. Every extraction call MUST log the routing outcome (`local` or `api`) at INFO
level. The fallback path MUST NOT be the default path.

**Rationale:** The system is designed for local-first operation to minimize cost and
latency. Cloud fallback is an emergency path, not a routine one. Embedding consistency
requires a single model across all vectors.

### 4. Graph-Augmented Retrieval

The query pipeline MUST always attempt graph expansion from entity seeds produced by
vector search before assembling final context. Skipping graph traversal and returning
vector-only results is prohibited except when zero seed entities are found. The number
of vector chunks, graph chunks, and seed entities used MUST be included in every query
response under a `debug` key.

**Rationale:** Graph expansion is the primary differentiator of this system. Falling
back to pure vector search silently degrades answer quality and makes the graph
investment worthless.

### 5. Authenticated API Access

Every endpoint except `GET /api/health` MUST require a `Bearer` token matching
`API_SECRET_KEY`. Requests without a valid token MUST be rejected with `401 Unauthorized`
before any processing occurs. Credentials (`API_SECRET_KEY`, `SUPABASE_SERVICE_KEY`,
`ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`) MUST be stored in `.env.local` and MUST NOT
be committed to source control.

**Rationale:** This API is called by an external product over a network. Unauthenticated
access would expose the full knowledge graph and allow arbitrary document ingestion.

---

## Architecture Overview

### Ingestion Pipeline

```
POST /api/ingest
  → Docling sidecar (parse to Markdown)
  → Chunker (parent ~800 tokens / child ~200 tokens)
  → Embedder (nomic-embed-text, 768-dim)
  → Extractor (Ollama → DeepSeek fallback)
  → Normalizer (fuzzy dedup, canonical names)
  → Supabase (documents, chunks, entities, edges, chunk_entities)
  → Entity Linker (embedding-based semantic edges)
```

### Query Pipeline

```
POST /api/query
  → Hybrid Search (pgvector cosine + pg_trgm keyword)
  → Graph Expansion (recursive CTE, up to 2 hops)
  → Reranker (cross-encoder via Python sidecar)
  → Generator (parent chunk fetch + community summaries + Claude)
```

### Supabase Tables

| Table            | Purpose                                          |
|------------------|--------------------------------------------------|
| `documents`      | One row per ingested document                    |
| `chunks`         | Parent (~800 tok) and child (~200 tok) segments  |
| `entities`       | Graph nodes; deduplicated by canonical name      |
| `edges`          | Graph edges; include extracted + semantic types  |
| `chunk_entities` | Junction: which entities appear in which chunk   |
| `communities`    | LLM-summarized entity clusters (future auto-gen) |

All vector columns are `vector(768)`. IVFFlat indexes MUST be created as specified in
`lib/supabase/schema.sql`.

### SQL Functions Registry

The following Postgres functions MUST exist in Supabase for the system to operate:

| Function                   | Used by           |
|----------------------------|-------------------|
| `find_nearby_entities`     | Entity linker     |
| `search_chunks_vector`     | Hybrid search     |
| `search_entities_vector`   | Hybrid search     |
| `expand_entity_graph`      | Graph expansion   |
| `search_communities_vector`| Generator context |

---

## Technology Constraints

- **Runtime:** Next.js 14 App Router, TypeScript strict mode — API routes only, no UI
- **Database:** Supabase (PostgreSQL + pgvector + pg_trgm); credentials in `.env.local`,
  never committed
- **Local inference:** Ollama — `qwen3:4b` (extraction), `nomic-embed-text` (embeddings)
- **Python sidecar:** FastAPI (`/sidecar/main.py`) — Docling parsing + cross-encoder
  reranking (`cross-encoder/ms-marco-MiniLM-L-6-v2`)
- **Cloud fallback:** DeepSeek API — extraction only, never embeddings
- **Generation:** Anthropic Claude (`claude-sonnet-4-20250514`) via `@anthropic-ai/sdk`
- **Testing:** Jest or Vitest for TypeScript unit tests; pytest for sidecar
- **Type checking:** `npx tsc --noEmit`
- **Linting:** ESLint (Next.js defaults)
- **Workflow:** spec-kit (`constitution → specify → clarify → plan → tasks → implement`)

All feature work MUST follow the spec-kit workflow. Bypassing `/speckit.*` commands
for feature development is prohibited.

The Python sidecar MUST be running (via `bash scripts/run_sidecar.sh`) before any
`/api/ingest` or `/api/query` call. Sidecar availability is checked at `GET /api/health`.

---

## Governance

### Amendment Procedure

1. Any contributor may propose an amendment by opening a spec via `/speckit.specify`.
2. Amendments are reviewed against existing principles for internal consistency.
3. The `Last Amended` date and `Version` MUST be updated on every merge that touches
   this file.

### Versioning Policy

- **MAJOR** — backward-incompatible removal or redefinition of a principle, or full
  project identity change.
- **MINOR** — new principle or section added, or materially expanded guidance.
- **PATCH** — clarifications, wording fixes, non-semantic refinements.

### Compliance Review

Every feature spec MUST include a "Constitution Check" section confirming which
principles apply and how the implementation satisfies them. Plans and task lists MUST
reference the relevant principle IDs (P1–P5) for traceability.
