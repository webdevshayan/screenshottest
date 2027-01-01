// --host-resolver-rules builder (ARCHITECTURE §5.3, SEC-02 layer 2): the
// browser can only speak to the validated target hosts — DNS for everything
// else fails inside Chromium. The per-request gate (capture.ts) remains the
// runtime authority; this arg is defense-in-depth at the browser level.
//
// Chromium grammar: "MAP * ~NOTFOUND , EXCLUDE host" — with N hosts, one
// EXCLUDE clause per host. Built once per launcher launch from the due-set
// hosts (cron) or the single target host (run-now).

export function hostResolverRulesArg(finalHosts: readonly string[]): string {
  const hosts = finalHosts
    .map((h) => h.trim().toLowerCase().replace(/\.+$/, ""))
    .filter((h) => h.length > 0);
  if (hosts.length === 0) {
    return "MAP * ~NOTFOUND";
  }
  return `MAP * ~NOTFOUND , EXCLUDE ${hosts.join(" , EXCLUDE ")}`;
}
