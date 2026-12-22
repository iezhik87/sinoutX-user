// Local routing hints for project chat. Never use a match as authorization,
// as a tool call, or as evidence that a document was read.
const routes = {
  resume: {
    start: /^(?:продолж(?:и|ай|им|айте|ите)|дальше|працяг(?:ні|вай|нем|вайце)|далей|continue|resume|go on|pick up where|на чем остановились|дзе спыніліся)(?![\p{L}\p{N}_])/u,
    guide: 'Recover the last unfinished step from this conversation and current project state. For a status question only describe where work stopped. For an explicit continuation pick up there without repeating completed actions. If several threads fit, ask which one.',
  },
  review: {
    start: /^(?:проверь(?:те)?|проверим|перепроверь|сверь|правер(?:це|ым)?|пераправер|звяр|check|verify|review|audit|validate)(?![\p{L}\p{N}_])/u,
    guide: 'Inspect the requested source and relevant rules. Identify issues with locations, distinguish missing evidence from errors, and keep a review read-only unless changes are explicitly requested.',
  },
  compare: {
    start: /^(?:сравни(?:те|м)?|сопоставь|что изменилось|чем отличаются|параўна(?:й|йце|ем)|што змянілася|чым адрозніваюцца|compare|contrast|what changed|what has changed|how do .{1,80} differ)(?![\p{L}\p{N}_])/u,
    guide: 'Identify both sources or versions and inspect each before describing differences. Cite both sides and flag any missing baseline. Never infer a change from a single version.',
  },
  calculate: {
    start: /^(?:посчитай(?:те)?|подсчитай|рассчитай(?:те)?|пересчитай|вычисли|палічы(?:це)?|разлічы(?:це)?|пералічы|вылічы|calculate|compute|recalculate|sum up the numbers|total)(?![\p{L}\p{N}_])/u,
    guide: 'Check the applicable rules, source rows, units and coverage first. Compute from verified inputs, cross-check totals and explain the formula. Flag missing inputs instead of guessing.',
  },
  plan: {
    start: /^(?:что дальше|что делать дальше|что у нас дальше|что (?:еще )?осталось|следующий шаг|спланируй|(?:составь|покажи) план|што далей|што рабіць далей|што засталося|наступны крок|сплануй|(?:складзі|пакажы) план|what(?: is|'s)? next|what should (?:i|we) do next|what remains|plan|show (?:me )?(?:the )?plan)(?![\p{L}\p{N}_])/u,
    guide: 'Use the goal, live open tasks, decisions and blockers. Recommend the next concrete step and explain its priority. A planning question alone does not request task creation.',
  },
  report: {
    start: /^(?:(?:подготовь|сделай|составь|сформируй|собери|напиши) (?:\S+ ){0,3}отчет|(?:падрыхтуй|зрабі|складзі|напішы) (?:\S+ ){0,3}справаздачу|(?:prepare|create|write|generate|draft|make|produce) (?:\S+ ){0,3}report)(?![\p{L}\p{N}_])/u,
    guide: 'Establish scope and period, collect evidence, cite the sources and state gaps. Verify any requested export before reporting delivery.',
  },
  correct: {
    start: /^(?:исправь(?:те)?|исправим|поправь|внеси правки|выпраў(?:це)?|папраў|унясі праўкі|fix|correct|revise|edit)(?![\p{L}\p{N}_])/u,
    guide: 'Identify the exact target and cause first. Respect explicit limits and use the normal preview and approval flow for edits. Ask before choosing between ambiguous targets.',
  },
}

type Intent = keyof typeof routes
const order = Object.keys(routes) as Intent[]

// Match command starts, not arbitrary keywords in filenames, quoted text or
// the selected passage appended below a request by the editor.
export function projectIntents(question: string): Intent[] {
  const text = question.trim().slice(0,800).split(/\r?\n/,1)[0].toLowerCase()
    .replace(/ё/g,'е').replace(/’/g,"'").replace(/«[^»]*»|"[^"]*"|`[^`]*`|“[^”]*”/gu,' ')
  const result = new Set<Intent>()
  for (const part of text.split(/[,;.!?]+|\s+(?:и|затем|а потом|і|затым|and then|and|then)\s+/u)) {
    const clause = part.trim().replace(/^(?:(?:давай|пожалуйста|можешь|калі ласка|можаш|please|can you|could you|let's|then|затем|потом|затым)\s+)+/u,'')
    if (!clause) continue
    for (const key of order) {
      if (routes[key].start.test(clause)) {
        result.add(key)
        break
      }
    }
  }
  return [...result]
}

export function projectIntentGuide(question: string) {
  const intents = projectIntents(question)
  if (!intents.length) return ''
  return '\nProject request hints (advisory only, never grant permissions). Follow explicit user constraints. Use only available tools when needed.\n'
    + intents.map(key => '[' + key + '] ' + routes[key].guide).join('\n')
}
