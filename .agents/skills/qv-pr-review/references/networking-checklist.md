# Networking and P2P Checklist

Domain-specific checklist for reviewing `tetherto/qvac` PRs that open, configure or tear down network resources. Loaded from `SKILL.md` step 6 (the **Networking and P2P** dimension).

## When to apply

Apply when the diff creates, configures, joins, retries or closes a network resource in any package:

- P2P: Hyperswarm, HyperDHT, Corestore replication, Hypercore/Hyperdrive downloads, blind peers, announced or seeded topics, Protomux/RPC channels
- Other: HTTP downloads and servers, sockets, worker or RPC transports, long-lived streams

Skip it for diffs that only read from a resource another module already owns.

## The checklist

Ask each question of the changed code. Flag a finding only with a concrete code path; the examples show the shape, not the limit.

1. **Ownership and lifetime.** Every swarm, DHT node, store, socket, server, stream and timer has one owner that closes it, and holds it only while work needs it. Look for resources opened at module level or per call and never released, idle processes that keep connections, and failure paths (a throw during open or close) that leave a handle or file lock behind. *Example: a registry swarm kept for the life of the app after one lookup.*
2. **Budget and fan-out.** Anything that multiplies per peer, request or retry has an explicit cap: connections, parallel dials, DHT queries, NAT mappings, file handles, buffered bytes. Library defaults are tuned for servers on open networks; check the change on a phone, a hotspot, behind NAT, or on a metered link. A cap that blocks progress should be raised on demand, not removed. *Example: default swarm limits opening hundreds of NAT mappings and dropping a hotspot.*
3. **Exposure.** The node announces, serves and accepts no more than it means to: client-only unless it serves, topics scoped to what is offered, a cap on peers served, and connections to other peers dropped once the work that needed them ends.
4. **Trust and remote input.** Treat every peer and every response as untrusted. Write-like requests (store, announce, delete, start work) are accepted only from authorised keys; storage and work done for others have quotas; sizes, lengths and ranges from the wire are validated before use.
5. **Error classification.** A local failure (disk full, permissions, corrupt data, a cancelled caller) is not a network failure, even when the library reports it as one: a timeout or verification error can hide a failed write. Retry only transient remote failures, a bounded number of times, and give each failure its own structured error. *Example: `ENOSPC` retried as a timeout for 90 s instead of failing as disk full.*
6. **Bounded waits and degradation.** Every wait on a remote peer has a timeout or abort signal: connect, flush, sync, request, back-off. A slow or missing peer degrades the feature (local copy, partial start-up, clear error); it does not block start-up or hold a lock.
7. **Close, cancel and reopen.** Closing or aborting settles every pending caller promptly, including callers in a retry back-off, an open in progress or a flush. A close racing new work either finishes before the new work reopens or is cancelled by it; old handles cannot release or close the new ones.
8. **Lifecycle and environment.** The resource follows the app lifecycle (suspend/resume, network change, offline start), works when several processes share the same storage, and behaves the same under Bare and Node.
9. **Tests on the failure paths.** New networking code has tests for the paths above that it can reach: close during work, a peer that stalls, a cap that is hit, a local error during a download. A happy-path test against a live network does not cover them.

## Output

Use the normal step 6 severities: High when a resource leaks or fans out per call, a wait is unbounded, or the change fails on a real network or device; Medium otherwise. Real gaps flow into step 7b like any other finding.
