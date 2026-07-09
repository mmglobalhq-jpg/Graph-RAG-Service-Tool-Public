# Data Model: Graph RAG Knowledge Base API

**Feature:** specs/1-graph-rag-api/spec.md
**Created:** 2026-05-01

---

## Entity Relationship Overview

```
documents
  │ 1:N
  ▼
chunks ──────────────── chunk_entities ──────── entities
  (parent/child self-ref)                          │ N:M via edges
                                                   ▼
                                               edges (source → target)
                                               edges (semantically_related)

communities (standalone, future: linked to entities via entity_ids[])
```

---

## Table Definitions

### `documents`

One row per ingested document.

| Column     | Type        | Constraints              | Notes |
|------------|-------------|--------------------------|-------|
| `id`       | `uuid`      | PK, default gen_random_uuid() | Returned as `document_id` in ingest response |
| `title`    | `text`      | NOT NULL                 | From Docling metadata or filename |
| `source`   | `text`      |                          | Filename, URL, or external ID from caller |
| `doc_type` | `text`      |                          | `pdf`, `docx`, `html`, `md`, `txt` |
| `metadata` | `jsonb`     | default `{}`             | Docling page_count, other extracted metadata |
| `created_at` | `timestamptz` | default now()        | |

**Validation rules:**
- `title` must not be empty string
- `doc_type` must be one of: `pdf`, `docx`, `html`, `md`, `txt`

---

### `chunks`

Parent and child text segments. Self-referential hierarchy.

| Column        | Type          | Constraints                      | Notes |
|---------------|---------------|----------------------------------|-------|
| `id`          | `uuid`        | PK                               | |
| `document_id` | `uuid`        | FK → documents(id) ON DELETE CASCADE | |
| `parent_id`   | `uuid`        | FK → chunks(id) ON DELETE CASCADE, nullable | null = this is a parent chunk |
| `content`     | `text`        | NOT NULL                         | Raw text of the chunk |
| `embedding`   | `vector(768)` |                                  | nomic-embed-text output; must be exactly 768-dim |
| `chunk_index` | `integer`     |                                  | Ordinal position within document |
| `is_parent`   | `boolean`     | default false                    | true = parent chunk (~800 tokens) |
| `token_count` | `integer`     |                                  | Approximate token count |
| `metadata`    | `jsonb`       | default `{}`                     | |

**Validation rules:**
- `embedding` must have exactly 768 dimensions; hard error if not (NFR-5)
- `is_parent = true` → `parent_id` must be null
- `is_parent = false` → `parent_id` must reference a valid parent chunk in the same document

**Indexes:**
- `chunks_embedding_idx` — IVFFlat cosine, lists=100 (child chunk vector search)
- `chunks_trgm_idx` — GIN trgm on `content` (keyword search, FR-9)
- `chunks_document_id_idx` — btree on `document_id`
- `chunks_parent_id_idx` — btree on `parent_id`

---

### `entities`

Graph nodes. Each row is a deduplicated named entity.

| Column          | Type          | Constraints       | Notes |
|-----------------|---------------|-------------------|-------|
| `id`            | `uuid`        | PK                | |
| `name`          | `text`        | NOT NULL          | Surface form as extracted (e.g., "The Fed") |
| `canonical_name`| `text`        | NOT NULL          | Normalized form (e.g., "federal_reserve") — dedup key |
| `entity_type`   | `text`        | NOT NULL          | Enum: `PERSON`, `ORG`, `CONCEPT`, `REGULATION`, `PRODUCT`, `EVENT`, `OTHER` |
| `description`   | `text`        |                   | One-sentence context description |
| `embedding`     | `vector(768)` |                   | Embedding of canonical_name + description |
| `source_doc_ids`| `uuid[]`      | default `{}`      | All documents that mention this entity |
| `metadata`      | `jsonb`       | default `{}`      | |

**Validation rules:**
- `entity_type` must be one of the 7 defined values (P1)
- `canonical_name` is the dedup key — two entities with the same `canonical_name` are the same entity; merging updates `source_doc_ids` and `name` (longest wins)
- `embedding` must be 768-dim; hard error if not (NFR-5)
- `source_doc_ids` must never be empty on a persisted row

**Indexes:**
- `entities_embedding_idx` — IVFFlat cosine, lists=50
- `entities_canonical_name_idx` — btree (dedup lookup)
- `entities_type_idx` — btree (type filtering)

---

### `edges`

Directed relationships between entities.

