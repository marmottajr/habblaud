// Sprites procedurais da área externa (árvores, arbustos, postes, carros...) e utilitários
// visuais do mundo (sombra, brilhos). Mesma direção de arte do módulo de arte: contorno
// cinza-azulado escuro, 3–4 tons por material, luz vinda de cima/esquerda.
import { mulberry32 } from '../../../../shared/hash';
import type { ExteriorProp } from '../layout/types';
import { CAR_DIMS, type CarKind } from './traffic';

export interface PropSprite {
  canvas: HTMLCanvasElement;
  ax: number;
  ay: number;
}

const cache = new Map<string, PropSprite>();

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  return [c, ctx];
}

function hex(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Pintor por pixel (ImageData) para formas orgânicas. */
class Painter {
  readonly data: ImageData;
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly w: number,
    readonly h: number,
  ) {
    // parte do conteúdo já desenhado (ex.: sombra) para não apagá-lo no putImageData
    this.data = ctx.getImageData(0, 0, w, h);
  }
  set(x: number, y: number, color: string, a = 255): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const [r, g, b] = hex(color);
    const i = (y * this.w + x) * 4;
    this.data.data[i] = r;
    this.data.data[i + 1] = g;
    this.data.data[i + 2] = b;
    this.data.data[i + 3] = a;
  }
  alpha(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0;
    return this.data.data[(y * this.w + x) * 4 + 3];
  }
  flush(): void {
    this.ctx.putImageData(this.data, 0, 0);
  }
}

function shadowEllipse(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, a = 0.22): void {
  ctx.fillStyle = `rgba(28,36,52,${a})`;
  for (let y = -ry; y <= ry; y++) {
    const half = Math.round(rx * Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry))));
    ctx.fillRect(cx - half, cy + y, half * 2, 1);
  }
}

/** Copa arredondada: união de círculos com sombreamento por luz superior-esquerda. */
function canopy(p: Painter, rng: () => number, cx: number, cy: number, r: number, tones: string[], outline: string): void {
  const blobs: [number, number, number][] = [[cx, cy, r]];
  for (let i = 0; i < 4; i++) {
    const a = rng() * Math.PI * 2;
    const d = r * (0.35 + rng() * 0.35);
    blobs.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.8, r * (0.55 + rng() * 0.25)]);
  }
  const inside = (x: number, y: number) => blobs.some(([bx, by, br]) => (x - bx) ** 2 + (y - by) ** 2 <= br * br);
  const x0 = Math.floor(cx - r * 1.8);
  const x1 = Math.ceil(cx + r * 1.8);
  const y0 = Math.floor(cy - r * 1.6);
  const y1 = Math.ceil(cy + r * 1.6);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const edge = !inside(x - 0.5, y + 0.5) || !inside(x + 1.5, y + 0.5) || !inside(x + 0.5, y - 0.5) || !inside(x + 0.5, y + 1.5);
      if (edge) {
        p.set(x, y, outline);
        continue;
      }
      // luz: topo-esquerda mais claro; ruído para "folhas"
      const nx = (x - cx) / r;
      const ny = (y - cy) / r;
      const light = -nx * 0.45 - ny * 0.75 + (rng() - 0.5) * 0.55;
      const k = light > 0.55 ? 3 : light > 0.05 ? 2 : light > -0.5 ? 1 : 0;
      p.set(x, y, tones[k]);
    }
  }
}

function treeSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(36, 48);
  shadowEllipse(ctx, 18, 45, 12, 3, 0.25);
  const p = new Painter(ctx, 36, 48);
  // tronco
  for (let y = 30; y < 46; y++) {
    for (let x = 16; x < 21; x++) {
      const col = x === 16 ? '#8a6243' : x === 20 ? '#4a3222' : '#6b4a32';
      p.set(x, y, col);
    }
  }
  p.set(15, 45, '#4a3222');
  p.set(21, 45, '#4a3222');
  const variants = [
    ['#2f6a43', '#3f8550', '#5aa45d', '#86c873'],
    ['#356b3c', '#4b8a45', '#6aa956', '#9fcf74'],
    ['#2c6250', '#3a7e5f', '#53a071', '#82c489'],
  ];
  canopy(p, rng, 18, 18, 11 + Math.floor(rng() * 3), variants[Math.floor(rng() * variants.length)], '#25463a');
  p.flush();
  return { canvas: c, ax: 18, ay: 45 };
}

function pineSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(28, 48);
  shadowEllipse(ctx, 14, 45, 9, 3, 0.25);
  const p = new Painter(ctx, 28, 48);
  for (let y = 38; y < 46; y++) for (let x = 12; x < 16; x++) p.set(x, y, x === 12 ? '#8a6243' : x === 15 ? '#4a3222' : '#6b4a32');
  const tones = ['#24533f', '#2f6b4f', '#3f8a5f', '#62ab79'];
  const layers = 4;
  for (let l = 0; l < layers; l++) {
    const top = 4 + l * 8;
    const bottom = top + 14;
    for (let y = top; y < bottom; y++) {
      const half = Math.round(((y - top) / (bottom - top)) * (5 + l * 2.2));
      for (let x = 14 - half; x <= 14 + half; x++) {
        const edge = x === 14 - half || x === 14 + half || y === bottom - 1;
        const light = (14 - x) / (half + 1) - (y - top) / (bottom - top) + (rng() - 0.5) * 0.5;
        p.set(x, y, edge ? '#1d3f33' : tones[light > 0.5 ? 3 : light > -0.1 ? 2 : light > -0.6 ? 1 : 0]);
      }
    }
  }
  p.flush();
  return { canvas: c, ax: 14, ay: 45 };
}

function bushSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(22, 16);
  shadowEllipse(ctx, 11, 14, 9, 2, 0.22);
  const p = new Painter(ctx, 22, 16);
  canopy(p, rng, 11, 9, 6, ['#34663f', '#47864c', '#62a45a', '#8cc66f'], '#264a36');
  // florzinhas
  if (rng() < 0.6) {
    const col = ['#f2d14b', '#f28aa5', '#ffffff'][Math.floor(rng() * 3)];
    for (let i = 0; i < 4; i++) p.set(6 + Math.floor(rng() * 10), 5 + Math.floor(rng() * 6), col);
  }
  p.flush();
  return { canvas: c, ax: 11, ay: 14 };
}

function flowersSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(30, 14);
  const p = new Painter(ctx, 30, 14);
  // canteiro: borda de pedra + terra
  for (let y = 4; y < 13; y++) {
    for (let x = 1; x < 29; x++) {
      const border = y === 4 || y === 12 || x === 1 || x === 28;
      p.set(x, y, border ? (y === 12 ? '#8d8a82' : '#b9b5aa') : '#6a4b35');
    }
  }
  const cols = ['#e8574a', '#f2c94c', '#f08bb0', '#ffffff', '#9b7be0'];
  for (let i = 0; i < 26; i++) {
    const x = 3 + Math.floor(rng() * 24);
    const y = 2 + Math.floor(rng() * 9);
    p.set(x, y + 1, '#3f8550');
    p.set(x, y, rng() < 0.75 ? cols[Math.floor(rng() * cols.length)] : '#5aa45d');
  }
  p.flush();
  return { canvas: c, ax: 15, ay: 13 };
}

function hedgeSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(34, 16);
  shadowEllipse(ctx, 17, 14, 15, 2, 0.2);
  const p = new Painter(ctx, 34, 16);
  for (let y = 3; y < 14; y++) {
    for (let x = 1; x < 33; x++) {
      const r = y === 3 ? 2 : y === 4 ? 1 : 0;
      if (x < 1 + r || x > 32 - r) continue;
      const edge = y === 3 || y === 13 || x === 1 + r || x === 32 - r;
      const light = -(y - 3) / 10 + (rng() - 0.5) * 0.6;
      p.set(x, y, edge ? '#264a36' : light > 0 ? '#6aa956' : light > -0.4 ? '#4b8a45' : '#356b3c');
    }
  }
  p.flush();
  return { canvas: c, ax: 17, ay: 14 };
}

function lampSprite(): PropSprite {
  const [c, ctx] = makeCanvas(10, 36);
  shadowEllipse(ctx, 5, 34, 4, 1, 0.25);
  ctx.fillStyle = '#2e3648';
  ctx.fillRect(4, 6, 2, 28);
  ctx.fillStyle = '#4a5468';
  ctx.fillRect(4, 6, 1, 28);
  ctx.fillStyle = '#2e3648';
  ctx.fillRect(1, 2, 8, 5);
  ctx.fillStyle = '#ffe9a8';
  ctx.fillRect(2, 4, 6, 2);
  ctx.fillStyle = '#fff6d6';
  ctx.fillRect(3, 4, 2, 1);
  ctx.fillStyle = '#3a4152';
  ctx.fillRect(3, 32, 4, 2);
  return { canvas: c, ax: 5, ay: 34 };
}

function benchSprite(): PropSprite {
  const [c, ctx] = makeCanvas(26, 14);
  shadowEllipse(ctx, 13, 12, 11, 2, 0.22);
  ctx.fillStyle = '#2e3648';
  ctx.fillRect(3, 8, 2, 4);
  ctx.fillRect(21, 8, 2, 4);
  // encosto e assento em ripas
  ctx.fillStyle = '#7a5232';
  ctx.fillRect(1, 1, 24, 3);
  ctx.fillRect(1, 6, 24, 3);
  ctx.fillStyle = '#a0703f';
  ctx.fillRect(1, 1, 24, 1);
  ctx.fillRect(1, 6, 24, 1);
  ctx.fillStyle = '#5b3c25';
  ctx.fillRect(1, 8, 24, 1);
  ctx.fillRect(1, 3, 24, 1);
  return { canvas: c, ax: 13, ay: 12 };
}

function rockSprite(seed: number): PropSprite {
  const rng = mulberry32(seed);
  const [c, ctx] = makeCanvas(16, 12);
  const p = new Painter(ctx, 16, 12);
  canopy(p, rng, 8, 7, 4, ['#7d8590', '#959da8', '#b3bac4', '#d3d8de'], '#4d5562');
  p.flush();
  return { canvas: c, ax: 8, ay: 11 };
}

