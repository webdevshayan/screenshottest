"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";

// ShareActions island (BUILD_PLAN T27): copy the public /d/{slug} link and
// revoke the share. Revoke deletes the row — the public page 404s right after
// (≤60 s ISR propagation, documented caching posture). Errors render inline
// (no alert()).

export function ShareActions({ slug, url }: { slug: string; url: string }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copyLink(): Promise<void> {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not access the clipboard — copy the link manually.");
    }
  }

  async function revoke(): Promise<void> {
    if (pending) return;
    if (!globalThis.confirm("Revoke this share link? Anyone with the link will lose access.")) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/shares", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        setError(body?.error?.message ?? "Revoke failed. Please try again.");
        return;
      }
      router.push("/dashboard");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2" aria-label={`Share link for diff ${slug}`}>
      <p className="break-all text-xs text-neutral-700">{url}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => void copyLink()}>
          {copied ? "Copied!" : "Copy link"}
        </Button>
        <Button variant="danger" disabled={pending} onClick={() => void revoke()}>
          {pending ? "Revoking…" : "Revoke"}
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
