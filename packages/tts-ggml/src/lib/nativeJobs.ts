import { isStatsEvent } from "./sentenceStream";

/**
 * Counts native jobs from dispatch to their terminal callback: an error or the
 * stats event, as the Pocket completion barrier reads them. An aborted request
 * settles before its native job stops, and the cancel's promise and that job's
 * terminal callback reach JS on separate queues, so the exclusive slot waits
 * here until every dispatched job has reported back. Otherwise the late
 * callback could land on the next request, or the next dispatch could find
 * the addon busy.
 */
export class NativeJobTracker {
  private running = 0;
  private waiters: Array<() => void> = [];

  async track(dispatch: () => Promise<void>): Promise<void> {
    this.running++;
    try {
      await dispatch();
    } catch (error) {
      this.finish();
      throw error;
    }
  }

  /** Reads one native callback; a terminal one ends a job. */
  observe(data: unknown, error: unknown): void {
    if ((typeof error === "string" && error.length > 0) || isStatsEvent(data)) {
      this.finish();
    }
  }

  /** The native instance is gone, so none of its jobs will report back. */
  reset(): void {
    this.running = 0;
    this.flush();
  }

  idle(): Promise<void> {
    if (this.running === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private finish(): void {
    if (this.running > 0) this.running--;
    if (this.running === 0) this.flush();
  }

  private flush(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}
