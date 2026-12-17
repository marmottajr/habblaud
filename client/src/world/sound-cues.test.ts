// Sons da rua: passagem de carro (uma vez por carro que entra na tela) e a porta do carro de quem chega.
import { describe, expect, it } from 'vitest';
import type { SoundCue } from './api';
import type { Camera } from './camera';
import { SoundCues } from './sound-cues';
import type { ArrivalPhase, StreetCar } from './sim/street';

const car = (x: number, over: Partial<StreetCar> = {}): StreetCar =>
  ({ x, y: 100, dy: 0, kind: 'sedan', arrival: null, phase: null, ...over }) as unknown as StreetCar;

function setup(cars: StreetCar[]) {
  const sim = { street: { cars }, elevators: [], chars: new Map(), social: { gatherings: [] }, spots: new Map() };
  const camera = { zoom: 2, viewW: 400, viewH: 300, screenToWorld: (x: number, y: number) => ({ x, y }) };
  const sc = new SoundCues(sim as never, camera as unknown as Camera, () => 0.5);
  const cues: SoundCue[] = [];
  const run = (now: number) => sc.update(now, (c) => cues.push(c));
  return { cars, cues, run };
}

describe('sons da rua', () => {
  it('um "car" por carro que entra na tela, não por quadro', () => {
    const a = car(-100);
    const { cues, run } = setup([a]);
    for (let i = 0; i < 20; i++) run(i * 16);
    expect(cues.filter((c) => c.kind === 'car')).toHaveLength(0);
    for (let i = 0; i < 100; i++) {
      a.x += 5;
      run(400 + i * 16);
    }
    const cars = cues.filter((c) => c.kind === 'car');
    expect(cars).toHaveLength(1);
    expect(cars[0].gain).toBeGreaterThan(0);
    expect(cars[0].gain).toBeLessThanOrEqual(1);
  });

  it('ônibus e cupê mais altos que os demais', () => {
    const { cues, run } = setup([car(50, { kind: 'bus' }), car(60, { kind: 'coupe' }), car(70)]);
    run(0);
    const g = cues.map((c) => c.gain);
    expect(g[0]).toBeGreaterThan(g[1]);
    expect(g[1]).toBeGreaterThan(g[2]);
  });

  it('um "door" na transição para closing, nenhum nas outras fases', () => {
    const a = car(50, { arrival: 'x', phase: 'drive' });
    const { cues, run } = setup([a]);
    let t = 0;
    for (const p of ['drive', 'signal', 'stopped', 'stopped', 'closing', 'closing', 'merge', 'merge'] as ArrivalPhase[]) {
      a.phase = p;
      run((t += 100));
    }
    expect(cues.filter((c) => c.kind === 'door')).toHaveLength(1);
  });

  it('porta fora da tela mais baixa', () => {
    const a = car(5_000, { arrival: 'x', phase: 'stopped' });
    const { cues, run } = setup([a]);
    run(0);
    a.phase = 'closing';
    run(100);
    const d = cues.find((c) => c.kind === 'door');
    expect(d?.gain).toBeLessThan(0.5);
  });
});
