import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../helpers/msw-server";
import { probePngDimensions } from "@/lib/imaging/png";
import { getSecrets, type Secrets } from "@/lib/secrets";
import { OPENAI_CHAT_URL, OPENAI_VISION_MODEL, createOpenAiProvider } from "@/lib/vision/openai";
import { OPENROUTER_CHAT_URL, OPENROUTER_MODEL_DEFAULT, createOpenRouterProvider } from "@/lib/vision/openrouter";
import { GEMINI_MODEL_DEFAULT, createGeminiProvider, geminiGenerateUrl } from "@/lib/vision/gemini";
import { buildVisionInput } from "../fixtures/vision/input";
import {
  GEMINI_NO_PARTS,
  HOSTILE_SUMMARY,
  OPENAI_EMPTY_CHOICES,
  OPENAI_MALFORMED,
  OPENAI_WRONG_SHAPE,
  happyGeminiResponse,
  happyOpenAiResponse,
} from "../fixtures/vision/responses";

// Remote vision providers against msw-mocked PINNED hosts (TEST_PLAN §4.6,
// BUILD_PLAN T20): happy / 401 / 500 / malformed / 2 MB body / abort-timeout
// per host, plus request-shape snapshots (downscaled images only, region
// table present, no credentials in the body). Providers never throw — every
// failure degrades to status "error" so the chain falls through (D5).

const visionInput = buildVisionInput();

function secretsFor(over: Record<string, string>): Secrets {
  return getSecrets({ NODE_ENV: "test", ...over });
}

interface Captured {
  url: string;
  headers: Headers;
  body: string;
}

function captureRequests(responder: (request: Request) => Promise<Response>): Captured[] {
  const captured: Captured[] = [];
  server.use(
    http.post(OPENAI_CHAT_URL, async ({ request }) => {
      captured.push({ url: request.url, headers: request.headers, body: await request.text() });
      return responder(request);
    }),
    http.post(OPENROUTER_CHAT_URL, async ({ request }) => {
      captured.push({ url: request.url, headers: request.headers, body: await request.text() });
      return responder(request);
    }),
    http.post("**/generativelanguage.googleapis.com/**", async ({ request }) => {
      captured.push({ url: request.url, headers: request.headers, body: await request.text() });
      return responder(request);
    }),
  );
  return captured;
}

function embeddedPngs(body: string): string[] {
  // OpenAI/OpenRouter: multimodal data URLs. Gemini: raw base64 inlineData fields.
  const dataUrls = [...body.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)].map((m) => m[1]!);
  if (dataUrls.length > 0) {
    return dataUrls;
  }
  return [...body.matchAll(/"data":"([A-Za-z0-9+/=]{100,})"/g)].map((m) => m[1]!);
}

/** Assert the ARCH §8.2 request contract on a captured provider request. */
function assertRequestShape(captured: Captured): void {
  const bodyJson = JSON.parse(captured.body) as Record<string, unknown>;
  // 1. exactly three embedded PNG images, each ≤1024 px long edge (no full-res)
  const images = embeddedPngs(captured.body);
  expect(images).toHaveLength(3);
  for (const base64 of images) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const dims = probePngDimensions(bytes);
    expect(dims).not.toBeNull();
    expect(Math.max(dims!.width, dims!.height)).toBeLessThanOrEqual(1024);
  }
  // 2. the region table + pixel ratio are in the prompt
  expect(captured.body).toContain("region at top-right");
  expect(captured.body).toContain("% of pixels differing");
  // 3. no credentials in the body — auth lives in headers only
  expect(captured.body).not.toContain("Bearer");
  expect(captured.body).not.toContain("test-openai-key");
  expect(captured.body).not.toContain("test-openrouter-key");
  expect(captured.body).not.toContain("test-gemini-key");
  // 4. JSON, not html/markdown scaffolding
  expect(bodyJson).toBeTruthy();
}

