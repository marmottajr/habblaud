// Liga a conta do Paperclip de uma pessoa ao escritório da equipe (specs/002-acoes-equipe/quickstart.md): a pessoa
// aprova no navegador, logada na conta dela, e a chave vai para um arquivo (modo 600). Roda no servidor, como o usuário
// do serviço:
//
//   npx tsx scripts/paperclip-link.ts <email-no-paperclip> <arquivo-da-chave> [url-do-paperclip] [dias]
import { chmodSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tr } from '../shared/i18n';

const WAIT_MS = 2_000;
const WAIT_MAX = 300;

export interface LinkOptions {
  email: string;
  out: string;
  base: string;
  days: number;
  log: (line: string) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
}

type Rec = Record<string, unknown>;

export async function link(o: LinkOptions): Promise<{ expiresAt: string }> {
  const doFetch = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const call = async (path: string, key?: string, body?: unknown) => {
    const res = await doFetch(`${o.base}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    return { status: res.status, data: ((await res.json().catch(() => undefined)) ?? {}) as Rec };
  };
  const ok = async (path: string, key?: string, body?: unknown): Promise<Rec> => {
    const r = await call(path, key, body);
    if (r.status >= 300) throw new Error(tr('o Paperclip recusou a ação (HTTP {0})', [r.status]));
    return r.data;
  };
  const revoke = async (key: string) => {
    const r = await call('/cli-auth/revoke-current', key, {}).catch(() => undefined);
    if (!r || r.status >= 300) o.log(tr('Atenção: uma chave não foi revogada; revogue em Paperclip, na conta que aprovou.'));
  };

  const c = await ok('/cli-auth/challenges', undefined, { command: 'habblaud office link', clientName: 'habblaud office' });
  const temp = String(c.boardApiToken);
  o.log(tr('Abra logado como {0} e aprove (vale 10 minutos):', [o.email]));
  o.log(String(c.approvalUrl));

  // A provisória passa a valer quando a pessoa aprova, mesmo que a consulta não chegue aqui: sai revogada de qualquer
  // jeito (menos quando o Paperclip diz que o pedido morreu). A definitiva sai revogada se algo falhar.
  let status = 'pending';
  let key: string | undefined;
  let made = false;
  const tmp = `${o.out}.${process.pid}.tmp`;
  try {
    for (let i = 0; i < WAIT_MAX && status === 'pending'; i++) {
      await sleep(WAIT_MS);
      status = String((await call(`/cli-auth/challenges/${encodeURIComponent(String(c.id))}?token=${encodeURIComponent(String(c.token))}`).catch(() => undefined))?.data.status ?? 'pending');
    }
    if (status !== 'approved') throw new Error(tr('Não aprovado ({0}).', [status]));
    const me = await ok('/cli-auth/me', temp);
    if ((me.user as Rec | undefined)?.email !== o.email) throw new Error(tr('Aprovado por outra conta; nada foi gravado.'));
    const companies = me.companyIds as unknown[] | undefined;
    if (companies?.length !== 1) throw new Error(tr('A conta precisa participar de exatamente uma empresa.'));
    const expiresAt = new Date(Date.now() + o.days * 86_400_000).toISOString();
    // Restrita a uma empresa (campo companyId): assim a chave nunca leva o poder de administrador da instância.
    key = String((await ok('/board-api-keys', temp, { name: 'escritorio', companyId: companies[0], expiresAt })).token);
    // Uma chave restrita não administra outras chaves: a recusa confirma que a restrição valeu.
    const admin = (await ok('/cli-auth/me', key)).isInstanceAdmin;
    if (admin !== false || (await call('/board-api-keys', key)).status !== 403) throw new Error(tr('A chave saiu sem restrição; nada foi gravado.'));
    // Arquivo novo (600) e troca de uma vez: um arquivo antigo com outra permissão não fica com a chave.
    writeFileSync(tmp, `${key}\n`, { mode: 0o600, flag: 'wx' });
    made = true;
    chmodSync(tmp, 0o600);
    renameSync(tmp, o.out);
    return { expiresAt };
  } catch (e) {
    if (key) await revoke(key);
    if (made) rmSync(tmp, { force: true });
    throw e;
  } finally {
    if (status === 'approved' || status === 'pending') await revoke(temp);
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const [email, out, base = 'http://127.0.0.1:3100', days = '365'] = process.argv.slice(2);
  if (!email || !out || !(Number(days) > 0)) {
    console.error(tr('Uso: npx tsx scripts/paperclip-link.ts <email-no-paperclip> <arquivo-da-chave> [url] [dias]'));
    process.exit(1);
  }
  link({ email, out, base: base.replace(/\/+$/, ''), days: Number(days), log: (l) => console.log(l) })
    .then((r) => console.log(tr('Chave gravada em {0} (vence em {1}). Falta pôr "paperclipKey" na ACL.', [out, r.expiresAt])))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    });
}
