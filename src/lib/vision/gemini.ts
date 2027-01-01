import { Buffer } from "node:buffer";
import { getSecrets, type Secrets } from "@/lib/secrets";
import type { RemoteProviderOptions } from "./openai";
import { buildVisionPrompt, postPinnedJson } from "./gateway";
import { extractGeminiText, parseJsonSafe, toVisionSummary } from "./response";
import type { VisionDiffInput, VisionDiffResult, VisionProvider } from "./types";

// Gemini vision provider (ARCH §8.2, D1) — provider #3, v1beta
// generateContent against the pinned generativelanguage.googleapis.com host.
// Model default documented in DATA_MODEL §6: `gemini-2.0-flash`
// (GEMINI_MODEL env overrides; the default lives in src/lib/secrets.ts).
// Auth via the x-goog-api-key header (the key never appears in a URL).

export const GEMINI_GENERATE_URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const GEMINI_MODEL_DEFAULT = "gemini-2.0-flash";

export function geminiGenerateUrl(model: string): string {
  return `${GEMINI_GENERATE_URL_BASE}/${encodeURIComponent(model)}:generateContent`;
}

export function buildGeminiPayload(input: VisionDiffInput): unknown {
  return {
    contents: [
      {
        role: "user",
        parts: [
          { text: buildVisionPrompt(input) },
          { inlineData: { mimeType: "image/png", data: toBase64(input.baseline) } },
          { inlineData: { mimeType: "image/png", data: toBase64(input.current) } },
          { inlineData: { mimeType: "image/png", data: toBase64(input.overlay) } },
        ],
      },
    ],
    generationConfig: { maxOutputTokens: 1024 },
  };
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function createGeminiProvider(
  secrets: Secrets = getSecrets(),
  options: RemoteProviderOptions = {},
): VisionProvider {
  return {
    id: "gemini",
    isConfigured: () => (secrets.geminiApiKey ?? "").length > 0,
    describeDiff: async (input: VisionDiffInput, signal: AbortSignal): Promise<VisionDiffResult> => {
      const apiKey = secrets.geminiApiKey;
      if (apiKey === undefined || apiKey.length === 0) {
        return { providerId: "gemini", summary: "", status: "unavailable" };
      }
      const result = await postPinnedJson({
        url: geminiGenerateUrl(secrets.geminiModel),
        headers: { "x-goog-api-key": apiKey },
        payload: buildGeminiPayload(input),
        signal,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
      });
      if (!result.ok) {
        return { providerId: "gemini", summary: "", status: "error" };
      }
      const text = extractGeminiText(parseJsonSafe(result.bodyText));
      if (text === null) {
        return { providerId: "gemini", summary: "", status: "error" };
      }
      return { providerId: "gemini", summary: toVisionSummary(text), status: "ok" };
    },
  };
}
