# Spec: Graph RAG Knowledge Base API — Full System

**Status:** Draft
**Version:** 1.0.0
**Created:** 2026-05-01
**Last Updated:** 2026-05-01

---

## Problem Statement

An external product needs a way to ingest arbitrary documents (PDFs, Word docs, HTML,
Markdown, plain text) and later ask natural-language questions whose answers may be
spread across multiple documents. A plain keyword search or single-vector lookup
frequently misses relevant context because important connections between concepts in
different documents are not explicitly represented. This system solves that by
extracting named entities and their relationships from ingested documents, storing them
as a knowledge graph, and traversing that graph at query time to surface connected
context that a pure similarity search would miss.

---

## Goals

- Enable the external product to ingest any supported document format via a single API
  call and receive a stable document identifier in return.
- Enable the external product to ask a natural-language question and receive a
  synthesized answer with citations to the source documents.
- Ensure that entities mentioned across different documents are recognized as the same
  entity (deduplication), so cross-document relationships are discoverable.
- Ensure query results improve when related entities are present in the graph, compared
  to vector search alone.
- Protect all API endpoints so that only the authorized calling product can use them.
- Support local, offline operation for document parsing and embedding generation; use
  cloud services only as fallback or for final answer generation.

## Non-Goals

- No user interface of any kind — this system is an API consumed by another product.
- No support for real-time streaming of query responses in this iteration.
- No automated community (entity cluster) generation — communities can be populated
  manually; automation is a future iteration.
- No rate limiting in this iteration (flagged for addition when document volume grows).
- No multi-tenant isolation — all documents share one knowledge graph namespace.
- No document update or delete operations in this iteration; ingestion is append-only.

---

## Constitution Check

| Principle | Applies? | How Satisfied |
|-----------|----------|---------------|
| P1 Schema-Bound Storage      | ☑ Yes | All inserts validated against defined table schemas; embeddings always 768-dim from `nomic-embed-text`; entity types restricted to defined enum; invalid records rejected before insert |
| P2 Pipeline Atomicity        | ☑ Yes | Ingest pipeline stages must all complete or the endpoint returns 500; no partial-success responses; orphaned records prohibited |
| P3 Local-First Model Routing | ☑ Yes | Entity extraction tries local Ollama model twice before falling back to DeepSeek API; embeddings always local (no cloud embedding path); routing outcome logged per chunk |
| P4 Graph-Augmented Retrieval | ☑ Yes | Query pipeline always attempts graph expansion from entity seeds when seeds exist; vector-only fallback only when zero seeds found; debug stats required in every response |
| P5 Authenticated API Access  | ☑ Yes | Bearer token checked before any ingest or query processing; unauthenticated requests rejected 401; all credentials stored in `.env.local`, never committed |

---

## Requirements

### Functional

- [ ] **FR-1** The system MUST accept documents via `POST /api/ingest` in two formats:
  multipart/form-data (binary file upload) and JSON with base64-encoded file content.
- [ ] **FR-2** Accepted document formats: PDF, DOCX, HTML, Markdown, plain text.
  Unrecognized formats result in a descriptive 400 error.
- [ ] **FR-3** Each successful ingestion MUST return a `document_id` (UUID) and
  a `stats` object containing counts of parents, children, entities, and relationships
  created.
- [ ] **FR-4** The ingestion pipeline MUST parse the document into clean text, split it
  into a parent/child chunk hierarchy (~800-token parents for context, ~200-token
  children for retrieval), embed all chunks, extract entities and relationships, deduplicate
  entities across the graph, and create semantic linking edges — all in a single atomic
  operation that either fully succeeds or fully fails.
- [ ] **FR-5** Entity extraction MUST attempt the local model first (two attempts) and
  log the routing outcome (`local` or `api`) before falling back to the cloud API. If
  all three attempts fail (both local attempts and the cloud API fallback), the entire
  ingest pipeline MUST fail: return HTTP 500 and roll back all DB writes for that
  document (no partial records — no document row, no chunks, no entities).
- [ ] **FR-6** Extracted entities MUST be fuzzy-deduplicated so that surface form
  variants of the same entity (e.g. "Federal Reserve", "The Fed") are recognized as one
  canonical entity. The similarity threshold is a hardcoded constant (`FUZZY_THRESHOLD
  = 0.82` Levenshtein-based similarity) and is not runtime-configurable.
- [ ] **FR-7** After each ingestion, an embedding-based entity linking pass MUST run to
  create `semantically_related` edges between entities whose embeddings are within a
  hardcoded cosine distance threshold (`LINK_DISTANCE = 0.12`). This threshold is not
  runtime-configurable.
- [ ] **FR-8** The system MUST accept queries via `POST /api/query` with a `query`
  string and optional `options` object (`max_hops`, `top_k`). Default `max_hops` is 2
  when not specified.
- [ ] **FR-9** The query pipeline MUST perform hybrid retrieval (vector similarity +
  keyword match on `chunks.content` only), graph expansion from entity seeds,
  cross-encoder reranking, and context-augmented generation — in that order.
- [ ] **FR-10** Every query response MUST include an `answer` string, a `sources` array
  of document IDs that contributed to the answer, and a `debug` object with counts of
  vector chunks, graph chunks, reranked results, and entity names used.
- [ ] **FR-11** `GET /api/health` MUST return the operational status of Ollama and the
  Python sidecar without requiring authentication.
- [ ] **FR-12** `POST /api/ingest` and `POST /api/query` MUST reject requests without
  a valid `Bearer` token with `401 Unauthorized` before any processing begins.

### Non-Functional

- [ ] **NFR-1** The Python sidecar (document parsing + cross-encoder reranking) MUST
  be startable via a single shell script (`scripts/run_sidecar.sh`) with no manual
  configuration beyond installing dependencies.