| Column              | Type        | Constraints                                    | Notes |
|---------------------|-------------|------------------------------------------------|-------|
| `id`                | `uuid`      | PK                                             | |
| `source_entity_id`  | `uuid`      | FK → entities(id) ON DELETE CASCADE            | |
| `target_entity_id`  | `uuid`      | FK → entities(id) ON DELETE CASCADE            | |
| `relationship_type` | `text`      | NOT NULL                                       | e.g., `issued_by`, `related_to`, `supersedes`, `semantically_related` |
| `weight`            | `float`     | default 1.0                                    | Confidence score 0.0–1.0 |
| `context`           | `text`      |                                                | Sentence the relationship was extracted from |
| `source_doc_id`     | `uuid`      | FK → documents(id) ON DELETE CASCADE, nullable | null for embedding-based semantic edges |
| `created_at`        | `timestamptz` | default now()                               | |

**Unique constraint:** `(source_entity_id, target_entity_id, relationship_type)` — prevents duplicate edges of the same type between two entities.

**Validation rules:**
- `weight` must be in range [0.0, 1.0]
- `relationship_type` must not be empty string
- `source_entity_id` ≠ `target_entity_id` (no self-loops)

**Indexes:**
- `edges_source_idx` — btree on `source_entity_id`
- `edges_target_idx` — btree on `target_entity_id`

---

### `chunk_entities`

Junction table — which entities appear in which chunk.

| Column      | Type   | Constraints                              |
|-------------|--------|------------------------------------------|
| `chunk_id`  | `uuid` | FK → chunks(id) ON DELETE CASCADE        |
| `entity_id` | `uuid` | FK → entities(id) ON DELETE CASCADE      |

**Primary key:** `(chunk_id, entity_id)`

**Indexes:**
- `chunk_entities_entity_idx` — btree on `entity_id` (graph expansion: find chunks by entity)

---

### `communities`

LLM-summarized entity clusters. Manually populated in this iteration.

| Column       | Type          | Constraints | Notes |
|--------------|---------------|-------------|-------|
| `id`         | `uuid`        | PK          | |
| `label`      | `text`        | NOT NULL    | Short human-readable cluster label |
| `summary`    | `text`        | NOT NULL    | LLM-generated summary of the cluster |
| `embedding`  | `vector(768)` |             | Embedding of summary for vector search |
| `entity_ids` | `uuid[]`      | NOT NULL    | Entities in this cluster |
| `created_at` | `timestamptz` | default now() | |

**Indexes:**
- `communities_embedding_idx` — IVFFlat cosine, lists=20

---

## SQL Functions

| Function                   | Signature | Purpose |
|----------------------------|-----------|---------|
| `find_nearby_entities`     | `(query_embedding vector, distance_threshold float, max_results int)` → `setof entities` | Cosine neighbor search for entity linker |
| `search_chunks_vector`     | `(query_embedding vector, match_count int)` → `setof chunks` | IVFFlat search on child chunks only (`is_parent = false`) |
| `search_entities_vector`   | `(query_embedding vector, match_count int)` → `setof entities` | IVFFlat search on entities |
| `expand_entity_graph`      | `(seed_ids uuid[], max_hops int)` → `setof uuid` | Recursive CTE traversal; returns all reachable entity IDs within hop limit; cycle-safe via visited array |
| `search_communities_vector`| `(query_embedding vector, match_count int)` → `setof communities` | IVFFlat search on communities |

---

## Hardcoded Constants

| Constant          | Value  | Location              | Used by |
|-------------------|--------|-----------------------|---------|
| `FUZZY_THRESHOLD` | `0.82` | `lib/ingestion/normalizer.ts` | Entity dedup (FR-6) |
| `LINK_DISTANCE`   | `0.12` | `lib/ingestion/linker.ts`    | Semantic edge creation (FR-7) |
| `PARENT_SIZE`     | `800`  | `lib/ingestion/chunker.ts`   | Parent chunk token target |
| `CHILD_SIZE`      | `200`  | `lib/ingestion/chunker.ts`   | Child chunk token target |
| `DEFAULT_MAX_HOPS`| `2`    | `lib/query/expander.ts`      | Graph expansion default (FR-8) |
| `DEFAULT_TOP_K`   | `5`    | `src/app/api/query/route.ts` | Reranker top-k default |

---

## State Transitions

### Document lifecycle

```
[API request received]
  → [validated] (auth + format check)
  → [parsed] (Docling sidecar)
  → [chunked] (parent/child in memory)
  → [embedded] (all chunks have 768-dim vectors)
  → [extracted] (entities + relationships in memory)
  → [normalized] (dedup applied, canonical names assigned)
  → [persisted] (document row + chunks + entities + edges + chunk_entities written)
  → [linked] (semantic edges created via find_nearby_entities)
  → COMPLETE — document_id returned

On failure at any stage after [persisted]:
  → DELETE documents WHERE id = $docId (cascades chunks, chunk_entities)
  → Cleanup newly created entities with empty source_doc_ids
  → Return HTTP 500
```
