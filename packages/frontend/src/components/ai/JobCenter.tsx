import {useState} from 'react'
import {Link} from 'react-router-dom'
import {useMutation,useQuery} from '@tanstack/react-query'
import {ArrowLeft,ArrowUpRight,CheckCircle2,ChevronDown,Clock,Folder,Loader2,MessageSquare,RefreshCw,Square,XCircle} from 'lucide-react'
import {api,type BackgroundJob} from '@/api/client'
import {useLanguageStore} from '@/stores/languageStore'
import {getIntlLocale} from '@/i18n/dateLocale'
import type {Localized} from '@/i18n'
import {cn} from '@/lib/utils'

const ru={
  attention:'Требует внимания',reviewed:'Проверка второй моделью',local:'Автопроверка',
  title:'Мои поручения',back:'Ассистент',all:'Все',active:'В работе',done:'Готово',failed:'С ошибкой',cancelled:'Остановлено',
  queued:'В очереди',running:'Выполняется',stopping:'Останавливаю…',stop:'Остановить',retry:'Обновить',
  error:'Не удалось загрузить поручения',stopError:'Не удалось остановить поручение',empty:'Здесь пока нет поручений',
  hint:'Введите запрос в чате и выберите «В фоне».',open:'Открыть чат',general:'Общий чат',attempts:'Попытки',
  charge:'Списано',own:'Свой ключ · оценка',unknown:'Нет данных о расходах',tokens:'Токены',calls:'Вызовы ИИ',
  prev:'Назад',next:'Далее',loading:'Загрузка…',result:'Ответ',steps:'Шаги',noPrice:'Цена неизвестна',
}
const labels:Localized<typeof ru>={
  ru,
  en:{
    attention:'Needs attention',reviewed:'Second model review',local:'Automatic checks',
    title:'My jobs',back:'Assistant',all:'All',active:'Active',done:'Completed',failed:'Failed',cancelled:'Stopped',
    queued:'Queued',running:'Running',stopping:'Stopping…',stop:'Stop',retry:'Refresh',
    error:'Could not load jobs',stopError:'Could not stop the job',empty:'No jobs here yet',
    hint:'Enter a request in chat and choose “Background”.',open:'Open chat',general:'General chat',attempts:'Attempts',
    charge:'Charged',own:'Own key · estimate',unknown:'No cost data',tokens:'Tokens',calls:'AI calls',
    prev:'Previous',next:'Next',loading:'Loading…',result:'Answer',steps:'Steps',noPrice:'Price unknown',
  },
  be:{
    attention:'Патрабуе ўвагі',reviewed:'Праверка другой мадэллю',local:'Аўтаправерка',
    title:'Мае даручэнні',back:'Асістэнт',all:'Усе',active:'У працы',done:'Гатова',failed:'З памылкай',cancelled:'Спынена',
    queued:'У чарзе',running:'Выконваецца',stopping:'Спыняю…',stop:'Спыніць',retry:'Абнавіць',
    error:'Не ўдалося загрузіць даручэнні',stopError:'Не ўдалося спыніць даручэнне',empty:'Тут пакуль няма даручэнняў',
    hint:'Увядзіце запыт у чаце і выберыце «У фоне».',open:'Адкрыць чат',general:'Агульны чат',attempts:'Спробы',
    charge:'Спісана',own:'Уласны ключ · ацэнка',unknown:'Няма даных пра выдаткі',tokens:'Токены',calls:'Выклікі ШІ',
    prev:'Назад',next:'Далей',loading:'Загрузка…',result:'Адказ',steps:'Крокі',noPrice:'Цана невядомая',
  },
}
const filters=['all','active','done','failed','cancelled'] as const
type Status='done'|'failed'|'cancelled'|'queued'|'running'
type Job=Pick<BackgroundJob,'id'|'attempts'|'steps'|'stopping'>&{
  review?:{model:boolean;attention:boolean}|null
  status:Status;createdAt:string;conversationId:string;question:string;answer:string;projectId:string|null;project?:string
  usage:{managed:boolean;chargedMicroUsd:number;costMicroUsd:number;calls:number;inputTokens:number;outputTokens:number}[]
}
type List={items:Job[];size:number;counts:Partial<Record<Status,number>>}

