/**
 * MOCK: the site footer — the social links that left the navbar, the
 * copyright line, and the legal links of qvac.tether.io.
 */
import type { ReactNode } from 'react';
import {
  FaGithub,
  FaDiscord,
  FaGlobe,
  FaXTwitter,
  FaRedditAlien,
} from 'react-icons/fa6';
import { SiHuggingface } from '@icons-pack/react-simple-icons';
import { KeetIcon } from '@/components/keet-icon';

export const SOCIAL_LINKS: { label: string; url: string; icon: ReactNode; external: boolean }[] = [
  { label: 'QVAC website', url: 'https://qvac.tether.io', icon: <FaGlobe />, external: true },
  { label: 'GitHub', url: 'https://github.com/tetherto/qvac', icon: <FaGithub />, external: true },
  { label: 'Discord', url: 'https://discord.com/invite/tetherdev', icon: <FaDiscord />, external: true },
  { label: 'Keet', url: '#keet-room', icon: <KeetIcon />, external: false },
  { label: 'Hugging Face', url: 'https://huggingface.co/qvac', icon: <SiHuggingface />, external: true },
  { label: 'X (Twitter)', url: 'https://x.com/QVAC', icon: <FaXTwitter />, external: true },
  { label: 'Reddit', url: 'https://www.reddit.com/user/QVAC_Official/', icon: <FaRedditAlien />, external: true },
];

const LEGAL = [
  { text: 'Privacy', url: 'https://tether.io/privacy/' },
  { text: 'Cookies policy', url: 'https://tether.io/cookies/' },
];

export function MockSiteFooter() {
  return (
    <footer className="relative z-10 flex flex-col gap-4 border-t bg-fd-background px-6 pt-8 pb-24 text-sm text-fd-muted-foreground md:px-10">
      <div className="flex items-center gap-1">
        {SOCIAL_LINKS.map((link) => (
          <a
            key={link.label}
            href={link.url}
            aria-label={link.label}
            title={link.label}
            {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            className="inline-flex size-8 items-center justify-center rounded-md transition-colors hover:bg-fd-accent hover:text-fd-accent-foreground [&_svg]:size-4"
          >
            {link.icon}
          </a>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs">
        <span>© 2025 - 2026 Tether Operations, S.A. de C.V. All rights reserved.</span>
        <nav className="flex items-center gap-4">
          {LEGAL.map((link) => (
            <a key={link.text} href={link.url} target="_blank" rel="noopener noreferrer" className="hover:text-fd-foreground">
              {link.text}
            </a>
          ))}
          <button type="button" className="hover:text-fd-foreground">Manage cookies</button>
        </nav>
      </div>
    </footer>
  );
}
