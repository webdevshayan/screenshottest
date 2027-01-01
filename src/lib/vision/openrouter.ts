import { getSecrets, type Secrets } from "@/lib/secrets";
import { buildChatCompletionsPayload, type RemoteProviderOptions } from "./openai";
import { postPinnedJson } from "./gateway";
import { extractOpenAiText, parseJsonSafe, toVisionSummary } from "./response";
import type { VisionDiffInput, VisionDiffResult, VisionProvider } from "./types";

// OpenRouter vision provider (ARCH §8.2, D1) — provider #2, OpenAI-compatible
// payloads against the pinned openrouter.ai host. Model default documented in
// DATA_MODEL §6: `google/gemini-2.0-flash-001` (OPENROUTER_MODEL env overrides;
// the default lives in src/lib/secrets.ts like every env default).

export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_MODEL_DEFAULT = "google/gemini-2.0-flash-001";

export function createOpenRouterProvider(
  secrets: Secrets = getSecrets(),
  options: RemoteProviderOptions = {},
): VisionProvider {
  return {
    id: "openrouter",
    isConfigured: () => (secrets.openrouterApiKey ?? "").length > 0,
    describeDiff: async (input: VisionDiffInput, signal: AbortSignal): Promise<VisionDiffResult> => {
      const apiKey = secrets.openrouterApiKey;
      if (apiKey === undefined || apiKey.length === 0) {
        return { providerId: "openrouter", summary: "", status: "unavailable" };
      }
      const result = await postPinnedJson({
        url: OPENROUTER_CHAT_URL,
        headers: { authorization: `Bearer ${apiKey}` },
        payload: buildChatCompletionsPayload(secrets.openrouterModel, input),
        signal,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
      });
      if (!result.ok) {
        return { providerId: "openrouter", summary: "", status: "error" };
      }
      const text = extractOpenAiText(parseJsonSafe(result.bodyText));
      if (text === null) {
        return { providerId: "openrouter", summary: "", status: "error" };
      }
      return { providerId: "openrouter", summary: toVisionSummary(text), status: "ok" };
    },
  };
}
