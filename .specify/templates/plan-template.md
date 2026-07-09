# Plan: [FEATURE_TITLE]

**Spec:** [path/to/spec.md]
**Status:** Draft | Approved | In Progress | Complete
**Created:** [YYYY-MM-DD]

---

## Constitution Check

Confirm this plan does not violate any principle before proceeding:

- [ ] P1 Schema-Bound Storage — all DB writes conform to schema; embeddings are 768-dim
- [ ] P2 Pipeline Atomicity — no partial writes; failure returns 500 with error detail
- [ ] P3 Local-First Model Routing — Ollama attempted twice before DeepSeek fallback
- [ ] P4 Graph-Augmented Retrieval — graph expansion always attempted when seeds exist
- [ ] P5 Authenticated API Access — Bearer token checked before any processing

---

## Approach

[2–4 sentences describing the implementation strategy and key decisions.]

---

## Phases

### Phase 1: [Name]

**Goal:** [What this phase delivers]

Steps:
1. [Step]
2. [Step]

**Done when:** [Exit criterion]

### Phase 2: [Name]

**Goal:** [What this phase delivers]

Steps:
1. [Step]

**Done when:** [Exit criterion]

---

## Risk & Mitigations

| Risk | Likelihood | Mitigation |
|------|------------|------------|
| [Risk] | Low/Med/High | [Mitigation] |

---

## Dependencies

- [External service / library / other feature]

---

## Test Strategy

- Unit tests for: [list — e.g. chunker, normalizer, extractor fallback logic]
- Integration tests for: [list — e.g. ingest happy path, query with graph expansion]
- Manual verification: [list — e.g. GET /api/health, POST /api/ingest with sample PDF]
