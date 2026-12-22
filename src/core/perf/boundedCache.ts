/** 只用于可重建的派生数据。按估算字节数和条目数双重限制，命中时保留近期使用的项。 */
export class BoundedCache<T> {
  private readonly entries = new Map<string, { value: T; bytes: number }>();
  private used = 0;

  constructor(private readonly maxEntries: number, private readonly maxBytes: number) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  /** 字符串按 UTF-16 估算。单项超限时直接交给调用方使用，不挤掉已有的热点数据。 */
  set(key: string, value: T, valueBytes: number): void {
    this.delete(key);
    const bytes = key.length * 2 + valueBytes;
    if (bytes > this.maxBytes) return;
    while (this.entries.size >= this.maxEntries || this.used + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
    this.entries.set(key, { value, bytes });
    this.used += bytes;
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.used -= entry.bytes;
    this.entries.delete(key);
  }

  keys(): IterableIterator<string> {
    return this.entries.keys();
  }

  clear(): void {
    this.entries.clear();
    this.used = 0;
  }
}