- [ ] **NFR-2** All credentials (`SUPABASE_SERVICE_KEY`, `API_SECRET_KEY`,
  `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`) MUST be loaded from `.env.local` and MUST
  NOT appear in source-controlled files.
- [ ] **NFR-3** Type checking (`npx tsc --noEmit`) and build (`npm run build`) MUST
  pass with zero errors before any release.
- [ ] **NFR-4** The system MUST degrade gracefully when the cross-encoder sidecar is
  unavailable: the query endpoint returns results ranked by vector similarity rather
  than returning an error.
- [ ] **NFR-5** Embedding dimension MUST be exactly 768 for all vector columns; any
  deviation MUST cause a hard error at insert time, not silently truncate.
- [ ] **NFR-6** `POST /api/ingest` MUST return a response within 120 seconds. Requests
  that exceed this limit MUST return HTTP 504 with a descriptive error message.

---

## Data / Schema Changes

This is a net-new schema. The following tables must be created in Supabase with
`pgvector` and `pg_trgm` extensions enabled:

| Table            | Purpose                                                    |
|------------------|------------------------------------------------------------|
| `documents`      | One record per ingested document; holds title, source, type, metadata |
| `chunks`         | Parent and child text segments with 768-dim embeddings and a self-referential parent_id |
| `entities`       | Graph nodes: named entities with canonical names, type enum, and 768-dim embeddings |
| `edges`          | Graph edges: directed relationships between entities with type, weight, and source sentence |
| `chunk_entities` | Junction table linking chunks to entities that appear in them |
| `communities`    | Future: LLM-summarized entity clusters with 768-dim embeddings |

The following Postgres functions must be created (see constitution SQL Functions Registry):

- `find_nearby_entities` — embedding-distance neighbor search for entity linking
- `search_chunks_vector` — IVFFlat cosine similarity search on child chunks
- `search_entities_vector` — IVFFlat cosine similarity search on entities
- `expand_entity_graph` — recursive CTE for multi-hop graph traversal
- `search_communities_vector` — IVFFlat cosine similarity search on communities

IVFFlat indexes MUST be created on all `vector(768)` columns. A `gin_trgm_ops` index
MUST be created on `chunks.content` for keyword search.

---

## Assumptions

- The Supabase project already exists; credentials will be provided via `.env.local`.
- The calling product sends valid UTF-8 encoded documents; character encoding issues
  are out of scope.
- Ollama is running locally with `qwen3:4b` and `nomic-embed-text` models pulled before
  first use; the system does not auto-pull models.
- The Python sidecar runs on the same machine as Next.js; no network latency between
  them needs to be optimized.
- Document size is bounded to what Docling can parse in a single synchronous call
  (typically up to ~100 pages); very large documents may need chunking before ingestion
  in a future iteration.

---

## Open Questions

1. Should the ingest endpoint be synchronous (wait for full pipeline) or return
   immediately with a job ID for async polling? — Owner: Heath Maxwell — Due: 2026-05-08
   *(Assumption: synchronous for now; async is a future iteration)*

---

## Clarifications

### Session 2026-05-01

- Q: When all three extraction attempts fail (both Ollama attempts + DeepSeek fallback), what should happen? → A: Fail the ingest entirely — return 500 and roll back all DB writes (strict P2 atomicity). No partial records.
- Q: What is the maximum acceptable response time for `POST /api/ingest`? → A: 120 seconds. Requests exceeding this limit MUST return 504 with a descriptive error.
- Q: Should the keyword search pass in hybrid retrieval search entity fields or chunk text only? → A: Chunk text only (`chunks.content` via `gin_trgm_ops` index). Entity names are surfaced via graph expansion, not keyword search.
- Q: What is the default value for `max_hops` when not specified in `POST /api/query`? → A: 2 hops (direct relationships + one transitive level).
- Q: Should fuzzy dedup threshold and entity linking cosine threshold be configurable or hardcoded? → A: Hardcoded constants in source (e.g., `FUZZY_THRESHOLD = 0.82`, `LINK_DISTANCE = 0.12`). Not exposed as env vars or API params.

---

## Acceptance Criteria

- [ ] **AC-1** `GET /api/health` returns `{ ollama: true, sidecar: true }` when both
  services are running.
- [ ] **AC-2** `POST /api/ingest` with a valid Bearer token and a small PDF returns
  `{ success: true, document_id: "<uuid>", stats: { parents: N, children: M, entities: E, relationships: R } }`
  where N, M, E, R are all greater than zero.
- [ ] **AC-3** `POST /api/ingest` without a Bearer token returns `{ error: "Unauthorized" }` with HTTP 401.
- [ ] **AC-4** After ingesting two documents that share an entity (e.g., same
  organization name), querying the entity name returns an answer citing both
  document IDs in the `sources` array.
- [ ] **AC-5** `POST /api/query` response includes a `debug.graph_chunks` count greater
  than zero when the query matches entities in the graph.
- [ ] **AC-6** `POST /api/query` response includes a `debug.vector_chunks` count greater
  than zero for any query against a non-empty knowledge base.
- [ ] **AC-7** Ingesting the same entity name from two different documents results in a
  single entity record (same `canonical_name`) in the `entities` table, with both
  document IDs in `source_doc_ids`.
- [ ] **AC-8** `npx tsc --noEmit` passes with zero errors on the complete codebase.
- [ ] **AC-9** `npm run build` produces a successful Next.js production build.
- [ ] **AC-10** `GET /api/health` does NOT require a Bearer token and returns HTTP 200
  even when Ollama or sidecar is down (with the respective flag set to `false`).
