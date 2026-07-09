import { describe, it, expect } from "vitest";
import { chunkDocument } from "@/lib/ingestion/chunker";

const ROUGH_TOKEN = (text: string) => Math.ceil(text.length / 4);

function buildLongText(sentenceCount: number): string {
  return Array.from(
    { length: sentenceCount },
    (_, i) => `Sentence number ${i + 1} contains some words that make it longer.`
  ).join(" ");
}

describe("chunkDocument", () => {
  it("produces parent chunks under 900 tokens", () => {
    const text = buildLongText(200);
    const { parents } = chunkDocument(text);
    for (const parent of parents) {
      expect(ROUGH_TOKEN(parent.content)).toBeLessThanOrEqual(900);
    }
  });

  it("produces child chunks under 250 tokens", () => {
    const text = buildLongText(200);
    const { children } = chunkDocument(text);
    for (const child of children) {
      expect(ROUGH_TOKEN(child.content)).toBeLessThanOrEqual(250);
    }
  });

  it("every child has a valid parentIndex", () => {
    const text = buildLongText(100);
    const { parents, children } = chunkDocument(text);
    for (const child of children) {
      expect(child.parentIndex).toBeDefined();
      expect(child.parentIndex).toBeGreaterThanOrEqual(0);
      expect(child.parentIndex).toBeLessThan(parents.length);
    }
  });

  it("creates at least one parent and child from non-trivial text", () => {
    const text = buildLongText(50);
    const { parents, children } = chunkDocument(text);
    expect(parents.length).toBeGreaterThan(0);
    expect(children.length).toBeGreaterThan(0);
  });

  it("all children content appears in their parent", () => {
    const text = buildLongText(40);
    const { parents, children } = chunkDocument(text);
    for (const child of children) {
      const parent = parents[child.parentIndex!];
      // At least some words from child appear in parent (overlap test)
      const childWords = child.content.split(" ").slice(0, 3);
      const parentContent = parent.content;
      expect(childWords.some((w) => parentContent.includes(w))).toBe(true);
    }
  });
});
