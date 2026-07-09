# Tasks: [FEATURE_TITLE]

**Plan:** [path/to/plan.md]
**Sprint / Milestone:** [label]
**Created:** [YYYY-MM-DD]

---

## Task List

Tasks are tagged with the principle they serve (P1–P5) for traceability.

### Setup / Infrastructure

- [ ] [TASK-1] [Description] `[P#]`
- [ ] [TASK-2] [Description] `[P#]`

### Ingestion Pipeline

- [ ] [TASK-3] Sidecar parse call + error handling `[P2]`
- [ ] [TASK-4] Parent/child chunking `[P1, P2]`
- [ ] [TASK-5] Batch embedding via nomic-embed-text `[P1, P3]`
- [ ] [TASK-6] Entity extraction — Ollama primary, DeepSeek fallback `[P3]`
- [ ] [TASK-7] Entity normalization + dedup `[P1]`
- [ ] [TASK-8] Supabase upsert — entities, edges, chunk_entities `[P1, P2]`
- [ ] [TASK-9] Embedding-based entity linking pass `[P4]`

### Query Pipeline

- [ ] [TASK-10] Hybrid search — vector + pg_trgm keyword `[P4]`
- [ ] [TASK-11] Graph expansion via recursive CTE `[P4]`
- [ ] [TASK-12] Cross-encoder reranking via sidecar `[P4]`
- [ ] [TASK-13] Context assembly + Claude generation `[P4]`
- [ ] [TASK-14] Auth middleware — Bearer token check `[P5]`

### Testing

- [ ] [TASK-15] Unit tests — chunker `[P1, P2]`
- [ ] [TASK-16] Unit tests — normalizer `[P1]`
- [ ] [TASK-17] Unit tests — extractor fallback routing `[P3]`
- [ ] [TASK-18] Integration test — ingest happy path `[P2]`
- [ ] [TASK-19] Integration test — query with graph expansion `[P4]`
- [ ] [TASK-20] Auth rejection test — missing / invalid token `[P5]`

### Observability / Cleanup

- [ ] [TASK-21] Log extraction routing outcome (local vs api) per chunk `[P3]`
- [ ] [TASK-22] Include debug stats in query response `[P4]`

---

## Definition of Done

- All tasks checked off
- `npx tsc --noEmit` passes
- `npm run build` passes
- Constitution Check in plan confirmed ✅
- `GET /api/health` returns `{ ollama: true, sidecar: true }`
- `POST /api/ingest` with a sample PDF returns `document_id` and non-zero `stats`
- `POST /api/query` returns answer citing correct source document IDs
