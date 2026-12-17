import { describe, expect, it } from 'vitest';

import { AGENT_DOCS_URL } from '../src/lib/agent-docs';
import { FOR_AI_ENTRIES, type ForAiEntry } from '../src/lib/for-ai-menu';

/**
 * The shape of the For AI menu.
 *
 * Asserted here rather than against the built site because the menu's entries
 * never reach the built HTML: they live in a popover that renders nothing
 * until a reader opens it. What the build can be held to is the menu's
 * trigger, which `scripts/check-navbar-links.ts` covers. Between the two, the
 * menu is gated end to end — its shape here, its presence there.
 */
describe('the For AI menu', () => {
  const byText = (text: string): ForAiEntry | undefined =>
    FOR_AI_ENTRIES.find((entry) => entry.text === text);

  it('offers the three entry points, in order', () => {
    expect(FOR_AI_ENTRIES.map((entry) => entry.text)).toEqual([
      'Open /llms.txt',
      'Open /llms-full.txt',
      'Use QVAC docs with AI agents',
    ]);
  });

  it('offers the site-wide artifacts, not a collection or line copy of them', () => {
    // A menu naming one line's corpus would lengthen with every line cut, and
    // would be guessing at the release the reader means. The root artifacts
    // resolve downward, which is the whole point of the cascade.
    expect(byText('Open /llms.txt')?.url).toBe('/llms.txt');
    expect(byText('Open /llms-full.txt')?.url).toBe('/llms-full.txt');
  });

  it('points at the page through the constant every artifact cites', () => {
    // Not a literal: the same constant reaches all 18 published artifacts, so
    // the menu and the corpora cannot come to name different addresses for
    // one page.
    expect(byText('Use QVAC docs with AI agents')?.url).toBe(AGENT_DOCS_URL);
  });

  it('gives every entry a URL and an icon, because each is a place to go', () => {
    for (const entry of FOR_AI_ENTRIES) {
      expect(entry.url.length).toBeGreaterThan(0);
      expect(entry.icon).toBeTypeOf('object');
      expect(entry.text.length).toBeGreaterThan(0);
    }
  });

  it('offers no MCP server', () => {
    for (const entry of FOR_AI_ENTRIES) {
      expect(entry.text).not.toMatch(/mcp/i);
      expect(entry.url).not.toMatch(/mcp/i);
    }
  });
});
