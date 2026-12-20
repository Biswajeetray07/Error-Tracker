/**
 * Collects single items into batches.
 *
 * Each queue job calls add() and waits. When `maxSize` items are waiting, or
 * `maxWaitMs` has passed since the first one, the handler processes them all
 * at once and every caller gets its own result back.
 *
 * If the whole batch fails, the items are retried one by one, so one bad
 * event cannot make 99 good ones fail with it.
 */
export class Batcher<T, R> {
  private buffer: { item: T; resolve: (r: R) => void; reject: (err: unknown) => void }[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly handler: (items: T[]) => Promise<R[]>,
    private readonly maxSize: number,
    private readonly maxWaitMs: number,
  ) {}

  add(item: T): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      this.buffer.push({ item, resolve, reject });
      if (this.buffer.length >= this.maxSize) {
        void this.flush();
      } else if (!this.timer) {
        this.timer = setTimeout(() => void this.flush(), this.maxWaitMs);
      }
    });
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const entries = this.buffer.splice(0);
    if (entries.length === 0) return;

    try {
      const results = await this.handler(entries.map((e) => e.item));
      entries.forEach((e, i) => e.resolve(results[i]!));
    } catch (batchError) {
      if (entries.length === 1) {
        entries[0]!.reject(batchError);
        return;
      }
      for (const e of entries) {
        try {
          const [result] = await this.handler([e.item]);
          e.resolve(result!);
        } catch (err) {
          e.reject(err);
        }
      }
    }
  }
}