describe.each([
  {
    id: "openai" as const,
    url: OPENAI_CHAT_URL,
    makeProvider: () =>
      createOpenAiProvider(secretsFor({ OPENAI_API_KEY: "test-openai-key" }), { timeoutMs: 200 }),
    happy: happyOpenAiResponse("The CTA button moved 20px to the right."),
    model: OPENAI_VISION_MODEL,
    authHeader: "authorization",
  },
  {
    id: "openrouter" as const,
    url: OPENROUTER_CHAT_URL,
    makeProvider: () =>
      createOpenRouterProvider(secretsFor({ OPENROUTER_API_KEY: "test-openrouter-key" }), { timeoutMs: 200 }),
    happy: happyOpenAiResponse("Hero heading restyled; nav order swapped."),
    model: OPENROUTER_MODEL_DEFAULT,
    authHeader: "authorization",
  },
  {
    id: "gemini" as const,
    url: geminiGenerateUrl(GEMINI_MODEL_DEFAULT),
    makeProvider: () =>
      createGeminiProvider(secretsFor({ GEMINI_API_KEY: "test-gemini-key" }), { timeoutMs: 200 }),
    happy: happyGeminiResponse("The primary button changed color from blue to red."),
    model: GEMINI_MODEL_DEFAULT,
    authHeader: "x-goog-api-key",
  },
])("provider $id — pinned host + response matrix", ({ id, makeProvider, happy, model, authHeader }) => {
  function use(responder: (request: Request) => Promise<Response>): Captured[] {
    return captureRequests(responder);
  }

  it("happy path → ok summary with the documented model + auth header", async () => {
    const provider = makeProvider();
    const captures = use(async () => HttpResponse.json(happy));
    expect(provider.isConfigured()).toBe(true);
    const result = await provider.describeDiff(visionInput, new AbortController().signal);
    expect(result.providerId).toBe(id);
    expect(result.status).toBe("ok");
    expect(result.summary.length).toBeGreaterThan(0);
    expect(captures).toHaveLength(1);
    const request = captures[0]!;
    expect(request.url.startsWith("https://")).toBe(true);
    expect(request.headers.get(authHeader)).toBeTruthy();
    const body = JSON.parse(request.body) as Record<string, unknown>;
    if (id === "gemini") {
      expect(request.url).toContain(`/v1beta/models/${model}:generateContent`);
    } else {
      expect(body["model"]).toBe(model);
    }
    assertRequestShape(request);
  });

  it("401 → status error (never throws)", async () => {
    use(async () => new HttpResponse("denied", { status: 401 }));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
    expect(result.summary).toBe("");
  });

  it("500 → status error", async () => {
    use(async () => new HttpResponse("boom", { status: 500 }));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
  });

  it("malformed JSON body → status error", async () => {
    use(async () => new HttpResponse(OPENAI_MALFORMED, { status: 200 }));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
  });

  it("valid JSON that fails the zod shape → status error", async () => {
    const shape: object = id === "gemini" ? GEMINI_NO_PARTS : OPENAI_WRONG_SHAPE;
    use(async () => HttpResponse.json(shape));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
    use(async () => HttpResponse.json(OPENAI_EMPTY_CHOICES));
    const result2 = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result2.status).toBe("error");
  });

  it("2 MB response body → status error (≤1 MB cap)", async () => {
    use(async () => new HttpResponse("x".repeat(2 * 1024 * 1024), { status: 200 }));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
  });

  it("stalled handler + short deadline → aborts into status error (timeout via abort signal)", async () => {
    use(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(HttpResponse.json(happy)), 500);
        }),
    );
    const start = Date.now();
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("redirect response (302) → status error (redirect: manual on a pinned host)", async () => {
    use(async () => new HttpResponse(null, { status: 302, headers: { location: "https://evil.test/" } }));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("error");
  });

  it("hostile summary text is sanitized (control/bidi stripped) and capped at 2000 chars", async () => {
    const response = id === "gemini" ? happyGeminiResponse(HOSTILE_SUMMARY) : happyOpenAiResponse(HOSTILE_SUMMARY);
    use(async () => HttpResponse.json(response));
    const result = await makeProvider().describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("ok");
    expect(result.summary).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u202A-\u202E\u2066-\u2069\uFEFF]/);
    expect(result.summary).not.toContain("\u202E");
    expect(result.summary.length).toBeLessThanOrEqual(2000);
  });
});

