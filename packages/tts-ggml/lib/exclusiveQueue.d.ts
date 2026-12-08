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
export declare class ExclusiveResponseQueue {
    private readonly nativeIdle;
    private tail;
    /**
     * @param nativeIdle resolves once native work a settled response left
     *   behind has stopped: an aborted response settles at once, while the
     *   cancel it started is still running.
     */
    constructor(nativeIdle?: () => Promise<void>);
    /**
     * Resolves with the new response once every earlier one has settled. A
     * `start` that throws releases its slot at once so the next request is not
     * held up.
     */
    enqueue<T extends SettlingResponse>(start: () => T | Promise<T>): Promise<T>;
}
