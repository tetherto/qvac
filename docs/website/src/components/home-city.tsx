'use client';
/**
 * MOCK: design 3 of the home — the AI ecosystem as a living isometric
 * miniature, with QVAC on a mint floor at its centre. Each component is a
 * small working model of what it is (a database, a neural net, an engine
 * with pumping pistons, a chip, robots, server racks); conduits carry data
 * between them and out to the open AI ecosystem (open models, harnesses) and
 * to your apps and systems. From afar it reads like a busy city or factory.
 * Drag to rotate; hover a piece to light it, its conduits, and its
 * neighbours. Dark theme only.
 *
 * The scene is generated as SVG from an isometric projection with a yaw
 * angle, so the solids are redrawn, face by face, as the city turns.
 */
import { useEffect, useRef } from 'react';
import { homeFitHeight } from '@/components/home-fit';
import './home-city.css';

// A wide stage: the ecosystem reads left to right, from open models in,
// through QVAC, out to harnesses, AI capabilities, and your apps.
const STAGE_W = 1400;
const STAGE_H = 600;
const UNIT = 26;
const ORIGIN: [number, number] = [700, 284];
const CENTRE: [number, number] = [9, 9];
const COS30 = Math.cos(Math.PI / 6);
const LIGHT = normalize([0.35, 1]);

type RGB = [number, number, number];
type Pt = [number, number];
type V3 = [number, number, number];
type Tone = 'qvac' | 'eco' | 'apps';

function normalize([x, y]: Pt): Pt {
  const l = Math.hypot(x, y);
  return [x / l, y / l];
}

const TONES: Record<Tone, { body: RGB; top: RGB; edge: string; win: string; label: string }> = {
  qvac: { body: [16, 44, 40], top: [28, 74, 66], edge: 'rgba(22,227,193,0.8)', win: '22,227,193', label: '#16e3c1' },
  eco: { body: [42, 47, 55], top: [66, 72, 82], edge: 'rgba(255,255,255,0.25)', win: '255,232,196', label: '#d8dde2' },
  apps: { body: [66, 38, 31], top: [104, 60, 48], edge: 'rgba(255,138,101,0.75)', win: '255,176,148', label: '#ff9f7f' },
};

interface Part {
  pts: Pt[];
  z: number;
  h: number;
  taper?: number;
  win?: 'grid' | 'stripes';
  glow?: boolean;
  /** A CSS animation for the part: pistons pump, robots hop, lights blink. */
  anim?: 'piston' | 'hop' | 'blink' | 'pulse';
  delay?: number;
}

interface Building {
  id: string;
  tone: Tone;
  title: string;
  tip: string;
  c: Pt;
  topZ: number;
  parts: Part[];
  links?: [V3, V3][];
  /** Parts below this height are drawn under the links; the rest over them. */
  linkLayer?: number;
  /** A column of light rising from a point. */
  beam?: { at: V3; h: number };
  label?: { text: string; dx: number; dy: number };
}

interface Slab {
  id: string;
  tone: Tone;
  r: [number, number, number, number];
  label: { text: string; at: Pt; dx: number; dy: number };
}

interface Road { from: string; to: string; pts: Pt[] }

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const circ = (cx: number, cy: number, r: number, n = 16): Pt[] =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)] as Pt);

/**
 * World coordinates. QVAC's floor spans 0..18 on both axes. At rest, `u =
 * (x - 9) - (y - 9)` runs left to right on screen and `v = (x - 9) + (y - 9)`
 * runs back to front, so the outer districts sit at QVAC's left and right.
 */
const SLABS: Slab[] = [
  { id: 'qvac', tone: 'qvac', r: [0, 0, 18, 18], label: { text: 'QVAC', at: [18, 18], dx: 0, dy: 26 } },
  { id: 'openmodels', tone: 'eco', r: [-6, 19, -1, 24], label: { text: 'Open models', at: [-1, 24], dx: 0, dy: 26 } },
  { id: 'harness', tone: 'eco', r: [6.5, -5.5, 11.5, -2], label: { text: 'Harnesses', at: [11.5, -5.5], dx: 70, dy: -6 } },
  { id: 'caps', tone: 'eco', r: [20, 6.5, 25, 11.5], label: { text: 'AI capabilities', at: [25, 11.5], dx: 0, dy: 26 } },
  { id: 'yourapps', tone: 'apps', r: [19.5, -6, 24, -1.5], label: { text: 'Your apps and systems', at: [24, -1.5], dx: 0, dy: 26 } },
];

const gear = (cx: number, cy: number, r: number, teeth = 12): Pt[] =>
  Array.from({ length: teeth * 4 }, (_, i) => {
    const rr = i % 4 < 2 ? r : r * 0.8;
    const a = ((i - 0.5) / (teeth * 4)) * 2 * Math.PI;
    return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)] as Pt;
  });

/** A floating neural-net lattice: layers of nodes laid out along `axis`. */
function nnet(cx: number, cy: number, axis: 'x' | 'y', layers: number[][], gap: number, glow: boolean) {
  const at = (i: number): Pt => {
    const o = (i - (layers.length - 1) / 2) * gap;
    return axis === 'x' ? [cx + o, cy] : [cx, cy + o];
  };
  const parts: Part[] = [];
  const links: [V3, V3][] = [];
  layers.forEach((zs, i) => {
    const [x, y] = at(i);
    zs.forEach((z, k) => {
      parts.push({ pts: circ(x, y, 0.2, 10), z: z - 0.15, h: 0.3, glow, anim: glow ? 'pulse' : undefined, delay: (i + k) * 0.3 });
      if (i < layers.length - 1) {
        const [nx, ny] = at(i + 1);
        for (const nz of layers[i + 1]) links.push([[x, y, z], [nx, ny, nz]]);
      }
    });
  });
  return { parts, links };
}