describe("openrouter model selection", () => {
  it("default model is documented (google/gemini-2.0-flash-001) and env-overridable", async () => {
    const seenModels: string[] = [];
    server.use(
      http.post(OPENROUTER_CHAT_URL, async ({ request }) => {
        const body = (await request.json()) as { model: string };
        seenModels.push(body.model);
        return HttpResponse.json(happyOpenAiResponse("ok"));
      }),
    );
    const defaulted = await createOpenRouterProvider(
      secretsFor({ OPENROUTER_API_KEY: "test-openrouter-key" }),
    ).describeDiff(visionInput, new AbortController().signal);
    expect(defaulted.status).toBe("ok");
    const overridden = await createOpenRouterProvider(
      secretsFor({ OPENROUTER_API_KEY: "test-openrouter-key", OPENROUTER_MODEL: "vendor/custom-model" }),
    ).describeDiff(visionInput, new AbortController().signal);
    expect(overridden.status).toBe("ok");
    expect(seenModels).toEqual([OPENROUTER_MODEL_DEFAULT, "vendor/custom-model"]);
  });
});

describe("gemini request specifics", () => {
  it("key rides the x-goog-api-key header, never the URL; model in the path", async () => {
    const captured: Captured[] = [];
    server.use(
      http.post("**/generativelanguage.googleapis.com/**", async ({ request }) => {
        captured.push({ url: request.url, headers: request.headers, body: await request.text() });
        return HttpResponse.json(happyGeminiResponse("ok"));
      }),
    );
    const result = await createGeminiProvider(
      secretsFor({ GEMINI_API_KEY: "test-gemini-key" }),
    ).describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("ok");
    expect(captured).toHaveLength(1);
    const request = captured[0]!;
    expect(request.url).toContain("/v1beta/models/gemini-2.0-flash:generateContent");
    expect(request.url).not.toContain("test-gemini-key");
    expect(request.headers.get("x-goog-api-key")).toBe("test-gemini-key");
    assertRequestShape(request);
  });
});

describe("unconfigured providers never touch the network", () => {
  it("isConfigured false → status unavailable without any request (msw strict)", async () => {
    const provider = createOpenAiProvider(secretsFor({}));
    expect(provider.isConfigured()).toBe(false);
    const result = await provider.describeDiff(visionInput, new AbortController().signal);
    expect(result.status).toBe("unavailable");
  });
});

describe("chain integration with the real provider list", () => {
  it("configured first provider wins end-to-end over the pinned hosts (msw)", async () => {
    const { describeBestEffort } = await import("@/lib/vision/chain");
    const captures = captureRequests(async () => HttpResponse.json(happyOpenAiResponse("Chain winner summary")));
    const outcome = await describeBestEffort(visionInput, {
      providers: [
        createOpenAiProvider(secretsFor({ OPENAI_API_KEY: "test-openai-key" }), { timeoutMs: 500 }),
        createOpenRouterProvider(secretsFor({ OPENROUTER_API_KEY: "test-openrouter-key" })),
        createGeminiProvider(secretsFor({ GEMINI_API_KEY: "test-gemini-key" })),
      ],
    });
    expect(outcome.providerId).toBe("openai");
    expect(outcome.visionStatus).toBe("ok");
    expect(outcome.summary).toBe("Chain winner summary");
    expect(captures).toHaveLength(1);
  });
});
