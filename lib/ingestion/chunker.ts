export interface Chunk {
  content: string;
  isParent: boolean;
  parentIndex?: number;
  chunkIndex: number;
  tokenCount: number;
}

const PARENT_SIZE = 800;
const CHILD_SIZE = 200;

function roughTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

function splitIntoSentences(text: string): string[] {
  return text.match(/[^.!?\n]+[.!?\n]+|\S[^.!?\n]*/g) ?? [text];
}

export function chunkDocument(markdown: string): {
  parents: Chunk[];
  children: Chunk[];
} {
  const sentences = splitIntoSentences(markdown).filter((s) => s.trim().length > 0);
  const parents: Chunk[] = [];

  // Build parent chunks (~800 tokens, 3-sentence overlap)
  let buffer: string[] = [];
  let bufTokens = 0;
  let parentIdx = 0;

  for (const sentence of sentences) {
    const t = roughTokenCount(sentence);
    if (bufTokens + t > PARENT_SIZE && buffer.length > 0) {
      const content = buffer.join(" ").trim();
      parents.push({ content, isParent: true, chunkIndex: parentIdx++, tokenCount: roughTokenCount(content) });
      buffer = buffer.slice(-3);
      bufTokens = buffer.reduce((a, s) => a + roughTokenCount(s), 0);
    }
    buffer.push(sentence);
    bufTokens += t;
  }
  if (buffer.length > 0) {
    const content = buffer.join(" ").trim();
    parents.push({ content, isParent: true, chunkIndex: parentIdx, tokenCount: roughTokenCount(content) });
  }

  // Build child chunks per parent (~200 tokens, 2-sentence overlap)
  const children: Chunk[] = [];
  let childIdx = 0;

  for (let pi = 0; pi < parents.length; pi++) {
    const parentSentences = splitIntoSentences(parents[pi].content).filter((s) => s.trim().length > 0);
    let cbuf: string[] = [];
    let ctok = 0;

    for (const s of parentSentences) {
      const t = roughTokenCount(s);
      if (ctok + t > CHILD_SIZE && cbuf.length > 0) {
        const content = cbuf.join(" ").trim();
        children.push({ content, isParent: false, parentIndex: pi, chunkIndex: childIdx++, tokenCount: roughTokenCount(content) });
        cbuf = cbuf.slice(-2);
        ctok = cbuf.reduce((a, x) => a + roughTokenCount(x), 0);
      }
      cbuf.push(s);
      ctok += t;
    }
    if (cbuf.length > 0) {
      const content = cbuf.join(" ").trim();
      children.push({ content, isParent: false, parentIndex: pi, chunkIndex: childIdx++, tokenCount: roughTokenCount(content) });
    }
  }

  return { parents, children };
}
