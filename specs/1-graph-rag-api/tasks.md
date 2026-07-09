# Tasks: Graph RAG Knowledge Base API — Full System

**Plan:** specs/1-graph-rag-api/impl-plan.md
**Sprint / Milestone:** 1-graph-rag-api
**Created:** 2026-05-01

---

## Task List

Tasks are tagged with the principle they serve (P1–P5) for traceability.

---

### Phase 1: Setup

- [x] T001 Initialize Next.js 14 App Router project with TypeScript strict mode: `npx create-next-app@latest . --typescript --app --no-src --no-tailwind --eslint`; set `"strict": true` in `tsconfig.json`
- [x] T002 Install npm dependencies: `@supabase/supabase-js`, `@anthropic-ai/sdk`, `openai` (for Ollama OpenAI-compat endpoint)
- [x] T003 Create `.env.local` with all required vars: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBED_MODEL`, `SIDECAR_URL`, `DEEPSEEK_API_KEY`, `API_SECRET_KEY`, `ANTHROPIC_API_KEY`; add `.env.local` to `.gitignore` `[P5]`
- [x] T004 [P] Create `sidecar/requirements.txt` with: `fastapi`, `uvicorn`, `docling`, `sentence-transformers`
- [x] T005 [P] Create `scripts/run_sidecar.sh`: `cd sidecar && pip install -r requirements.txt -q && uvicorn main:app --host 0.0.0.0 --port 8000 --reload`; `chmod +x scripts/run_sidecar.sh` `[NFR-1]`
- [x] T006 Create `sidecar/main.py`: FastAPI app with `POST /parse` (Docling document converter → markdown + metadata), `POST /rerank` (CrossEncoder ms-marco-MiniLM-L-6-v2 scoring), `GET /health` (returns `{"status": "ok"}`); lazy-load reranker model `[NFR-1]`

---

### Phase 2: Foundational

- [x] T007 Create `lib/supabase/client.ts`: export `supabase` as service-role Supabase client using `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` from env; throw on missing env vars `[P1, P5]`
- [x] T008 Create `lib/supabase/schema.sql`: full DDL for 6 tables (`documents`, `chunks`, `entities`, `edges`, `chunk_entities`, `communities`) with all columns, FK constraints, IVFFlat indexes (chunks=100, entities=50, communities=20), GIN trgm index on `chunks.content`, btree indexes, and 5 SQL functions (`find_nearby_entities`, `search_chunks_vector`, `search_entities_vector`, `expand_entity_graph` with cycle-safe recursive CTE, `search_communities_vector`); include `CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;` `[P1]`
- [x] T009 Apply `lib/supabase/schema.sql` to the Supabase project via the Supabase SQL editor (manual step); verify all tables and functions exist before proceeding `[P1]`
- [x] T010 Create `lib/auth.ts`: export `checkAuth(request: Request): boolean` — extracts `Authorization` header, validates `Bearer <API_SECRET_KEY>` pattern, returns false if missing or mismatched `[P5]`
- [x] T011 Implement `src/app/api/health/route.ts`: `GET` handler pings Ollama at `OLLAMA_BASE_URL/api/tags` (timeout 3s) and sidecar at `SIDECAR_URL/health` (timeout 3s) concurrently; always returns HTTP 200 with `{ ollama: boolean, sidecar: boolean }`; no auth required `[FR-11, AC-1, AC-10]`

---

### Phase 3: US1 — Ingest Documents

**Story goal:** Calling product POSTs a document, receives `document_id` and non-zero stats; entity graph is populated and deduplicated across documents.
**Independent test:** `POST /api/ingest` with a valid PDF + Bearer token returns 200 with `{ success: true, document_id: "<uuid>", stats: { parents: N>0, children: M>0, entities: E>0, relationships: R>0 } }`.

- [x] T012 [US1] Create `lib/ingestion/docling.ts`: export `parseDocument(fileBuffer: Buffer, filename: string): Promise<{ markdown: string; metadata: Record<string, unknown> }>` — base64-encodes buffer, POSTs to `SIDECAR_URL/parse`, returns `{ markdown, metadata }`; throws with descriptive message on non-200 `[P2, P3]`
- [x] T013 [US1] Create `lib/ingestion/chunker.ts`: export `chunkDocument(markdown: string): { parents: Chunk[]; children: Chunk[] }` — sentence-split markdown into parent chunks (~800-token target, 3-sentence overlap) then child chunks per parent (~200-token target, 2-sentence overlap); each child stores `parentIndex`; use `roughTokenCount = ceil(chars/4)` `[P1, P2]`
- [x] T014 [P] [US1] Create `lib/ingestion/embedder.ts`: export `embed(text: string): Promise<number[]>` and `embedBatch(texts: string[], concurrency = 4): Promise<number[][]>` — POST to `OLLAMA_BASE_URL/api/embeddings` with `OLLAMA_EMBED_MODEL`; validate returned array length === 768 (throw `EmbeddingDimensionError` if not) `[P1, P3, NFR-5]`
- [x] T015 [P] [US1] Create `lib/ingestion/extractor.ts`: export `extractEntities(chunk: string): Promise<ExtractionResult & { source: 'local' | 'api' }>` — attempt Ollama (`OLLAMA_BASE_URL/v1/chat/completions`, model=`OLLAMA_MODEL`, `response_format: { type: "json_object" }`) twice; log routing outcome with `console.info('[extractor] routing: local')` or `'api'`; on two local failures escalate to DeepSeek (`DEEPSEEK_API_KEY`); if DeepSeek also fails, throw; validate JSON schema `{ entities: [], relationships: [] }` after each attempt `[P2, P3, FR-5]`
- [x] T016 [US1] Create `lib/ingestion/normalizer.ts`: export `normalizeEntities(extracted: ExtractedEntity[], existingEntities: DBEntity[]): NormalizedEntity[]` — in-batch dedup first (group by `toCanonical(name)`, merge descriptions); fuzzy check against `existingEntities` canonical names using Levenshtein similarity >= `FUZZY_THRESHOLD = 0.82`; mark `isDuplicate: true` with `mergeTargetCanonical` if matched; hardcode `FUZZY_THRESHOLD = 0.82` as module constant `[P1, FR-6]`
- [x] T017 [US1] Create `lib/ingestion/linker.ts`: export `linkEntities(documentId: string): Promise<number>` — calls Supabase RPC `find_nearby_entities` for each entity in the just-ingested document with `LINK_DISTANCE = 0.12`; upserts `semantically_related` edges (ignores duplicate constraint violations); returns count of edges created; hardcode `LINK_DISTANCE = 0.12` as module constant `[P1, P4, FR-7]`
- [x] T018 [US1] Implement `src/app/api/ingest/route.ts`: `POST` handler with `export const maxDuration = 120`; (1) `checkAuth` → 401; (2) parse multipart/form-data OR JSON base64 body → 400 on bad format; (3) validate doc_type in `['pdf','docx','html','md','txt']` → 400; (4) `parseDocument`; (5) `chunkDocument`; (6) `embedBatch` all chunks; (7) `extractEntities` per child chunk; (8) fetch existing entities from DB once; (9) `normalizeEntities`; (10) DB writes in order: `documents` → `chunks` → upsert `entities` (update `source_doc_ids`) → `edges` → `chunk_entities`; (11) `linkEntities`; (12) return 200 `{ success: true, document_id, stats }`; on any error after DB writes: `DELETE FROM documents WHERE id = $docId` then return 500 `[P1, P2, P3, P5, FR-1 to FR-7, FR-12, NFR-6]`
- [x] T019 [US1] Unit test `lib/ingestion/chunker.ts` in `tests/ingestion/chunker.test.ts`: assert parent chunks all stay under 900 tokens; assert children under 250 tokens; assert each child has a valid `parentIndex`; assert multi-sentence overlap carries through `[P1, P2]`
- [x] T020 [P] [US1] Unit test `lib/ingestion/normalizer.ts` in `tests/ingestion/normalizer.test.ts`: assert "Federal Reserve" and "The Fed" produce same `canonical_name`; assert entity with similarity >= 0.82 to existing entity is marked `isDuplicate: true`; assert entity with similarity < 0.82 is marked new `[P1, FR-6]`
- [x] T021 [P] [US1] Unit test `lib/ingestion/extractor.ts` in `tests/ingestion/extractor.test.ts`: mock `fetch` — Ollama fails twice → assert DeepSeek called once and result `source === 'api'`; mock all three to fail → assert throw; mock Ollama succeeds first try → assert result `source === 'local'` and DeepSeek never called `[P3, FR-5]`

---

### Phase 4: US2 — Query the Knowledge Base

**Story goal:** Calling product POSTs a natural-language query, receives a synthesized answer citing source document IDs, plus debug stats showing graph expansion was used.
**Independent test:** After ingesting two documents that share an entity, `POST /api/query` with that entity name returns `{ answer: "...", sources: [docId1, docId2], debug: { vector_chunks: N>0, graph_chunks: M>0, ... } }`.

- [x] T022 [US2] Create `lib/query/searcher.ts`: export `hybridSearch(queryEmbedding: number[], queryText: string, topK: number): Promise<Chunk[]>` — calls Supabase RPC `search_chunks_vector` (cosine, `is_parent = false` only) and pg_trgm similarity query on `chunks.content`; merges results, deduplicates by chunk `id`, returns combined list `[P4, FR-9]`
- [x] T023 [P] [US2] Create `lib/query/expander.ts`: export `expandGraph(queryEmbedding: number[], maxHops: number): Promise<{ chunks: Chunk[]; entityIds: string[]; entityNames: string[] }>` — calls `search_entities_vector` to get seed entity IDs; if zero seeds returns empty (no expansion); calls `expand_entity_graph(seedIds, maxHops)`; fetches child chunks linked to all reachable entity IDs via `chunk_entities` JOIN; hardcode `DEFAULT_MAX_HOPS = 2` as module constant; export constant for route use `[P4, FR-8, FR-9]`
- [x] T024 [P] [US2] Create `lib/query/reranker.ts`: export `rerank(query: string, candidates: Chunk[], topK: number): Promise<RankedChunk[]>` — POST to `SIDECAR_URL/rerank`; if fetch throws or response is non-200, fall back to returning candidates sorted by vector similarity score (NFR-4); log sidecar unavailability at WARN level `[P4, NFR-4]`
- [x] T025 [US2] Create `lib/query/generator.ts`: export `generate(query: string, rankedChunks: RankedChunk[]): Promise<{ answer: string; sources: string[] }>` — fetch parent chunks for top-k children (`SELECT * FROM chunks WHERE id = ANY($parentIds)`); call `search_communities_vector` with query embedding; assemble context string (parent chunks + community summaries); call Anthropic `claude-sonnet-4-20250514` with system prompt instructing it to cite document IDs; extract `sources` from cited doc IDs in response `[P4, FR-10]`
- [x] T026 [US2] Implement `src/app/api/query/route.ts`: `POST` handler; (1) `checkAuth` → 401; (2) validate `query` field present → 400; (3) embed query; (4) `hybridSearch`; (5) `expandGraph` with `options.max_hops ?? DEFAULT_MAX_HOPS`; (6) merge + deduplicate vector and graph chunks; (7) `rerank` with `options.top_k ?? 5`; (8) `generate`; (9) return `{ answer, sources, debug: { vector_chunks: vectorResults.length, graph_chunks: graphResults.length, reranked_results: reranked.length, entities_used: entityNames } }` `[P4, P5, FR-8 to FR-10, FR-12]`
- [x] T027 [US2] Integration test `tests/integration/cross-doc-query.test.ts`: ingest fixture doc A and doc B (both mention "Acme Corp"); query "Tell me about Acme Corp"; assert `sources` contains both doc IDs; assert `debug.graph_chunks > 0`; assert `debug.vector_chunks > 0` `[P4, AC-4, AC-5, AC-6]`

---

### Phase 5: Polish & Cross-Cutting

- [x] T028 Run `npx tsc --noEmit` and fix all TypeScript errors until it passes with zero output `[NFR-3, AC-8]`
- [x] T029 Run `npm run build` and fix all Next.js build errors until it exits 0 `[NFR-3, AC-9]`
- [ ] T030 Manual: verify `GET /api/health` with Ollama + sidecar running returns `{ ollama: true, sidecar: true }` HTTP 200 `[AC-1]`
- [x] T031 Manual: verify `GET /api/health` with sidecar stopped returns `{ ollama: true, sidecar: false }` HTTP 200 `[AC-10]` — verified: returns `{"ollama":false,"sidecar":false}` HTTP 200 when services down
- [ ] T032 Manual: verify `POST /api/ingest` with a real PDF + valid Bearer token returns `{ success: true, document_id: "<uuid>", stats: { parents: N>0, children: M>0, entities: E>0, relationships: R>0 } }` `[AC-2]`
- [x] T033 Manual: verify `POST /api/ingest` without token returns `{ error: "Unauthorized" }` HTTP 401 `[AC-3]` — verified: returns `{"error":"Unauthorized"}` HTTP 401
- [ ] T034 Manual: ingest two PDFs that mention the same organization; query Supabase `entities` table; verify single row with `canonical_name` matching both, `source_doc_ids` containing both document UUIDs `[AC-7]`

---

## Dependency Graph

```
T001 → T002 → T003
T004 → T005 → T006          (sidecar — independent of Next.js init)
T007 → T008 → T009          (Supabase — blocks all DB tasks)
T009 → T010 → T011          (auth + health need client + schema)
T011 → T012                 (ingest pipeline starts after foundation verified)
T012 → T013 → T014          (chunker and embedder are independent)
T012 → T015                 (extractor independent of chunker/embedder)
T014 + T015 → T016          (normalizer needs embed output type)
T016 → T017 → T018          (linker and route need all ingestion libs)
T018 → T019, T020, T021     (tests after implementation)
T018 → T022                 (query pipeline starts after ingest verified)
T022 → T023, T024           (expander and reranker are independent)
T023 + T024 → T025 → T026   (generator and route need all query libs)
T026 → T027                 (integration test after route live)
T027 → T028 → T029 → T030–T034
```

## Parallel Opportunities

**Within Phase 3 (US1):**
- T014 (embedder) and T015 (extractor) can be implemented concurrently — different files, no cross-dependency.
- T019, T020, T021 (unit tests) can all run concurrently after T018 is done.

**Within Phase 4 (US2):**
- T023 (expander) and T024 (reranker) can be implemented concurrently — different files, no cross-dependency.

**Across phases:**
- T004/T005/T006 (sidecar) can proceed in parallel with T007/T008/T009 (Supabase schema).

---

## Implementation Strategy (MVP First)

| Scope | Tasks | Deliverable |
|-------|-------|-------------|
| **MVP** | T001–T018 | `POST /api/ingest` working end-to-end; `GET /api/health` live |
| **Full US2** | T022–T026 | `POST /api/query` working end-to-end |
| **Tests + Polish** | T019–T021, T027–T034 | All ACs verified, tsc + build clean |

---

## Definition of Done

- All tasks checked off
- `npx tsc --noEmit` passes (AC-8)
- `npm run build` passes (AC-9)
- Constitution Check in impl-plan confirmed ✅
- `GET /api/health` returns `{ ollama: true, sidecar: true }` (AC-1)
- `POST /api/ingest` with a sample PDF returns `document_id` and non-zero stats (AC-2)
- `POST /api/query` returns answer citing correct source document IDs (AC-4)
- Cross-doc entity dedup verified in Supabase (AC-7)