/** A small robot: two legs, a body with arms, a head with a lit visor, an antenna. */
const robot = (x: number, y: number, delay: number): Part[] => [
  { pts: rect(x - 0.3, y - 0.12, x - 0.08, y + 0.12), z: 0, h: 0.45, anim: 'hop', delay },
  { pts: rect(x + 0.08, y - 0.12, x + 0.3, y + 0.12), z: 0, h: 0.45, anim: 'hop', delay },
  { pts: rect(x - 0.4, y - 0.28, x + 0.4, y + 0.28), z: 0.45, h: 0.7, anim: 'hop', delay },
  { pts: rect(x - 0.56, y - 0.1, x - 0.4, y + 0.1), z: 0.55, h: 0.5, anim: 'hop', delay },
  { pts: rect(x + 0.4, y - 0.1, x + 0.56, y + 0.1), z: 0.55, h: 0.5, anim: 'hop', delay },
  { pts: rect(x - 0.3, y - 0.26, x + 0.3, y + 0.26), z: 1.2, h: 0.45, anim: 'hop', delay },
  { pts: rect(x - 0.22, y + 0.26, x + 0.22, y + 0.3), z: 1.3, h: 0.16, glow: true, anim: 'hop', delay },
  { pts: rect(x + 0.3, y - 0.18, x + 0.34, y + 0.18), z: 1.3, h: 0.16, glow: true, anim: 'hop', delay },
  { pts: circ(x, y, 0.05, 6), z: 1.65, h: 0.3, glow: true, anim: 'hop', delay },
];

/** A terminal monitor facing +y: stand, thin screen with lines of text. */
const monitor = (x: number, y: number, w: number): Part[] => [
  { pts: rect(x + w / 2 - 0.15, y - 0.1, x + w / 2 + 0.15, y + 0.1), z: 0, h: 0.4 },
  { pts: rect(x, y - 0.08, x + w, y + 0.08), z: 0.4, h: 1.25, win: 'stripes' },
];

const crate = (x0: number, y0: number, s: number, z = 0, h = 0.8): Part => ({ pts: rect(x0, y0, x0 + s, y0 + s), z, h, win: 'stripes' });

const PSY = nnet(2.6, 9.5, 'y', [[1.0, 1.8, 2.6], [0.6, 1.4, 2.2, 3.0], [1.0, 1.8, 2.6]], 0.95, true);
const OPEN_NET = nnet(-3.5, 21.5, 'x', [[0.9, 1.6], [0.6, 1.3, 2.0], [0.9, 1.6]], 0.9, false);
const PEERS: Pt[] = [0, 1, 2, 3, 4].map((i) => [3.3 + 1.15 * Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / 5), 4.6 + 1.15 * Math.sin(-Math.PI / 2 + (i * 2 * Math.PI) / 5)]);

/** A capability on a small pedestal: a lit panel whose shape hints at it. */
const capability = (x: number, y: number, panel: Part[]): Part[] => [{ pts: rect(x - 0.6, y - 0.6, x + 0.6, y + 0.6), z: 0, h: 0.25 }, ...panel];

