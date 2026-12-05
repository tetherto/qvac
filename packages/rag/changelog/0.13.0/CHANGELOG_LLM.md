# QVAC RAG v0.13.0 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/rag/v/0.13.0

`@qvac/rag` 0.13.0 moves the optional TurboVec addon to 0.11, the fabric 0.36 build that `@qvac/sdk` 0.26 ships with, so an app using both installs a single copy. There are no API changes, and data written by 0.12.0 opens without migration.

## Breaking Changes

### TurboVec 0.11

The optional `@qvac/turbovec-ggml` peer range moves from `^0.8.0` to `^0.11.0`. Hosts that install the addon need version 0.11. The index API is the same, so only the dependency version changes.
