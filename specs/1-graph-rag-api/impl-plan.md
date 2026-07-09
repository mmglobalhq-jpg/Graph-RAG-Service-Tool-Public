# Plan: Graph RAG Knowledge Base API — Full System

**Spec:** specs/1-graph-rag-api/spec.md
**Status:** Draft
**Created:** 2026-05-01

---

## Constitution Check

- [x] P1 Schema-Bound Storage — all DB writes use typed Supabase inserts; embeddings validated as exactly 768-dim before insert; entity_type restricted to 7-value enum; hard error on schema violations
- [x] P2 Pipeline Atomicity — all non-DB work completes in memory before first write; on any DB failure, `DELETE documents WHERE id = $docId` cascades to chunks/chunk_entities; newly created entities cleaned up; no partial-success responses
- [x] P3 Local-First Model Routing — extractor tries Ollama twice before DeepSeek; embeddings always via local `nomic-embed-text` with no fallback path; routing outcome logged at INFO level per chunk
- [x] P4 Graph-Augmented Retrieval — query pipeline always calls `expand_entity_graph` when seed entity IDs exist; vector-only result is the fallback only when zero seeds found; `debug` object required in every query response
- [x] P5 Authenticated API Access — auth middleware checks Bearer token before any processing in `/api/ingest` and `/api/query`; `GET /api/health` explicitly exempted; credentials in `.env.local`, never committed

---

## Approach

Build the system in four sequential phases: foundation (scaffold + schema + sidecar), ingestion pipeline (all 7 stages), query pipeline (all 4 stages), then validation. Each phase has a binary exit criterion — it either passes or doesn't — preventing phase-skipping. All non-DB work happens in memory before the first Supabase write, which is the key mechanism for satisfying P2 atomicity without a native multi-table transaction. The Python sidecar is built and manually verified before the Next.js code that depends on it, eliminating integration guesswork.

---

## Phases

### Phase 1: Foundation

**Goal:** Working Next.js project scaffold with Supabase schema applied, Python sidecar running, health endpoint live, and auth middleware in place.

Steps:
1. Initialize Next.js 14 project: `npx create-next-app@latest . --typescript --app --no-src --no-tailwind --eslint`. Enable TypeScript strict mode in `tsconfig.json`.
2. Install dependencies: `@supabase/supabase-js`, `@anthropic-ai/sdk`, `openai` (for Ollama OpenAI-compat API).
3. Create `lib/supabase/client.ts` — service-role Supabase client from env vars.
4. Create `lib/supabase/schema.sql` — full schema: 6 tables, all indexes (IVFFlat + GIN trgm + btree), 5 SQL functions (`find_nearby_entities`, `search_chunks_vector`, `search_entities_vector`, `expand_entity_graph`, `search_communities_vector`). Apply to Supabase project.
5. Create Python sidecar: `sidecar/main.py` (FastAPI, `/parse`, `/rerank`, `/health`), `sidecar/requirements.txt`, `scripts/run_sidecar.sh`.
6. Implement `src/app/api/health/route.ts` — pings Ollama (`GET /api/tags`) and sidecar (`GET /health`); always returns 200.
7. Implement `lib/auth.ts` — Bearer token middleware extracted into a reusable function; returns `{ authorized: boolean }`.
8. Set `export const maxDuration = 120` in the ingest route file (stub it now, implement in Phase 2).
9. Create `.env.local` with all required vars (never commit).
10. Run `npx tsc --noEmit` — zero errors required before proceeding.

**Done when:** `GET /api/health` returns `{ ollama: true, sidecar: true }` when both services are running; `npx tsc --noEmit` passes.

---

### Phase 2: Ingestion Pipeline

**Goal:** `POST /api/ingest` fully implemented — all 7 pipeline stages, atomicity, 120s timeout, and returning correct stats.

Steps:
1. `lib/ingestion/docling.ts` — POST to `SIDECAR_URL/parse` with base64 file; returns `{ markdown, metadata }`.
2. `lib/ingestion/chunker.ts` — sentence-split → parent chunks (~800 tokens, 3-sentence overlap) → child chunks (~200 tokens, 2-sentence overlap) per parent. Export `chunkDocument(markdown) → { parents, children }`.
3. `lib/ingestion/embedder.ts` — `embed(text) → number[]` via Ollama `/api/embeddings`; `embedBatch(texts, concurrency=4)`; validate length === 768 before returning (hard error if not).
4. `lib/ingestion/extractor.ts` — `extractEntities(chunk) → ExtractionResult & { source }`. Ollama attempt 1 → Ollama attempt 2 → DeepSeek fallback. Log routing outcome at INFO. If all three fail, throw (caller returns 500).
5. `lib/ingestion/normalizer.ts` — `normalizeEntities(extracted, existingFromDB) → NormalizedEntity[]`. In-batch dedup first (group by canonical_name). DB lookup: exact match on `canonical_name`. Fuzzy check at FUZZY_THRESHOLD=0.82 against existing canonical names. Merge into existing if matched; mark new otherwise.
6. `lib/ingestion/linker.ts` — `linkEntities(documentId) → number` (returns edges created). Calls `find_nearby_entities` for each entity in the just-ingested document at LINK_DISTANCE=0.12; upserts `semantically_related` edges.
7. `src/app/api/ingest/route.ts` — wire up all stages:
   - Auth check (lib/auth.ts) → 401
   - Format validation → 400
   - Parse (docling.ts)
   - Chunk (chunker.ts)
   - Embed all chunks (embedder.ts) — complete before any DB write
   - Extract per child chunk (extractor.ts)
   - Normalize (normalizer.ts) — fetch existing entities from DB once
   - **Begin DB writes:** insert document → insert chunks (with embeddings) → upsert entities → insert edges → insert chunk_entities
   - Link (linker.ts)
   - Return `{ success: true, document_id, stats }`
   - On any error after DB writes begin: cleanup cascade + return 500
