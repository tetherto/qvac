'use client';
/**
 * MOCK: design 2 of the home — the QVAC tech stack as an isometric, exploded
 * stack of glass plates in the brand mint, after the main site's isometric
 * line art. It trades some of design 1's teaching for spectacle: open models
 * stream into the stack from the left, capabilities stream out to the right,
 * a pulse climbs the plates, and the mouse tilts and separates the stack.
 * Dark theme only.
 */
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { homeFitHeight } from '@/components/home-fit';
import './home-stack-iso.css';

const STAGE_W = 1000;
const STAGE_H = 540;
const P = 300;

type Kind = 'grid' | 'p2p' | 'traces' | 'sdk' | 'agents' | 'apps';

interface Layer {
  id: string;
  kind: Kind;
  left: string;
  bottom: string;
  title: string;
  tip: string;
  thickness: number;
  seed: number;
}

// Bottom to top.
const LAYERS: Layer[] = [
  { id: 'datasets', kind: 'grid', left: 'OPEN DATASETS', bottom: 'QVAC GENESIS', thickness: 10, seed: 3,
    title: 'Open datasets',
    tip: 'Training data is the AI labs’ secret sauce, even for open models. QVAC publishes its own, like QVAC Genesis for STEM reasoning.' },
  { id: 'models', kind: 'p2p', left: 'PSY MODELS', bottom: 'P2P MODEL REGISTRY', thickness: 10, seed: 11,
    title: 'Psy models · P2P model registry',
    tip: 'Lean Psy models sized for hardware you own, open weights. The registry distributes them, and any open model, peer to peer, with no central server.' },
  { id: 'fabric', kind: 'traces', left: 'FABRIC', bottom: 'INFERENCE ENGINE', thickness: 10, seed: 23,
    title: 'Fabric',
    tip: 'QVAC’s inference engine. Runs and fine-tunes models on device, even a phone, on any GPU through Vulkan and Metal.' },
  { id: 'sdk', kind: 'sdk', left: 'SDK', bottom: 'JS · TS · PYTHON · KOTLIN · SWIFT', thickness: 14, seed: 41,
    title: 'SDK',
    tip: 'Multiple AI capabilities in a single API surface: 10+ tasks across text, vision, and audio, on iOS, Android, and desktop. No C++.' },
  { id: 'agents', kind: 'agents', left: 'AGENT ORCHESTRATION', bottom: 'HTTP SERVER · OPENAI API', thickness: 10, seed: 57,
    title: 'Agent orchestration · HTTP server',
    tip: 'Agents, harness, RAG, and Compose on top of the SDK. The HTTP server serves local models to any OpenAI-compatible tool or harness.' },
  { id: 'apps', kind: 'apps', left: 'END-USER APPS', bottom: 'YOUR APPS AND SYSTEMS', thickness: 10, seed: 71,
    title: 'End-user apps · Your apps and systems',
    tip: 'QVAC’s own apps, like QV.AC and Dictation, and the main use: your apps and systems, local AI with no API keys and no per-user bill.' },
];

const MODELS_IN = ['Open LLMs', 'Diffusion', 'Whisper', 'Parakeet', 'ACE-Step', 'Bergamot', 'Open weights'];
const CAPS_OUT = ['Text', 'Image', 'Video', 'Music', 'Transcription', 'Translation', 'OCR', 'Embeddings'];

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Chip { x: number; y: number; w: number; h: number; cls: string }

function chipsFor(seed: number, count: number, area = { x: 0, y: 0, w: P, h: P }): Chip[] {
  const r = rng(seed);
  const cols = Math.floor(area.w / 50);
  const rows = Math.floor(area.h / 50);
  const cells = new Set<number>();
  while (cells.size < Math.min(count, cols * rows)) cells.add(Math.floor(r() * cols * rows));
  return [...cells].map((c) => {
    const w = 16 + Math.round(r() * 22);
    const h = 16 + Math.round(r() * 22);
    const cx = area.x + (c % cols) * 50 + 25;
    const cy = area.y + Math.floor(c / cols) * 50 + 25;
    return { x: cx - w / 2, y: cy - h / 2, w, h, cls: r() > 0.72 ? 'hot' : '' };
  });
}

