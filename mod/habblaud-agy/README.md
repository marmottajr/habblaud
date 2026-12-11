# habblaud-agy — o Antigravity CLI (Gemini) no escritório

Hook do Habblaud para o `agy`, o Antigravity CLI do Google (o sucessor do Gemini CLI). Cada sessão do `agy` aparece
no escritório como um agente da conta **Gemini**, na sala da pasta do projeto, e mostra a instrução, as ferramentas
que usa e quando terminou o turno. Entra pela rota dos agentes externos (`POST /api/external/events`); o que cada
evento do `agy` vira está no comentário do início de [`hook.mjs`](hook.mjs).

Se o `agy` foi lançado por uma sessão do Claude Code (um `agy -p` rodado por ela), o personagem entra na sala dessa
sessão, não na da pasta.

O cartão de uso da conta **Gemini** mostra as janelas de 5 h e da semana dos modelos Gemini, lidas do `agy usage`. O
hook roda essa leitura em segundo plano quando uma sessão começa e quando um turno termina, no máximo uma vez a cada
5 minutos. Para ler na hora: `node "C:/Users/<você>/.habblaud/habblaud-agy/hook.mjs" --usage`.

## Instalação (Windows)

1. Copie `hook.mjs` para uma pasta fora do repositório, por exemplo `%USERPROFILE%\.habblaud\habblaud-agy\hook.mjs`.
2. Acrescente este hook nomeado em `%USERPROFILE%\.gemini\config\hooks.json` (o arquivo global do `agy`; crie se não
   existir). Para valer só num projeto, use `<projeto>\.agents\hooks.json`.

```json
{
  "habblaud": {
    "SessionStart": [{ "type": "command", "command": "node \"C:/Users/<você>/.habblaud/habblaud-agy/hook.mjs\"", "timeout": 5 }],
    "PreInvocation": [{ "type": "command", "command": "node \"C:/Users/<você>/.habblaud/habblaud-agy/hook.mjs\"", "timeout": 5 }],
    "PostToolUse": [
      { "matcher": "*", "hooks": [{ "type": "command", "command": "node \"C:/Users/<você>/.habblaud/habblaud-agy/hook.mjs\"", "timeout": 5 }] }
    ],
    "Stop": [{ "type": "command", "command": "node \"C:/Users/<você>/.habblaud/habblaud-agy/hook.mjs\"", "timeout": 5 }]
  }
}
```

3. Abra uma sessão nova do `agy` (a que já estava aberta não lê o arquivo de novo).

Para tirar, apague o bloco `"habblaud"` do `hooks.json` (ou ponha `"enabled": false` nele).

## Limites

- **Não use `PreToolUse`.** Nesse evento o `agy` lê a saída do hook como decisão de permissão: no `agy` 1.5.27 a
  resposta `{}` foi lida como recusa e a ferramenta não rodou.
- **O `agy` não avisa quando a sessão fecha.** O personagem de uma sessão aberta por você sai depois de 30 minutos
  sem eventos (`HABBLAUD_EXTERNAL_TTL`) e volta na próxima instrução. O de um `agy` lançado por uma sessão do Claude
  Code (um `agy -p`, que fecha no fim do turno) sai assim que o turno termina.
- **A conta do Google não aparece pelo e-mail.** O `agy` não manda a conta para os hooks; todas as sessões ficam na
  conta "Gemini".
- **O cartão mostra só a cota dos modelos Gemini.** O plano do Google tem uma segunda cota, "Claude and GPT models"
  (os modelos da Anthropic e da OpenAI pelo `agy`), que o `agy usage` também lista e o cartão não mostra.
- Sem sessão do `agy` rodando, os números envelhecem: o cartão mostra a idade da última leitura.
- O hook roda a cada chamada ao modelo (`PreInvocation`) e a cada ferramenta (`PostToolUse`), e o `agy` espera ele
  terminar: o POST ao Habblaud tem prazo de 1,5 s, e com o Habblaud fora do ar o hook sai na hora.
