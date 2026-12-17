import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../../../../shared/hash';
import { columnsFor } from '../layout/geometry';
import { CORRIDOR_Y, TILE } from '../constants';
import { ENTRANCE_ROW } from '../layout/corridor';
import { layoutExterior, streetGeometry } from '../layout/exterior';
import { arrivalCar, arrivesByCar, CAR_WAIT_MAX_MS, DOOR_CLOSE_MS, entrancePath, Street } from './street';

const COLS = columnsFor([]);
const G = streetGeometry(COLS);
const ALIVE = () => true;

/** Anda `ms` de relógio da simulação em passos de 50 ms. */
function run(st: Street, clock: { now: number }, ms: number, alive: (id: string) => boolean = ALIVE, until?: () => boolean): void {
  for (let t = 0; t < ms; t += 50) {
    clock.now += 50;
    st.update(0.05, clock.now, COLS, alive);
    if (until?.()) return;
  }
}
const fresh = () => ({ st: new Street(mulberry32(7), false), clock: { now: 0 } });

describe('arrivesByCar / arrivalCar', () => {
  it('cerca de 25% dos ids, estável', () => {
    let n = 0;
    for (let i = 0; i < 10_000; i++) if (arrivesByCar(`agente-${i}`)) n++;
    expect(n / 10_000).toBeGreaterThanOrEqual(0.22);
    expect(n / 10_000).toBeLessThanOrEqual(0.28);
    expect(arrivesByCar('abc')).toBe(arrivesByCar('abc'));
  });
  it('arrivalCar é determinístico e nunca ônibus nem van', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const a = arrivalCar(`x${i}`);
      expect(a).toEqual(arrivalCar(`x${i}`));
      expect(a.kind).not.toBe('bus');
      expect(a.kind).not.toBe('van');
      seen.add(a.kind);
    }
    expect(seen.size).toBe(6);
  });
});

describe('Street', () => {
  it('ciclo completo: chama, pisca, para, libera, fecha a porta, volta à rua e sai', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    expect(st.arrival('a')).toBeUndefined();
    run(st, clock, 50);
    const c = st.arrival('a')!;
    expect(c).toBeDefined();
    expect(c.dir).toBe(1);
    expect(c.y).toBe(G.lanes[0].y);
    expect(c.x).toBeLessThan(G.x0 + 10);
    expect(c.phase).toBe('drive');
    expect(c.stopAt).toBe(G.stopX);
    expect(c.blink).toBe(false);

    run(st, clock, 60_000, ALIVE, () => c.phase === 'signal');
    expect(c.phase).toBe('signal');
    expect(c.blink).toBe(true);
    run(st, clock, 2_000);
    expect(c.dy).toBeLessThan(0);

    run(st, clock, 30_000, ALIVE, () => c.phase === 'stopped');
    expect(c.phase).toBe('stopped');
    expect(Math.abs(c.x - G.stopX)).toBeLessThan(0.5);
    expect(c.speed).toBeLessThan(1);
    expect(c.dy).toBeCloseTo(-10, 5);
    expect(c.braking).toBe(true);

    st.release('a', clock.now);
    expect(c.phase).toBe('closing');
    run(st, clock, DOOR_CLOSE_MS - 100);
    expect(c.phase).toBe('closing');
    run(st, clock, 150);
    expect(c.phase).toBe('merge');
    expect(c.stopAt ?? null).toBeNull();

    run(st, clock, 120_000, ALIVE, () => st.arrival('a') === undefined);
    expect(st.arrival('a')).toBeUndefined();
    expect(st.cars).toHaveLength(0);
    expect(c.x).toBeGreaterThan(G.x1);
  });

  it('cancel antes de parar: segue como ambiente, sem parar', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    run(st, clock, 50);
    const c = st.arrival('a')!;
    st.cancel('a', clock.now);
    expect(st.arrival('a')).toBeUndefined();
    expect(c.stopAt ?? null).toBeNull();
    expect(c.blink).toBe(false);
    run(st, clock, 120_000, ALIVE, () => st.cars.length === 0);
    expect(st.cars).toHaveLength(0);
  });

  it('cancel com o carro parado: vai para merge e sai', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    run(st, clock, 90_000, ALIVE, () => st.arrival('a')?.phase === 'stopped');
    const c = st.arrival('a')!;
    expect(c.phase).toBe('stopped');
    st.cancel('a', clock.now);
    expect(c.phase).toBe('merge');
    run(st, clock, 120_000, ALIVE, () => st.cars.length === 0);
    expect(st.cars).toHaveLength(0);
  });

  it('cancel em signal: merge devolvendo dy sem saltos maiores que 1 px por passo', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    run(st, clock, 90_000, ALIVE, () => st.arrival('a')?.phase === 'signal');
    run(st, clock, 1_500);
    const c = st.arrival('a')!;
    expect(c.phase).toBe('signal');
    st.cancel('a', clock.now);
    expect(c.phase).toBe('merge');
    let prev = c.dy;
    expect(prev).toBeLessThan(0);
    for (let i = 0; i < 400 && c.x < G.x1; i++) {
      run(st, clock, 50);
      expect(Math.abs(c.dy - prev)).toBeLessThanOrEqual(1);
      expect(c.dy).toBeLessThanOrEqual(0);
      prev = c.dy;
    }
    expect(c.dy).toBeCloseTo(0, 5);
  });

  it('dt = 4 s chega ao mesmo fim que 80 passos de 0,05 s', () => {
    const a = fresh();
    const b = fresh();
    for (const s of [a, b]) {
      s.st.call('a', 0);
      s.st.update(0.05, 50, COLS, ALIVE);
    }
    a.clock.now = 50;
    b.clock.now = 50;
    for (let i = 0; i < 10; i++) {
      for (let j = 0; j < 80; j++) {
        a.clock.now += 50;
        a.st.update(0.05, a.clock.now, COLS, ALIVE);
      }
      b.clock.now += 4000;
      b.st.update(4, b.clock.now, COLS, ALIVE);
    }
    const ca = a.st.arrival('a')!;
    const cb = b.st.arrival('a')!;
    expect(cb.phase).toBe(ca.phase);
    expect(cb.x).toBeCloseTo(ca.x, 3);
    expect(cb.dy).toBeCloseTo(ca.dy, 3);
  });

  it('agente sumiu: chamada pendente é descartada; carro parado segue em frente', () => {
    const { st, clock } = fresh();
    // pista de entrada ocupada: a chamada fica pendente
    expect(st.spawn('sedan', 1, { x: G.x0, stopped: true })).toBe(true);
    st.call('p', clock.now);
    run(st, clock, 100, () => false);
    expect(st.cars).toHaveLength(1);
    st.cars = [];
    run(st, clock, 500);
    expect(st.cars).toHaveLength(0);

    const o = fresh();
    o.st.call('b', 0);
    run(o.st, o.clock, 90_000, ALIVE, () => o.st.arrival('b')?.phase === 'stopped');
    const c = o.st.arrival('b')!;
    expect(c.phase).toBe('stopped');
    run(o.st, o.clock, 100, () => false);
    expect(c.phase).toBe('merge');
  });

  it('chamar o mesmo id enquanto o carro anterior faz merge enfileira um carro novo', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    run(st, clock, 60_000, ALIVE, () => st.arrival('a')?.phase === 'stopped');
    st.release('a', clock.now);
    run(st, clock, 5_000, ALIVE, () => st.cars.some((c) => c.arrival === 'a' && c.phase === 'merge'));
    expect(st.cars.some((c) => c.arrival === 'a' && c.phase === 'merge')).toBe(true);
    st.call('a', clock.now);
    run(st, clock, 100);
    expect(st.arrival('a')?.phase).toBe('drive');
  });

  it('20 s parado sem release: merge', () => {
    const { st, clock } = fresh();
    st.call('a', clock.now);
    run(st, clock, 90_000, ALIVE, () => st.arrival('a')?.phase === 'stopped');
    const c = st.arrival('a')!;
    run(st, clock, 19_500);
    expect(c.phase).toBe('stopped');
    run(st, clock, 1_000);
    expect(c.phase).toBe('merge');
    expect(CAR_WAIT_MAX_MS).toBe(30_000);
  });

  it('chamada pendente bloqueia entradas ambientes na faixa leste', () => {
    const st = new Street(mulberry32(3), true);
    const clock = { now: 0 };
    expect(st.spawn('sedan', 1, { x: G.x0, stopped: true })).toBe(true);
    st.call('p', 0);
    run(st, clock, 120_000);
    expect(st.cars.filter((c) => c.dir === 1 && c.arrival === null && c.x < G.x0 + 100)).toHaveLength(1);
  });

  it('ambiente: de manhã mais carros que de madrugada, sem ônibus de madrugada', () => {
    const count = (hour: number) => {
      const st = new Street(mulberry32(11), true);
      st.hour = hour;
      const clock = { now: 0 };
      const kinds = new Set<string>();
      let spawned = 0;
      const seen = new WeakSet<object>();
      for (let t = 0; t < 600_000; t += 50) {
        clock.now += 50;
        st.update(0.05, clock.now, COLS, ALIVE);
        for (const c of st.cars) if (!seen.has(c)) (seen.add(c), spawned++, kinds.add(c.kind));
      }
      return { spawned, kinds };
    };
    const rush = count(8);
    const night = count(3);
    expect(rush.spawned).toBeGreaterThan(night.spawned * 3);
    expect(night.kinds.has('bus')).toBe(false);
  });
});

