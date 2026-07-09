# Contract: POST /api/ingest

**Auth:** Bearer token required (`Authorization: Bearer <API_SECRET_KEY>`)
**Content-Type:** `multipart/form-data` OR `application/json`
**Timeout:** 120 seconds (NFR-6)

---

## Request — multipart/form-data

```
POST /api/ingest
Content-Type: multipart/form-data
Authorization: Bearer <token>

file: <binary file>          # Required. PDF, DOCX, HTML, MD, or TXT.
title: <string>              # Optional. Defaults to filename.
source: <string>             # Optional. Caller-supplied identifier (URL, external ID).
```

## Request — application/json

```json
{
  "file": "<base64-encoded file content>",
  "filename": "document.pdf",
  "title": "Optional title",
  "source": "optional-external-id"
}
```

---

## Response — 200 OK

```json
{
  "success": true,
  "document_id": "550e8400-e29b-41d4-a716-446655440000",
  "stats": {
    "parents": 12,
    "children": 48,
    "entities": 23,
    "relationships": 31
  }
}
```

- `document_id`: UUID of the created document record
- `stats.parents`: number of parent chunks (~800-token) created
- `stats.children`: number of child chunks (~200-token) created
- `stats.entities`: number of unique entity records in DB after dedup (includes merged)
- `stats.relationships`: number of edge records created (extracted + semantic)

---

## Response — 400 Bad Request

Unsupported file format:
```json
{
  "error": "Unsupported file type: .xls. Accepted formats: pdf, docx, html, md, txt"
}
```

Missing required field:
```json
{
  "error": "Missing required field: file"
}
```

---

## Response — 401 Unauthorized

```json
{ "error": "Unauthorized" }
```

Returned when `Authorization` header is absent or token does not match `API_SECRET_KEY`.

---

## Response — 500 Internal Server Error

Pipeline failure (any stage):
```json
{
  "error": "Ingest pipeline failed at stage: extract",
  "detail": "All extraction attempts failed: Ollama unavailable, DeepSeek returned 503"
}
```

---

## Response — 504 Gateway Timeout

Pipeline exceeded 120-second limit:
```json
{
  "error": "Ingest timed out after 120 seconds. Document may be too large for synchronous processing."
}
```

---

## Processing Stages (in order)

1. Auth check → 401 if invalid
2. Format validation → 400 if unsupported
3. Sidecar parse (Docling) → markdown + metadata
4. Chunking → parent/child hierarchy in memory
5. Embedding → all chunks get 768-dim vectors
6. Entity extraction → Ollama (2 attempts) → DeepSeek fallback
7. Entity normalization → fuzzy dedup (FUZZY_THRESHOLD=0.82)
8. DB writes → documents, chunks, entities, edges, chunk_entities
9. Entity linking pass → semantic edges (LINK_DISTANCE=0.12)
10. Return 200 with document_id and stats

On failure at step 8+: rollback via cascade delete + entity cleanup, return 500.
