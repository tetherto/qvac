import { DocsLayout } from 'fumadocs-ui/layouts/notebook';
import { baseOptions } from '@/lib/layout.shared';
import type { LinkItemType } from 'fumadocs-ui/layouts/shared';
import {
  FaGithub,
  FaDiscord,
  FaGlobe,
  FaXTwitter,
  FaRedditAlien,
} from 'react-icons/fa6';
import { SiHuggingface } from '@icons-pack/react-simple-icons';
import { KeetIcon } from '@/components/keet-icon';
import { ConnectMcpServer } from '@/components/for-ai-menu';
import { FOR_AI_ENTRIES, FOR_AI_LABEL } from '@/lib/for-ai-menu';
import { buildScopedTree, collectionTabs } from '@/lib/custom-tree';
import { collectionLines, packageLines } from '@/lib/lines';
import { LineSwitcher } from '@/components/line-switcher';
import { source } from '@/lib/source';
import {
  AskAISearchToggleLarge,
  AskAISearchToggleSmall,
} from '@/components/ask-ai';

export default async function Layout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug?: string[] }>;
}) {
  const { slug } = await params;

  const linkItems: LinkItemType[] = [
    {
      type: 'menu',
      text: FOR_AI_LABEL,
      items: FOR_AI_ENTRIES.map((entry) =>
        entry.url === undefined
          ? { type: 'custom' as const, children: <ConnectMcpServer /> }
          : {
              text: entry.text,
              url: entry.url,
              icon: <entry.icon />,
              external: entry.external,
            },
      ),
    },
    {
      type: 'icon',
      url: 'https://qvac.tether.io',
      label: 'QVAC website',
      text: 'QVAC website',
      icon: <FaGlobe />,
      external: true,
    },
    {
      type: 'icon',
      url: 'https://github.com/tetherto/qvac',
      label: 'GitHub',
      icon: <FaGithub />,
      text: 'GitHub',
      external: true,
    },
    {
      type: 'icon',
      url: 'https://discord.com/invite/tetherdev',
      label: 'Discord',
      icon: <FaDiscord />,
      text: 'Discord',
      external: true,
    },
    {
      type: 'icon',
      url: '#keet-room',
      label: 'Keet',
      text: 'Keet',
      icon: <KeetIcon />,
    },
    {
      type: 'icon',
      url: 'https://huggingface.co/qvac',
      label: 'Hugging Face',
      text: 'Hugging Face',
      icon: <SiHuggingface />,
      external: true,
    },
    {
      type: 'icon',
      url: 'https://x.com/QVAC',
      label: 'X (Twitter)',
      text: 'X (Twitter)',
      icon: <FaXTwitter />,
      external: true,
    },
    {
      type: 'icon',
      url: 'https://www.reddit.com/user/QVAC_Official/',
      label: 'Reddit',
      text: 'Reddit',
      icon: <FaRedditAlien />,
      external: true,
    },
  ];

  const base = baseOptions();

  return (
    <DocsLayout
      {...base}
      nav={{ ...base.nav, mode: 'top' }}
      tabMode="navbar"
      links={linkItems}
      tabs={collectionTabs}
      sidebar={{
        banner: (
          <LineSwitcher
            collections={[
              ...collectionLines(source.getPages().map((page) => page.url)),
              ...packageLines(),
            ]}
          />
        ),
      }}
      tree={{
        name: 'docs',
        $id: 'latest',
        children: buildScopedTree(source.pageTree, slug),
      }}
      slots={{
        searchTrigger: {
          full: AskAISearchToggleLarge,
          sm: AskAISearchToggleSmall,
        },
      }}
    >
      {children}
    </DocsLayout>
  );
}
