// Contexto ocupado por agente (AgentInfo.context): a linha "Contexto" da gaveta e a barrinha do cartão na lista
// lateral. Só agentes principais do Claude Code; as outras fontes não informam o contexto. Sem a janela informada
// pelo Claude Code, só os tokens: nada de porcentagem chutada pelo modelo (o mesmo modelo pode ter janelas diferentes).
import type { AgentInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { formatTokens } from './format';
import { providerOf } from './provider';

/** Faixa de cor da barrinha: verde até 60%, âmbar até 85%, vermelho acima (perto de compactar). */
export type ContextLevel = 'ok' | 'warn' | 'crit';

export interface ContextView {
  tokens: number;
  /** Ausente = janela desconhecida: sem porcentagem e sem barrinha. */
  window?: number;
  /** 0–100, arredondado. */
  pct?: number;
  level?: ContextLevel;
  /** "154 k de 200 k (77%)" ou só "154 k". */
  text: string;
}

export function contextLevel(pct: number): ContextLevel {
  if (pct > 85) return 'crit';
  if (pct > 60) return 'warn';
  return 'ok';
}

/** O que mostrar do contexto do agente, ou null (desligado, sem dado, subagente ou outra ferramenta). */
export function contextView(a: Pick<AgentInfo, 'kind' | 'provider' | 'context'>, enabled = true): ContextView | null {
  const c = a.context;
  if (!enabled || !c || a.kind !== 'main' || providerOf(a) !== 'claude') return null;
  if (!Number.isFinite(c.tokens) || c.tokens < 0) return null;
  const tokens = Math.round(c.tokens);
  const window = c.window !== undefined && Number.isFinite(c.window) && c.window > 0 ? c.window : undefined;
  if (window === undefined) return { tokens, text: formatTokens(tokens) };
  const pct = Math.round(Math.min(100, (tokens / window) * 100));
  return { tokens, window, pct, level: contextLevel(pct), text: tr('{0} de {1} ({2}%)', [formatTokens(tokens), formatTokens(window), pct]) };
}
