"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NativeJobTracker = void 0;
const sentenceStream_1 = require("./sentenceStream");
/**
 * Counts native jobs from dispatch to their terminal callback: an error or the
 * stats event, as the Pocket completion barrier reads them. An aborted request
 * settles before its native job stops, and the cancel's promise and that job's
 * terminal callback reach JS on separate queues, so the exclusive slot waits
 * here until every dispatched job has reported back. Otherwise the late
 * callback could land on the next request, or the next dispatch could find
 * the addon busy.
 */
class NativeJobTracker {
    running = 0;
    waiters = [];
    async track(dispatch) {
        this.running++;
        try {
            await dispatch();
        }
        catch (error) {
            this.finish();
            throw error;
        }
    }
    /** Reads one native callback; a terminal one ends a job. */
    observe(data, error) {
        if ((typeof error === "string" && error.length > 0) || (0, sentenceStream_1.isStatsEvent)(data)) {
            this.finish();
        }
    }
    /** The native instance is gone, so none of its jobs will report back. */
    reset() {
        this.running = 0;
        this.flush();
    }
    idle() {
        if (this.running === 0)
            return Promise.resolve();
        return new Promise((resolve) => {
            this.waiters.push(resolve);
        });
    }
    finish() {
        if (this.running > 0)
            this.running--;
        if (this.running === 0)
            this.flush();
    }
    flush() {
        const waiters = this.waiters;
        this.waiters = [];
        for (const resolve of waiters)
            resolve();
    }
}
exports.NativeJobTracker = NativeJobTracker;
