/**
 * Exclusive execution (`exclusiveRun: true`): every synthesis entry point
 * (plain and streaming runs, `runStream`, `runStreaming`, `warmUp`) takes the
 * same single slot. A request keeps it until its response has settled and the
 * native side is idle, so the next request never reaches a busy addon or
 * replaces a response that is still synthesizing.
 */

export interface SettlingResponse {
  await(): Promise<unknown>;
}

export class ExclusiveResponseQueue {
  private tail: Promise<void> = Promise.resolve();

  /**
   * @param nativeIdle resolves once native work a settled response left
   *   behind has stopped: an aborted response settles at once, while the
   *   cancel it started is still running.
   */
  constructor(
    private readonly nativeIdle: () => Promise<void> = () => Promise.resolve(),
  ) {}

  /**
   * Resolves with the new response once every earlier one has settled. A
   * `start` that throws releases its slot at once so the next request is not
   * held up.
   */
  async enqueue<T extends SettlingResponse>(
    start: () => T | Promise<T>,
  ): Promise<T> {
    const previous = this.tail;
    let release: () => void = () => {};
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    let response: T;
    try {
      response = await start();
    } catch (error) {
      release();
      throw error;
    }
    void response
      .await()
      .catch(() => {})
      .then(() => this.nativeIdle())
      .catch(() => {})
      .finally(release);
    return response;
  }
}
