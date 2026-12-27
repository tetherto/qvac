import { Bot, FileText, Files, type LucideIcon } from 'lucide-react';
import { AGENT_DOCS_URL } from '@/lib/agent-docs';

export interface ForAiEntry {
  text: string;
  icon: LucideIcon;
  url: string;
  external?: boolean;
}

/**
 * What the For AI menu offers, in order.
 *
 * Declared as data rather than built inline in the layout, because it is the
 * only place the menu's shape can be asserted. The entries live in a popover,
 * which renders nothing until a reader opens it, so none of this reaches the
 * built HTML — a gate reading the built pages can see the menu's trigger and
 * no more. `tests/for-ai-menu.test.ts` holds the shape against this; the
 * navbar check holds the trigger against the build.
 *
 * Only the site-wide artifacts are named. Each is the top of a cascade that
 * resolves downward — the root index routes an agent to a collection's, which
 * routes it to a line's — so one entry point is offered rather than a list
 * that lengthens with every documentation line cut. For the same reason the
 * entries do not follow the reader's position: choosing a line for an agent
 * is the job of the resolver index and of the page the last entry leads to.
 */
export const FOR_AI_ENTRIES: ForAiEntry[] = [
  { text: 'Open /llms.txt', url: '/llms.txt', icon: FileText, external: true },
  {
    text: 'Open /llms-full.txt',
    url: '/llms-full.txt',
    icon: Files,
    external: true,
  },
  { text: 'Use QVAC docs with AI agents', url: AGENT_DOCS_URL, icon: Bot },
];

/** What the navbar's menu is labelled, shared with the check that finds it. */
export const FOR_AI_LABEL = 'For AI';