export function JobCenter({workspaceId}:{workspaceId:string}){
  const language=useLanguageStore(s=>s.language)
  const t=labels[language],locale=getIntlLocale(language)
  const [filter,setFilter]=useState<typeof filters[number]>('all')
  const [page,setPage]=useState(1)
  const list=useQuery({
    queryKey:['ai-jobs',workspaceId,filter,page],
    queryFn:()=>api.get<List>('/ai/jobs',{params:{workspaceId,filter,page}}).then(r=>r.data),
    refetchInterval:q=>q.state.data?.counts.running||q.state.data?.counts.queued?4000:30000,
  })
  const stop=useMutation({
    mutationFn:(id:string)=>api.post('/ai/jobs/'+id+'/stop'),
    onSettled:async()=>{await list.refetch()},
  })
  const data=list.data,c=data?.counts??{}
  const totals={all:Object.values(c).reduce((sum,n)=>sum+n,0),active:(c.queued??0)+(c.running??0),
    done:c.done??0,failed:c.failed??0,cancelled:c.cancelled??0}
  const money=new Intl.NumberFormat(locale,{style:'currency',currency:'USD',maximumFractionDigits:6})
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'})
  return <section className="w-full max-w-4xl mx-auto px-3 sm:px-8 py-6 pb-24 text-slate-100">
    <Link to="/assistant" className="inline-flex items-center gap-2 text-sm text-primary-400"><ArrowLeft size={15}/>{t.back}</Link>
    <div className="flex items-center justify-between my-5">
      <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
      <button className="btn-ghost p-2" title={t.retry} disabled={list.isFetching} onClick={()=>void list.refetch()}>
        <RefreshCw size={16} className={list.isFetching?'animate-spin':''}/>
      </button>
    </div>
    <div className="flex gap-1 flex-wrap mb-5">
      {filters.map(key=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>{setFilter(key);setPage(1)}}
        className={cn('rounded-lg px-3 py-2 text-sm',filter===key?'bg-primary-500/15 text-primary-400 font-medium':'text-slate-400 hover:bg-surface-800')}>
        {t[key]} <span className="text-xs opacity-80">{totals[key]}</span>
      </button>)}
    </div>
    {list.isLoading&&<p role="status">{t.loading}</p>}
    {list.isError&&<p role="alert">{t.error}</p>}
    {stop.isError&&<p role="alert">{t.stopError}</p>}
    {data&&!list.isError&&!data.items.length&&<div className="text-center py-12 rounded-2xl border border-slate-800 bg-surface-900">
      <Clock className="mx-auto mb-4 text-primary-400"/><h2>{t.empty}</h2>
      {!totals.all&&<Link className="inline-block mt-3 text-primary-400 text-sm" to="/assistant">{t.hint}</Link>}
    </div>}
    <div className="space-y-3">{data?.items.map(j=>{
      const active=j.status==='running'||j.status==='queued'
      const Icon=j.status==='done'?CheckCircle2:j.status==='failed'?XCircle:j.status==='running'?Loader2:j.status==='queued'?Clock:Square
      const goals=j.steps.filter(s=>s.goal)
      const href=(j.projectId?'/projects/'+j.projectId+'?item=chat&':'/assistant?')+'conversation='+j.conversationId
      const price=(u:Job['usage'][number])=>u.managed?t.charge+' '+money.format(u.chargedMicroUsd/1e6)
        :t.own+' '+(u.costMicroUsd?money.format(u.costMicroUsd/1e6):t.noPrice)
      return <article key={j.id} className="rounded-2xl border border-slate-800 bg-surface-900 p-4 sm:p-5 shadow-sm">
        <details className="group">
          <summary className="list-none cursor-pointer">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className={cn('flex items-center gap-1.5 font-medium',active?'text-primary-400':j.status==='failed'?'text-red-400':j.status==='done'?'text-emerald-500':'')}>
                <Icon size={15} className={j.status==='running'?'animate-spin':''}/>{active&&j.stopping?t.stopping:t[j.status]}
              </span>
              {j.review?.attention&&<span className="font-medium text-amber-500">⚠ {t.attention}</span>}
              <time dateTime={j.createdAt}>{date.format(new Date(j.createdAt))}</time>
              <ChevronDown size={15} className="ml-auto group-open:rotate-180"/>
            </div>
            <h2 className="my-2 font-medium text-base break-words line-clamp-2 group-open:line-clamp-none">{j.question}</h2>
            <div className="flex gap-x-4 gap-y-2 flex-wrap text-xs text-slate-400">
              <span className="flex gap-1 items-center min-w-0">{j.projectId?<Folder size={14}/>:<MessageSquare size={14}/>}<span className="truncate">{j.project||t.general}</span></span>
              {!!goals.length&&<span>{t.steps} · {goals.filter(s=>s.status==='done').length}/{goals.length}</span>}
              <span>{j.usage.map(price).join(' · ')||t.unknown}</span>
            </div>
          </summary>
          <div className="space-y-2 pt-4 text-sm">
            <p className="text-xs text-slate-400">{t.attempts} · {j.attempts} {j.usage.length>0&&<> · {t.calls} · {j.usage.reduce((n,u)=>n+u.calls,0)} · {t.tokens} · {j.usage.reduce((n,u)=>n+u.inputTokens+u.outputTokens,0).toLocaleString(locale)}</>}</p>
            {j.review&&<p className="text-xs text-slate-400">{t.local}{j.review.model?' · '+t.reviewed:''}</p>}
            {j.steps.map((s,i)=><p key={i} className="break-words">{s.status==='done'?'✓':s.status==='error'?'✕':'○'} {s.goal||s.name}</p>)}
            {j.answer&&<><h3 className="font-medium">{t.result}</h3><p className="whitespace-pre-wrap break-words max-h-64 overflow-auto">{j.answer}</p></>}
          </div>
        </details>
        <div className="mt-3 flex items-center justify-between text-xs">
          <Link to={href} className="inline-flex items-center gap-1 text-primary-400">{t.open}<ArrowUpRight size={14}/></Link>
          {active&&<button className="btn-ghost text-xs" disabled={j.stopping||stop.isPending} onClick={()=>stop.mutate(j.id)}>{t.stop}</button>}
        </div>
      </article>
    })}</div>
    {data&&(page>1||totals[filter]>data.size)&&<div className="flex justify-center items-center gap-4 mt-5 text-sm">
      <button className="btn-ghost" disabled={page<=1} onClick={()=>setPage(page-1)}>{t.prev}</button>
      {page}
      <button className="btn-ghost" disabled={page*data.size>=totals[filter]} onClick={()=>setPage(page+1)}>{t.next}</button>
    </div>}
  </section>
}