/** Mesa de jardim com guarda-sol listrado (vista de cima, 3/4) e duas cadeirinhas. */
function parasolSprite(seed: number): PropSprite {
  const [c, ctx] = makeCanvas(32, 34);
  const palettes: [string, string, string][] = [
    ['#e8574a', '#f6efe2', '#a83a33'],
    ['#2fb3a3', '#f6efe2', '#1f8579'],
    ['#f2b33d', '#fbf4e4', '#c88a1f'],
  ];
  const [a, b, dk] = palettes[seed % palettes.length];
  // sombra do guarda-sol no chão
  shadowEllipse(ctx, 16, 29, 12, 3, 0.24);
  // cadeirinhas (laterais) e mesa
  ctx.fillStyle = '#5b3c25';
  ctx.fillRect(2, 24, 6, 5);
  ctx.fillRect(24, 24, 6, 5);
  ctx.fillStyle = '#a0703f';
  ctx.fillRect(2, 24, 6, 2);
  ctx.fillRect(24, 24, 6, 2);
  ctx.fillStyle = '#d8dde3';
  ctx.fillRect(10, 24, 12, 5);
  ctx.fillStyle = '#f4f6f8';
  ctx.fillRect(10, 24, 12, 2);
  ctx.fillStyle = '#8d96a3';
  ctx.fillRect(10, 28, 12, 1);
  // haste
  ctx.fillStyle = '#4a5468';
  ctx.fillRect(15, 11, 2, 14);
  // lona: octógono achatado com gomos alternados e borda escura
  const p = new Painter(ctx, 32, 34);
  const cx = 15.5;
  const cy = 8;
  for (let y = 0; y <= 15; y++) {
    for (let x = 0; x < 32; x++) {
      const dx = (x - cx) / 14.5;
      const dy = (y - cy) / 7.5;
      const d = Math.abs(dx) + Math.abs(dy) * 0.55 + Math.hypot(dx, dy) * 0.45;
      if (d > 1) continue;
      const ang = Math.atan2(y - cy, x - cx);
      const gomo = Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 8) % 2;
      const edge = d > 0.86;
      const lit = y < cy - 1;
      p.set(x, y, edge ? dk : gomo ? (lit ? '#ffffff' : b) : lit ? a : dk);
    }
  }
  p.set(15, 8, '#2e3648');
  p.set(16, 8, '#2e3648');
  p.flush();
  return { canvas: c, ax: 16, ay: 29 };
}

/** Totem da entrada com a marca (azul-marinho e laranja, como a placa da recepção). */
function totemSprite(): PropSprite {
  const [c, ctx] = makeCanvas(14, 34);
  shadowEllipse(ctx, 7, 32, 6, 1.5, 0.25);
  ctx.fillStyle = '#141b30';
  ctx.fillRect(2, 2, 10, 30);
  ctx.fillStyle = '#1c2541';
  ctx.fillRect(3, 3, 8, 28);
  ctx.fillStyle = '#2a355a';
  ctx.fillRect(3, 3, 1, 28);
  // faixa laranja no topo, "H" claro e "b" laranja (as cores de "Hab" e "blaud" na placa)
  ctx.fillStyle = '#f2a33a';
  ctx.fillRect(3, 5, 8, 2);
  ctx.fillStyle = '#f5f1e6';
  ctx.fillRect(4, 11, 1, 6);
  ctx.fillRect(8, 11, 1, 6);
  ctx.fillRect(5, 13, 3, 1);
  ctx.fillStyle = '#f2a33a';
  ctx.fillRect(5, 19, 1, 6);
  ctx.fillRect(6, 21, 2, 1);
  ctx.fillRect(8, 22, 1, 2);
  ctx.fillRect(6, 24, 2, 1);
  // base
  ctx.fillStyle = '#8d96a3';
  ctx.fillRect(1, 31, 12, 2);
  return { canvas: c, ax: 7, ay: 32 };
}

export function propSprite(prop: ExteriorProp): PropSprite {
  const key = prop.kind === 'lamp' || prop.kind === 'bench' || prop.kind === 'totem' ? prop.kind : `${prop.kind}:${prop.seed % 7}`;
  let s = cache.get(key);
  if (s) return s;
  switch (prop.kind) {
    case 'tree':
      s = treeSprite(prop.seed % 7);
      break;
    case 'pine':
      s = pineSprite(prop.seed % 7);
      break;
    case 'bush':
      s = bushSprite(prop.seed % 7);
      break;
    case 'flowers':
      s = flowersSprite(prop.seed % 7);
      break;
    case 'hedge':
      s = hedgeSprite(prop.seed % 7);
      break;
    case 'lamp':
      s = lampSprite();
      break;
    case 'bench':
      s = benchSprite();
      break;
    case 'rock':
      s = rockSprite(prop.seed % 7);
      break;
    case 'parasol':
      s = parasolSprite(prop.seed % 7);
      break;
    case 'totem':
      s = totemSprite();
      break;
    default:
      // 'paving' e outros tipos desenhados pelo próprio renderer
      s = { canvas: makeCanvas(1, 1)[0], ax: 0, ay: 0 };
  }
  cache.set(key, s);
  return s;
}

const CAR_COLORS: [string, string, string][] = [
  ['#d9534a', '#a83a33', '#f08a80'],
  ['#3f7fd8', '#2c5ea6', '#7fb0f0'],
  ['#f2f2ee', '#c4c6c8', '#ffffff'],
  ['#2fb3a3', '#1f8579', '#79dccf'],
  ['#5c667c', '#434b5e', '#8c96ac'],
  ['#8a5cc7', '#65419a', '#b592e6'],
  ['#3f9a52', '#2c733b', '#79c98a'],
  ['#c7c9cf', '#9a9da6', '#e8eaee'],
];
const TAXI: [string, string, string] = ['#f5c242', '#c9952a', '#ffe08a'];
export const CAR_COLOR_COUNT = CAR_COLORS.length;
/** Quadros de giro das rodas (o brilho do cubo dá a volta). */
export const WHEEL_FRAMES = 4;

type R = [number, number, number, number];
export interface CarLamps {
  head: R;
  tail: R;
  blinkFront: [number, number];
  blinkRear: [number, number];
}

