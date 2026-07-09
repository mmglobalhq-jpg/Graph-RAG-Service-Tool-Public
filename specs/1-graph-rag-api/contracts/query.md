# Contract: POST /api/query

**Auth:** Bearer token required (`Authorization: Bearer <API_SECRET_KEY>`)
**Content-Type:** `application/json`

---

## Request

```json
{
  "query": "What regulations apply to mortgage-backed securities?",
  "options": {
    "max_hops": 2,
    "top_k": 5
  }
}
```

| Field | Type | Required | Default | Notes |
|-------|------|----------|---------|-------|
| `query` | string | Yes | — | Natural-language question |
| `options.max_hops` | integer | No | `2` | Graph traversal depth (1–5) |
| `options.top_k` | integer | No | `5` | Number of reranked results to send to generator |

---

## Response — 200 OK

```json
{
  "answer": "Mortgage-backed securities are primarily regulated by...",
  "sources": [
    "550e8400-e29b-41d4-a716-446655440000",
    "7c9e6679-7425-40de-944b-e07fc1f90ae7"
  ],
  "debug": {
    "vector_chunks": 8,
    "graph_chunks": 14,
    "reranked_results": 5,
    "entities_used": ["Federal Reserve", "MBS", "Dodd-Frank Act"]
  }
}
```

| Field | Type | Notes |
|-------|------|-------|
| `answer` | string | Synthesized answer from Claude |
| `sources` | string[] | document_ids of documents that contributed context to the answer |
| `debug.vector_chunks` | integer | Chunks retrieved by vector+keyword hybrid search |
| `debug.graph_chunks` | integer | Additional chunks surfaced via graph expansion (0 if no seeds found) |
| `debug.reranked_results` | integer | Candidates kept after cross-encoder reranking |
| `debug.entities_used` | string[] | Entity names used as graph expansion seeds |

**Note on sidecar unavailability (NFR-4):** If the cross-encoder sidecar is down, results are returned ranked by vector similarity score. `debug.reranked_results` will equal the number of combined candidates rather than the top-k subset.

---

## Response — 400 Bad Request

```json
{ "error": "Missing required field: query" }
```

---

## Response — 401 Unauthorized

```json
{ "error": "Unauthorized" }
```

---

## Response — 500 Internal Server Error

```json
{
  "error": "Query pipeline failed at stage: generate",
  "detail": "Anthropic API returned 529"
}
```

---

## Processing Stages (in order)

1. Auth check → 401 if invalid
2. Input validation → 400 if `query` missing
3. Embed query → 768-dim vector via nomic-embed-text
4. Hybrid search → `search_chunks_vector` (cosine) + pg_trgm keyword on `chunks.content` → merge, deduplicate
5. Entity seeding → `search_entities_vector` on query embedding → collect seed entity IDs
6. Graph expansion → `expand_entity_graph(seed_ids, max_hops)` → additional entity IDs → fetch linked child chunks
7. Merge + deduplicate all candidates (vector chunks + graph chunks)
8. Reranking → sidecar cross-encoder; if sidecar unavailable, sort by vector score (NFR-4)
9. Parent chunk fetch → retrieve parent chunks for top-k results
10. Community context → `search_communities_vector` → include relevant community summaries
11. Generation → assemble context + Claude → answer + sources
12. Return 200
