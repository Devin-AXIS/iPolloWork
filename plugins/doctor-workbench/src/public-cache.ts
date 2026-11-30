/** Volatile, bounded public-document cache. Never evicts evidence retained in a Job. */
export class PublicReadCache<T extends { bytes: Uint8Array }> {
  private entries = new Map<string, { value: T; at: number }>();
  constructor(private maxBytes = 16 * 1024 * 1024, private ttl = 15 * 60_000, private clock = Date.now, private maxEntries = 8) {}
  get(key: string): { value: T; at: number } | undefined {
    const row = this.entries.get(key);
    if (!row) return undefined;
    if (this.clock() - row.at >= this.ttl) { this.entries.delete(key); return undefined; }
    this.entries.delete(key); this.entries.set(key, row); return row;
  }
  set(key: string, value: T): number {
    const at = this.clock();
    this.entries.delete(key);
    if (value.bytes.byteLength <= this.maxBytes) {
      this.entries.set(key, { value, at });
      while (this.entries.size > this.maxEntries || [...this.entries.values()].reduce((n, row) => n + row.value.bytes.byteLength, 0) > this.maxBytes) this.entries.delete(this.entries.keys().next().value!);
    }
    return at;
  }
  clear(): void { this.entries.clear(); }
}