/** Posições (px do sprite sem espelhar) dos faróis, lanternas e piscas; o pintor desenha exatamente aqui. */
const LAMPS: Record<CarKind, CarLamps> = {
  hatch: { head: [26, 10, 2, 2], tail: [2, 10, 1, 2], blinkFront: [27, 12], blinkRear: [2, 12] },
  sedan: { head: [32, 10, 2, 2], tail: [2, 10, 1, 2], blinkFront: [33, 12], blinkRear: [2, 12] },
  taxi: { head: [32, 10, 2, 2], tail: [2, 10, 1, 2], blinkFront: [33, 12], blinkRear: [2, 12] },
  coupe: { head: [34, 9, 2, 2], tail: [2, 9, 1, 2], blinkFront: [35, 11], blinkRear: [2, 11] },
  suv: { head: [36, 12, 2, 3], tail: [4, 12, 1, 3], blinkFront: [37, 15], blinkRear: [4, 15] },
  pickup: { head: [40, 11, 2, 2], tail: [3, 11, 1, 3], blinkFront: [41, 13], blinkRear: [3, 14] },
  van: { head: [40, 12, 2, 2], tail: [3, 12, 1, 3], blinkFront: [41, 14], blinkRear: [3, 15] },
  bus: { head: [74, 19, 2, 3], tail: [3, 19, 1, 3], blinkFront: [75, 22], blinkRear: [3, 22] },
};

export function carLamps(kind: CarKind): CarLamps {
  return LAMPS[kind];
}

const CAR_OUT = '#2e3648';
const CAR_BUMPER: [string, string] = ['#59627a', '#7a849c'];
const CAR_GLASS = '#33506f';
const CAR_GLINT = '#9cc7ec';
const CAR_GLASS_LO = '#5f86ad';
const CAR_ARCH = '#10141c';
const CAR_TIRE = '#353d52';
const CAR_TIRE_HI = '#4d566e';
const CAR_HANDLE = '#d9dde6';
const CAR_PLASTIC = '#2a2f3d';
type Pal = [string, string, string];
const WHITE_BODY: Pal = ['#f2f2ee', '#c4c6c8', '#ffffff'];
const BUS_FLEET: Pal[] = [
  ['#3a9a52', '#2c733b', '#79c98a'],
  ['#3f7fd8', '#2c5ea6', '#7fb0f0'],
];

/** Grade de pixels do sprite (cores) ou máscara da silhueta. */
class Pix {
  readonly c: (string | null)[];
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.c = new Array<string | null>(w * h).fill(null);
  }
  get(x: number, y: number): string | null {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? null : this.c[y * this.w + x];
  }
  set(x: number, y: number, col: string | null): void {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.c[y * this.w + x] = col;
  }
  rect(col: string | null, x: number, y: number, w: number, h: number): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, col);
  }
  /** Lista de [y, x0, x1] preenchida de uma vez. */
  spans(col: string | null, rows: [number, number, number][]): void {
    for (const [y, x0, x1] of rows) this.rect(col, x0, y, x1 - x0 + 1, 1);
  }
}

/** Trapézio de cabine: bordas esquerda/direita interpoladas entre a linha y0 e a y1. */
interface Trap {
  y0: number;
  y1: number;
  l: (y: number) => number;
  r: (y: number) => number;
}
function trap(y0: number, y1: number, l0: number, r0: number, l1: number, r1: number): Trap {
  const t = (y: number) => (y1 === y0 ? 0 : (y - y0) / (y1 - y0));
  return { y0, y1, l: (y) => Math.round(l0 + (l1 - l0) * t(y)), r: (y) => Math.round(r0 + (r1 - r0) * t(y)) };
}
function fillTrap(m: Pix, t: Trap): void {
  for (let y = t.y0; y <= t.y1; y++) m.rect('1', t.l(y), y, t.r(y) - t.l(y) + 1, 1);
}

interface CarCtx {
  px: Pix;
  m: Pix;
  pal: Pal;
  color: number;
  g: number;
}

interface CarDef {
  /** Silhueta (máscara) sem para-choques. */
  sil: (m: Pix) => void;
  bumpers: R[];
  wheels: number[];
  wheelSize: 5 | 6 | 7;
  /** Primeira linha da saia escura (rodapé). */
  sill: number;
  detail: (k: CarCtx) => void;
  /** Cor da carroceria: tipo fixo em vez de `CAR_COLORS`. */
  pal?: (color: number) => Pal;
  cladding?: boolean;
  darkRims?: boolean;
}

/** Vidro: linhas y0..y1, de xa a xb, recortado pelas bordas da cabine (1 px de coluna). */
function pane(k: CarCtx, t: Trap, y0: number, y1: number, xa: number, xb: number): void {
  const rows: [number, number, number][] = [];
  for (let y = y0; y <= y1; y++) {
    const lo = Math.max(xa, t.l(y) + 1);
    const hi = Math.min(xb, t.r(y) - 1);
    if (hi >= lo) rows.push([y, lo, hi]);
  }
  paneRows(k, rows);
}
function paneRows(k: CarCtx, rows: [number, number, number][]): void {
  k.px.spans(CAR_GLASS, rows);
  const [y, lo, hi] = rows[0];
  k.px.rect(CAR_GLINT, lo, y, Math.max(1, Math.floor((hi - lo + 1) / 3)), 1);
  if (rows.length > 2) k.px.set(rows[rows.length - 1][2], rows[rows.length - 1][0], CAR_GLASS_LO);
}
/** Retrovisor: 2×2 com contorno e um pixel de lataria. */
function mirror(k: CarCtx, x: number, y: number, h = 2): void {
  k.px.rect(CAR_OUT, x, y, 2, h);
  k.px.set(x, y, k.pal[0]);
}
function seam(k: CarCtx, x: number, y0: number, y1: number): void {
  k.px.rect(k.pal[1], x, y0, 1, y1 - y0 + 1);
}
function handle(k: CarCtx, x: number, y: number): void {
  k.px.rect(CAR_HANDLE, x, y, 2, 1);
}
function beltLine(k: CarCtx, y: number, x0: number, x1: number): void {
  k.px.rect(k.pal[2], x0, y, x1 - x0 + 1, 1);
}

