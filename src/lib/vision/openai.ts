import { getSecrets, type Secrets } from "@/lib/secrets";
import { buildVisionPrompt, pngDataUrl, postPinnedJson } from "./gateway";
import { extractOpenAiText, parseJsonSafe, toVisionSummary } from "./response";
import type { VisionDiffInput, VisionDiffResult, VisionProvider } from "./types";

// OpenAI vision provider (ARCH §8.2, D1) — provider #1 in the chain, gated on
// its key (absent in this environment; the chain then skips it with zero
// network). Pinned host, one outbound call (through the shared gateway), 20 s
// deadline, ≤1 MB response, redirect refused. The model never receives
// full-res images or any credential.

export const OPENAI_VISION_MODEL = "gpt-4o-mini";
export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";

export interface RemoteProviderOptions {
  /** Deadline override (tests); default 20 000 ms. */
  timeoutMs?: number;
  /** Response cap override (tests); default 1 MB. */
  maxResponseBytes?: number;
}

/**
 * OpenAI-compatible chat-completions multimodal payload — the shape
 * openrouter.ts reuses verbatim (OpenRouter is OpenAI-compatible per §8.2).
 */
export function buildChatCompletionsPayload(model: string, input: VisionDiffInput): unknown {
  return {
    model,
    max_tokens: 1000,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: buildVisionPrompt(input) },
          { type: "image_url", image_url: { url: pngDataUrl(input.baseline) } },
          { type: "image_url", image_url: { url: pngDataUrl(input.current) } },
          { type: "image_url", image_url: { url: pngDataUrl(input.overlay) } },
        ],
      },
    ],
  };
}

export function createOpenAiProvider(
  secrets: Secrets = getSecrets(),
  options: RemoteProviderOptions = {},
): VisionProvider {
  return {
    id: "openai",
    isConfigured: () => (secrets.openaiApiKey ?? "").length > 0,
    describeDiff: async (input: VisionDiffInput, signal: AbortSignal): Promise<VisionDiffResult> => {
      const apiKey = secrets.openaiApiKey;
      if (apiKey === undefined || apiKey.length === 0) {
        return { providerId: "openai", summary: "", status: "unavailable" };
      }
      const result = await postPinnedJson({
        url: OPENAI_CHAT_URL,
        headers: { authorization: `Bearer ${apiKey}` },
        payload: buildChatCompletionsPayload(OPENAI_VISION_MODEL, input),
        signal,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
      });
      if (!result.ok) {
        return { providerId: "openai", summary: "", status: "error" };
      }
      const text = extractOpenAiText(parseJsonSafe(result.bodyText));
      if (text === null) {
        return { providerId: "openai", summary: "", status: "error" };
      }
      return { providerId: "openai", summary: toVisionSummary(text), status: "ok" };
    },
  };
}
