// Rua da simulação: trânsito ambiente (densidade pela hora) e a máquina de estados do carro de quem chega de carro.
// Anda no relógio da simulação (dt do timelapse inclusive), em passos de no máximo 0,05 s.
import { hash32, mulberry32 } from '../../../../shared/hash';
import { FOOT_DX, FOOT_DY, TILE } from '../constants';
import { ENTRANCE_ROW } from '../layout/corridor';
import { streetGeometry, type StreetGeometry } from '../layout/exterior';
import { columnsFor } from '../layout/geometry';
import { FIXED_DAY_HOUR } from '../render/daylight';
import { CAR_COLOR_COUNT } from '../render/props';
import { canSpawn, CAR_DIMS, CAR_HALF, cruiseFor, pickKind, pullOffset, stepTraffic, trafficInterval, type CarKind, type TrafficCar } from '../render/traffic';

export type ArrivalPhase = 'drive' | 'signal' | 'stopped' | 'closing' | 'merge';

export interface StreetCar extends TrafficCar {
  half: number;
  /** Deslocamento lateral visual (px, ≤ 0): o carro encosta no meio-fio. */
  dy: number;
  /** Seta ligada (o render pisca). */
  blink: boolean;
  /** Id do agente que o carro traz; nulo no trânsito ambiente. */
  arrival: string | null;
  phase: ArrivalPhase | null;
  /** ms da simulação em que `phase` começou. */
  phaseAt: number;
}

export const CAR_WAIT_MAX_MS = 30_000;
export const DOOR_CLOSE_MS = 700;
const STOPPED_MAX_MS = 20_000;
const SUBSTEP = 0.05;
const MAX_SUBSTEPS = 80;
const SIGNAL_DIST = 72;
const PULL = 10;
const MERGE_DIST = 48;
const ARRIVAL_KINDS: CarKind[] = ['sedan', 'hatch', 'suv', 'pickup', 'taxi', 'coupe'];

/** ~25% dos agentes chegam de carro; função pura do id (o replay do timelapse repete as chegadas). */
export function arrivesByCar(id: string): boolean {
  return hash32('carro:' + id) % 4 === 0;
}

/** Tipo e cor do carro de quem chega de carro (nunca ônibus nem van). */
export function arrivalCar(id: string): { kind: CarKind; color: number } {
  const rng = mulberry32(hash32('carro:' + id));
  return { kind: ARRIVAL_KINDS[Math.floor(rng() * ARRIVAL_KINDS.length)], color: Math.floor(rng() * CAR_COLOR_COUNT) };
}

/** Trajeto a pé do meio-fio até o pé do tile (1, ENTRANCE_ROW): calçada, caminho de pedra a oeste, tile da porta e entrada. */
export function entrancePath(doorX: number, g: StreetGeometry): { x: number; y: number }[] {
  const y = ENTRANCE_ROW * TILE + FOOT_DY;
  return [
    { x: doorX, y: g.curbY },
    { x: -32, y: 512 },
    { x: -32, y },
    { x: TILE / 2, y },
    { x: TILE + FOOT_DX, y },
  ];
}

interface Merge {
  from: number;
  dy0: number;
}

export class Street {
  cars: StreetCar[] = [];
  /** Hora do mundo (0–24) mostrada pelo renderer, atualizada a cada quadro. */
  hour = FIXED_DAY_HOUR;
  private pending: string[] = [];
  private merges = new Map<StreetCar, Merge>();
  private nextAt = -Infinity;
  private cols = columnsFor([]);

  constructor(
    private readonly rng: () => number = Math.random,
    private readonly ambient = true,
  ) {}

  /** Algum carro de chegada dentro da caixa (px do mundo): só esse pede quadros a mais. */
  busyIn(x0: number, y0: number, x1: number, y1: number): boolean {
    return this.cars.some((c) => {
      if (c.arrival === null) return false;
      const d = CAR_DIMS[c.kind];
      return c.x + d.w / 2 > x0 && c.x - d.w / 2 < x1 && c.y + c.dy > y0 && c.y + c.dy - d.h < y1;
    });
  }

  arrival(id: string): StreetCar | undefined {
    let merging: StreetCar | undefined;
    for (const c of this.cars) {
      if (c.arrival !== id) continue;
      if (c.phase !== 'merge') return c;
      merging = c;
    }
    return merging;
  }

  call(id: string, _now: number): void {
    // um carro anterior do mesmo id já saindo (merge) não impede uma chamada nova
    const c = this.arrival(id);
    if (this.pending.includes(id) || (c && c.phase !== 'merge')) return;
    this.pending.push(id);
  }

  release(id: string, now: number): void {
    const c = this.arrival(id);
    if (c?.phase === 'stopped') this.enter(c, 'closing', now);
  }

  cancel(id: string, now: number): void {
    this.pending = this.pending.filter((p) => p !== id);
    const c = this.arrival(id);
    if (!c) return;
    if (c.phase === 'drive') {
      c.stopAt = null;
      c.arrival = null;
      c.phase = null;
      c.blink = false;
      c.dy = 0;
    } else if (c.phase === 'signal' || c.phase === 'stopped' || c.phase === 'closing') this.enter(c, 'merge', now);
  }