// Sedã e táxi: mesmo corpo de três volumes (capô, cabine, porta-malas em degrau).
function sedanSil(m: Pix): void {
  m.rect('1', 2, 9, 32, 7);
  m.set(33, 9, null);
  m.rect('1', 3, 8, 5, 1);
  fillTrap(m, SEDAN_CAB);
}
const SEDAN_CAB = trap(3, 8, 11, 22, 7, 26);
function sedanDetail(k: CarCtx): void {
  pane(k, SEDAN_CAB, 4, 7, 9, 15);
  pane(k, SEDAN_CAB, 4, 7, 18, 30);
  beltLine(k, 9, 3, 32);
  seam(k, 17, 10, 13);
  seam(k, 25, 10, 11);
  mirror(k, 27, 8);
}

function taxiDetail(k: CarCtx): void {
  sedanDetail(k);
  const { px, pal } = k;
  // sinal de teto aceso
  px.rect(pal[1], 14, 1, 8, 2);
  px.rect('#fff6d0', 15, 1, 6, 1);
  px.set(17, 1, '#e8b830');
  px.set(18, 1, '#e8b830');
  // faixa quadriculada na linha de cintura
  for (let x = 3; x <= 32; x++) px.set(x, 10, x % 2 ? CAR_OUT : '#fdfbf0');
  // número na porta (dígitos de 3 px de altura)
  px.rect(CAR_OUT, 20, 11, 1, 3);
  px.set(19, 11, CAR_OUT);
  px.rect(CAR_OUT, 22, 11, 2, 1);
  px.rect(CAR_OUT, 23, 12, 1, 2);
  handle(k, 14, 12);
}

const HATCH_CAB = trap(4, 8, 6, 17, 4, 21);
const COUPE_CAB = trap(4, 7, 14, 19, 8, 23);
const SUV_CAB = trap(3, 10, 9, 29, 7, 32);
const PICKUP_CAB = trap(3, 9, 20, 31, 18, 36);
const VAN_CAB = trap(4, 10, 33, 33, 33, 38);