function tracesFor(chips: Chip[], seed: number): string[] {
  const r = rng(seed + 1);
  const mid = (c: Chip) => [c.x + c.w / 2, c.y + c.h / 2];
  const paths: string[] = [];
  for (let i = 1; i < chips.length; i++) {
    const [x1, y1] = mid(chips[i - 1]);
    const [x2, y2] = mid(chips[i]);
    paths.push(r() > 0.5 ? `M${x1} ${y1} H${x2} V${y2}` : `M${x1} ${y1} V${y2} H${x2}`);
  }
  chips.forEach((c) => {
    if (r() > 0.55) {
      const [x, y] = mid(c);
      const edge = Math.floor(r() * 4);
      paths.push(edge === 0 ? `M${x} ${y} H0` : edge === 1 ? `M${x} ${y} H${P}` : edge === 2 ? `M${x} ${y} V0` : `M${x} ${y} V${P}`);
    }
  });
  return paths;
}

function PlateFace({ layer }: { layer: Layer }) {
  let chips: Chip[] = [];
  let extra: ReactNode = null;
  if (layer.kind === 'grid') {
    const r = rng(layer.seed);
    const cells: ReactNode[] = [];
    for (let y = 30; y < P - 20; y += 16) {
      for (let x = 30; x < P - 20; x += 16) {
        if (r() > 0.55) cells.push(<span key={`${x}-${y}`} className="iso-cell" style={{ left: x, top: y, opacity: 0.3 + r() * 0.7 }} />);
      }
    }
    extra = cells;
  } else if (layer.kind === 'p2p') {
    const r = rng(layer.seed);
    const nodes = Array.from({ length: 9 }, () => [20 + r() * 90, 20 + r() * 260]);
    extra = (
      <svg viewBox={`0 0 ${P} ${P}`} width={P} height={P}>
        {nodes.flatMap(([x1, y1], i) =>
          nodes.slice(i + 1, i + 3).map(([x2, y2], j) => <line key={`${i}-${j}`} className="iso-trace flow" x1={x1} y1={y1} x2={x2} y2={y2} />),
        )}
        {nodes.map(([x, y], i) => <circle key={i} className="iso-node" cx={x} cy={y} r={5} />)}
      </svg>
    );
    chips = chipsFor(layer.seed, 7, { x: 130, y: 0, w: 170, h: P });
  } else if (layer.kind === 'apps') {
    chips = [
      { x: 22, y: 22, w: 112, h: 256, cls: 'module' },
      { x: 160, y: 22, w: 118, h: 256, cls: 'module coral' },
      ...chipsFor(layer.seed, 5, { x: 30, y: 30, w: 100, h: 240 }).map((c) => ({ ...c, w: c.w * 0.6, h: c.h * 0.6 })),
    ];
  } else if (layer.kind === 'sdk') {
    chips = [{ x: 115, y: 115, w: 70, h: 70, cls: 'core' }, ...chipsFor(layer.seed, 12).filter((c) => c.x + c.w < 110 || c.x > 190 || c.y + c.h < 110 || c.y > 190)];
  } else if (layer.kind === 'agents') {
    chips = [...chipsFor(layer.seed, 8, { x: 0, y: 0, w: 200, h: P }), { x: 222, y: 40, w: 56, h: 220, cls: 'module' }];
  } else {
    chips = chipsFor(layer.seed, 10);
  }
  const traces = layer.kind === 'grid' ? [] : tracesFor(chips.filter((c) => !c.cls.includes('module')), layer.seed);
  return (
    <div className="iso-face">
      {traces.length > 0 && (
        <svg viewBox={`0 0 ${P} ${P}`} width={P} height={P}>
          {traces.map((d, i) => <path key={i} className={`iso-trace${i % 3 === 0 ? ' flow' : ''}`} d={d} />)}
        </svg>
      )}
      {extra}
      {chips.map((c, i) => (
        <span key={i} className={`iso-chip ${c.cls}`} style={{ left: c.x, top: c.y, width: c.w, height: c.h }} />
      ))}
    </div>
  );
}

interface Particle { x: number; y: number; vy: number; a: number; ch?: string }
interface Flow { word: string; x0: number; y0: number; x1: number; y1: number; t: number; dur: number; out: boolean }

