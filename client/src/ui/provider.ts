// De qual ferramenta é cada coisa (Claude Code ou Codex) e os textos que mudam com ela. Puro (sem DOM): testado em
// ui/provider.test.ts. No protocolo, `provider` ausente quer dizer Claude Code (shared/types.ts); aqui tudo cai nisso.
//
// Identidade visual do Codex (sem logotipo de ninguém): o chip da conta fica "vazado" (fundo escuro, borda e letra na
// cor da conta, cantos em degrau) e, onde há espaço, um selo de texto "Codex" ao lado do nome.
import type { AccountInfo, OfficeSnapshot, Provider } from '../../../shared/types';
import { shortcutHint } from './model';
import { tr } from '../../../shared/i18n';

/** Nome de cada ferramenta como aparece nos textos. */
export const PROVIDER_NAME: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode', grok: 'Grok Build', external: tr('Agente externo') };

/** Ferramenta de um agente, conta, sessão ou pedido (ausente = Claude Code). */
export function providerOf(x: { provider?: Provider } | null | undefined): Provider {
  return x?.provider ?? 'claude';
}

export function isCodex(x: { provider?: Provider } | null | undefined): boolean {
  return x?.provider === 'codex';
}

export function isGemini(x: { provider?: Provider } | null | undefined): boolean {
  return x?.provider === 'gemini';
}

/**
 * O id de conta tem cara de pasta do Codex (".codex", ".codex-trabalho", ".codex~2", "demo:.codex")? Só para quando a
 * conta já não está no snapshot (ex.: histórico, "Meu dia"): com a conta à mão, vale o `provider` dela.
 */
export function looksLikeCodexId(id: string): boolean {
  return /(?:^|[:/\\])\.?codex(?:[-_.~]|$)/i.test(id);
}

/** O id de conta tem cara de pasta do Gemini ou do Antigravity? */
export function looksLikeGeminiId(id: string): boolean {
  return /(?:^|[:/\\])\.?(?:gemini|antigravity)(?:[-_.~]|$)/i.test(id);
}

/** Ferramenta da conta: a do snapshot; sem ela, a dica de quem chamou ou o jeito do id. */
export function accountProvider(account: Pick<AccountInfo, 'provider'> | undefined, fallbackId = '', hint?: Provider): Provider {
  if (account) return providerOf(account);
  if (hint) return hint;
  if (looksLikeCodexId(fallbackId)) return 'codex';
  if (looksLikeGeminiId(fallbackId)) return 'gemini';
  return 'claude';
}

/**
 * Letra do chip de uma conta que não está no snapshot: a primeira letra depois do prefixo da pasta
 * (".claude-conta2" -> "C", ".codex-trabalho" -> "T", ".gemini-work" -> "W"). A pasta padrão do Codex (".codex")
 * vira "X"; a do Gemini (".gemini"), "G"; a do Claude Code, "?" (como antes). Nunca devolve "." nem vazio.
 */
export function fallbackShort(id: string, provider: Provider = accountProvider(undefined, id)): string {
  const rest = id
    .replace(/^.*:/, '')
    .replace(/~\d+$/, '')
    .replace(/^\.?(?:claude|codex|gemini|antigravity)(?=[-_.]|$)[-_.]?/i, '');
  const letter = /[\p{L}\p{N}]/u.exec(rest)?.[0];
  if (letter) return letter.toUpperCase();
  return provider === 'codex' ? 'X' : provider === 'gemini' ? 'G' : '?';
}

/** O selo ("Codex" / "Gemini") ao lado do nome da conta (não repete quando o nome já diz a ferramenta). */
export function showsProviderTag(provider: Provider, accountName = ''): boolean {
  if (provider === 'codex') return !/codex/i.test(accountName);
  if (provider === 'gemini') return !/gemini|antigravity/i.test(accountName);
  return false;
}

