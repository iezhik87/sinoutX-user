// Conservative gates shared by chat, background extraction and consolidation.
// A negative signal takes precedence over a positive personal cue.
const optOut = /(?:не (?:надо |нужно |трэба )?(?:запоминай|запоминать|запомни|запамінай|сохраняй|сохранять|захоўвай|записывай)|забудь|забудзь|do(?:n['’]t| not) (?:remember|save|store)|\bforget\b)/iu
const quoted = /(?:переслано от|пераслана ад|forwarded from|(?:^|\n)\s*>|\[\d\d?\.\d\d?\.\d{4}|\x60{3}|(?:^|\n)[^:\n]{1,40}:\s*[«“"])/iu
const secret = /(?:парол|токен|ключ api|api[-_ ]?(?:key|ключ)|password|private key|bearer\s|секретный ключ|код подтверждения|одноразовый код|код из смс|одноразовый пароль|sk-[\w-]{12,})/iu
const sensitive = /(?:номер карты|диагноз|зарплат|заработн(?:ая|ой) плат|credit card|diagnosis|salary)/iu
const temporary = /(?:^|[^\p{L}])(?:сегодня|завтра|вчера|сейчас|пока|на этот раз|в этот раз|временно|на этой неделе|на следующей неделе|на выходных|на днях|в ближайшее время|сёння|заўтра|учора|зараз|часова|today|tomorrow|yesterday|right now|currently|temporarily|this (?:time|week)|for now)(?!\p{L})/iu
const planning = /(?:напомни(?:ть| мне)?|нагадай|дедлайн|срок задачи|задача (?:закрыта|выполнена|отменена)|(?:закрыл|выполнил) задач|день рождения|дата рождения|встреча (?:в|на)|\b(?:remind me|deadline|birthday|task (?:completed|closed)|meeting at)\b|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{4}-\d\d-\d\d)/iu
const project = /(?:работаю над|працую над|у нас в команде|в нашем приложении|проект|праект|репозитори|рэпазіторы|кодова[яй] баз|для этого сервиса|решили (?:использовать|выбрать)|\b(?:projects?|repository|codebase|repo|we decided)\b)/iu
const personal = /^(?:меня зовут|мяне завуць|я родом из|я родам з|у меня есть|у мяне ёсць|у меня (?:двое|трое|четверо)|у мяне (?:двое|трое)|i have|i am from|называй меня|называй мяне|я по профессии|(?:я )?(?:живу в|жыву [уў]|предпочитаю|аддаю перавагу|люблю|работаю|працую|увлекаюсь)|мне нравится|мне падабаецца|мне удобнее|мне зручней|мо[йяеё] (?:город|имя|часовой пояс|профессия|родной язык|любимая|любимый|любимое)|мой (?:горад|часавы пояс)|my (?:name|timezone|time zone|job|native language) is|call me|i (?:live in|prefer|love|work as|work at))\s+/iu
const explicit = /(?:запомни(?!\p{L})|запомні(?!\p{L})|запомніць|называй меня|называй мяне|всегда отвечай|заўсёды адказвай|\b(?:remember|call me|always reply)\b)/iu

export function excludedSource(text: string) {
  return optOut.test(text) || quoted.test(text) || secret.test(text)
}

export function unsuitableMemory(text: string, target: 'personal' | 'project') {
  if (excludedSource(text) || temporary.test(text) || planning.test(text)) return true
  return target === 'personal' ? project.test(text) || sensitive.test(text) : personal.test(text.trim()) && !project.test(text)
}

export function personalCandidates(text: string) {
  if (text.length > 2000 || excludedSource(text) || sensitive.test(text)) return []
  return text.split(/(?<=[.!?;])\s+|\n+/u).map(s => s.trim())
    .filter(s => s.length <= 300 && personal.test(s) && !unsuitableMemory(s,'personal')
      && !/[?«»“”"]|https?:\/\/|(?:если бы|например|допустим|калі б|for example|what if)/iu.test(s))
    .slice(0,5)
}

export function memoryTurn(source: string, automated: boolean, inProject: boolean) {
  const excluded = excludedSource(source)
  const blocked = automated || excluded || sensitive.test(source)
  const candidates = blocked ? [] : personalCandidates(source)
  const transient = temporary.test(source) || planning.test(source)
  const requested = explicit.test(source) && !transient && !/\?\s*$/u.test(source)
  const aboutProject = project.test(source)
  return {
    noProjectWrite: excluded || (transient && !aboutProject),
    requested,
    candidates: inProject ? [] : candidates,
    personal: !blocked && (requested || (!inProject && candidates.length > 0)),
    personalOnly: !aboutProject && (candidates.length > 0 || requested || sensitive.test(source)),
    projectOnly: aboutProject && !candidates.length,
    written: false,
  }
}

export function selectedFacts(candidates: string[], selected: unknown) {
  if (!Array.isArray(selected)) return []
  return candidates.filter((_, i) => selected.includes(i))
}
