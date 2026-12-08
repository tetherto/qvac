'use client';
/**
 * MOCK: the home's stack diagram. The QVAC tech stack sits in the middle,
 * inside the wider AI ecosystem: open models feed it from the left, and it
 * serves AI capabilities and open harnesses on the right.
 *
 * Effects: the layers assemble bottom-up on load, separate in depth while the
 * mouse is over the diagram, and tilt with the mouse; a pulse rises through
 * the stack and lights each layer it crosses. Hovering a block lifts it and
 * its related blocks, shows their connectors, and explains them in a tooltip.
 */
import { useEffect, useRef, type CSSProperties } from 'react';
import { homeFitHeight } from '@/components/home-fit';
import './home-stack-diagram.css';

const STAGE_W = 680;
const STAGE_H = 460;

type Tone = 'tl' | 'co' | 'gr';

interface Block {
  id: string;
  tone: Tone;
  z: number;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  sub?: string[];
  list?: string[];
  titleSize?: number;
  tip: string;
  related: string[];
  arrows: string[];
}

const BLOCKS: Block[] = [
  { id: 'enduser', tone: 'tl', z: 5, x: 154, y: 40, w: 182, h: 55, title: 'End-user apps', sub: ['QV.AC · Dictation'],
    tip: 'QVAC’s own apps for people, built on the same stack you use: the QV.AC assistant and Dictation.',
    related: ['sdk', 'agent'], arrows: [] },
  { id: 'yourapps', tone: 'co', z: 5, x: 344, y: 40, w: 182, h: 55, title: 'Your apps and systems', sub: ['Main use'],
    tip: 'The main use. Ship local AI in an afternoon: no API keys, no per-user inference bill. Offline tutors, robots, medical copilots.',
    related: ['sdk', 'agent', 'http'], arrows: [] },
  { id: 'agent', tone: 'tl', z: 4, x: 154, y: 101, w: 275, h: 55, title: 'Agent orchestration', sub: ['Agents · Harness · RAG · Compose'],
    tip: 'Modular libraries on top of the SDK: agents, harness, RAG, and Compose.',
    related: ['sdk', 'enduser', 'yourapps'], arrows: [] },
  { id: 'http', tone: 'tl', z: 4, x: 437, y: 101, w: 89, h: 55, title: 'HTTP server', sub: ['OpenAI API'],
    tip: 'An OpenAI-compatible API that serves local models to any tool. Official plugins for OpenCode and OpenClaw.',
    related: ['harness', 'sdk', 'yourapps'], arrows: ['a-harness'] },
  { id: 'harness', tone: 'gr', z: 4, x: 546, y: 101, w: 104, h: 55, title: 'Harnesses', sub: ['Open, local'],
    tip: 'Open, local harnesses use QVAC as their model provider through the HTTP server.',
    related: ['http'], arrows: ['a-harness'] },
  { id: 'sdk', tone: 'tl', z: 3, x: 154, y: 162, w: 372, h: 77, title: 'SDK', titleSize: 15,
    sub: ['JS · TS · Python · Kotlin · Swift', 'Multiple AI capabilities in a single API surface'],
    tip: 'A single API for local AI: 10+ tasks across text, vision, and audio, on iOS, Android, and desktop. Bindings to each engine are done for you, so no C++.',
    related: ['fabric', 'registry', 'openmodels', 'caps', 'agent'], arrows: ['a-om-sdk', 'a-cap', 'o-reg-sdk'] },
  { id: 'fabric', tone: 'tl', z: 2, x: 154, y: 245, w: 372, h: 44, title: 'Fabric', sub: ['Inference on commodity hardware'],
    tip: 'QVAC’s inference engine. Runs and fine-tunes models on device, even a phone, on any GPU through Vulkan and Metal.',
    related: ['sdk', 'openmodels', 'psy'], arrows: ['a-om-fabric'] },
  { id: 'registry', tone: 'tl', z: 1, x: 154, y: 295, w: 89, h: 94, title: 'P2P', sub: ['model registry'],
    tip: 'Like Hugging Face, but peer-to-peer: models are distributed with no central server. The SDK pulls models from here.',
    related: ['openmodels', 'psy', 'sdk'], arrows: ['a-om-reg', 'o-reg-sdk', 'o-psy-reg'] },
  { id: 'psy', tone: 'tl', z: 1, x: 251, y: 295, w: 275, h: 55, title: 'Psy model family', sub: ['Lean, for overlooked uses'],
    tip: 'Lean single-domain models sized for hardware you own, for uses big labs overlook. Open weights, Apache 2.0. Published to the registry.',
    related: ['datasets', 'registry', 'fabric'], arrows: ['o-psy-reg'] },
  { id: 'datasets', tone: 'tl', z: 0, x: 251, y: 356, w: 275, h: 33, title: 'Open datasets',
    tip: 'Training data is the AI labs’ secret sauce, even for open models. QVAC publishes its own, like QVAC Genesis for STEM reasoning.',
    related: ['psy'], arrows: [] },
  { id: 'openmodels', tone: 'gr', z: 2, x: 30, y: 162, w: 104, h: 227, title: 'Open models',
    list: ['Open LLMs', 'Diffusion', 'Whisper', 'Parakeet', 'ACE-Step', 'Bergamot', 'and more'],
    tip: 'QVAC is not limited to its own models. The SDK runs a wide range of open models and engines, and the registry distributes them.',
    related: ['sdk', 'fabric', 'registry'], arrows: ['a-om-sdk', 'a-om-fabric', 'a-om-reg'] },
  { id: 'caps', tone: 'gr', z: 3, x: 546, y: 162, w: 104, h: 227, title: 'AI capabilities',
    list: ['Text', 'Image', 'Video', 'Music', 'Transcription', 'Translation', 'and more'],
    tip: 'Text, image, video, music, transcription, translation, OCR, embeddings, and more, with new capabilities each release.',
    related: ['sdk'], arrows: ['a-cap'] },
];

