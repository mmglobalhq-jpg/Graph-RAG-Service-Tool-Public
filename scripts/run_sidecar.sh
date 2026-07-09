#!/bin/bash
set -e
cd "$(dirname "$0")/../sidecar"
if [ ! -d ".venv" ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install -r requirements.txt -q
.venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000 --reload
