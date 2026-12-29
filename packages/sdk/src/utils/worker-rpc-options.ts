/**
 * bare-rpc's 16 MiB limits guard against untrusted peers. An app and its own
 * worker trust each other, and one message can hold a whole Buffer.
 */
export const WORKER_RPC_OPTIONS = { maxFrameSize: Infinity, maxBufferedBytes: Infinity }
