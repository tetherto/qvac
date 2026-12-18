# Request lifecycle

Long-running inference operations use the request context, request registry, and
disposable scope under `src/runtime/`. Built-in handlers declare their cancellation
capability through the plugin contract.

## Handler contract

1. Create or receive a request identifier and begin one registry context.
2. Register cleanup immediately after acquiring each resource.
3. Pass the context signal to operations that support request-scoped cancellation.
4. Check cancellation at boundaries where an underlying addon cannot consume the
   signal directly.
5. Commit successful state, then end and dispose the context exactly once.

The registry signal is the cancellation source of truth. Do not add counters,
parallel flags, or direct cache cleanup in a handler. Cleanup belongs to the
disposable scope; KV-cache state belongs to its session object.

Cancellation capability is explicit:

- request-scoped cancellation interrupts only the matching run;
- model-scoped cancellation may affect other work and requires compatible admission
  policy;
- soft cancellation stops observing or yielding a result when the addon cannot be
  interrupted safely.

MegaLoc and RTMDet each run one call at a time per model. The registry queues
waiting calls in FIFO order.

- MegaLoc's `embed` and `embedBatch` share the `imageEmbedding` queue, which holds
  up to 64 waiting calls per model.
- RTMDet's `segmentImage` uses the `instanceSegmentation` queue, which holds up to
  eight waiting calls per model.

Both plugins declare `cancel: { scope: 'none' }`. Cancelling a queued call
removes it before native inference starts. Cancelling an active call leaves
its model slot occupied until native inference finishes. The handler then
discards the result and reports cancellation.

## Session and deadline of a request

Every request runs as one caller: the owner, or the session named by its
`sessionId`. Dispatch takes both from the call's `rpcOptions` before validation,
for in-process calls the same way the SDK transport stamps them on the wire:
`rpcOptions.sessionId` replaces the request's, except on `openSession` and
`closeSession`, and `rpcOptions.deadline` is set on every request type the
registry tracks. A request naming a session that is not open fails with
`SessionNotOpenError` instead of running as the owner; owner-only operations,
the session's grant and its limits are checked before the handler runs.

`cancel` reaches only the requests of its own caller. `loadModel` from a session
takes a lease on the model, and `unloadModel` from it releases only that lease;
the model unloads when its last holder releases it. `closeSession` cancels the
session's requests and waits for them, disposes the vector indexes it opened and
releases its leases.

A deadline from the call can only shorten the one the runtime configuration
gives the capability (`deadlines.capabilities`). `idleMs` restarts each time the
request yields a response, so an operation that yields nothing for a long stretch
needs an `idleMs` longer than that stretch. When a deadline expires the request is
cancelled through the registry, with the same capability limits as `cancel`.

## Calls that act on a running request

A plugin handler that answers or stops a request already running, such as a tool
result for a live conversation or a stop of it, declares `actsOn`: it returns the
`requestId` of that request from the parsed params. When the request runs on the
invoked model in the caller's own session, the call begins as its child. A child
takes no place of the session, so a session limited to one active request can
still answer and stop the request it is running. It never queues behind that
request, and it is cancelled when that request is cancelled.

When the named request is not found, because it has ended, runs on another model
or belongs to another session, the call is admitted like any other request, under
the session's limits. The handler then decides what a missing target means; the
conversation handlers answer `false`. A request of another session is never
found, even with the same id, so a caller cannot attach a call to work it does
not own.

## Caller-ended streams

A stream that waits on a source outside the registry, such as a log subscription,
can be ended by its caller. Its registry entry declares `endsOnAbort`, and
dispatch passes it the caller's `signal` (`AbortableRPCOptions`) as
`StreamHandlerContext.signal`. The handler listens to the signal, so its wait ends
and its `finally` releases the source. `stream()` then ends without an error, and
a signal that is already aborted runs nothing. Over RPC, the SDK client destroys
its response stream and the worker aborts the signal it passed to `stream()`.

Every other stream ignores the signal and runs to its end, even when the client
has stopped reading. Ending an inference stream early would release its admission
slot while the native job still runs. Stop an inference run with `cancel`, which
goes through the registry.

Keep event-stream termination and aggregate-promise outcomes compatible, including
partial results. Update the plugin declaration, handler, schemas, public surface,
and focused registry/cancellation tests together. Current source and tests are
authoritative for supported request kinds and admission lanes.
