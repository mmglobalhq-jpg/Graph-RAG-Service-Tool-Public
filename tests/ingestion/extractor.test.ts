import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { extractEntities } from "@/lib/ingestion/extractor";

const VALID_RESPONSE = {
  entities: [{ name: "Acme Corp", type: "ORG", description: "A company" }],
  relationships: [],
};

function makeOkResponse(body: unknown) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(body) } }],
    }),
    { status: 200 }
  );
}

function makeErrorResponse(status: number) {
  return new Response("Service Unavailable", { status });
}

describe("extractEntities", () => {
  beforeEach(() => {
    process.env.OLLAMA_BASE_URL = "http://localhost:11434";
    process.env.OLLAMA_MODEL = "qwen3:4b";
    process.env.DEEPSEEK_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns source='local' when Ollama succeeds on first attempt", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeOkResponse(VALID_RESPONSE)));
    const result = await extractEntities("Some text");
    expect(result.source).toBe("local");
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("falls back to DeepSeek after two Ollama failures; returns source='api'", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(makeErrorResponse(503))
      .mockResolvedValueOnce(makeErrorResponse(503))
      .mockResolvedValueOnce(makeOkResponse(VALID_RESPONSE));
    vi.stubGlobal("fetch", fetchMock);
    const result = await extractEntities("Some text");
    expect(result.source).toBe("api");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("throws when all three attempts fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(makeErrorResponse(503))
    );
    await expect(extractEntities("Some text")).rejects.toThrow();
  });

  it("DeepSeek is never called when Ollama succeeds", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeOkResponse(VALID_RESPONSE));
    vi.stubGlobal("fetch", fetchMock);
    await extractEntities("Some text");
    const deepseekCalls = fetchMock.mock.calls.filter((call) =>
      (call[0] as string).includes("deepseek")
    );
    expect(deepseekCalls).toHaveLength(0);
  });
});