const DEFS: Record<CarKind, CarDef> = {
  hatch: {
    sil: (m) => {
      m.rect('1', 2, 9, 26, 7);
      m.set(2, 9, null);
      m.set(27, 9, null);
      fillTrap(m, HATCH_CAB);
      m.rect('1', 4, 4, 3, 1);
    },
    bumpers: [[1, 13, 3, 3], [26, 13, 3, 3]],
    wheels: [5, 20],
    wheelSize: 5,
    sill: 14,
    detail: (k) => {
      pane(k, HATCH_CAB, 5, 7, 5, 10);
      pane(k, HATCH_CAB, 5, 7, 13, 20);
      k.px.rect(k.pal[1], 4, 4, 3, 1);
      beltLine(k, 9, 3, 26);
      seam(k, 12, 10, 13);
      handle(k, 14, 11);
      mirror(k, 21, 8);
    },
  },
  sedan: { sil: sedanSil, bumpers: [[1, 13, 3, 3], [32, 13, 3, 3]], wheels: [7, 25], wheelSize: 5, sill: 14, detail: sedanDetail },
  taxi: { sil: sedanSil, bumpers: [[1, 13, 3, 3], [32, 13, 3, 3]], wheels: [7, 25], wheelSize: 5, sill: 14, detail: taxiDetail, pal: () => TAXI },
  coupe: {
    sil: (m) => {
      m.rect('1', 2, 8, 34, 6);
      m.set(35, 8, null);
      m.set(2, 8, null);
      fillTrap(m, COUPE_CAB);
      m.rect('1', 2, 6, 5, 1);
      m.set(4, 7, '1');
    },
    bumpers: [[1, 11, 3, 3], [34, 11, 3, 3]],
    wheels: [7, 27],
    wheelSize: 5,
    sill: 12,
    darkRims: true,
    detail: (k) => {
      pane(k, COUPE_CAB, 5, 7, 9, 12);
      pane(k, COUPE_CAB, 5, 7, 14, 24);
      k.px.rect(k.pal[1], 2, 6, 5, 1);
      k.px.set(4, 7, k.pal[1]);
      beltLine(k, 8, 4, 33);
      seam(k, 16, 9, 11);
      handle(k, 18, 9);
      k.px.rect(CAR_OUT, 13, 9, 3, 1);
      k.px.rect(CAR_OUT, 13, 11, 3, 1);
      mirror(k, 24, 7);
    },
  },
  suv: {
    sil: (m) => {
      m.rect('1', 4, 11, 34, 8);
      m.set(37, 11, null);
      fillTrap(m, SUV_CAB);
      m.rect('1', 11, 1, 17, 1);
      m.rect('1', 12, 2, 2, 1);
      m.rect('1', 25, 2, 2, 1);
      m.rect('1', 1, 11, 3, 7);
    },
    bumpers: [[3, 16, 3, 3], [36, 16, 3, 3]],
    wheels: [8, 29],
    wheelSize: 6,
    sill: 17,
    cladding: true,
    detail: (k) => {
      pane(k, SUV_CAB, 4, 8, 9, 12);
      pane(k, SUV_CAB, 4, 8, 15, 20);
      pane(k, SUV_CAB, 4, 8, 23, 31);
      beltLine(k, 11, 5, 36);
      seam(k, 14, 11, 13);
      seam(k, 21, 11, 14);
      seam(k, 28, 11, 13);
      seam(k, 7, 4, 15);
      handle(k, 17, 12);
      handle(k, 24, 12);
      mirror(k, 32, 9);
      // trilhos do teto e estepe na tampa traseira
      k.px.rect(CAR_BUMPER[0], 11, 1, 17, 1);
      k.px.rect(CAR_BUMPER[1], 12, 1, 15, 1);
      k.px.rect(CAR_BUMPER[0], 12, 2, 2, 1);
      k.px.rect(CAR_BUMPER[0], 25, 2, 2, 1);
      k.px.rect(CAR_TIRE, 1, 11, 3, 7);
      k.px.rect(CAR_TIRE_HI, 1, 11, 1, 6);
      k.px.rect('#6b7385', 2, 13, 1, 3);
    },
  },
  pickup: {
    sil: (m) => {
      m.rect('1', 3, 10, 39, 8);
      m.set(41, 10, null);
      fillTrap(m, PICKUP_CAB);
      m.rect('1', 3, 6, 15, 4);
      m.rect('1', 0, 15, 3, 3);
    },
    bumpers: [[2, 15, 4, 3], [40, 15, 3, 3]],
    wheels: [7, 32],
    wheelSize: 6,
    sill: 16,
    detail: (k) => {
      const { px, pal } = k;
      pane(k, PICKUP_CAB, 4, 8, 21, 26);
      pane(k, PICKUP_CAB, 4, 8, 29, 34);
      // caçamba: borda de trás da parede oposta clara, face interna escura com nervuras, trilho claro à frente
      px.rect(pal[1], 3, 7, 15, 2);
      px.rect(CAR_OUT, 4, 8, 13, 1);
      px.rect(pal[2], 3, 9, 15, 1);
      beltLine(k, 10, 18, 40);
      seam(k, 5, 10, 15);
      seam(k, 20, 10, 13);
      seam(k, 28, 10, 13);
      seam(k, 35, 10, 11);
      handle(k, 24, 11);
      handle(k, 31, 11);
      mirror(k, 36, 8);
      // engate: barra e bola
      px.rect('#59627a', 0, 16, 3, 1);
      px.rect('#3a4152', 0, 17, 3, 1);
      px.set(0, 15, '#c3cad8');
    },
  },
  van: {
    sil: (m) => {
      m.rect('1', 3, 4, 31, 16);
      fillTrap(m, VAN_CAB);
      m.rect('1', 34, 11, 8, 9);
      m.set(3, 4, null);
    },
    bumpers: [[2, 17, 3, 3], [40, 17, 3, 3]],
    wheels: [7, 32],
    wheelSize: 5,
    sill: 18,
    pal: () => WHITE_BODY,
    detail: (k) => {
      const { px, pal } = k;
      const stripe = CAR_COLORS[k.color % CAR_COLORS.length];
      paneRows(k, [5, 6, 7, 8, 9, 10].map((y) => [y, 29, VAN_CAB.r(y) - 1]));
      // faixa de cor no flanco, com o logotipo genérico de caixa
      px.rect(stripe[2], 4, 11, 38, 1);
      px.rect(stripe[0], 4, 12, 38, 3);
      px.rect(stripe[1], 4, 15, 38, 1);
      px.rect(CAR_OUT, 16, 11, 8, 5);
      px.rect('#d9b27c', 17, 12, 6, 3);
      px.rect('#ecd2a2', 17, 12, 6, 1);
      px.rect('#a98150', 17, 14, 6, 1);
      px.rect('#f6efe0', 19, 11, 1, 5);
      px.rect('#f6efe0', 21, 13, 2, 1);
      // porta lateral de correr: trilho e emendas; portas traseiras
      px.rect(pal[1], 6, 6, 22, 1);
      seam(k, 12, 7, 10);
      seam(k, 27, 7, 17);
      seam(k, 37, 7, 10);
      seam(k, 5, 5, 16);
      handle(k, 24, 9);
      handle(k, 7, 8);
      beltLine(k, 4, 4, 32);
      mirror(k, 36, 9, 3);
    },
  },
  bus: {
    sil: (m) => {
      m.rect('1', 3, 5, 73, 23);
      m.set(3, 5, null);
      m.set(75, 5, null);
      m.set(75, 6, null);
      m.rect('1', 26, 2, 21, 3);
    },
    bumpers: [[1, 26, 3, 2], [74, 26, 3, 2]],
    wheels: [10, 60],
    wheelSize: 7,
    sill: 25,
    pal: () => WHITE_BODY,
    detail: (k) => {
      const { px } = k;
      const [wb, wd, wl] = WHITE_BODY;
      const fleet = BUS_FLEET[k.color % 2];
      // branco em cima, faixa da frota embaixo
      px.rect(wb, 3, 6, 73, 10);
      px.rect(wl, 3, 16, 73, 1);
      px.rect(fleet[2], 3, 17, 73, 1);
      px.rect(fleet[0], 3, 18, 73, 7);
      px.rect(wl, 3, 24, 73, 1);
      px.rect(fleet[1], 3, 25, 73, 3);
      // unidade de ar-condicionado no teto
      px.rect(wd, 27, 2, 19, 3);
      px.rect(wl, 27, 2, 19, 1);
      for (let x = 30; x < 45; x += 4) px.rect(CAR_OUT, x, 3, 2, 1);
      // seis janelas com pilares
      for (const x of [14, 23, 32, 41, 50, 59]) paneRows(k, [8, 9, 10, 11, 12, 13, 14, 15].map((y) => [y, x, x + 6]));
      // grade do motor atrás
      px.rect(CAR_OUT, 5, 8, 7, 8);
      for (let y = 9; y < 16; y += 2) px.rect(wd, 6, y, 5, 1);
      // painel LED de destino: pontos âmbar
      px.rect(CAR_OUT, 66, 6, 9, 4);
      for (const x of [67, 69, 71]) {
        px.set(x, 7, '#ffb52e');
        px.set(x + 1, 8, '#ffb52e');
      }
      px.set(73, 7, '#ffb52e');
      // porta de duas folhas com vidro
      px.rect(CAR_OUT, 67, 11, 8, 12);
      px.rect(CAR_GLASS, 68, 12, 3, 9);
      px.rect(CAR_GLASS, 72, 12, 3, 9);
      px.set(68, 12, CAR_GLINT);
      px.set(72, 12, CAR_GLINT);
      px.set(70, 20, CAR_GLASS_LO);
      px.set(74, 20, CAR_GLASS_LO);
      px.rect(wd, 68, 21, 7, 2);
      px.rect(CAR_OUT, 71, 12, 1, 11);
      mirror(k, 76, 10, 3);
    },
  },
};