// Footprints and heights follow design 1's blocks: the SDK is the largest
// piece; Fabric, agents, and Psy come next; the registry and HTTP server
// are the smallest.
const BUILDINGS: Building[] = [
  { id: 'datasets', tone: 'qvac', title: 'Open datasets', c: [2.2, 14.4], topZ: 2.1, label: { text: 'Open datasets', dx: 0, dy: -24 },
    tip: 'Training data is the AI labs’ secret sauce, even for open models. QVAC publishes its own, like QVAC Genesis for STEM reasoning.',
    parts: [
      ...[0, 0.72, 1.44].map((z) => ({ pts: circ(2.2, 14.4, 1.15, 20), z, h: 0.6, win: 'stripes' as const })),
      ...[0.62, 1.34].map((z, i) => ({ pts: circ(2.2, 14.4, 1.05, 20), z, h: 0.08, glow: true, anim: 'pulse' as const, delay: i * 0.6 })),
    ] },
  { id: 'psy', tone: 'qvac', title: 'Psy model family', c: [2.6, 9.5], topZ: 3.2, label: { text: 'Psy models', dx: 0, dy: -22 },
    tip: 'Lean single-domain models sized for hardware you own, for uses big labs overlook. Open weights, Apache 2.0. Published to the registry.',
    parts: [{ pts: rect(1.5, 8.1, 3.7, 10.9), z: 0, h: 0.3 }, ...PSY.parts],
    links: PSY.links, linkLayer: 0.4 },
  { id: 'registry', tone: 'qvac', title: 'P2P model registry', c: [3.3, 4.6], topZ: 0.9, label: { text: 'P2P registry', dx: 0, dy: -22 },
    tip: 'Like Hugging Face, but peer-to-peer: models, Psy and open ones alike, are distributed with no central server. The SDK pulls models from here.',
    parts: PEERS.flatMap(([x, y], i) => [
      { pts: circ(x, y, 0.42, 14), z: 0, h: 0.2 },
      { pts: circ(x, y, 0.32, 14), z: 0.2, h: 0.38, taper: 0.65, glow: true, anim: 'blink' as const, delay: i * 0.37 },
    ]),
    links: PEERS.flatMap((p, i) => PEERS.slice(i + 1).map((q) => [[p[0], p[1], 0.4], [q[0], q[1], 0.4]] as [V3, V3])), linkLayer: 0.1 },
  { id: 'fabric', tone: 'qvac', title: 'Fabric', c: [7.5, 14.5], topZ: 2.4, label: { text: 'Fabric engine', dx: 0, dy: -24 },
    tip: 'QVAC’s inference engine. Runs and fine-tunes models on device, even a phone, on any GPU through Vulkan and Metal.',
    parts: [
      { pts: rect(5.9, 13, 9.1, 16), z: 0, h: 1.2, win: 'stripes' },
      ...[0, 1, 2, 3].map((i) => ({ pts: circ(6.5 + i * 0.66, 13.75, 0.26, 12), z: 1.2, h: 0.6, anim: 'piston' as const, delay: [0, 0.45, 0.22, 0.67][i] })),
      { pts: gear(7.1, 15.1, 0.7), z: 1.2, h: 0.24, glow: true, anim: 'pulse' as const },
      { pts: circ(7.1, 15.1, 0.2, 10), z: 1.44, h: 0.16 },
      { pts: circ(8.5, 15.2, 0.38, 12), z: 1.2, h: 0.4 },
      { pts: circ(8.65, 13.55, 0.17, 10), z: 1.2, h: 1.2 },
    ] },
  { id: 'sdk', tone: 'qvac', title: 'SDK', c: [9.5, 9], topZ: 1.5, label: { text: 'SDK', dx: 0, dy: -2 },
    tip: 'Multiple AI capabilities in a single API surface: 10+ tasks across text, vision, and audio, in JS, TS, Python, Kotlin, and Swift, on iOS, Android, and desktop.',
    parts: [
      { pts: rect(7.5, 7, 11.5, 11), z: 0, h: 1.0, win: 'stripes' },
      { pts: rect(7.9, 7.4, 11.1, 10.6), z: 1.0, h: 0.4 },
      ...[0, 1, 2, 3, 4, 5].flatMap((i) => {
        const o = 8.15 + i * 0.5;
        return [
          { pts: rect(o, 7.1, o + 0.16, 7.4), z: 1.0, h: 0.14 },
          { pts: rect(o, 10.6, o + 0.16, 10.9), z: 1.0, h: 0.14 },
          { pts: rect(7.6, o - 1.15, 7.9, o - 0.99), z: 1.0, h: 0.14 },
          { pts: rect(11.1, o - 1.15, 11.4, o - 0.99), z: 1.0, h: 0.14 },
        ];
      }),
      { pts: rect(8.8, 8.3, 10.2, 9.7), z: 1.4, h: 0.2, glow: true, anim: 'pulse' },
    ],
    beam: { at: [9.5, 9, 1.6], h: 2.2 } },
  { id: 'agent', tone: 'qvac', title: 'Agent orchestration', c: [9.8, 2.9], topZ: 2.0, label: { text: 'Agents · RAG', dx: 0, dy: -24 },
    tip: 'Modular libraries on top of the SDK: agents, harness, RAG, and Compose.',
    parts: [...robot(8.9, 2.2, 0), ...robot(10.7, 2.2, 0.5), ...robot(9.8, 3.8, 0.25)] },
  { id: 'http', tone: 'qvac', title: 'HTTP server', c: [15, 7.6], topZ: 2.0, label: { text: 'HTTP server', dx: 0, dy: -24 },
    tip: 'An OpenAI-compatible API that serves local models to any tool. Official plugins for OpenCode and OpenClaw.',
    parts: [
      { pts: rect(14.4, 6.8, 15.3, 8.4), z: 0, h: 1.8, win: 'stripes' },
      { pts: rect(15.5, 6.8, 16.4, 8.4), z: 0, h: 1.4, win: 'stripes' },
      ...[0, 1, 2].map((k) => ({ pts: rect(15.3, 7.0 + k * 0.5, 15.38, 7.2 + k * 0.5), z: 0.3 + k * 0.45, h: 0.12, glow: true, anim: 'blink' as const, delay: k * 0.4 })),
    ] },
  { id: 'enduser', tone: 'qvac', title: 'End-user apps', c: [14.6, 13.6], topZ: 1.8, label: { text: 'End-user apps', dx: 0, dy: -24 },
    tip: 'QVAC’s own apps for people, built on the same stack you use: the QV.AC assistant and Dictation.',
    parts: [
      { pts: rect(13.2, 13.2, 14.2, 13.34), z: 0, h: 1.8, glow: true },
      { pts: rect(14.6, 13, 16.4, 14.5), z: 0, h: 0.15 },
      { pts: rect(14.6, 13, 16.4, 13.16), z: 0.15, h: 1.1, glow: true },
    ] },
  { id: 'openmodels', tone: 'eco', title: 'Open models', c: [-3.5, 21.5], topZ: 2.2,
    tip: 'QVAC is not limited to its own models. The SDK runs a wide range of open models and engines, like open LLMs, Whisper, Parakeet, and diffusion models, and the registry distributes them.',
    parts: [
      { pts: rect(-5.2, 20.9, -1.8, 22.1), z: 0, h: 0.25 }, ...OPEN_NET.parts,
      crate(-5.6, 19.4, 1.1), crate(-5.5, 19.5, 0.9, 0.8, 0.6), crate(-2.6, 19.4, 1.1),
      crate(-5.6, 22.6, 1.1), crate(-2.6, 22.6, 1.1), crate(-2.5, 22.7, 0.9, 0.8, 0.6),
    ],
    links: OPEN_NET.links, linkLayer: 0.3 },
  { id: 'harness', tone: 'eco', title: 'Harnesses', c: [9, -3.75], topZ: 1.7,
    tip: 'Open, local harnesses and coding agents use QVAC as their model provider through the HTTP server.',
    parts: [...monitor(6.9, -3.9, 1.3), ...monitor(8.4, -3.9, 1.3), ...monitor(9.9, -3.9, 1.3), { pts: rect(8.3, -3.0, 9.8, -2.5), z: 0, h: 0.1 }] },
  { id: 'caps', tone: 'eco', title: 'AI capabilities', c: [22.5, 9], topZ: 1.6,
    tip: 'What your app gets from the one SDK: text, image, video, music, transcription, translation, and more, all on device.',
    parts: [
      ...capability(21.2, 7.8, [...[0, 1, 2, 3].map((k) => ({ pts: rect(20.85, 7.7, 21.55, 7.86), z: 0.25 + k * 0.28, h: 0.12, glow: true }))]),
      ...capability(22.5, 7.8, [{ pts: rect(22.0, 7.75, 23.0, 7.85), z: 0.25, h: 1.0, glow: true }, { pts: rect(22.15, 7.85, 22.85, 7.9), z: 0.45, h: 0.6 }]),
      ...capability(23.8, 7.8, [{ pts: rect(23.3, 7.75, 24.3, 7.85), z: 0.25, h: 0.8, glow: true, anim: 'pulse' }]),
      ...capability(21.2, 10.2, [0.5, 0.9, 0.35, 0.75, 0.45].map((h, k) => ({ pts: rect(20.75 + k * 0.19, 10.1, 20.87 + k * 0.19, 10.3), z: 0.25, h, glow: true, anim: 'pulse' as const, delay: k * 0.3 }))),
      ...capability(22.5, 10.2, [{ pts: circ(22.5, 10.2, 0.12, 10), z: 0.25, h: 0.6 }, { pts: circ(22.5, 10.2, 0.26, 12), z: 0.85, h: 0.45, glow: true }]),
      ...capability(23.8, 10.2, [{ pts: rect(23.3, 10.05, 23.9, 10.15), z: 0.45, h: 0.55, glow: true }, { pts: rect(23.75, 10.25, 24.35, 10.35), z: 0.25, h: 0.55 }]),
    ] },
  { id: 'yourapps', tone: 'apps', title: 'Your apps and systems', c: [21.75, -3.75], topZ: 2,
    tip: 'The main use. Ship local AI in an afternoon: no API keys, no per-user inference bill. Offline tutors, robots, medical copilots.',
    parts: [
      { pts: rect(20, -5.3, 20.9, -5.16), z: 0, h: 1.6, glow: true },
      { pts: rect(21.6, -5.6, 23.4, -4.2), z: 0, h: 0.15 },
      { pts: rect(21.6, -5.6, 23.4, -5.44), z: 0.15, h: 1.0, glow: true },
      { pts: circ(20.6, -2.8, 0.45, 14), z: 0, h: 0.3 },
      { pts: rect(20.45, -2.95, 20.75, -2.65), z: 0.3, h: 1.2 },
      { pts: rect(20.45, -2.95, 21.9, -2.65), z: 1.5, h: 0.25 },
      { pts: rect(21.65, -3.05, 22.0, -2.55), z: 1.0, h: 0.5, glow: true, anim: 'pulse' },
      { pts: rect(22.3, -3.6, 23.6, -1.9), z: 0, h: 0.45 },
      { pts: rect(22.45, -3.2, 23.45, -2.3), z: 0.45, h: 0.4, win: 'stripes' },
    ] },
];

