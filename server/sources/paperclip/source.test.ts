// Fonte do Paperclip: agentes com nome e cargo reais, sala por empresa, ocioso/trabalhando pelas execuções, saída de
// quem some, falha da API sem derrubar nada. Também o nome real via deps.identity no Office (modo equipe).
import { describe, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { setQuiet } from '../../log';
import { NameStore } from '../../model/names';
import { Office, type AgentIdentity } from '../../model/office';
import { PaperclipSource } from './source';

setQuiet(true);

const tick = () => new Promise((r) => setImmediate(r));

function setup(api: Record<string, unknown>, identity?: (cwd: string) => AgentIdentity | undefined) {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: '/home/x', env: {}, now, onChange: () => late.office?.markDirty() });
  const rooms = new Map<string, string>();
  const office = new Office({
    names: new NameStore(null),
    version: 'teste',
    startedAt: clock,
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: (id) => accounts.find(id)?.detected.name,
    roomAlias: (p) => rooms.get(p),
    identity,
    now,
  });
  late.office = office;
  const calls: string[] = [];
  const warns: string[] = [];
  const source = new PaperclipSource({
    office,
    accounts,
    get: async (path) => {
      calls.push(path);
      if (!(path in api)) throw new Error(`HTTP 404 em ${path}`);
      return api[path];
    },
    nameRoom: (p, n) => rooms.set(p, n),
    warn: (m) => warns.push(m),
    now,
    poll: false,
  });
  return { office, source, calls, warns, api, advance: (ms: number) => (clock += ms) };
}

const BASE = {
  '/companies': [{ id: 'c1', name: 'Expansão', issuePrefix: 'EXP' }],
  '/companies/c1/agents': [
    { id: 'a1', name: 'CEO', role: 'ceo', title: 'Diretor executivo', status: 'idle' },
    { id: 'a2', name: 'CMO', role: 'cmo', status: 'active' },
    { id: 'a3', name: 'Antigo', role: 'x', status: 'terminated' },
  ],
  '/companies/c1/approvals?status=pending': [],
  '/companies/c1/live-runs': [{ id: 'r1', agentId: 'a2', issueId: 'i9', status: 'running' }],
  '/issues/i9': { id: 'i9', title: 'Planejar campanha de dezembro' },
};

