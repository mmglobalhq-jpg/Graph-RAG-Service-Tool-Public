# Graph RAG Knowledge Base API

See `.specify/memory/constitution.md` for principles and `specs/` for active feature specs and plans.

## Stack
- Next.js 14 (App Router, API routes only — no UI)
- TypeScript strict mode
- Supabase (PostgreSQL + pgvector)
- Ollama local models (qwen3:4b, nomic-embed-text)
- Python FastAPI sidecar (`/sidecar`) — Docling parsing + cross-encoder reranking

## Commands
- `npm run dev` — start Next.js dev server
- `npm run build` — production build
- `npx tsc --noEmit` — type check
- `bash scripts/run_sidecar.sh` — start Python sidecar (required before ingest/query)

## Environment
- Env vars in `.env.local` (never commit)
- Sidecar must be running for `/api/ingest` and `/api/query` to function
- Check `/api/health` to verify Ollama + sidecar connectivity

## Spec-kit workflow
- Follow: constitution → specify → clarify → plan → tasks → implement
- Don't bypass `/speckit.*` commands for feature work

## Clarification protocol
- Ask questions one at a time with options, brief explanation, and your recommendation