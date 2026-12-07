package io.tether.qvac.sdk

// A runtime on Android accepts no session connections: only the app that owns
// it can reach it, and that app uses `openSession` for a limited handle.
internal actual suspend fun openEndpointSocket(address: String): EndpointSocket =
    throw UnsupportedOperationException(
        "connectSession is not available on Android, where a runtime accepts no session connections; use QvacClient.openSession",
    )
