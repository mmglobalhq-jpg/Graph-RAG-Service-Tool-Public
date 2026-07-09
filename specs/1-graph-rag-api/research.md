# Research: Graph RAG Knowledge Base API

**Feature:** specs/1-graph-rag-api/spec.md
**Created:** 2026-05-01

---

## Decision 1: P2 Atomicity — Ingest Rollback Strategy

**Decision:** Application-level cascade + selective entity cleanup.

**Rationale:** The Supabase JS client does not expose multi-table Postgres transactions directly. A pure RPC approach would require a large `plpgsql` function accepting all ingest data as JSON — complex to maintain and schema-coupled. The cascade approach is pragmatic:

1. Complete all non-DB work first (parse → chunk → embed → extract → normalize). No DB writes until all in-memory data is ready.
2. Insert `documents` row first. All subsequent writes hold a reference to this ID.
3. Insert `chunks` (with `document_id` FK), `entities` (upsert by canonical_name, append to `source_doc_ids`), `edges`, `chunk_entities` in that order.
4. On any DB error: `DELETE FROM documents WHERE id = $docId` — this cascades to `chunks` and `chunk_entities`. For `entities`: remove `$docId` from `source_doc_ids`; if `source_doc_ids` becomes empty, delete the entity row.

**Alternatives considered:**
- Single Postgres RPC wrapping all inserts — guarantees true atomicity but couples schema to a large function; deferred to future iteration if compensation proves insufficient.
- Supabase transactions via `rpc()` — requires wrapping all inserts in a stored procedure; adds significant complexity for the first iteration.

---

## Decision 2: Next.js 14 Route Timeout (NFR-6)

**Decision:** `export const maxDuration = 120` per route handler + 115s AbortController on sidecar parse call.

**Rationale:** Next.js 14 App Router supports `maxDuration` (seconds) as a named export on route handlers. This is the documented way to override the default execution limit. An AbortController with 115s on the Docling sidecar call ensures parse failures return a descriptive error before the 120s wall-clock limit, avoiding a generic gateway timeout.

**Note:** `maxDuration` is enforced by Vercel at deploy time. In local development (`npm run dev`), Node.js will not enforce this limit — only the client timeout matters. The implementation should still set it for production correctness.

---

## Decision 3: Entity Dedup Against Existing DB Records

**Decision:** Two-pass dedup — in-batch first, then DB lookup by canonical_name, then fuzzy check against existing canonical names using `FUZZY_THRESHOLD = 0.82`.

**Rationale:** Entity dedup must span both the current extraction batch and the existing graph. Strategy:

1. **In-batch dedup**: Before any DB writes, group extracted entities by canonical name within the current batch. Merge duplicates, pick the longest description.
2. **DB lookup**: For each unique canonical name, query `entities` table with exact match (`WHERE canonical_name = ?`). If found, it's a known entity — update `source_doc_ids`, skip insert.
3. **Fuzzy DB check**: For new canonical names with no exact match, fetch all existing canonical names and apply Levenshtein similarity >= 0.82. If matched, merge into the existing record. This is a full-table scan on `entities`; acceptable at current scale.

**Alternatives considered:**
- In-memory entity index (load all entities at startup) — better performance at scale, unnecessary for initial iteration.
- pg_trgm similarity search in DB — offloads fuzzy matching to Postgres; can be added in a future iteration if entity count grows large.

---

## Decision 4: IVFFlat `lists` Parameter Values

**Decision:** Use build-prompt values: `chunks` → 100, `entities` → 50, `communities` → 20.

**Rationale:** The conventional heuristic is `lists ≈ sqrt(N)` for datasets up to ~1M rows, or `rows / 1000` at larger scale. For an initial knowledge base (hundreds to low thousands of rows), the build-prompt values are appropriate and match Supabase's own recommendations. These can be rebuilt (`REINDEX`) as the dataset grows without schema changes.

---

## Decision 5: Graph Expansion — Cycle Prevention in Recursive CTE

**Decision:** Use the standard Postgres recursive CTE `visited` set pattern to prevent infinite cycles.

**Rationale:** Entity graphs can contain cycles (A → B → A via different relationship types). The `expand_entity_graph` function must track visited entity IDs and stop recursion when an entity has already been visited or `max_hops` is reached. The Postgres recursive CTE `WITH RECURSIVE` supports this via an array accumulator.

---

## Decision 6: Parent Chunk Retrieval at Generation Time

**Decision:** Child chunks are retrieved by search; their parent chunks are fetched by `parent_id` JOIN at generation time.

**Rationale:** Only child chunks (~200 tokens) are indexed for retrieval precision. But the generator needs richer context (~800-token parent). After reranking, the generator fetches the parent chunk for each top-N child chunk via a single `SELECT * FROM chunks WHERE id IN (SELECT parent_id FROM chunks WHERE id = ANY($childIds))`. This avoids embedding large parent chunks and keeps the IVFFlat index fast.