// Connectors, grouped by the depth of the layer they sit on.
const ARROWS: { z: number; paths: { id: string; d: string; overlay?: boolean }[] }[] = [
  { z: 4, paths: [{ id: 'a-harness', d: 'M528 128 L543 128' }] },
  { z: 3, paths: [{ id: 'a-om-sdk', d: 'M136 200 L151 200' }, { id: 'a-cap', d: 'M528 200 L543 200' }] },
  { z: 2, paths: [{ id: 'a-om-fabric', d: 'M136 267 L151 267' }, { id: 'o-reg-sdk', d: 'M198 293 L198 243', overlay: true }] },
  { z: 1, paths: [{ id: 'a-om-reg', d: 'M136 342 L151 342' }, { id: 'o-psy-reg', d: 'M300 352 Q270 372 246 372', overlay: true }] },
];

const ASSEMBLY_ORDER = ['datasets', 'registry', 'psy', 'fabric', 'sdk', 'agent', 'http', 'enduser', 'yourapps', 'openmodels', 'caps', 'harness'];
const GAP = 20;

export function HomeStackDiagram() {
  const rootRef = useRef<HTMLDivElement>(null);
  const scalerRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const pulseRef = useRef<HTMLDivElement>(null);

  // Fit the stage to the viewport: as wide as the column allows, as tall as
  // the screen left under the title, clear of the fixed Ask AI bar.
  useEffect(() => {
    const root = rootRef.current!;
    const scaler = scalerRef.current!;
    const fit = () => {
      const top = root.getBoundingClientRect().top + window.scrollY;
      const byWidth = root.clientWidth / STAGE_W;
      const byHeight = homeFitHeight(top) / STAGE_H;
      const scale = Math.max(0.5, Math.min(byWidth, byHeight, 2));
      scaler.style.transform = `translateX(-50%) scale(${scale})`;
      root.style.height = `${STAGE_H * scale}px`;
    };
    fit();
    // Refit once the fonts and the content above have settled.
    const late = [window.setTimeout(fit, 300), window.setTimeout(fit, 1200)];
    document.fonts?.ready.then(fit);
    const ro = new ResizeObserver(fit);
    ro.observe(root);
    window.addEventListener('resize', fit);
    return () => {
      late.forEach(clearTimeout);
      ro.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current!;
    const plane = planeRef.current!;
    const tip = tipRef.current!;
    const pulse = pulseRef.current!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = (id: string) => plane.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    const stack = [...plane.querySelectorAll<HTMLElement>('.hsd-b.tl, .hsd-b.co')];
    const byId = new Map(BLOCKS.map((b) => [b.id, b]));
    let inside = false;
    let pulseOn = false;
    let start = 0;
    let raf = 0;
    const timers: number[] = [];

    const setExploded = (on: boolean) => {
      plane.classList.toggle('exp', on);
      plane.style.setProperty('--rx', on ? '20deg' : '12deg');
    };

    // Assemble bottom-up, show the depth once as a hint, then start the pulse.
    const step = reduced ? 0 : 110;
    const lead = reduced ? 0 : 250;
    ASSEMBLY_ORDER.forEach((id, i) => timers.push(window.setTimeout(() => el(id).classList.add('in'), lead + i * step)));
    const end = lead + ASSEMBLY_ORDER.length * step + 400;
    if (!reduced) {
      timers.push(window.setTimeout(() => setExploded(true), end));
      timers.push(window.setTimeout(() => { if (!inside) setExploded(false); }, end + 1500));
      timers.push(window.setTimeout(() => { pulseOn = true; start = performance.now(); }, end + 2300));
    }

    const onEnter = () => { inside = true; if (!reduced) setExploded(true); };
    const onMove = (e: MouseEvent) => {
      const r = root.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      if (!reduced) {
        plane.style.setProperty('--ry', `${((x - 0.5) * 14).toFixed(2)}deg`);
        plane.style.setProperty('--rx', `${(20 + (y - 0.5) * -8).toFixed(2)}deg`);
      }
      let tx = e.clientX - r.left + 18;
      let ty = e.clientY - r.top + 18;
      if (tx > r.width - 300) tx = e.clientX - r.left - 298;
      if (ty > r.height - 140) ty = e.clientY - r.top - 150;
      tip.style.left = `${tx}px`;
      tip.style.top = `${ty}px`;
    };
    const onLeave = () => {
      inside = false;
      plane.style.setProperty('--ry', '0deg');
      setExploded(false);
    };
    root.addEventListener('mouseenter', onEnter);
    root.addEventListener('mousemove', onMove);
    root.addEventListener('mouseleave', onLeave);

    const clear = () => {
      plane.classList.remove('focus');
      plane.querySelectorAll('.lit, .hot').forEach((n) => n.classList.remove('lit', 'hot'));
      tip.style.opacity = '0';
    };
    const cleanups = [...plane.querySelectorAll<HTMLElement>('.hsd-b')].map((node) => {
      const block = byId.get(node.dataset.id!)!;
      const enter = () => {
        clear();
        plane.classList.add('focus');
        node.classList.add('lit', 'hot');
        block.related.forEach((r) => el(r).classList.add('lit'));
        block.arrows.forEach((a) => plane.querySelector(`#hsd-${a}`)?.classList.add('lit'));
        tip.innerHTML = `<b>${block.title === 'P2P' ? 'P2P model registry' : block.title}</b>${block.tip}`;
        tip.style.opacity = '1';
      };
      node.addEventListener('mouseenter', enter);
      node.addEventListener('mouseleave', clear);
      return () => {
        node.removeEventListener('mouseenter', enter);
        node.removeEventListener('mouseleave', clear);
      };
    });

    // The pulse rises from the datasets to the apps every seven seconds and
    // lights each layer it crosses.
    let lastZ = 0;
    const loop = (ts: number) => {
      const period = 7000;
      const dur = 2600;
      const ph = (ts - start) % period;
      if (pulseOn && ph < dur && !plane.classList.contains('focus')) {
        const k = ph / dur;
        const eased = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        const y = 394 - 356 * eased;
        const gap = plane.classList.contains('exp') ? GAP : 0;
        let hit: HTMLElement | null = null;
        for (const b of stack) {
          const on = y >= b.offsetTop - 3 && y <= b.offsetTop + b.offsetHeight + 3;
          b.classList.toggle('zap', on);
          if (on) hit = b;
        }
        if (hit) lastZ = Number(hit.style.getPropertyValue('--z'));
        pulse.style.top = `${y}px`;
        pulse.style.transform = `translateZ(${lastZ * gap + 4}px)`;
        pulse.style.opacity = String(k < 0.06 ? k / 0.06 : k > 0.94 ? (1 - k) / 0.06 : 0.95);
      } else {
        pulse.style.opacity = '0';
        stack.forEach((b) => b.classList.remove('zap'));
      }
      raf = requestAnimationFrame(loop);
    };
    if (!reduced) raf = requestAnimationFrame(loop);

    return () => {
      timers.forEach(clearTimeout);
      cancelAnimationFrame(raf);
      cleanups.forEach((fn) => fn());
      root.removeEventListener('mouseenter', onEnter);
      root.removeEventListener('mousemove', onMove);
      root.removeEventListener('mouseleave', onLeave);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="hsd"
      role="img"
      aria-label="The QVAC tech stack inside the wider AI ecosystem. From the bottom: open datasets, the Psy model family and the P2P model registry, the Fabric inference engine, the SDK, agent orchestration and the HTTP server, and apps on top. Open models feed the stack from the left; it serves AI capabilities and open harnesses on the right."
    >
      <div ref={scalerRef} className="hsd-scaler">
        <div className="hsd-scene">
          <div ref={planeRef} className="hsd-plane">
            <div className="hsd-frame eco"><span className="hsd-label">Wider AI ecosystem</span></div>
            <div className="hsd-frame stack"><span className="hsd-label">QVAC tech stack</span></div>
            {BLOCKS.map((b) => (
              <div
                key={b.id}
                data-id={b.id}
                className={`hsd-b ${b.tone}`}
                style={{
                  '--z': b.z,
                  left: b.x,
                  top: b.y,
                  width: b.w,
                  height: b.h,
                  ...(b.list ? { justifyContent: 'flex-start', paddingTop: 14 } : {}),
                } as CSSProperties}
              >
                <h4 style={b.titleSize ? { fontSize: b.titleSize } : undefined}>{b.title}</h4>
                {b.sub?.map((s) => <p key={s}>{s}</p>)}
                {b.list && (
                  <p className="list">
                    {b.list.map((item) => <span key={item} style={{ display: 'block' }}>{item}</span>)}
                  </p>
                )}
              </div>
            ))}
            <div ref={pulseRef} className="hsd-pu" />
            {ARROWS.map((group, i) => (
              <svg
                key={group.z}
                className="hsd-ar"
                style={{ '--z': group.z } as CSSProperties}
                width={STAGE_W}
                height={STAGE_H}
                viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
                aria-hidden="true"
              >
                {i === 0 && (
                  <defs>
                    <marker id="hsd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                      <path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </marker>
                  </defs>
                )}
                {group.paths.map((p) => (
                  <path key={p.id} id={`hsd-${p.id}`} className={p.overlay ? 'hsd-ov' : 'hsd-w'} d={p.d} markerEnd="url(#hsd-arrow)" />
                ))}
              </svg>
            ))}
          </div>
        </div>
      </div>
      <div ref={tipRef} className="hsd-tip" />
    </div>
  );
}
