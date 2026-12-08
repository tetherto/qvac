'use client';
/**
 * MOCK: the home's design switcher, so the candidate diagrams can be compared
 * side by side in one place. The choice lives in the URL hash (`#design-2`),
 * so each design has a link of its own.
 */
import { useEffect, useState } from 'react';
import { HomeStackDiagram } from '@/components/home-stack-diagram';
import { HomeStackIso } from '@/components/home-stack-iso';
import { HomeCity } from '@/components/home-city';

const DESIGNS = [
  { id: 1, label: 'Design 1', render: () => <HomeStackDiagram /> },
  { id: 2, label: 'Design 2', render: () => <HomeStackIso /> },
  { id: 3, label: 'Design 3', render: () => <HomeCity /> },
];

function fromHash() {
  const n = Number(window.location.hash.match(/^#design-(\d+)$/)?.[1]);
  return DESIGNS.some((d) => d.id === n) ? n : 1;
}

export function HomeDesigns() {
  const [active, setActive] = useState(1);

  useEffect(() => {
    setActive(fromHash());
    const onHash = () => setActive(fromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const design = DESIGNS.find((d) => d.id === active)!;

  return (
    <>
      <div role="tablist" aria-label="Diagram design" className="mt-5 inline-flex rounded-full border border-fd-border bg-fd-card/60 p-0.5 text-xs">
        {DESIGNS.map((d) => (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={d.id === active}
            onClick={() => {
              history.replaceState(null, '', `#design-${d.id}`);
              setActive(d.id);
            }}
            className={`rounded-full px-3 py-1 transition-colors ${
              d.id === active ? 'bg-fd-primary text-fd-primary-foreground' : 'text-fd-muted-foreground hover:text-fd-foreground'
            }`}
          >
            {d.label}
          </button>
        ))}
      </div>
      <div key={design.id} className="w-full">{design.render()}</div>
    </>
  );
}
