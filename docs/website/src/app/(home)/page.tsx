import type { Metadata } from 'next';
import { HomeDesigns } from '@/components/home-designs';

const TITLE = 'QVAC by Tether: the Infinite Stable Intelligence Platform';
const SUBTITLE = 'A comprehensive ecosystem for local AI';

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: SUBTITLE,
};

// MOCK: the home. A title, a subtitle, and the stack diagram, nothing else.
// The candidate diagram designs share it through a switcher.
export default function HomePage() {
  return (
    <main
      className="home-blueprint flex flex-col items-center px-6 pt-10 pb-6 md:pt-12"
      style={{ gridArea: '3 / 1 / 4 / -1' }}
    >
      <h1 className="max-w-6xl text-center text-3xl font-semibold tracking-tight text-fd-foreground md:text-4xl">
        {TITLE}
      </h1>
      <p className="mt-3 text-center text-lg text-fd-muted-foreground md:text-xl">{SUBTITLE}</p>
      <HomeDesigns />
    </main>
  );
}