export function HomeStackIso() {
  const rootRef = useRef<HTMLDivElement>(null);
  const scalerRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);

  useEffect(() => {
    const root = rootRef.current!;
    const scaler = scalerRef.current!;
    const fit = () => {
      const top = root.getBoundingClientRect().top + window.scrollY;
      const byWidth = root.clientWidth / STAGE_W;
      const byHeight = homeFitHeight(top) / STAGE_H;
      const scale = Math.max(0.45, Math.min(byWidth, byHeight, 2));
      scaleRef.current = scale;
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
    const scaler = scalerRef.current!;
    const stack = stackRef.current!;
    const tip = tipRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const plates = [...stack.querySelectorAll<HTMLElement>('.iso-plate')];
    const timers: number[] = [];
    let raf = 0;

    const q = Math.min(2, window.devicePixelRatio || 1) * 1.5;
    canvas.width = STAGE_W * q;
    canvas.height = STAGE_H * q;
    ctx.scale(q, q);

    // Assemble bottom-up, then breathe once to show the stack separates.
    plates.forEach((p, i) => timers.push(window.setTimeout(() => p.classList.add('in'), reduced ? 0 : 200 + i * 150)));
    const end = 200 + plates.length * 150 + 600;
    if (!reduced) {
      timers.push(window.setTimeout(() => stack.classList.add('exp'), end));
      timers.push(window.setTimeout(() => { if (!root.matches(':hover')) stack.classList.remove('exp'); }, end + 1600));
    }

    // The pulse climbs the plates every six seconds.
    const pulse = () => {
      stack.classList.add('pulsing');
      plates.forEach((p, i) => {
        timers.push(window.setTimeout(() => p.classList.add('zap'), i * 170));
        timers.push(window.setTimeout(() => p.classList.remove('zap'), i * 170 + 480));
      });
      timers.push(window.setTimeout(() => stack.classList.remove('pulsing'), plates.length * 170 + 400));
    };
    let pulseTimer = 0;
    if (!reduced) {
      timers.push(window.setTimeout(() => { pulse(); pulseTimer = window.setInterval(pulse, 6000); }, end + 2200));
    }

    const onEnter = () => { if (!reduced) stack.classList.add('exp'); };
    const onMove = (e: MouseEvent) => {
      const r = root.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      if (!reduced) {
        stack.style.setProperty('--rz', `${(-45 + (x - 0.5) * 18).toFixed(2)}deg`);
        stack.style.setProperty('--rx', `${(58 + (y - 0.5) * -10).toFixed(2)}deg`);
      }
      let tx = e.clientX - r.left + 18;
      let ty = e.clientY - r.top + 18;
      if (tx > r.width - 310) tx = e.clientX - r.left - 308;
      if (ty > r.height - 150) ty = e.clientY - r.top - 160;
      tip.style.left = `${tx}px`;
      tip.style.top = `${ty}px`;
    };
    const onLeave = () => {
      stack.classList.remove('exp');
      stack.style.setProperty('--rz', '-45deg');
      stack.style.setProperty('--rx', '58deg');
    };
    root.addEventListener('mouseenter', onEnter);
    root.addEventListener('mousemove', onMove);
    root.addEventListener('mouseleave', onLeave);

    const cleanups = plates.map((p) => {
      const layer = LAYERS.find((l) => l.id === p.dataset.id)!;
      const enter = () => {
        stack.classList.add('focus');
        plates.forEach((o) => o.classList.toggle('lit', o === p));
        tip.innerHTML = `<b>${layer.title}</b>${layer.tip}`;
        tip.style.opacity = '1';
      };
      const leave = () => {
        stack.classList.remove('focus');
        p.classList.remove('lit');
        tip.style.opacity = '0';
      };
      p.addEventListener('mouseenter', enter);
      p.addEventListener('mouseleave', leave);
      return () => {
        p.removeEventListener('mouseenter', enter);
        p.removeEventListener('mouseleave', leave);
      };
    });

    // Particles: drifting dust and binary digits around the stack, model
    // names streaming in from the left, capabilities streaming out right.
    const rand = rng(97);
    const dust: Particle[] = Array.from({ length: 110 }, () => ({
      x: rand() * STAGE_W, y: rand() * STAGE_H, vy: 0.08 + rand() * 0.25, a: 0.15 + rand() * 0.5,
    }));
    const bits: Particle[] = Array.from({ length: 46 }, () => ({
      x: 250 + rand() * 500, y: rand() * STAGE_H, vy: 0.15 + rand() * 0.3, a: 0.1 + rand() * 0.35, ch: rand() > 0.5 ? '1' : '0',
    }));
    const flows: Flow[] = [];
    const anchor = (id: string, side: 'left' | 'right') => {
      const el = stack.querySelector<HTMLElement>(`[data-id="${id}"] .iso-face`)!;
      const r = el.getBoundingClientRect();
      const s = scaler.getBoundingClientRect();
      const k = scaleRef.current;
      return { x: ((side === 'left' ? r.left + r.width * 0.12 : r.right - r.width * 0.12) - s.left) / k, y: (r.top + r.height / 2 - s.top) / k };
    };
    let lastSpawn = 0;
    let wi = 0;
    let wo = 0;
    const spawn = (now: number) => {
      if (now - lastSpawn < 750) return;
      lastSpawn = now;
      if (flows.length % 2 === 0) {
        const target = ['models', 'fabric', 'sdk'][Math.floor(rand() * 3)];
        const a = anchor(target, 'left');
        flows.push({ word: MODELS_IN[wi++ % MODELS_IN.length], x0: -10, y0: a.y + (rand() - 0.5) * 60, x1: a.x, y1: a.y, t: now, dur: 2600, out: false });
      } else {
        const src = rand() > 0.25 ? 'sdk' : 'agents';
        const a = anchor(src, 'right');
        const word = src === 'agents' ? 'Harnesses' : CAPS_OUT[wo++ % CAPS_OUT.length];
        flows.push({ word, x0: a.x, y0: a.y, x1: STAGE_W + 10, y1: a.y + (rand() - 0.5) * 80, t: now, dur: 2600, out: true });
      }
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, STAGE_W, STAGE_H);
      ctx.font = '10px ui-monospace, monospace';
      for (const p of dust) {
        p.y -= p.vy;
        if (p.y < -4) { p.y = STAGE_H + 4; p.x = rand() * STAGE_W; }
        ctx.fillStyle = `rgba(22,227,193,${p.a * (0.6 + 0.4 * Math.sin(now / 700 + p.x))})`;
        ctx.fillRect(p.x, p.y, 1.4, 1.4);
      }
      for (const p of bits) {
        p.y -= p.vy;
        if (p.y < -10) { p.y = STAGE_H + 10; p.x = 250 + rand() * 500; }
        ctx.fillStyle = `rgba(22,227,193,${p.a})`;
        ctx.fillText(p.ch!, p.x, p.y);
      }
      spawn(now);
      ctx.font = '12px ui-monospace, monospace';
      for (let i = flows.length - 1; i >= 0; i--) {
        const f = flows[i];
        const k = (now - f.t) / f.dur;
        if (k >= 1) { flows.splice(i, 1); continue; }
        const e = f.out ? k * k : 1 - (1 - k) * (1 - k);
        const x = f.x0 + (f.x1 - f.x0) * e;
        const y = f.y0 + (f.y1 - f.y0) * e;
        const alpha = Math.min(1, k * 5, (1 - k) * 4);
        const dx = f.x1 - f.x0;
        const dy = f.y1 - f.y0;
        const len = Math.hypot(dx, dy);
        const tx = x - (dx / len) * 90;
        const ty = y - (dy / len) * 90;
        const g = ctx.createLinearGradient(tx, ty, x, y);
        const c = f.out ? '22,227,193' : '230,240,238';
        g.addColorStop(0, `rgba(${c},0)`);
        g.addColorStop(1, `rgba(${c},${0.8 * alpha})`);
        ctx.strokeStyle = g;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.fillStyle = `rgba(${c},${alpha})`;
        ctx.shadowColor = f.out ? 'rgba(22,227,193,0.9)' : 'rgba(255,255,255,0.4)';
        ctx.shadowBlur = 8;
        ctx.fillText(f.word, x + (f.out ? 6 : -ctx.measureText(f.word).width - 6), y - 6);
        ctx.shadowBlur = 0;
      }
      raf = requestAnimationFrame(draw);
    };
    if (!reduced) raf = requestAnimationFrame(draw);

    return () => {
      timers.forEach(clearTimeout);
      clearInterval(pulseTimer);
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
      className="iso"
      role="img"
      aria-label="The QVAC tech stack as six stacked plates, from the bottom: open datasets, Psy models and the P2P model registry, Fabric, the SDK, agent orchestration and the HTTP server, and apps. Open models stream in from the left; AI capabilities and harnesses stream out to the right."
    >
      <div ref={scalerRef} className="iso-scaler">
        <div className="iso-scene">
          <div ref={stackRef} className="iso-stack">
            <div className="iso-beam a" />
            <div className="iso-beam b" />
            {LAYERS.map((layer, i) => (
              <div
                key={layer.id}
                data-id={layer.id}
                className={`iso-plate ${layer.kind === 'sdk' ? 'sdk' : ''}`}
                style={{ '--i': i, '--t': `${layer.thickness}px` } as CSSProperties}
              >
                <PlateFace layer={layer} />
                <div className="iso-side l"><span>{layer.left}</span></div>
                <div className={`iso-side b ${layer.kind === 'apps' ? 'coral' : ''}`}><span>{layer.bottom}</span></div>
              </div>
            ))}
          </div>
        </div>
        <canvas ref={canvasRef} className="iso-canvas" />
        <div className="iso-hud in">Open models<i>From the open AI ecosystem</i></div>
        <div className="iso-hud out">AI capabilities<i>Text · Image · Video · Music · Speech</i></div>
        <div className="iso-hud base">QVAC tech stack</div>
      </div>
      <div ref={tipRef} className="iso-tip" />
    </div>
  );
}
