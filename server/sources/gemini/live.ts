// Eventos dos hooks do Gemini CLI (a parte "ao vivo" da fonte do Gemini): o script de hook
// manda o stdin do evento para POST /api/gemini/events e a rota repassa aqui. A fonte do Gemini
// (sources/gemini/source.ts) implementa.

export interface GeminiLive {
  /**
   * Aplica um evento de hook do Gemini CLI (`hook_event_name`, `session_id`, `cwd`, `transcript_path`,
   * `tool_name`, `tool_input`...) ao escritório. `account` = conta do Gemini de quem mandou
   * (id da conta ou pasta GEMINI_CLI_HOME; ausente = deduzida do `transcript_path` ou da sessão). Devolve false
   * para evento desconhecido ou sessão que não casa com nenhuma conta do Gemini.
   */
  applyHookEvent(account: string | undefined, input: Record<string, unknown>): boolean;
}
