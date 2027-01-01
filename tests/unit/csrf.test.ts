import { describe, expect, it } from "vitest";
import { assertSameOrigin, isStateChanging } from "@/lib/csrf";

function req(
  method: string,
  headers: Record<string, string> = {},
  url = "http://localhost:3000/api/monitors",
): Request {
  return new Request(url, { method, headers });
}

describe("csrf — origin gate matrix", () => {
  it("state-changing verbs are POST/PATCH/DELETE (etc.), GET/HEAD/OPTIONS are safe", () => {
    expect(isStateChanging("POST")).toBe(true);
    expect(isStateChanging("PATCH")).toBe(true);
    expect(isStateChanging("DELETE")).toBe(true);
    expect(isStateChanging("PUT")).toBe(true);
    expect(isStateChanging("GET")).toBe(false);
    expect(isStateChanging("HEAD")).toBe(false);
    expect(isStateChanging("OPTIONS")).toBe(false);
    expect(isStateChanging("get")).toBe(false);
  });

  it("same-origin POST (with Host header) passes", () => {
    expect(
      assertSameOrigin(
        req("POST", { origin: "http://localhost:3000", host: "localhost:3000" }),
      ),
    ).toBe(true);
  });

  it("same-origin POST derives host from the URL when Host is absent", () => {
    expect(assertSameOrigin(req("POST", { origin: "http://localhost:3000" }))).toBe(true);
  });

  it("cross-origin POST fails (port and host mismatches)", () => {
    expect(
      assertSameOrigin(req("POST", { origin: "http://evil.example.com", host: "localhost:3000" })),
    ).toBe(false);
    expect(
      assertSameOrigin(req("POST", { origin: "http://localhost:3001", host: "localhost:3000" })),
    ).toBe(false);
  });

  it("scheme is not compared — host match per ARCH §10 (documented posture)", () => {
    // The gate compares URL(origin).host to the request Host only; scheme
    // enforcement comes from prod HTTPS + Secure cookie + SameSite=Lax.
    expect(
      assertSameOrigin(req("POST", { origin: "https://localhost:3000", host: "localhost:3000" })),
    ).toBe(true);
  });

  it("missing Origin on a state-changing request → 403 path (false)", () => {
    expect(assertSameOrigin(req("POST", { host: "localhost:3000" }))).toBe(false);
    expect(assertSameOrigin(req("DELETE"))).toBe(false);
    expect(assertSameOrigin(req("PATCH", { origin: "" }))).toBe(false);
  });

  it("malformed Origin → false", () => {
    expect(assertSameOrigin(req("POST", { origin: "not-a-url" }))).toBe(false);
  });

  it("GET is exempt even without Origin (SameSite=Lax navigation)", () => {
    expect(assertSameOrigin(req("GET"))).toBe(true);
    expect(assertSameOrigin(req("HEAD"))).toBe(true);
    expect(assertSameOrigin(req("OPTIONS"))).toBe(true);
  });

  it("production host match works behind a proxy that sets Host", () => {
    expect(
      assertSameOrigin(
        req(
          "POST",
          { origin: "https://screenshottest.example.com", host: "screenshottest.example.com" },
          "https://screenshottest.example.com/api/monitors",
        ),
      ),
    ).toBe(true);
  });
});
