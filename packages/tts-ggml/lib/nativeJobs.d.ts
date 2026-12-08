/**
 * Counts native jobs from dispatch to their terminal callback: an error or the
 * stats event, as the Pocket completion barrier reads them. An aborted request
 * settles before its native job stops, and the cancel's promise and that job's
 * terminal callback reach JS on separate queues, so the exclusive slot waits
 * here until every dispatched job has reported back. Otherwise the late
 * callback could land on the next request, or the next dispatch could find
 * the addon busy.
 */
export declare class NativeJobTracker {
    private running;
    private waiters;
    track(dispatch: () => Promise<void>): Promise<void>;
    /** Reads one native callback; a terminal one ends a job. */
    observe(data: unknown, error: unknown): void;
    /** The native instance is gone, so none of its jobs will report back. */
    reset(): void;
    idle(): Promise<void>;
    private finish;
    private flush;
}
