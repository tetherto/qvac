# P2P Networking Checklist

Domain-specific checklist for reviewing `tetherto/qvac` PRs that open or change Holepunch networking. Loaded from `SKILL.md` step 6 (the **P2P networking** dimension).

## When to apply

Apply when the diff creates, configures, joins, or closes any of these, in any package (`inference`, `registry-server` and its `client/`, `rag`, `sdk`, addons):

- `Hyperswarm`, `HyperDHT`, `swarm.join` / `leave` / `flush` / `destroy`
- `Corestore`, `store.replicate`, Hypercore or Hyperdrive downloads
- blind peers, blind pairing, seeding or announcing topics

Skip it for diffs that only read data from an already-open store.

## The checklist

Each item is a failure we have shipped. Ask the question; flag a finding only with a concrete code path.

1. **Lifetime.** Who closes the swarm, DHT node and store, and when? Flag one kept open for the life of the process when only a request needs it, one opened per call, and one left open (with its store lock) when an open or close throws. An app that is not using P2P should hold no peer connections or DHT node.
2. **Connection budget.** Does a client swarm set `maxPeers`, `maxParallel` and the DHT `concurrency` explicitly? Hyperswarm's defaults open hundreds of UDP NAT mappings within seconds of a join, which collapses phone hotspots and small routers. Caps should be low by default and raised only when a download would otherwise stall.
3. **Announcing and serving.** Does the code join as a server only when it means to serve? Flag announcing on a core's own discovery topic when a derived topic is intended, serving with no cap on peers, and connections to seeders kept after the downloads that needed them end.
4. **Storage errors.** A full disk (`ENOSPC`, `EDQUOT`) during a Hypercore download surfaces as a `verification-error` event, and the block request then times out. Flag code that sees only the timeout and retries it as a network drop; a full disk should fail at once with a storage error, in HTTP downloads too.
5. **Trust.** Does a peer store or serve data for any key that connects? Flag write-like requests (`add-core`, announce, delete) accepted from keys outside the trusted set, and storage with no size limit.
6. **Waiting on remote peers.** Flag startup, ingest or a download that waits without a bound on a remote peer's sync or a swarm flush. A stalled peer should degrade (use the local copy, continue start-up), not block.
7. **Close and cancel.** Flag a `close()` or abort that leaves a call pending: during a retry back-off, a swarm flush, or an open in progress. Pending callers should reject promptly with a cancelled or closed error.
8. **Suspend and resume.** On mobile, does the swarm follow the app lifecycle (`suspend` / `resume`), and does an idle close leave a suspended swarm alone?

## Output

Classify findings in the normal step 6 severities: High when it leaks or fans out per call, or fails on a real network (hotspot, NAT, full disk); Medium otherwise. Real gaps flow into step 7b like any other finding.
