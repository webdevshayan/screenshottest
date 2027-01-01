// Canned provider responses (TEST_PLAN §6 — fixtures/vision: happy/hostile/
// oversize/malformed, reused across all three provider suites).

export function happyOpenAiResponse(summary: string): object {
  return {
    id: "chatcmpl-fixture",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: summary }, finish_reason: "stop" }],
  };
}

export function happyGeminiResponse(summary: string): object {
  return {
    candidates: [
      {
        content: { parts: [{ text: summary }], role: "model" },
        finishReason: "STOP",
      },
    ],
  };
}

export const OPENAI_MALFORMED = "{ this is not json";
export const OPENAI_EMPTY_CHOICES: object = { choices: [] };
export const OPENAI_WRONG_SHAPE: object = { data: [{ text: "wrong shape" }] };
export const GEMINI_NO_PARTS: object = { candidates: [{ content: { parts: [] } }] };

/** Hostile model output: bidi marks, control chars, markdown syntax, >2000 chars. */
export const HOSTILE_SUMMARY =
  "\u202Egnihton-esrever\u200B " +
  "The CTA button\u0007 moved right by 20px and the hero heading\u001B restyled.\n" +
  "**Markdown bold** and `code` syntax that must stay plain text.\n" +
  "Some\u00A0nbsp\uFEFF and a zero-width joiner\u2066 inside.\n" +
  "detail line ".repeat(120);