// Conduits run along the world axes, between the footprints they join.
const ROADS: Road[] = [
  { from: 'openmodels', to: 'registry', pts: [[-1.2, 20.2], [-1.2, 4.6], [2.3, 4.6]] },
  { from: 'openmodels', to: 'sdk', pts: [[-1.2, 20.2], [-1.2, 12], [9.5, 12], [9.5, 11]] },
  { from: 'openmodels', to: 'fabric', pts: [[-1, 22.4], [4.2, 22.4], [4.2, 15.5], [5.9, 15.5]] },
  { from: 'datasets', to: 'psy', pts: [[2.4, 13.25], [2.4, 10.9]] },
  { from: 'psy', to: 'registry', pts: [[2.9, 8.1], [2.9, 5.7]] },
  { from: 'registry', to: 'sdk', pts: [[4.45, 4.6], [9.2, 4.6], [9.2, 7]] },
  { from: 'fabric', to: 'sdk', pts: [[8.4, 13], [8.4, 11]] },
  { from: 'sdk', to: 'agent', pts: [[9.8, 7], [9.8, 4.4]] },
  { from: 'sdk', to: 'http', pts: [[11.5, 7.6], [14.4, 7.6]] },
  { from: 'sdk', to: 'enduser', pts: [[10.6, 11], [10.6, 13.9], [14.6, 13.9]] },
  { from: 'sdk', to: 'caps', pts: [[11.5, 10.2], [20, 10.2]] },
  { from: 'http', to: 'harness', pts: [[15, 6.8], [15, -3.4], [11.5, -3.4]] },
  { from: 'agent', to: 'yourapps', pts: [[11.1, 2.6], [21, 2.6], [21, -1.5]] },
  { from: 'http', to: 'yourapps', pts: [[16.4, 7.2], [17.6, 7.2], [17.6, -2.2], [19.5, -2.2]] },
];