const WHEEL_ROWS: Record<5 | 6 | 7, [number, number][]> = {
  5: [[1, 3], [0, 4], [0, 4], [0, 4], [1, 3]],
  6: [[1, 4], [0, 5], [0, 5], [0, 5], [0, 5], [1, 4]],
  7: [[2, 4], [1, 5], [0, 6], [0, 6], [0, 6], [1, 5], [2, 4]],
};
/** Rim (quadrado interno) e posições do brilho do cubo por tamanho de roda. */
const WHEEL_RIM: Record<5 | 6 | 7, { rim: R; hub: [number, number][]; spin: [number, number][] }> = {
  5: { rim: [1, 1, 3, 3], hub: [[2, 2]], spin: [[2, 1], [3, 2], [2, 3], [1, 2]] },
  6: { rim: [1, 1, 4, 4], hub: [[2, 2], [3, 3]], spin: [[2, 1], [4, 2], [3, 4], [1, 3]] },
  7: { rim: [1, 1, 5, 5], hub: [[3, 3]], spin: [[3, 1], [5, 3], [3, 5], [1, 3]] },
};

function paintWheel(px: Pix, x: number, g: number, size: 5 | 6 | 7, frame: number, dark: boolean): void {
  const y0 = g - size + 1;
  WHEEL_ROWS[size].forEach(([a, b], j) => px.rect(CAR_TIRE, x + a, y0 + j, b - a + 1, 1));
  px.rect(CAR_TIRE_HI, x + WHEEL_ROWS[size][0][0], y0, 1, 1);
  const { rim, hub, spin } = WHEEL_RIM[size];
  px.rect(dark ? '#3a4152' : '#6b7385', x + rim[0], y0 + rim[1], rim[2], rim[3]);
  if (size === 7) for (const [cx, cy] of [[1, 1], [5, 1], [1, 5], [5, 5]]) px.set(x + cx, y0 + cy, CAR_TIRE);
  for (const [hx, hy] of hub) px.set(x + hx, y0 + hy, dark ? '#262c3a' : '#4a5266');
  const [sx, sy] = spin[frame % WHEEL_FRAMES];
  px.set(x + sx, y0 + sy, dark ? '#8d97ad' : '#c3cad8');
}

function paintArch(k: CarCtx, x: number, g: number, size: number, cladding: boolean): void {
  const { px, m } = k;
  const top = g - size;
  if (cladding) {
    for (let y = top - 1; y <= g - 2; y++) {
      for (let cx = x - 2; cx <= x + size + 1; cx++) {
        if (y === top - 1 && (cx < x || cx > x + size - 1)) continue;
        if (m.get(cx, y)) px.set(cx, y, CAR_PLASTIC);
      }
    }
  }
  for (let y = top; y <= g - 1; y++) {
    const a = y === top ? x : x - 1;
    const b = y === top ? x + size - 1 : x + size;
    px.rect(CAR_ARCH, a, y, b - a + 1, 1);
  }
}

function paintCar(kind: CarKind, color: number, wheel: number): Pix {
  const def = DEFS[kind];
  const { w, h } = CAR_DIMS[kind];
  const g = h - 3;
  const m = new Pix(w, h);
  def.sil(m);
  for (const [x, y, bw, bh] of def.bumpers) m.rect('1', x, y, bw, bh);
  const pal = def.pal ? def.pal(color) : CAR_COLORS[color % CAR_COLORS.length];
  const px = new Pix(w, h);
  // pele: luz de cima/esquerda, saia escura embaixo; contorno em volta da silhueta
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (m.get(x, y)) {
        px.set(x, y, y >= def.sill ? pal[1] : !m.get(x, y - 1) || !m.get(x - 1, y) ? pal[2] : pal[0]);
      } else if (m.get(x - 1, y) || m.get(x + 1, y) || m.get(x, y - 1) || m.get(x, y + 1)) {
        px.set(x, y, CAR_OUT);
      }
    }
  }
  for (const [x, y, bw, bh] of def.bumpers) {
    px.rect(CAR_BUMPER[0], x, y, bw, bh);
    px.rect(CAR_BUMPER[1], x, y, bw, 1);
  }
  const k: CarCtx = { px, m, pal, color, g };
  def.detail(k);
  for (const x of def.wheels) paintArch(k, x, g, def.wheelSize, !!def.cladding);
  for (const x of def.wheels) paintWheel(px, x, g, def.wheelSize, wheel, !!def.darkRims);
  // faróis, lanternas e piscas
  const { head, tail, blinkFront, blinkRear } = LAMPS[kind];
  px.rect('#fff3c4', ...head);
  px.set(head[0] + head[2] - 1, head[1], '#ffffff');
  px.rect('#e04a3a', ...tail);
  px.set(tail[0], tail[1], '#ff7a62');
  px.set(blinkFront[0], blinkFront[1], '#e8a33a');
  px.set(blinkRear[0], blinkRear[1], '#e8a33a');
  return px;
}

