type BadgeTone = "neutral" | "ok" | "warn" | "error" | "muted";

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-neutral-900 text-white",
  ok: "bg-green-100 text-green-800",
  warn: "bg-amber-100 text-amber-800",
  error: "bg-red-100 text-red-800",
  muted: "bg-neutral-200 text-neutral-600",
};

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: BadgeTone;
  children: React.ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

export function statusTone(status: string): BadgeTone {
  switch (status) {
    case "ok":
    case "active":
      return "ok";
    case "failed":
      return "error";
    case "timeout":
      return "warn";
    case "paused":
      return "muted";
    default:
      return "neutral";
  }
}
