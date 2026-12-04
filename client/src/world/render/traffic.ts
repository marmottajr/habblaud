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
/** Distância de segurança: o mínimo mais ~0,6 s na velocidade atual. */
const safeGap = (speed: number) => MIN_GAP + 6 + speed * 0.6;

export function stepTraffic(cars: TrafficCar[], dt: number): void {
  const lanes = new Map<string, TrafficCar[]>();
  for (const c of cars) {
    const k = `${c.y}:${c.dir}`;
    const l = lanes.get(k);
    if (l) l.push(c);
    else lanes.set(k, [c]);
  }
  for (const lane of lanes.values()) {
    // do mais adiantado para o mais atrasado: cada um já conhece a posição nova do da frente
    lane.sort((a, b) => b.dir * (b.x - a.x));
    let lead: TrafficCar | null = null;
    for (const c of lane) {
      let target = c.cruise;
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
      c.x += c.dir * step;
      c.odo += step;
      lead = c;
    }
  }
}

export function canSpawn(cars: readonly TrafficCar[], y: number, dir: 1 | -1, entryX: number, kind: CarKind): boolean {
  return !cars.some((c) => c.y === y && c.dir === dir && Math.abs(c.x - entryX) < CAR_HALF[c.kind] + CAR_HALF[kind] + 24);
}
