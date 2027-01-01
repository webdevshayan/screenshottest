/** UUIDv4 id generator for all primary keys (users/monitors/runs/diffs/shares). */
export function newId(): string {
  return globalThis.crypto.randomUUID();
}
