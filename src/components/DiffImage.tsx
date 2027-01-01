/* eslint-disable @next/next/no-img-element */
// next/image is deliberately NOT used: screenshots are PRIVATE bytes served
// through the expiring HMAC route with `Cache-Control: private, no-store` —
// the Next image optimizer would proxy/cache them and break that posture.

// One panel of the diff trio (baseline | current | overlay) — a SERVER
// component: the URL was minted server-side (expiring HMAC storage route,
// never a raw storage URL) and there is no client JS here. If the image
// fails to load, the browser renders the ALT TEXT — which IS the generic
// failure text (DEV-23): keeping this a server component preserves the
// four-island client census (ARCHITECTURE §3) instead of adding a JS onError
// handler island.

export function DiffImage({
  src,
  label,
  heightHint = "h-48",
}: {
  src: string;
  label: string;
  heightHint?: string;
}) {
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-1">
      <div className={`overflow-hidden rounded border border-neutral-200 bg-white ${heightHint}`}>
        <img
          src={src}
          // generic failure text: when loading fails the browser shows this
          // alt string in place of the broken image (no JS required)
          alt={`${label} — image unavailable`}
          className="h-full w-full object-contain"
          loading="lazy"
        />
      </div>
      <figcaption className="text-xs text-neutral-600">{label}</figcaption>
    </figure>
  );
}