  spawn(kind: CarKind, dir: 1 | -1, opts: { color?: number; x?: number; stopped?: boolean } = {}): boolean {
    const g = streetGeometry(this.cols);
    const lane = g.lanes.find((l) => l.dir === dir)!;
    const x = opts.x ?? (dir > 0 ? g.x0 : g.x1);
    if (!canSpawn(this.cars, lane.y, dir, x, kind)) return false;
    const cruise = opts.stopped ? 0 : cruiseFor(kind, this.rng());
    this.cars.push(this.make(kind, opts.color ?? Math.floor(this.rng() * CAR_COLOR_COUNT), lane.y, dir, x, cruise));
    return true;
  }

  update(dt: number, now: number, cols: number, alive: (id: string) => boolean): void {
    this.cols = cols;
    if (!(dt > 0)) return;
    const n = Math.min(MAX_SUBSTEPS, Math.ceil(dt / SUBSTEP - 1e-9));
    const h = dt / n;
    const g = streetGeometry(cols);
    for (let i = 0; i < n; i++) {
      const t = now - dt * 1000 + h * 1000 * (i + 1);
      if (this.pending.length) for (const id of this.pending.filter((p) => !alive(p))) this.cancel(id, t);
      for (const c of this.cars) if (c.arrival !== null && c.phase !== 'merge' && !alive(c.arrival)) this.cancel(c.arrival, t);
      this.spawnAmbient(t, g);
      this.spawnArrivals(g);
      stepTraffic(this.cars, h);
      for (const c of this.cars) if (c.arrival !== null) this.advance(c, t, g.stopX);
      if (this.cars.some((c) => c.x < g.x0 - 10 || c.x > g.x1 + 10)) {
        this.cars = this.cars.filter((c) => c.x >= g.x0 - 10 && c.x <= g.x1 + 10);
        for (const c of this.merges.keys()) if (!this.cars.includes(c)) this.merges.delete(c);
      }
    }
  }

  private make(kind: CarKind, color: number, y: number, dir: 1 | -1, x: number, cruise: number): StreetCar {
    return { x, y, dir, speed: cruise, cruise, kind, color, odo: 0, half: CAR_HALF[kind], dy: 0, blink: false, arrival: null, phase: null, phaseAt: 0 };
  }

  private spawnAmbient(t: number, g: ReturnType<typeof streetGeometry>): void {
    if (!this.ambient || t < this.nextAt) return;
    this.nextAt = t + trafficInterval(this.hour, this.rng());
    const lane = g.lanes[Math.floor(this.rng() * g.lanes.length)];
    const kind = pickKind(this.hour, this.rng());
    const cruise = cruiseFor(kind, this.rng());
    const color = Math.floor(this.rng() * CAR_COLOR_COUNT);
    // chamada pendente reserva a faixa leste; entrada ocupada: esse carro não vem
    if (lane.dir > 0 && this.pending.length) return;
    const x = lane.dir > 0 ? g.x0 : g.x1;
    if (canSpawn(this.cars, lane.y, lane.dir, x, kind)) this.cars.push(this.make(kind, color, lane.y, lane.dir, x, cruise));
  }

  private spawnArrivals(g: ReturnType<typeof streetGeometry>): void {
    if (!this.pending.length) return;
    const lane = g.lanes.find((l) => l.dir > 0)!;
    const id = this.pending[0];
    const { kind, color } = arrivalCar(id);
    if (!canSpawn(this.cars, lane.y, 1, g.x0, kind)) return;
    this.pending.shift();
    const c = this.make(kind, color, lane.y, 1, g.x0, cruiseFor(kind, this.rng()));
    c.arrival = id;
    c.phase = 'drive';
    c.stopAt = g.stopX;
    this.cars.push(c);
  }

  private enter(c: StreetCar, phase: ArrivalPhase, t: number): void {
    c.phase = phase;
    c.phaseAt = t;
    if (phase === 'signal') c.blink = true;
    if (phase === 'merge') {
      c.stopAt = null;
      c.blink = true;
      this.merges.set(c, { from: c.x, dy0: c.dy });
    }
  }

  private advance(c: StreetCar, t: number, stopX: number): void {
    switch (c.phase) {
      case 'drive':
        if (stopX - c.x <= SIGNAL_DIST) this.enter(c, 'signal', t);
        break;
      case 'signal':
        c.blink = true;
        c.dy = pullOffset(stopX - c.x);
        if (Math.abs(c.x - stopX) < 0.5 && c.speed < 1) this.enter(c, 'stopped', t);
        break;
      case 'stopped':
        c.blink = true;
        c.dy = -PULL;
        if (t - c.phaseAt >= STOPPED_MAX_MS) this.enter(c, 'merge', t);
        break;
      case 'closing':
        if (t - c.phaseAt >= DOOR_CLOSE_MS) this.enter(c, 'merge', t);
        break;
      case 'merge': {
        const m = this.merges.get(c) ?? { from: c.x, dy0: c.dy };
        const u = Math.min(1, Math.max(0, (c.x - m.from) / MERGE_DIST));
        c.blink = u < 1;
        c.dy = m.dy0 * (1 - u * u * (3 - 2 * u)) || 0;
        break;
      }
    }
  }
}
