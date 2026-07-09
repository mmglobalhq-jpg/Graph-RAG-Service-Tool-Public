# Contract: GET /api/health

**Auth:** None required (FR-11, AC-10)
**Returns:** HTTP 200 always — even when services are down.

---

## Response — 200 OK (all healthy)

```json
{
  "ollama": true,
  "sidecar": true
}
```

## Response — 200 OK (services degraded)

```json
{
  "ollama": false,
  "sidecar": true
}
```

| Field | Type | Notes |
|-------|------|-------|
| `ollama` | boolean | `true` if Ollama responds to a lightweight ping (e.g., `GET /api/tags`); `false` otherwise |
| `sidecar` | boolean | `true` if the Python sidecar responds to `GET /health`; `false` otherwise |

**Important:** This endpoint MUST return HTTP 200 regardless of service status. A `false` flag
indicates degradation, not an error response. Never return 4xx or 5xx from this endpoint.
