/* global window */

// Ends the worker, and with it the engine, when the page goes away. A page the
// browser kept for Back navigation comes back without its worker, so it reloads
// instead of showing a model that is no longer loaded.
export function closeWithPage(close) {
  // Once the page is gone there is nothing left to report a failed save to.
  window.addEventListener('pagehide', () => void close().catch(() => {}))
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload()
  })
}
