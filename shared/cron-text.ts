// Como uma rotina se repete, em texto, a partir da expressão cron de cinco campos (Agenda, modo equipe). Só os formatos
// comuns: minuto e hora fixos, dia do mês, mês e dia da semana simples. Fora disso, undefined (a página mostra só o
// próximo horário).
import { tr } from './i18n';

const NUM = /^\d{1,2}$/;
const days = () => [tr('domingo'), tr('segunda'), tr('terça'), tr('quarta'), tr('quinta'), tr('sexta'), tr('sábado')];

function weekdays(field: string): string | undefined {
  if (field === '1-5') return tr('dias úteis');
  const names = days();
  const list: string[] = [];
  for (const part of field.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range && Number(range[1]) < Number(range[2]) && Number(range[2]) <= 7) for (let d = Number(range[1]); d <= Number(range[2]); d++) list.push(names[d % 7]);
    else if (/^\d$/.test(part) && Number(part) <= 7) list.push(names[Number(part) % 7]);
    else return undefined;
  }
  return list.join(', ');
}

export function cronText(cron: string | undefined): string | undefined {
  const f = cron?.trim().split(/\s+/);
  if (!f || f.length !== 5) return undefined;
  const [min, hour, dom, month, dow] = f;
  if (!NUM.test(min) || !NUM.test(hour) || Number(min) > 59 || Number(hour) > 23) return undefined;
  const at = Number(min) ? `${Number(hour)}h${min.padStart(2, '0')}` : `${Number(hour)}h`;
  if (dom === '*' && month === '*') {
    if (dow === '*') return tr('todo dia às {0}', [at]);
    const w = weekdays(dow);
    return w ? tr('{0} às {1}', [w, at]) : undefined;
  }
  if (dow !== '*') return undefined;
  if (month === '*' && NUM.test(dom)) return tr('todo dia {0} às {1}', [Number(dom), at]);
  const range = /^(\d{1,2})-(\d{1,2})$/.exec(dom);
  if (month === '*' && range) return tr('dias {0} a {1} de cada mês às {2}', [Number(range[1]), Number(range[2]), at]);
  if (NUM.test(dom) && NUM.test(month)) return tr('todo ano em {0}/{1} às {2}', [dom.padStart(2, '0'), month.padStart(2, '0'), at]);
  return undefined;
}