/** Veículo visto de lado, virado para a direita; `flip` desenha para a esquerda. Âncora: centro, no chão. */
export function carSprite(kind: CarKind, color: number, flip: boolean, wheel = 0): PropSprite {
  const key = `car:${kind}:${color % CAR_COLORS.length}:${flip ? 1 : 0}:${wheel % WHEEL_FRAMES}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { w, h } = CAR_DIMS[kind];
  const ground = h - 3;
  const [c, ctx] = makeCanvas(w, h);
  if (flip) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  shadowEllipse(ctx, w / 2, ground, w / 2 - 2, 2, 0.32);
  const px = paintCar(kind, color, wheel % WHEEL_FRAMES);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; ) {
      const col = px.get(x, y);
      let n = 1;
      while (col && px.get(x + n, y) === col) n++;
      if (col) {
        ctx.fillStyle = col;
        ctx.fillRect(x, y, n, 1);
      }
      x += n;
    }
  }
  const s = { canvas: c, ax: Math.round(w / 2), ay: ground };
  cache.set(key, s);
  return s;
}

/** Porta de vidro automática da fachada oeste (visão de cima, tile 16×16): duas folhas que correm para os lados. 0 fechada .. 4 aberta. */
export function entranceDoorSprite(state: number): PropSprite {
  const st = Math.max(0, Math.min(4, Math.round(state)));
  const key = `entrance:${st}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [c, ctx] = makeCanvas(16, 16);
  // trilho e montantes de alumínio (mesmas cores da divisória de vidro)
  const cols = ['#aab2be', '#fbfbf9', '#f0f0ec', '#dce9f3', 'rgba(130,190,230,0.75)', '#e1e1dc', '#d0d0cb', '#9aa2ae'];
  cols.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(4 + i, 0, 1, 16);
  });
  // abertura: o vidro some das duas folhas (8 px cada) conforme a porta corre
  const open = Math.round((st / 4) * 7);
  if (open > 0) {
    ctx.clearRect(4, 8 - open, 8, open * 2);
    ctx.fillStyle = '#9aa2ae';
    ctx.fillRect(4, 8 - open - 1, 8, 1);
    ctx.fillRect(4, 8 + open, 8, 1);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillRect(8, 3, 1, 1);
    ctx.fillRect(8, 10, 1, 1);
    ctx.fillStyle = '#9aa2ae';
    ctx.fillRect(4, 8, 8, 1);
  }
  const sp = { canvas: c, ax: 0, ay: 16 };
  cache.set(key, sp);
  return sp;
}

/** Sombra de contato sob os personagens. */
export function shadowSprite(): PropSprite {
  const hit = cache.get('shadow');
  if (hit) return hit;
  const [c, ctx] = makeCanvas(14, 6);
  shadowEllipse(ctx, 7, 3, 6, 2, 0.28);
  const s = { canvas: c, ax: 7, ay: 3 };
  cache.set('shadow', s);
  return s;
}

/**
 * Facho do farol: cone em V que abre a partir da lâmpada (vértice à esquerda, abrindo para a direita), mais forte
 * perto do carro e sumindo longe, com bordas suaves e um ponto quente na lâmpada. Desenhado virado para a direita.
 */
export function headlightSprite(color: string, w = 84, h = 30): HTMLCanvasElement {
  const key = `headlight:${color}:${w}x${h}`;
  const hit = cache.get(key);
  if (hit) return hit.canvas;
  const [c, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const [r, g, b] = hex(color);
  const cy = h * 0.42;
  for (let x = 0; x < w; x++) {
    const t = x / (w - 1);
    // meia abertura cresce com a distância (o V); o centro desce um pouco: o facho bate na pista
    const half = 1.2 + t * (h * 0.5);
    const mid = cy + t * h * 0.12;
    const fall = Math.pow(1 - t, 1.6) * Math.min(1, x / 3 + 0.35);
    for (let y = 0; y < h; y++) {
      const d = Math.abs(y + 0.5 - mid) / half;
      if (d >= 1) continue;
      const edge = 1 - d * d;
      const hot = Math.max(0, 1 - Math.hypot(x / 6, (y + 0.5 - cy) / 3)) * 0.5;
      const a = Math.min(1, fall * edge * 0.85 + hot);
      const i = (y * w + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  cache.set(key, { canvas: c, ax: 0, ay: Math.round(cy) });
  return c;
}

/** Brilho radial (desenhado com composição aditiva). */
export function glowSprite(color: string, size = 64): HTMLCanvasElement {
  const key = `glow:${color}:${size}`;
  const hit = cache.get(key);
  if (hit) return hit.canvas;
  const [c, ctx] = makeCanvas(size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const [r, gg, b] = hex(color);
  g.addColorStop(0, `rgba(${r},${gg},${b},0.9)`);
  g.addColorStop(0.4, `rgba(${r},${gg},${b},0.35)`);
  g.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  cache.set(key, { canvas: c, ax: size / 2, ay: size / 2 });
  return c;
}
