from fastapi import FastAPI
from pydantic import BaseModel
from typing import Optional
import tempfile
import os
import base64

app = FastAPI(title="Graph RAG Sidecar")

_reranker = None


def get_reranker():
    global _reranker
    if _reranker is None:
        from sentence_transformers import CrossEncoder
        _reranker = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")
    return _reranker


class ParseRequest(BaseModel):
    file_base64: str
    filename: str
    mime_type: Optional[str] = None


class ParseResponse(BaseModel):
    markdown: str
    metadata: dict


def _parse_pdf(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    # Try pypdf first (fast, text-based PDFs)
    try:
        import pypdf
        import io
        reader = pypdf.PdfReader(io.BytesIO(file_bytes))
        pages = [page.extract_text() or "" for page in reader.pages]
        text = "\n\n".join(p.strip() for p in pages if p.strip())
        if text.strip():
            return text, {"page_count": len(reader.pages), "title": filename, "ocr": False}
    except ImportError:
        pass
    except Exception:
        pass  # corrupt or image-only PDF — fall through to Docling

    # Fallback: Docling (handles scanned PDFs via OCR)
    try:
        from docling.document_converter import DocumentConverter
        suffix = os.path.splitext(filename)[1] or ".pdf"
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
            f.write(file_bytes)
            tmp_path = f.name
        try:
            result = DocumentConverter().convert(tmp_path)
            md = result.document.export_to_markdown()
            meta = {
                "page_count": getattr(result.document, "page_count", None),
                "title": getattr(result.document, "title", filename),
                "ocr": True,
            }
            return md, meta
        except Exception:
            pass  # Docling failed — fall through to error
        finally:
            os.unlink(tmp_path)
    except ImportError:
        pass

    raise RuntimeError("No PDF parser available — install pypdf or docling")


def _parse_docx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    from docx import Document
    doc = Document(io.BytesIO(file_bytes))
    paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
    markdown = "\n\n".join(paragraphs)
    return markdown, {"title": filename, "paragraph_count": len(paragraphs)}


def _parse_html(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(file_bytes.decode("utf-8", errors="replace"), "lxml")
    for tag in soup(["script", "style", "nav", "footer", "header"]):
        tag.decompose()
    text = soup.get_text(separator="\n")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return "\n\n".join(lines), {"title": filename}


def _parse_xlsx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(file_bytes), read_only=True, data_only=True)
    sections = []
    for sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) if c is not None else "" for c in row]
            if any(c.strip() for c in cells):
                rows.append("| " + " | ".join(cells) + " |")
        if rows:
            sections.append(f"## {sheet_name}\n\n" + "\n".join(rows))
    return "\n\n".join(sections), {"title": filename, "sheet_count": len(wb.sheetnames)}


def _parse_csv(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    import csv
    text = file_bytes.decode("utf-8", errors="replace")
    reader = csv.reader(io.StringIO(text))
    rows = []
    for i, row in enumerate(reader):
        if not any(c.strip() for c in row):
            continue
        rows.append("| " + " | ".join(row) + " |")
        if i == 0:  # Insert separator after header row
            rows.append("| " + " | ".join(["---"] * len(row)) + " |")
    return "\n".join(rows), {"title": filename, "row_count": len(rows)}


def _parse_pptx(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    import io
    from pptx import Presentation
    prs = Presentation(io.BytesIO(file_bytes))
    slides = []
    for i, slide in enumerate(prs.slides, 1):
        texts = []
        for shape in slide.shapes:
            if hasattr(shape, "text") and shape.text.strip():
                texts.append(shape.text.strip())
        if texts:
            slides.append(f"## Slide {i}\n\n" + "\n\n".join(texts))
    return "\n\n".join(slides), {"title": filename, "slide_count": len(prs.slides)}


def _parse_text(file_bytes: bytes, filename: str) -> tuple[str, dict]:
    text = file_bytes.decode("utf-8", errors="replace")
    return text, {"title": filename}


@app.post("/parse", response_model=ParseResponse)
async def parse_document(req: ParseRequest):
    from fastapi import HTTPException
    try:
        file_bytes = base64.b64decode(req.file_base64)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 encoding")
    ext = os.path.splitext(req.filename)[1].lower()
    dispatch = {
        ".pdf":  _parse_pdf,
        ".docx": _parse_docx,
        ".html": _parse_html,
        ".htm":  _parse_html,
        ".xlsx": _parse_xlsx,
        ".csv":  _parse_csv,
        ".pptx": _parse_pptx,
        ".md":   _parse_text,
        ".txt":  _parse_text,
    }
    parser = dispatch.get(ext, _parse_text)
    try:
        markdown, metadata = parser(file_bytes, req.filename)
    except RuntimeError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Parse failed: {type(e).__name__}: {e}")
    return ParseResponse(markdown=markdown, metadata=metadata)


class RerankRequest(BaseModel):
    query: str
    candidates: list[dict]
    top_k: int = 5


class RerankResponse(BaseModel):
    ranked: list[dict]


@app.post("/rerank", response_model=RerankResponse)
async def rerank(req: RerankRequest):
    reranker = get_reranker()
    pairs = [(req.query, c["content"]) for c in req.candidates]
    scores = reranker.predict(pairs).tolist()
    ranked = sorted(
        [{"id": c["id"], "content": c["content"], "score": s}
         for c, s in zip(req.candidates, scores)],
        key=lambda x: x["score"],
        reverse=True,
    )
    return RerankResponse(ranked=ranked[: req.top_k])


@app.get("/health")
async def health():
    return {"status": "ok"}
