import { describe, expect, it } from 'vitest';
import { canSpawn, CAR_DIMS, CAR_HALF, cruiseFor, pickKind, pullOffset, stepTraffic, trafficInterval, type CarKind, type TrafficCar } from './traffic';

const car = (x: number, speed: number, over: Partial<TrafficCar> = {}): TrafficCar => ({ x, y: 100, dir: 1, speed, cruise: speed, kind: 'sedan', color: 0, odo: 0, ...over });
const gap = (back: TrafficCar, front: TrafficCar) => Math.abs(front.x - back.x) - CAR_HALF[back.kind] - CAR_HALF[front.kind];

describe('stepTraffic', () => {
  it('um carro sozinho segue na velocidade de cruzeiro', () => {
    const c = car(0, 50);
    stepTraffic([c], 1);
    expect(c.x).toBeCloseTo(50);
    expect(c.odo).toBeCloseTo(50);
  });

  it('o mais rápido atrás nunca atravessa o da frente (nos dois sentidos)', () => {
    for (const dir of [1, -1] as const) {
      const front = car(dir * 60, 30, { dir });
      const back = car(0, 70, { dir });
      for (let i = 0; i < 600; i++) {
        stepTraffic([back, front], 1 / 60);
        expect(gap(back, front)).toBeGreaterThanOrEqual(3.99);
        expect(dir * (front.x - back.x)).toBeGreaterThan(0);
      }
      // depois de alcançar, anda no ritmo do da frente
      expect(back.speed).toBeCloseTo(front.speed, 0);
    }
  });

  it('freia suave: a velocidade não cai mais que a frenagem máxima por quadro', () => {
    const front = car(80, 20);
    const back = car(0, 70);
    let prev = back.speed;
    for (let i = 0; i < 300; i++) {
      stepTraffic([back, front], 1 / 60);
      if (gap(back, front) > 4.5) expect(prev - back.speed).toBeLessThanOrEqual(140 / 60 + 1e-6);
      prev = back.speed;
    }
  });

  it('faixas diferentes não se atrapalham', () => {
    const a = car(0, 70);
    const b = car(20, 20, { y: 140, dir: -1 });
    stepTraffic([a, b], 1);
    expect(a.speed).toBe(70);
  });

  it('o da frente sumindo, o de trás volta a acelerar até o cruzeiro', () => {
    const back = car(0, 10, { cruise: 60 });
    for (let i = 0; i < 240; i++) stepTraffic([back], 1 / 60);
    expect(back.speed).toBeCloseTo(60);
  });
});

describe('canSpawn', () => {
  it('não entra com a entrada da faixa ocupada', () => {
    expect(canSpawn([car(10, 40)], 100, 1, 0, 'van')).toBe(false);
    expect(canSpawn([car(200, 40)], 100, 1, 0, 'van')).toBe(true);
    expect(canSpawn([car(10, 40, { y: 140 })], 100, 1, 0, 'van')).toBe(true);
  });
});

describe('CAR_HALF', () => {
  it('é metade da largura do sprite menos 2, para os oito tipos', () => {
    const kinds = Object.keys(CAR_DIMS) as CarKind[];
    expect(kinds).toHaveLength(8);
    for (const k of kinds) expect(CAR_HALF[k]).toBe(CAR_DIMS[k].w / 2 - 2);
    expect(CAR_HALF).toEqual({ hatch: 13, sedan: 16, taxi: 16, coupe: 17, suv: 18, pickup: 20, van: 20, bus: 37 });
  });
});

