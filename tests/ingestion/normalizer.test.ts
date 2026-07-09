import { describe, it, expect } from "vitest";
import { normalizeEntities, toCanonical, FUZZY_THRESHOLD } from "@/lib/ingestion/normalizer";
import type { DBEntity } from "@/lib/ingestion/normalizer";

const mockDB: DBEntity[] = [
  {
    id: "uuid-1",
    canonical_name: "federal_reserve",
    name: "Federal Reserve",
    description: "Central bank of the United States",
    source_doc_ids: ["doc-1"],
  },
];

describe("toCanonical", () => {
  it("lowercases and replaces spaces with underscores", () => {
    expect(toCanonical("Federal Reserve")).toBe("federal_reserve");
  });

  it("strips special characters", () => {
    expect(toCanonical("U.S. Treasury")).toBe("us_treasury");
  });
});

describe("normalizeEntities", () => {
  it("merges 'Federal Reserves' (plural typo) into existing 'federal_reserve' via fuzzy match", () => {
    // toCanonical("Federal Reserves") = "federal_reserves"
    // similarity("federal_reserves", "federal_reserve") = 1 - 1/16 = 0.9375 >= 0.82
    const result = normalizeEntities(
      [{ name: "Federal Reserves", type: "ORG", description: "Central bank" }],
      mockDB
    );
    expect(result).toHaveLength(1);
    expect(result[0].isDuplicate).toBe(true);
    expect(result[0].mergeTargetCanonical).toBe("federal_reserve");
  });

  it("deduplicates within the batch by canonical name", () => {
    const result = normalizeEntities(
      [
        { name: "Federal Reserve", type: "ORG", description: "Short desc" },
        { name: "federal reserve", type: "ORG", description: "Longer description wins here" },
      ],
      []
    );
    expect(result).toHaveLength(1);
    expect(result[0].description).toBe("Longer description wins here");
  });

  it("marks entity with similarity below threshold as new", () => {
    const result = normalizeEntities(
      [{ name: "Apple Inc", type: "ORG", description: "Tech company" }],
      mockDB
    );
    expect(result).toHaveLength(1);
    expect(result[0].isDuplicate).toBe(false);
  });

  it("exact canonical match is always treated as duplicate", () => {
    const result = normalizeEntities(
      [{ name: "Federal Reserve", type: "ORG", description: "Some description" }],
      mockDB
    );
    expect(result[0].isDuplicate).toBe(true);
    expect(result[0].mergeTargetId).toBe("uuid-1");
  });

  it("FUZZY_THRESHOLD constant is 0.82", () => {
    expect(FUZZY_THRESHOLD).toBe(0.82);
  });
});
