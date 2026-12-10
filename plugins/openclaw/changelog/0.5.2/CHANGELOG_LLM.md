# QVAC OpenClaw Plugin v0.5.2 Release Notes

📦 **NPM:** https://www.npmjs.com/package/@qvac/openclaw-plugin/v/0.5.2

This patch aligns the plugin's dependency ranges with `@qvac/cli` 0.22 and `@qvac/ai-sdk-provider` 0.14. The plugin is now built and tested against OpenClaw 2026.10.34. Plugin behavior is unchanged.

## Dependency Alignment

Installs now resolve `@qvac/ai-sdk-provider@^0.14.0` and `@qvac/cli@^0.22.0`. A 0.x caret range does not cross a minor, so the 0.5.1 ranges would not install CLI 0.22 or provider 0.14.

The supported OpenClaw range is unchanged at `>=2026.6.0`.