describe('stopAt', () => {
  it('para a menos de 0,5 px, sem passar e sem frear mais que o máximo por quadro', () => {
    for (const dir of [1, -1] as const) {
      const c = car(0, 60, { dir, stopAt: dir * 200 });
      let prev = c.speed;
      for (let i = 0; i < 1200; i++) {
        stepTraffic([c], 1 / 60);
        expect(dir * (c.x - dir * 200)).toBeLessThanOrEqual(1e-6);
        expect(prev - c.speed).toBeLessThanOrEqual(140 / 60 + 1e-6);
        prev = c.speed;
      }
      expect(Math.abs(c.x - dir * 200)).toBeLessThan(0.5);
      expect(c.speed).toBeLessThan(1);
    }
  });

  it('braking: verdadeiro ao frear e parado, falso na cruzeiro', () => {
    const c = car(0, 50, { stopAt: 300 });
    stepTraffic([c], 1 / 60);
    expect(c.braking).toBe(false);
    let sawBraking = false;
    for (let i = 0; i < 1500; i++) {
      stepTraffic([c], 1 / 60);
      if (c.braking) sawBraking = true;
    }
    expect(sawBraking).toBe(true);
    expect(c.braking).toBe(true);
  });

  it('o de trás faz fila (folga mínima) e volta a andar quando stopAt some', () => {
    const front = car(100, 40, { stopAt: 100 });
    const back = car(0, 50);
    const cars = [front, back];
    for (let i = 0; i < 1500; i++) {
      stepTraffic(cars, 1 / 60);
      expect(gap(back, front)).toBeGreaterThanOrEqual(3.99);
    }
    expect(back.speed).toBeLessThan(1);
    front.stopAt = null;
    for (let i = 0; i < 600; i++) stepTraffic(cars, 1 / 60);
    expect(front.x).toBeGreaterThan(300);
    expect(back.speed).toBeGreaterThan(20);
    expect(back.braking).toBe(false);
  });
});

describe('trafficInterval', () => {
  const mean = (h: number) => trafficInterval(h, 0.5);
  it('hora de pico mais densa que meio-dia, madrugada mais vazia', () => {
    expect(mean(8)).toBeLessThan(mean(13));
    expect(mean(18)).toBeLessThan(mean(13));
    expect(mean(13)).toBeLessThan(mean(3));
  });
  it('contínuo na virada 24 → 0 e em ms', () => {
    expect(Math.abs(mean(23.999) - mean(0))).toBeLessThan(50);
    expect(mean(8)).toBeCloseTo(2600, -1);
    expect(trafficInterval(8, 0)).toBeCloseTo(1300, -1);
  });
});

describe('pickKind / cruiseFor', () => {
  it('nunca ônibus de 0h às 5h30; os 8 tipos saem às 13h', () => {
    for (let i = 0; i < 2000; i++) expect(pickKind(i % 2 ? 3 : 5.4, i / 2000)).not.toBe('bus');
    const seen = new Set<CarKind>();
    for (let i = 0; i < 1000; i++) seen.add(pickKind(13, i / 1000));
    expect(seen.size).toBe(8);
  });
  it('faixas de cruzeiro por tipo', () => {
    for (const r of [0, 0.5, 0.999]) {
      expect(cruiseFor('bus', r)).toBeGreaterThanOrEqual(28);
      expect(cruiseFor('bus', r)).toBeLessThanOrEqual(36);
      expect(cruiseFor('van', r)).toBeGreaterThanOrEqual(32);
      expect(cruiseFor('van', r)).toBeLessThanOrEqual(48);
      expect(cruiseFor('coupe', r)).toBeGreaterThanOrEqual(48);
      expect(cruiseFor('coupe', r)).toBeLessThanOrEqual(72);
      expect(cruiseFor('sedan', r)).toBeGreaterThanOrEqual(38);
      expect(cruiseFor('sedan', r)).toBeLessThanOrEqual(66);
    }
  });
});

describe('pullOffset', () => {
  it('0 a 72 px ou mais, −10 na parada, monótono', () => {
    expect(pullOffset(72)).toBe(0);
    expect(pullOffset(500)).toBe(0);
    expect(pullOffset(0)).toBe(-10);
    let prev = 0;
    for (let d = 72; d >= 0; d -= 1) {
      const v = pullOffset(d);
      expect(v).toBeLessThanOrEqual(prev + 1e-9);
      prev = v;
    }
  });
});
