// Trânsito da rua (puro): cada carro segue o da frente na mesma faixa, com aceleração e frenagem suaves, sem
// nunca atravessá-lo; um carro novo só entra com a entrada da faixa livre.
export type CarKind = 'sedan' | 'hatch' | 'suv' | 'pickup' | 'van' | 'taxi' | 'coupe' | 'bus';

export interface TrafficCar {
  x: number;
  y: number;
  dir: 1 | -1;
  speed: number;
  /** Velocidade que ele quer manter com a pista livre. */
  cruise: number;
  kind: CarKind;
  color: number;
  /** Distância percorrida (gira as rodas). */
  odo: number;
  /** x onde o carro deve parar (meio-fio); nulo/ausente = nenhum. Nunca ultrapassado. */
  stopAt?: number | null;
  /** Calculado a cada passo: freando neste passo ou parado (< 2 px/s). */
  braking?: boolean;
}

/** Tamanho (px) do sprite de cada tipo; o `props.ts` pinta exatamente nesse retângulo. */
export const CAR_DIMS: Record<CarKind, { w: number; h: number }> = {
  hatch: { w: 30, h: 20 },
  sedan: { w: 36, h: 20 },
  taxi: { w: 36, h: 20 },
  coupe: { w: 38, h: 18 },
  suv: { w: 40, h: 23 },
  pickup: { w: 44, h: 22 },
  van: { w: 44, h: 24 },
  bus: { w: 78, h: 32 },
};

/** Meio comprimento (px) de cada tipo: da roda ao para-choque, para o espaço entre carros e os faróis. */
export const CAR_HALF = Object.fromEntries((Object.keys(CAR_DIMS) as CarKind[]).map((k) => [k, CAR_DIMS[k].w / 2 - 2])) as Record<CarKind, number>;

const ACCEL = 30;
const BRAKE = 140;
const MIN_GAP = 4;
/** Frenagem suave até o `stopAt`. */
const STOP_DECEL = 45;
const PULL = 10;
const PULL_DIST = 72;
/** Distância de segurança: o mínimo mais ~0,6 s na velocidade atual. */
const safeGap = (speed: number) => MIN_GAP + 6 + speed * 0.6;

/** Faixas reaproveitadas entre chamadas (o timelapse chama até 80 vezes por quadro); y > 0, então y·dir é único por faixa. */
const laneBuckets = new Map<number, TrafficCar[]>();

export function stepTraffic(cars: TrafficCar[], dt: number): void {
  for (const l of laneBuckets.values()) l.length = 0;
  for (const c of cars) {
    const k = c.y * c.dir;
    const l = laneBuckets.get(k);
    if (l) l.push(c);
    else laneBuckets.set(k, [c]);
  }
  for (const lane of laneBuckets.values()) {
    if (!lane.length) continue;
    // do mais adiantado para o mais atrasado: cada um já conhece a posição nova do da frente
    lane.sort((a, b) => b.dir * (b.x - a.x));
    let lead: TrafficCar | null = null;
    for (const c of lane) {
      const before = c.speed;
      let target = c.cruise;
      let stopRoom = Infinity;
      if (c.stopAt != null) {
        stopRoom = c.dir * (c.stopAt - c.x);
        if (stopRoom >= 0) target = Math.min(target, Math.sqrt(2 * STOP_DECEL * stopRoom));
        else stopRoom = Infinity;
      }
      if (lead) {
        const g = c.dir * (lead.x - c.x) - CAR_HALF[c.kind] - CAR_HALF[lead.kind];
        if (g < safeGap(c.speed)) target = Math.min(target, lead.speed * Math.max(0, (g - MIN_GAP) / (safeGap(lead.speed) - MIN_GAP)));
      }
      c.speed = target > c.speed ? Math.min(target, c.speed + ACCEL * dt) : Math.max(target, c.speed - BRAKE * dt);
      let step = c.speed * dt;
      if (lead) {
        // trava dura: nunca mais perto que MIN_GAP, mesmo num quadro longo
        const room = c.dir * (lead.x - c.x) - CAR_HALF[c.kind] - CAR_HALF[lead.kind] - MIN_GAP;
        if (step > room) {
          step = Math.max(0, room);
          c.speed = Math.min(c.speed, lead.speed);
        }
      }
      if (step >= stopRoom) {
        step = stopRoom;
        c.speed = Math.min(c.speed, 1e-6);
      }
      c.x += c.dir * step;
      c.odo += step;
      c.braking = c.speed < before - 1e-9 || c.speed < 2;
      lead = c;
    }
  }
}

export function canSpawn(cars: readonly TrafficCar[], y: number, dir: 1 | -1, entryX: number, kind: CarKind): boolean {
  return !cars.some((c) => c.y === y && c.dir === dir && Math.abs(c.x - entryX) < CAR_HALF[c.kind] + CAR_HALF[kind] + 24);
}

/** Intervalo médio (s) entre carros novos por hora: [hora, média]; a rua enche nos picos e esvazia de madrugada. */
const DENSITY: [number, number][] = [
  [0, 22],
  [5, 20],
  [6.5, 6],
  [7.5, 2.6],
  [9, 2.6],
  [10, 7],
  [16, 7],
  [17, 2.6],
  [19, 2.6],
  [20.5, 9],
  [23, 18],
  [24, 22],
];

/** ms até a próxima tentativa de entrada de um carro às `hour` h (0–24), r ∈ [0,1): média × (0,5 + r). */
export function trafficInterval(hour: number, r: number): number {
  const h = ((hour % 24) + 24) % 24;
  let mean = DENSITY[DENSITY.length - 1][1];
  for (let i = 1; i < DENSITY.length; i++) {
    const [h1, m1] = DENSITY[i];
    if (h <= h1) {
      const [h0, m0] = DENSITY[i - 1];
      mean = m0 + ((m1 - m0) * (h - h0)) / (h1 - h0);
      break;
    }
  }
  return mean * 1000 * (0.5 + r);
}

const WEIGHTS: [CarKind, number][] = [
  ['sedan', 4],
  ['hatch', 3],
  ['suv', 3],
  ['taxi', 2],
  ['pickup', 1.5],
  ['van', 1.5],
  ['coupe', 1],
  ['bus', 1],
];

/** Tipo ambiente sorteado para a hora; sem ônibus de 0h às 5h30 e com mais táxi à noite. */
export function pickKind(hour: number, r: number): CarKind {
  const h = ((hour % 24) + 24) % 24;
  const early = h < 5.5;
  const night = early || h >= 21;
  const w = WEIGHTS.map(([k, n]) => [k, k === 'bus' && early ? 0 : k === 'taxi' && night ? n * 2 : n] as const);
  let t = r * w.reduce((a, [, n]) => a + n, 0);
  for (const [k, n] of w) {
    if (t < n) return k;
    t -= n;
  }
  return 'sedan';
}

/** Velocidade de cruzeiro (px/s) por tipo: ônibus e van mais lentos, cupê mais rápido. */
export function cruiseFor(kind: CarKind, r: number): number {
  const [lo, span] = kind === 'bus' ? [28, 8] : kind === 'van' ? [32, 16] : kind === 'coupe' ? [48, 24] : [38, 28];
  return lo + r * span;
}

/** Deslocamento lateral (px, ≤ 0) de quem encosta, a `dist` px da parada: 0 a 72 ou mais, −10 na parada. */
export function pullOffset(dist: number): number {
  const u = 1 - Math.min(1, Math.max(0, dist / PULL_DIST));
  return -PULL * u * u * (3 - 2 * u) || 0;
}