describe('PaperclipSource', () => {
  it('agentes com nome e cargo reais, na sala da empresa; trabalhando com execução e mostrando a issue', async () => {
    const { office, source } = setup({ ...BASE });
    await source.start();
    source.stop();
    await tick();
    const snap = office.commit().snapshot;
    const ceo = snap.agents.find((a) => a.id === 'paperclip:a1')!;
    const cmo = snap.agents.find((a) => a.id === 'paperclip:a2')!;
    expect(ceo).toMatchObject({ name: 'CEO', role: 'Diretor executivo', status: 'idle', account: 'paperclip-exp' });
    expect(cmo).toMatchObject({ name: 'CMO', role: 'cmo', status: 'working' });
    expect(cmo.activity?.text).toContain('Planejar campanha');
    expect(snap.agents.some((a) => a.id === 'paperclip:a3')).toBe(false);
    expect(snap.rooms.find((r) => r.id === ceo.roomId)?.name).toBe('Expansão');
  });

  it('execução acaba: volta a ocioso; agente removido: sai', async () => {
    const t = setup({ ...BASE });
    await t.source.start();
    t.source.stop();
    t.api['/companies/c1/live-runs'] = [];
    t.api['/companies/c1/agents'] = [BASE['/companies/c1/agents'][0]];
    await t.source.poll();
    expect(t.office.get('paperclip:a1')?.status).toBe('idle');
    expect(t.office.get('paperclip:a2')?.status).toBe('offline');
  });

  it('só faz GET nos caminhos esperados; issue em cache', async () => {
    const t = setup({ ...BASE });
    await t.source.start();
    t.source.stop();
    await t.source.poll();
    await tick();
    expect(t.calls.filter((c) => c === '/issues/i9')).toHaveLength(1);
    expect(new Set(t.calls)).toEqual(new Set(Object.keys(BASE)));
  });

  it('uma conta por empresa, com o nome dela', async () => {
    const t = setup({
      ...BASE,
      '/companies': [...BASE['/companies'], { id: 'c2', name: 'Vendas' }],
      '/companies/c2/agents': [{ id: 'b1', name: 'SDR', role: 'sdr', status: 'idle' }],
      '/companies/c2/live-runs': [],
      '/companies/c2/approvals?status=pending': [],
    });
    await t.source.start();
    t.source.stop();
    expect(t.office.get('paperclip:b1')?.account).toBe('paperclip-c2');
    expect(t.office.get('paperclip:a1')?.account).toBe('paperclip-exp');
  });

  it('aprovação pendente vira pedido do agente, um no cartão e o resto na fila', async () => {
    const t = setup({ ...BASE });
    t.api['/companies/c1/approvals?status=pending'] = [
      { id: 'p2', type: 'request_board_approval', requestedByAgentId: 'a1', status: 'pending', createdAt: '2027-01-02T00:00:00Z', payload: {} },
      { id: 'p1', type: 'hire_agent', requestedByAgentId: 'a1', status: 'pending', createdAt: '2027-01-01T00:00:00Z', payload: { name: 'Novo SDR', apiKey: 'sk-ant-api03-SEGREDO-SEGREDO-SEGREDO' } },
      { id: 'p3', type: 'hire_agent', requestedByAgentId: null, status: 'pending', createdAt: '2027-01-03T00:00:00Z', payload: {} },
    ];
    await t.source.start();
    t.source.stop();
    const p = t.source.permissions().get('paperclip:a1')!;
    expect(p).toMatchObject({ id: 'p1', tool: 'paperclip:hire_agent', queued: 1 });
    expect(p.input).not.toContain('SEGREDO');
    expect(t.office.get('paperclip:a1')?.status).toBe('waiting');
    expect(t.source.approval('p2')?.agentKey).toBe('paperclip:a1');
    expect(t.source.approval('p3')).toBeUndefined();
    t.api['/companies/c1/approvals?status=pending'] = [];
    await t.source.poll();
    expect(t.source.permissions().size).toBe(0);
    expect(t.office.get('paperclip:a1')?.status).toBe('idle');
  });

  it('pausado sai; resposta que não é lista não esvazia o escritório', async () => {
    const t = setup({ ...BASE });
    await t.source.start();
    t.source.stop();
    t.api['/companies/c1/agents'] = { error: 'x' };
    await t.source.poll();
    expect(t.office.get('paperclip:a1')?.status).toBe('idle');
    t.api['/companies/c1/agents'] = [{ ...BASE['/companies/c1/agents'][0], status: 'paused' }];
    await t.source.poll();
    expect(t.office.get('paperclip:a1')?.status).toBe('offline');
  });

  it('título da issue: tenta de novo se a API falhou; renomear na origem atualiza', async () => {
    const t = setup({ ...BASE, '/issues/i9': undefined });
    delete t.api['/issues/i9'];
    await t.source.start();
    t.source.stop();
    await tick();
    expect(t.office.get('paperclip:a2')?.activity?.text ?? '').not.toContain('Planejar');
    t.api['/issues/i9'] = BASE['/issues/i9'];
    t.api['/companies/c1/agents'] = [{ ...BASE['/companies/c1/agents'][0], name: 'Chefe', title: 'Presidente' }, BASE['/companies/c1/agents'][1]];
    await t.source.poll();
    await tick();
    expect(t.office.get('paperclip:a2')?.activity?.text ?? '').not.toContain('Planejar');
    t.advance(61_000);
    await t.source.poll();
    await tick();
    expect(t.office.get('paperclip:a2')?.activity?.text).toContain('Planejar');
    expect(t.office.get('paperclip:a1')).toMatchObject({ name: 'Chefe', role: 'Presidente' });
  });

  it('falha da API: avisa uma vez e não derruba', async () => {
    const t = setup({});
    await t.source.start();
    t.source.stop();
    await t.source.poll();
    expect(t.warns).toHaveLength(1);
    expect(t.source.sources()[0].ok).toBe(false);
  });
});

describe('Office com identidade (modo equipe)', () => {
  it('nome e cargo reais pela pasta; dois com o mesmo nome ficam distintos; sem identidade, o sorteio', () => {
    const { office } = setup({}, (cwd) => (cwd.endsWith('agent-1') ? { name: 'QA', role: 'Qualidade' } : undefined));
    const base = { provider: 'claude' as const, account: '.claude', role: 'Agente principal', startedAt: 0, status: 'working' as const };
    office.addMain({ ...base, id: 'x:1', sessionId: 's1', cwd: '/a/agent-1' });
    office.addMain({ ...base, id: 'x:2', sessionId: 's2', cwd: '/b/agent-1' });
    office.addMain({ ...base, id: 'x:3', sessionId: 's3', cwd: '/c/projeto' });
    expect(office.get('x:1')).toMatchObject({ name: 'QA', role: 'Qualidade' });
    expect(office.get('x:2')?.name).toBe('QA 2');
    expect(office.get('x:3')?.role).toBe('Agente principal');
    expect(office.get('x:3')?.name).not.toBe('QA');
  });
});