describe('entrancePath', () => {
  const path = entrancePath(-24, G);
  const sidewalks = layoutExterior(COLS).floors.filter((f) => f.kind === 'sidewalk');
  const onSidewalk = (x: number, y: number) => sidewalks.some((f) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h);
  const onEntranceTiles = (x: number, y: number) => x >= 0 && x <= 2 * TILE && y >= ENTRANCE_ROW * TILE && y <= (ENTRANCE_ROW + 1) * TILE;

  it('começa na calçada e termina no pé do tile (1, ENTRANCE_ROW)', () => {
    expect(ENTRANCE_ROW).toBe(CORRIDOR_Y + 2);
    expect(path[0]).toEqual({ x: -24, y: G.curbY });
    const last = path[path.length - 1];
    expect(Math.floor(last.x / TILE)).toBe(1);
    expect(Math.floor(last.y / TILE)).toBe(ENTRANCE_ROW);
  });
  it('todo ponto (e o meio de cada trecho) fica na calçada, no capacho ou nos tiles da porta', () => {
    const pts = [...path];
    for (let i = 1; i < path.length; i++) pts.push({ x: (path[i].x + path[i - 1].x) / 2, y: (path[i].y + path[i - 1].y) / 2 });
    for (const p of pts) expect(onSidewalk(p.x, p.y) || onEntranceTiles(p.x, p.y)).toBe(true);
  });
});

describe('busyIn', () => {
  it('só conta carro de chegada dentro da caixa', () => {
    const s = new Street(() => 0.5, false);
    s.spawn('sedan', 1, { x: 100, stopped: true });
    const c = s.cars[0];
    expect(s.busyIn(0, -1e4, 200, 1e4)).toBe(false);
    c.arrival = 'ana';
    expect(s.busyIn(0, -1e4, 200, 1e4)).toBe(true);
    expect(s.busyIn(500, -1e4, 900, 1e4)).toBe(false);
  });
});