/** Rótulo do chip da conta (dica e leitores de tela): "Conta C (dev@x.com)", "Codex · plano Team", "Gemini". */
export function accountChipLabel(account: Pick<AccountInfo, 'name' | 'email' | 'plan' | 'provider'> | undefined, fallbackId: string, provider: Provider): string {
  if (!account) {
    const suffix = provider === 'codex' ? ' · Codex' : provider === 'gemini' ? ' · Gemini' : '';
    return fallbackId ? `${fallbackId}${suffix}` : tr('Conta desconhecida');
  }
  if (provider !== 'codex' && provider !== 'gemini') return `${account.name}${account.email ? ` (${account.email})` : ''}`;
  const label = PROVIDER_NAME[provider];
  const tag = showsProviderTag(provider, account.name) ? ` · ${label}` : '';
  return `${account.name}${tag}${account.plan ? tr(' · plano {0}', [account.plan]) : ''}`;
}

/**
 * Texto do escritório vazio. Os atalhos ("atalhos c ou d") são só das contas do Claude Code, que vêm de aliases do
 * shell (a letra de uma conta do Codex ou do Grok Build não é um atalho); o Codex e o Grok Build só entram quando há
 * uma conta deles. A conta do OpenCode não tem atalho e fica de fora.
 */
export function emptyOfficeHint(accounts: readonly Pick<AccountInfo, 'short' | 'provider'>[]): string {
  const keys = shortcutHint(accounts.filter((a) => !isCodex(a) && !isGemini(a) && a.provider !== 'opencode' && a.provider !== 'grok'));
  const codex = accounts.some(isCodex);
  const gemini = accounts.some(isGemini);
  const grok = accounts.some((a) => a.provider === 'grok');
  const atalhos = keys ? ` (${keys})` : '';
  if (grok && codex && gemini) return tr('Abra o Claude Code{0}, o Codex, o Gemini ou o Grok Build em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (grok && gemini) return tr('Abra o Claude Code{0}, o Gemini ou o Grok Build em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (grok && codex) return tr('Abra o Claude Code{0}, o Codex ou o Grok Build em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (grok) return tr('Abra o Claude Code{0} ou o Grok Build em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (codex && gemini) return tr('Abra o Claude Code{0}, o Codex ou o Gemini em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (gemini) return tr('Abra o Claude Code{0} ou o Gemini em qualquer projeto e veja seu agente chegar.', [atalhos]);
  if (codex) return tr('Abra o Claude Code{0} ou o Codex em qualquer projeto e veja seu agente chegar.', [atalhos]);
  return tr('Abra o Claude Code em qualquer projeto{0} e veja seu agente chegar.', [atalhos]);
}

/**
 * Algum pedido do hook do Codex esperando: o prazo é curto e o cartão conta os segundos (relógio de 1 s). O pedido do
 * canal paralelo (`mode: 'parallel'`) não conta: não tem prazo nem contador.
 */
export function hasCodexPermission(snap: Pick<OfficeSnapshot, 'agents'> | null): boolean {
  return !!snap?.agents.some((a) => a.permission && isCodex(a.permission) && a.permission.mode !== 'parallel' && a.status !== 'offline' && a.status !== 'done');
}

/** Como ver o Codex ao vivo e aprovar pelo escritório (gaveta de um agente do Codex e ajuda). */
export const CODEX_LIVE_HINT = tr(
  'Para ver o Codex ao vivo: `npm run codex:install` e aprove os hooks em `/hooks` no Codex. Eles também trazem para cá as aprovações do app, do VS Code e da CLI fora do daemon; o `codex` do terminal ligado ao daemon aprova por aqui sem eles, com o Habblaud no modo Node e o terminal do Habblaud ligado (no Docker, vale o hook).',
);

/** Políticas de aprovação do Codex (`approval_policy`), quando o servidor as manda no lugar do modo de permissão. */
const CODEX_APPROVALS: Record<string, string> = {
  untrusted: tr('Pergunta antes de quase tudo'),
  'on-request': tr('Pergunta quando precisa'),
  'on-failure': tr('Pergunta quando um comando falha'),
  never: tr('Nunca pergunta'),
};

/** Aprovação de um agente do Codex em português (valor desconhecido passa como veio). */
export function codexApprovalLabel(policy: string | undefined): string {
  if (!policy) return '—';
  return CODEX_APPROVALS[policy] ?? policy;
}
