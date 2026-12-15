// Eventos dos hooks do Codex (a parte "ao vivo" da fonte do Codex): o script de hook manda o stdin do evento para
// POST /api/codex/events e a rota repassa aqui; o uso do plano que o hook leu no próprio Codex chega por
// POST /api/codex/usage. A fonte do Codex (sources/codex/source.ts) implementa.

export interface CodexLive {
  /**
   * Aplica um evento de hook do Codex (o stdin dele: `hook_event_name`, `session_id`, `agent_id`, `cwd`,
   * `tool_name`, `tool_use_id`, `tool_input`, `transcript_path`...) ao escritório. `account` = conta do Codex de
   * quem mandou (id da conta ou a pasta CODEX_HOME; ausente = deduzida do `transcript_path` ou do thread). Devolve
   * false para evento desconhecido ou sessão que não casa com nenhuma conta do Codex. `launchedBy` = a sessão (do
   * Claude Code) que lançou este Codex: o principal entra na sala dela.
   */
  applyHookEvent(account: string | undefined, input: Record<string, unknown>, launchedBy?: string): boolean;
  /**
   * Uso do plano que o hook leu no app-server do Codex (account/rateLimits/read), no formato `rate_limits` dos
   * rollouts: vale como uma leitura de agora. `account` como no applyHookEvent. Devolve false se não casou com nenhuma
   * conta ou não trouxe janela nenhuma.
   */
  applyUsage?(account: string | undefined, rateLimits: Record<string, unknown>): boolean;
}