8. Unit tests:
   - `chunker`: given known text, assert correct parent/child count and sizes
   - `normalizer`: assert "Federal Reserve" and "The Fed" merge to same canonical_name
   - `extractor`: mock Ollama to fail twice; assert DeepSeek called; mock DeepSeek to fail; assert throw

**Done when:** AC-2 (ingest PDF returns document_id + non-zero stats), AC-3 (no token → 401), AC-7 (same entity from two docs → one DB record with both doc IDs in source_doc_ids).

---

### Phase 3: Query Pipeline

**Goal:** `POST /api/query` fully implemented — hybrid search, graph expansion, reranking (with graceful degradation), and Claude generation returning answer + sources + debug.

Steps:
1. `lib/query/searcher.ts` — `hybridSearch(queryEmbedding, queryText, topK) → Chunk[]`. Calls `search_chunks_vector` (pgvector) and `chunks.content ILIKE` / pg_trgm similarity query. Merge results, deduplicate by chunk ID, return combined list.
2. `lib/query/expander.ts` — `expandGraph(queryEmbedding, maxHops) → { entityIds, chunks, entityNames }`. Calls `search_entities_vector` to get seed entity IDs. If zero seeds, returns empty (no expansion). Calls `expand_entity_graph(seedIds, maxHops)`. Fetches child chunks linked to all reachable entities via `chunk_entities`.
3. `lib/query/reranker.ts` — `rerank(query, candidates, topK) → RankedChunk[]`. POST to `SIDECAR_URL/rerank`. If sidecar unavailable (network error / non-200), fall back to returning candidates sorted by vector similarity score (NFR-4).
4. `lib/query/generator.ts` — `generate(query, rankedChunks) → { answer, sources }`. Fetches parent chunks for each top-k child (`SELECT * FROM chunks WHERE id = ANY($parentIds)`). Fetches community summaries via `search_communities_vector`. Assembles context string. Calls Anthropic Claude (`claude-sonnet-4-20250514`) with system prompt instructing citation of document IDs.
5. `src/app/api/query/route.ts` — wire up all stages:
   - Auth check → 401
   - Input validation → 400
   - Embed query
   - Hybrid search (searcher.ts)
   - Graph expansion (expander.ts)
   - Merge + dedup all candidates
   - Rerank (reranker.ts) with graceful degradation
   - Generate (generator.ts)
   - Return `{ answer, sources, debug: { vector_chunks, graph_chunks, reranked_results, entities_used } }`
6. Integration test (manual or automated): ingest two docs sharing an entity → query the entity → assert both doc IDs in `sources`.

**Done when:** AC-4 (cross-doc entity answer cites both docs), AC-5 (`debug.graph_chunks > 0` when entity in graph), AC-6 (`debug.vector_chunks > 0` against non-empty KB).

---

### Phase 4: Validation & Release Gate

**Goal:** All 10 ACs pass, `npx tsc --noEmit` clean, `npm run build` succeeds.

Steps:
1. Run `npx tsc --noEmit` — fix all type errors (AC-8).
2. Run `npm run build` — fix any build-time errors (AC-9).
3. Verify AC-1: `GET /api/health` with both services up → `{ ollama: true, sidecar: true }`.
4. Verify AC-10: `GET /api/health` with sidecar stopped → `{ ollama: true, sidecar: false }` and HTTP 200.
5. Verify AC-2: `POST /api/ingest` with small PDF + valid token → 200 + non-zero stats.
6. Verify AC-3: `POST /api/ingest` with no token → 401 `{ error: "Unauthorized" }`.
7. Verify AC-7: Ingest two docs with same organization name → single entity record in DB with both doc IDs.
8. Verify AC-4 + AC-5 + AC-6: Query after above ingest → answer cites both docs, graph_chunks > 0, vector_chunks > 0.

**Done when:** All 10 ACs verified, tsc clean, build passes.

---

## Risk & Mitigations

| Risk | Likelihood | Mitigation |
|------|------------|------------|
| qwen3:4b produces invalid JSON for entity extraction | High | extractor.ts strips markdown fences + retries; DeepSeek fallback as final safety net |
| Ingest exceeds 120s for large documents | Medium | AbortController with 115s on sidecar parse call; return 504 with descriptive message |
| IVFFlat index requires minimum rows before it's useful | Low | Index created upfront; Supabase falls back to sequential scan below threshold automatically |
| Entity dedup full-table scan slow at scale | Low | Acceptable for initial iteration; pg_trgm index on canonical_name is a future optimization |
| nomic-embed-text returns unexpected dimension | Low | Hard validation in embedder.ts before any DB write (NFR-5) |
| DeepSeek API key not configured | Medium | extractEntities throws with clear message; logged; returns 500 with "all extraction attempts failed" |
| Anthropic rate limit during generation | Low | Surface 500 with detail; caller retries; no retry logic in this iteration |

---

## Dependencies

- Supabase project with `pgvector` and `pg_trgm` extensions enabled (must be done before Phase 1 step 4)
- Ollama running locally with `qwen3:4b` and `nomic-embed-text` pulled
- Python 3.10+ with `pip` for sidecar
- `.env.local` with all 6 required credentials populated
- Node.js 18+ and npm

---

## Test Strategy

- **Unit tests** for: chunker (size bounds), normalizer (fuzzy dedup, canonical name generation), extractor (fallback routing via mocked fetch)
- **Integration tests** for: ingest happy path (real Supabase, real Ollama), query with graph expansion (after seeding 2 docs with shared entity)
- **Manual verification** for: `GET /api/health` with services up/down, auth rejection on both endpoints, `npm run build` and `npx tsc --noEmit`