const byId = new Map(BUILDINGS.map((b) => [b.id, b]));
const SLAB_TIPS: Record<string, { title: string; tip: string }> = {
  qvac: { title: 'QVAC ecosystem', tip: 'Everything QVAC builds for local AI: datasets, models, a P2P registry, the Fabric engine, the SDK, agent libraries, an HTTP server, and apps.' },
};

function hash(...n: number[]) {
  let h = 2166136261;
  for (const v of n) h = Math.imul(h ^ Math.floor(v * 1000), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

function project(theta: number, [x, y, z]: V3): Pt {
  const dx = x - CENTRE[0];
  const dy = y - CENTRE[1];
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const rx = dx * c - dy * s;
  const ry = dx * s + dy * c;
  return [ORIGIN[0] + (rx - ry) * COS30 * UNIT, ORIGIN[1] + (rx + ry) * 0.5 * UNIT - z * UNIT];
}

function depth(theta: number, [x, y]: Pt) {
  const dx = x - CENTRE[0];
  const dy = y - CENTRE[1];
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return dx * c - dy * s + (dx * s + dy * c);
}

const poly = (pts: Pt[]) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
const rgb = ([r, g, b]: RGB, f = 1) => `rgb(${Math.min(255, Math.round(r * f))},${Math.min(255, Math.round(g * f))},${Math.min(255, Math.round(b * f))})`;

function solid(theta: number, part: Part, tone: Tone, seed: number, colors?: { body: RGB; top: RGB; edge: string }) {
  const t = TONES[tone];
  const body = part.glow ? GLOW[tone].body : colors?.body ?? t.body;
  const top = part.glow ? GLOW[tone].top : colors?.top ?? t.top;
  const edge = colors?.edge ?? t.edge;
  const n = part.pts.length;
  const cx = part.pts.reduce((a, p) => a + p[0], 0) / n;
  const cy = part.pts.reduce((a, p) => a + p[1], 0) / n;
  const k = 1 - (part.taper ?? 0);
  const topPts: Pt[] = part.pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  let out = '';
  for (let i = 0; i < n; i++) {
    const a = part.pts[i];
    const b = part.pts[(i + 1) % n];
    let nx = b[1] - a[1];
    let ny = -(b[0] - a[0]);
    const mx = (a[0] + b[0]) / 2 - cx;
    const my = (a[1] + b[1]) / 2 - cy;
    if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
    const rnx = nx * c - ny * s;
    const rny = nx * s + ny * c;
    if (rnx + rny <= 0) continue;
    const [lx, ly] = normalize([rnx, rny]);
    const f = 0.5 + 0.6 * Math.max(0, lx * LIGHT[0] + ly * LIGHT[1]);
    const ta = topPts[i];
    const tb = topPts[(i + 1) % n];
    const face = [project(theta, [a[0], a[1], part.z]), project(theta, [b[0], b[1], part.z]), project(theta, [tb[0], tb[1], part.z + part.h]), project(theta, [ta[0], ta[1], part.z + part.h])];
    out += `<polygon points="${poly(face)}" fill="${rgb(body, f)}" stroke="${edge}" stroke-width="0.7" stroke-linejoin="round"/>`;
    if (part.win && !part.taper && n === 4) {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const at = (u: number, v: number): Pt => project(theta, [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, part.z + part.h * v]);
      if (part.win === 'grid') {
        const cols = Math.max(1, Math.floor(len / 0.42));
        const rows = Math.max(1, Math.floor(part.h / 0.5));
        for (let r = 0; r < rows; r++) {
          for (let q = 0; q < cols; q++) {
            const lit = hash(seed, i, r, q);
            if (lit < 0.25) continue;
            const u0 = (q + 0.25) / cols;
            const u1 = (q + 0.75) / cols;
            const v0 = (r + 0.3) / rows;
            const v1 = (r + 0.72) / rows;
            out += `<polygon points="${poly([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)])}" fill="rgba(${t.win},${(0.2 + lit * 0.7).toFixed(2)})"/>`;
          }
        }
      } else {
        const rows = Math.max(1, Math.floor(part.h / 0.3));
        for (let r = 0; r < rows; r++) {
          const v0 = (r + 0.4) / rows;
          const v1 = (r + 0.62) / rows;
          out += `<polygon points="${poly([at(0.08, v0), at(0.92, v0), at(0.92, v1), at(0.08, v1)])}" fill="rgba(${t.win},${(0.25 + hash(seed, i, r) * 0.5).toFixed(2)})"/>`;
        }
      }
    } else if (part.win === 'stripes' && n > 4) {
      // Round parts: glowing rings around the side.
      const rows = Math.max(1, Math.floor(part.h / 0.3));
      for (let r = 0; r < rows; r++) {
        const zr = part.z + (part.h * (r + 0.5)) / rows;
        const p1 = project(theta, [a[0], a[1], zr]);
        const p2 = project(theta, [b[0], b[1], zr]);
        out += `<line x1="${p1[0].toFixed(1)}" y1="${p1[1].toFixed(1)}" x2="${p2[0].toFixed(1)}" y2="${p2[1].toFixed(1)}" stroke="rgba(${t.win},0.55)" stroke-width="1.2"/>`;
      }
    }
  }
  const topFace = topPts.map(([x, y]) => project(theta, [x, y, part.z + part.h]));
  out += `<polygon points="${poly(topFace)}" fill="${rgb(top)}" stroke="${edge}" stroke-width="0.8" stroke-linejoin="round"/>`;
  return part.anim ? `<g class="city-a-${part.anim}" style="animation-delay:${part.delay ?? 0}s">${out}</g>` : out;
}

const GLOW: Record<Tone, { body: RGB; top: RGB }> = {
  qvac: { body: [22, 227, 193], top: [170, 255, 238] },
  eco: { body: [150, 160, 170], top: [230, 236, 240] },
  apps: { body: [255, 138, 101], top: [255, 205, 186] },
};

const SLAB_COLORS: Record<Tone, { body: RGB; top: RGB; edge: string; grid: string }> = {
  qvac: { body: [10, 56, 48], top: [13, 27, 25], edge: 'rgba(22,227,193,0.9)', grid: 'rgba(22,227,193,0.1)' },
  eco: { body: [22, 25, 30], top: [30, 34, 40], edge: 'rgba(255,255,255,0.18)', grid: 'rgba(255,255,255,0.05)' },
  apps: { body: [34, 21, 18], top: [46, 29, 25], edge: 'rgba(255,138,101,0.55)', grid: 'rgba(255,138,101,0.07)' },
};

function related(id: string): Set<string> {
  if (id === 'qvac') return new Set(BUILDINGS.filter((b) => b.tone === 'qvac').map((b) => b.id).concat('qvac'));
  const set = new Set([id]);
  for (const r of ROADS) {
    if (r.from === id) set.add(r.to);
    if (r.to === id) set.add(r.from);
  }
  return set;
}

function renderScene(theta: number, hovered: string | null) {
  const lit = hovered ? related(hovered) : null;
  const litCls = (on: boolean) => (lit && on ? ' lit' : '');
  let out = '';
  let anim = '';
  let labels = '';

  for (const slab of [...SLABS].sort((a, b) => depth(theta, [(a.r[0] + a.r[2]) / 2, (a.r[1] + a.r[3]) / 2]) - depth(theta, [(b.r[0] + b.r[2]) / 2, (b.r[1] + b.r[3]) / 2]))) {
    const sc = SLAB_COLORS[slab.tone];
    const [x0, y0, x1, y1] = slab.r;
    let g = solid(theta, { pts: rect(x0, y0, x1, y1), z: -0.4, h: 0.4 }, slab.tone, 0, sc);
    for (let x = Math.ceil(x0); x < x1; x++) {
      const a = project(theta, [x, y0, 0]);
      const b = project(theta, [x, y1, 0]);
      g += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${sc.grid}" stroke-width="0.8"/>`;
    }
    for (let y = Math.ceil(y0); y < y1; y++) {
      const a = project(theta, [x0, y, 0]);
      const b = project(theta, [x1, y, 0]);
      g += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${sc.grid}" stroke-width="0.8"/>`;
    }
    const isLit = !lit || lit.has(slab.id) || (slab.id === 'qvac' && hovered !== null && byId.get(hovered)?.tone === 'qvac');
    out += `<g class="city-b${litCls(isLit)}" data-id="${slab.id}">${g}</g>`;
  }

  for (const road of ROADS) {
    const pts = road.pts.map(([x, y]) => project(theta, [x, y, 0.01]));
    const d = 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L');
    const qvac = byId.get(road.from)?.tone === 'qvac' || byId.get(road.to)?.tone === 'qvac';
    out += `<g class="city-road${litCls(!!lit && lit.has(road.from) && lit.has(road.to) && (road.from === hovered || road.to === hovered || hovered === 'qvac'))}">`
      + `<path d="${d}" fill="none" stroke="rgba(6,10,10,0.75)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`
      + `<path class="core" d="${d}" fill="none" stroke="${qvac ? 'rgba(22,227,193,0.75)' : 'rgba(255,255,255,0.45)'}" stroke-width="1.2" stroke-linecap="round"/></g>`;
  }

  const sorted = [...BUILDINGS].sort((a, b) => depth(theta, a.c) - depth(theta, b.c));
  for (const b of sorted) {
    const parts = [...b.parts].sort((p, q) => p.z - q.z || depth(theta, p.pts[0]) - depth(theta, q.pts[0]));
    const layer = b.linkLayer ?? Infinity;
    const linkCol = b.tone === 'qvac' ? ['rgba(22,227,193,0.22)', '#16e3c1'] : ['rgba(255,255,255,0.08)', 'rgba(255,255,255,0.45)'];
    // Animated parts go to the overlay layer, so the static scene never repaints.
    let g = '';
    let ga = '';
    const draw = (p: Part, seed: number) => {
      if (p.anim) ga += solid(theta, p, b.tone, seed);
      else g += solid(theta, p, b.tone, seed);
    };
    parts.filter((p) => p.z < layer).forEach((p, i) => draw(p, i * 7 + b.c[0]));
    for (const [p, q] of b.links ?? []) {
      const a = project(theta, p);
      const c = project(theta, q);
      g += `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${c[0].toFixed(1)}" y2="${c[1].toFixed(1)}" stroke="${linkCol[0]}" stroke-width="4" stroke-linecap="round"/>`
        + `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${c[0].toFixed(1)}" y2="${c[1].toFixed(1)}" stroke="${linkCol[1]}" stroke-width="0.9"/>`;
    }
    parts.filter((p) => p.z >= layer).forEach((p, i) => draw(p, i * 11 + b.c[1]));
    if (b.beam) {
      const [x, y] = project(theta, b.beam.at);
      const top = b.beam.h * UNIT;
      ga += `<g class="city-a-pulse"><polygon points="${poly([[x - 14, y], [x + 14, y], [x + 4, y - top], [x - 4, y - top]])}" fill="url(#city-beam)"/>`
        + `<polygon points="${poly([[x - 0.8, y], [x + 0.8, y], [x + 0.8, y - top], [x - 0.8, y - top]])}" fill="url(#city-beam-core)"/></g>`;
    }
    out += `<g class="city-b${litCls(!!lit && lit.has(b.id))}" data-id="${b.id}">${g}</g>`;
    if (ga) anim += `<g class="city-b${litCls(!!lit && lit.has(b.id))}">${ga}</g>`;
  }

  const label = (text: string, anchor: Pt, dx: number, dy: number, tone: Tone, on: boolean) => {
    const w = text.length * 7.2 + 18;
    const x = anchor[0] + dx;
    const y = anchor[1] + dy;
    const col = TONES[tone].label;
    return `<g class="city-label${litCls(on)}">`
      + `<line x1="${anchor[0].toFixed(1)}" y1="${anchor[1].toFixed(1)}" x2="${x.toFixed(1)}" y2="${(y + (dy < 0 ? 10 : -10)).toFixed(1)}" stroke="${col}" stroke-width="0.8" stroke-dasharray="2 3" opacity="0.7"/>`
      + `<circle cx="${anchor[0].toFixed(1)}" cy="${anchor[1].toFixed(1)}" r="2" fill="${col}"/>`
      + `<rect x="${(x - w / 2).toFixed(1)}" y="${(y - 10).toFixed(1)}" width="${w.toFixed(1)}" height="20" rx="10" fill="rgba(8,12,12,0.88)" stroke="${col}" stroke-width="0.8"/>`
      + `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" fill="${col}">${text}</text></g>`;
  };
  for (const b of sorted) {
    if (!b.label) continue;
    labels += label(b.label.text, project(theta, [b.c[0], b.c[1], b.topZ + 0.1]), b.label.dx, b.label.dy, b.tone, !!lit && lit.has(b.id));
  }
  for (const s of SLABS) {
    labels += label(s.label.text, project(theta, [s.label.at[0], s.label.at[1], -0.4]), s.label.dx, s.label.dy, s.tone, !!lit && lit.has(s.id));
  }
  return { scene: out, anim, labels };
}

function polylineAt(pts: Pt[], t: number): Pt {
  const segs = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let d = t * segs.reduce((a, b) => a + b, 0);
  for (let i = 0; i < segs.length; i++) {
    if (d <= segs[i]) {
      const k = d / segs[i];
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k];
    }
    d -= segs[i];
  }
  return pts[pts.length - 1];
}

export function HomeCity() {
  const rootRef = useRef<HTMLDivElement>(null);
  const scalerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const sceneRef = useRef<SVGGElement>(null);
  const packetsRef = useRef<SVGGElement>(null);
  const overRef = useRef<SVGSVGElement>(null);
  const animRef = useRef<SVGGElement>(null);
  const labelsRef = useRef<SVGGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current!;
    const scaler = scalerRef.current!;
    const fit = () => {
      const top = root.getBoundingClientRect().top + window.scrollY;
      const byWidth = root.clientWidth / STAGE_W;
      const byHeight = homeFitHeight(top) / STAGE_H;
      const scale = Math.max(0.45, Math.min(byWidth, byHeight, 2));
      scaler.style.transform = `translateX(-50%) scale(${scale})`;
      root.style.height = `${STAGE_H * scale}px`;
    };
    fit();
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
    const svg = svgRef.current!;
    const scene = sceneRef.current!;
    const packets = packetsRef.current!;
    const over = overRef.current!;
    const animLayer = animRef.current!;
    const labelsLayer = labelsRef.current!;
    const scaler = scalerRef.current!;
    const tip = tipRef.current!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const REST = 0;
    let theta = reduced ? REST : -0.85;
    let hovered: string | null = null;
    let dirty = true;
    let raf = 0;
    let start = -1;

    const draw = () => {
      const r = renderScene(theta, hovered);
      scene.innerHTML = r.scene;
      animLayer.innerHTML = r.anim;
      labelsLayer.innerHTML = r.labels;
      svg.classList.toggle('focus', hovered !== null);
      over.classList.toggle('focus', hovered !== null);
      dirty = false;
    };

    // Two packets per road, mint when the road touches QVAC.
    const dots = ROADS.flatMap((road, i) =>
      [0, 0.5].map((off) => {
        const qvac = byId.get(road.from)?.tone === 'qvac' || byId.get(road.to)?.tone === 'qvac';
        // A halo circle under a bright core, instead of a blur filter, so
        // moving packets stay cheap to paint.
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        c.innerHTML = `<circle r="6" fill="${qvac ? 'rgba(22,227,193,0.22)' : 'rgba(255,255,255,0.14)'}"/><circle r="2.4" fill="${qvac ? '#c9fff5' : '#ffffff'}"/>`;
        packets.appendChild(c);
        return { road, off: off + i * 0.13, c };
      }),
    );

    const frame = (now: number) => {
      // The intro runs from the first frame drawn, however late it comes.
      if (start < 0) start = now;
      const intro = reduced ? 1 : Math.min(1, (now - start) / 1800);
      if (intro < 1) {
        theta = -0.85 + (REST + 0.85) * (1 - Math.pow(1 - intro, 3));
        dirty = true;
      }
      scaler.style.opacity = String(Math.min(1, intro * 2.5));
      if (dirty) draw();
      for (const d of dots) {
        const t = ((now / 1000) * 0.22 + d.off) % 1;
        const [x, y] = polylineAt(d.road.pts, t);
        const [px, py] = project(theta, [x, y, 0.15]);
        d.c.setAttribute('transform', `translate(${px.toFixed(1)} ${py.toFixed(1)})`);
        const dim = hovered && !(d.road.from === hovered || d.road.to === hovered || hovered === 'qvac');
        d.c.setAttribute('opacity', dim ? '0.15' : String(Math.min(1, Math.sin(t * Math.PI) * 2)));
      }
      raf = requestAnimationFrame(frame);
    };
    if (reduced) {
      scaler.style.opacity = '1';
      draw();
    }
    raf = requestAnimationFrame(frame);

    // Drag to rotate.
    let dragX: number | null = null;
    const down = (e: PointerEvent) => {
      dragX = e.clientX;
      svg.setPointerCapture(e.pointerId);
      svg.classList.add('dragging');
    };
    const move = (e: PointerEvent) => {
      const r = root.getBoundingClientRect();
      let tx = e.clientX - r.left + 18;
      let ty = e.clientY - r.top + 18;
      if (tx > r.width - 310) tx = e.clientX - r.left - 308;
      if (ty > r.height - 150) ty = e.clientY - r.top - 160;
      tip.style.left = `${tx}px`;
      tip.style.top = `${ty}px`;
      if (dragX !== null) {
        theta += (e.clientX - dragX) * 0.008;
        dragX = e.clientX;
        dirty = true;
        return;
      }
      const id = (e.target as Element).closest?.('[data-id]')?.getAttribute('data-id') ?? null;
      if (id !== hovered) {
        hovered = id;
        dirty = true;
        if (id) {
          const b = byId.get(id);
          const info = b ? { title: b.title, tip: b.tip } : SLAB_TIPS[id];
          const tone = b?.tone ?? 'qvac';
          tip.className = `city-tip ${tone}`;
          tip.innerHTML = `<b>${info.title}</b>${info.tip}`;
          tip.style.opacity = '1';
        } else {
          tip.style.opacity = '0';
        }
      }
    };
    const up = (e: PointerEvent) => {
      dragX = null;
      if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
      svg.classList.remove('dragging');
    };
    const leave = () => {
      if (dragX !== null) return;
      hovered = null;
      dirty = true;
      tip.style.opacity = '0';
    };
    svg.addEventListener('pointerdown', down);
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    svg.addEventListener('pointerleave', leave);

    return () => {
      cancelAnimationFrame(raf);
      dots.forEach((d) => d.c.remove());
      svg.removeEventListener('pointerdown', down);
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.removeEventListener('pointercancel', up);
      svg.removeEventListener('pointerleave', leave);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="city"
      role="img"
      aria-label="The AI ecosystem as an isometric miniature. At its centre, on a mint floor, the QVAC ecosystem: open datasets, Psy models, the P2P model registry, the Fabric engine, the SDK chip, agent robots, the HTTP server, and end-user apps. Around it, open models and harnesses from the wider AI ecosystem, and your apps and systems, linked to QVAC by data conduits."
    >
      <div ref={scalerRef} className="city-scaler" style={{ opacity: 0 }}>
        <svg ref={svgRef} width={STAGE_W} height={STAGE_H} viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}>
          <g ref={sceneRef} />
        </svg>
        {/* The moving pieces and the labels live in an overlay of their own, so
            their animation repaints only this light layer. */}
        <svg ref={overRef} className="city-over" width={STAGE_W} height={STAGE_H} viewBox={`0 0 ${STAGE_W} ${STAGE_H}`} aria-hidden>
          <defs>
            <linearGradient id="city-beam" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="#16e3c1" stopOpacity="0.45" />
              <stop offset="1" stopColor="#16e3c1" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="city-beam-core" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" stopColor="#e6fffa" stopOpacity="0.95" />
              <stop offset="1" stopColor="#e6fffa" stopOpacity="0" />
            </linearGradient>
          </defs>
          <g ref={animRef} />
          <g ref={packetsRef} />
          <g ref={labelsRef} />
        </svg>
        <div className="city-hint">Drag to rotate · Hover to explore</div>
      </div>
      <div ref={tipRef} className="city-tip" />
    </div>
  );
}
