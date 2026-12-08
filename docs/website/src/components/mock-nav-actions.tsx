'use client';

/**
 * MOCK: the navbar's centre — Search, Ask AI, and the three agent entry
 * points the For AI menu used to hide. Desktop only; the mock is not
 * presented on mobile.
 */
import Link from 'next/link';
import { Bot, FileText, Plug } from 'lucide-react';
import { AskAISearchToggleLarge } from '@/components/ask-ai';
import { AGENT_DOCS_URL } from '@/lib/agent-docs';

const PILL =
  'inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border bg-fd-secondary/50 px-3 text-sm text-fd-muted-foreground transition-colors hover:bg-fd-accent hover:text-fd-accent-foreground';

const ACTIONS = [
  { text: 'MCP server', url: `${AGENT_DOCS_URL}#mcp-server`, icon: Plug },
  { text: 'llms.txt', url: '/llms.txt', icon: FileText },
  { text: 'Docs for agents', url: AGENT_DOCS_URL, icon: Bot },
];

export function MockNavActions() {
  return (
    <div className="absolute top-0 left-1/2 flex h-14 w-max whitespace-nowrap -translate-x-1/2 items-center gap-2 max-md:hidden">
      <AskAISearchToggleLarge className="w-auto [&>button:first-child]:w-40 [&>button:first-child]:flex-none" />
      {ACTIONS.map(({ text, url, icon: Icon }) => (
        <Link key={text} href={url} className={PILL}>
          <Icon className="size-4" aria-hidden="true" />
          <span>{text}</span>
        </Link>
      ))}
    </div>
  );
}
