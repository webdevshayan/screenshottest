import { z } from "zod";
import { capProviderSummary } from "./gateway";

// Provider response validation (ARCH §8.2: "response zod-validated
// ({ choices/contents → text } then capped)"). Untrusted model output —
// extracted text is sanitized (control/bidi chars stripped) and capped before
// it can reach a diff row (visionMd is PLAIN TEXT only, I7).

/** OpenAI chat-completions shape (also OpenRouter-compatible). */
export const OpenAiChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string(),
        }),
      }),
    )
    .min(1),
});

/** Gemini generateContent shape (v1beta). */
export const GeminiGenerateResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z
            .array(
              z.object({
                text: z.string(),
              }),
            )
            .min(1),
        }),
      }),
    )
    .min(1),
});

/** Parse a JSON body; null on malformed input (caller degrades to error). */
export function parseJsonSafe(bodyText: string): unknown | null {
  try {
    return JSON.parse(bodyText) as unknown;
  } catch {
    return null;
  }
}

/** First choice's message content; null when the payload doesn't validate. */
export function extractOpenAiText(payload: unknown): string | null {
  const parsed = OpenAiChatResponseSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  const content = parsed.data.choices[0]?.message.content;
  return typeof content === "string" && content.trim().length > 0 ? content : null;
}

/** First candidate's concatenated text parts; null when it doesn't validate. */
export function extractGeminiText(payload: unknown): string | null {
  const parsed = GeminiGenerateResponseSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  const text = parsed.data.candidates[0]?.content.parts.map((p) => p.text).join("");
  return text !== undefined && text.trim().length > 0 ? text : null;
}

// Control chars EXCEPT \n (0x0A) and \t (0x09); C1 range; DEL.
// BiDi + invisible formatting marks (zero-width, joiners, direction overrides).
const STRIP_PATTERN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** Strip control/bidi characters — visionMd renders as plain text only (I7). */
export function sanitizeVisionText(text: string): string {
  return text.replace(STRIP_PATTERN, "").trim();
}

/** zod-side cap: sanitize → cap at the interface limit (≤2000 chars). */
export function toVisionSummary(text: string): string {
  return capProviderSummary(sanitizeVisionText(text));
}
