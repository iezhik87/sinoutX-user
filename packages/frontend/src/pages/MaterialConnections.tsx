import { MaterialReview } from './MaterialReview'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api } from '@/api/client'
import { Modal } from '@/components/common/Modal'

type Item = {
  id: string
  type: 'page' | 'file' | 'task' | 'decision'
  relation: string
  title: string
  reason?: string
  changedSinceReview?: boolean
  pageChangedSinceDecision?: boolean
  via?: string
}
type Connections = { subject: { title: string }; items: Item[]; partial: boolean }

type Suggestions = {
  mode: 'unavailable' | 'empty' | 'words' | 'semantic'
  compared: number
  partial: boolean
  items: { id: string; title: string; type: 'file' | 'page'; excerpt: string }[]
}

export function MaterialConnections({ canSuggest, root, item, close, ask, l }: {
  canSuggest: boolean
  root: string
  item: string
  close: () => void
  ask?: (draft: string) => void
  l: (ru: string, en: string, be: string) => string
}) {
  const params = { type: item.startsWith('f-') ? 'file' : 'page', itemId: item.slice(2) }
  const search = useMutation({
    mutationFn: () => api.post<Suggestions>(root + '/connections/suggest', params).then(r => r.data),
    retry: false,
  })
  const client = useQueryClient()
  const [saved, setSaved] = useState<Record<string,string>>({})
  const change = useMutation({
    retry: false,
    mutationFn: async ({type,id}: Suggestions['items'][number]) => {
      const linkId = saved[type + id]
      if (linkId) {
        await api.delete(root + '/connections/' + linkId)
        return undefined
      }
      const result = await api.post<{linkId?:string}>(root + '/connections/confirm', {
        source: { type: params.type, id: params.itemId }, target: { type, id },
      })
      return result.data.linkId ?? ''
    },
    onSuccess: async (linkId, row) => {
      setSaved(previous => {
        const next = { ...previous }
        if (linkId === undefined) delete next[row.type + row.id]
        else next[row.type + row.id] = linkId
        return next
      })
      await Promise.all([
        client.invalidateQueries({ queryKey: ['connections', root] }),
        client.invalidateQueries({ queryKey: ['graph'] }),
      ])
    },
  })
  const matches = search.data
  const { data, isError, refetch } = useQuery({
    queryKey: ['connections', root, item],
    queryFn: () => api.get<Connections>(root + '/connections', {
      params,
    }).then(r => r.data),
    retry: false, gcTime: 0, refetchOnMount: 'always',
  })
  const labels: Record<string, string> = {
    dependent: l('Зависит от материала','Depends on this material','Залежыць ад матэрыялу'),
    requires: l('Нужен для материала','Required by this material','Патрэбны для матэрыялу'),
    references: l('Ссылка из материала','Linked from this material','Спасылка з матэрыялу'),
    referencedBy: l('Ссылается на материал','Links to this material','Спасылаецца на матэрыял'),
    related: l('Связано','Related','Звязана'),
    attached: l('Вложение','Attachment','Укладанне'),
    parent: l('Страница с файлом','Containing page','Старонка з файлам'),
    task: l('Открытая задача','Open task','Адкрытая задача'),
    decision: l('Решение','Decision','Рашэнне'),
  }
  function review() {
    close()
    ask?.(l(
      'Проверь связи этого материала. Что нужно перепроверить перед изменением? Отдели прямые зависимости от косвенных связей. Ничего не меняй.',
      'Check the links of this material. What should I review before editing? Separate direct dependencies from indirect links. Make no changes.',
      'Правер сувязі гэтага матэрыялу. Што трэба пераправерыць перад зменай? Аддзялі прамыя залежнасці ад ускосных сувязяў. Нічога не змяняй.'
    ))
  }
  return <Modal open title={l('Связи в проекте','Project links','Сувязі ў праекце')} onClose={close} className="max-w-xl">
    {isError ? <button className="btn-ghost" onClick={() => void refetch()}>
      {l('Не удалось загрузить. Повторить','Could not load. Retry','Не ўдалося загрузіць. Паўтарыць')}
    </button> : !data ? '…' : <div className="flex flex-col gap-3 text-sm break-words">
      <strong>{data.subject.title}</strong>
      {!data.items.length && <p>{l('Видимых связей не найдено','No visible links found','Бачных сувязяў не знойдзена')}</p>}
      <ul className="max-h-[48vh] overflow-y-auto">
        {data.items.map(row => <li key={row.type + row.id} className="py-2">
          <div className="text-xs opacity-75">{labels[row.relation]}
            {row.via != null && ' · ' + l('через','via','праз') + ' ' + row.via}
          </div>
          {row.changedSinceReview&&<p className="text-xs font-semibold">{l(
            'После сверки изменился один из документов','A document changed since review','Пасля праверкі змяніўся адзін з дакументаў')}</p>}
          {row.pageChangedSinceDecision&&<p className="text-xs font-semibold">{l(
            'Страница обновлена после решения','Page updated since this decision','Старонка абноўлена пасля рашэння')}</p>}
          {row.type === 'decision' ? <><strong>{row.title}</strong><p>{row.reason}</p></> :
            <Link className="underline underline-offset-2" onClick={close}
              to={root + '?item=' + (row.type === 'task' ? 'tasks&taskId=' : row.type === 'file' ? 'f-' : 'p-') + row.id}>
              {row.title}
            </Link>}
        </li>)}
      </ul>
      {data.partial && <p>{l('Показана часть связей','Some links are omitted','Паказана частка сувязяў')}</p>}
      {canSuggest && <MaterialReview root={root} params={params} close={close} l={l}/>}
      {ask && <button className="btn-primary self-start" onClick={review}>
        {l('Спросить ИИ, что проверить','Ask AI what to review','Спытаць ШІ, што праверыць')}
      </button>}
      {canSuggest && <section className="border-t border-current/15 pt-3 flex flex-col gap-2">
        <strong>{l('Похожие материалы','Similar materials','Падобныя матэрыялы')}</strong>
        {!matches && <>
          <p className="text-xs opacity-80">{l(
            'Фрагменты текстов получит настроенный провайдер. Возможна плата за запрос.',
            'Your configured provider will receive text excerpts and may charge for this request.',
            'Наладжаны правайдар атрымае ўрыўкі тэкстаў. За запыт можа спаганяцца плата.'
          )}</p>
          <button className="btn-ghost self-start" disabled={search.isPending} onClick={() => search.mutate()}>
            {search.isPending ? l('Сравниваю…','Comparing…','Параўноўваю…') : l('Найти похожие','Find similar','Знайсці падобныя')}
          </button>
          {search.isError && <p role="alert">{l('Ошибка сравнения','Comparison failed','Памылка параўнання')}</p>}
        </>}
        {matches && (matches.mode === 'unavailable' ?
          <p>{l('Текст пока недоступен для сравнения','Text is not available yet','Тэкст пакуль недаступны для параўнання')}</p> :
          matches.mode === 'empty' ? <p>{l('Нет других текстов для сравнения','No other texts to compare','Няма іншых тэкстаў для параўнання')}</p> :
          <>
            <p className="text-xs opacity-80">
              {matches.mode === 'semantic' ? l('По смыслу','By meaning','Паводле сэнсу') : l('По общим словам','Shared words','Паводле агульных слоў')}
              {' · '}{l('Сравнено','Compared','Параўнана')} {matches.compared}
              {matches.partial && ' · ' + l('только недавние','recent only','толькі нядаўнія')}
            </p>
            {!matches.items.length && <p>{l('Совпадений не найдено','No matches found','Супадзенняў няма')}</p>}
            {change.isError && <p role="alert">{l('Не удалось изменить связь. Попробуйте ещё раз.',
              'Could not update the link. Try again.', 'Не ўдалося змяніць сувязь. Паспрабуйце яшчэ раз.')}</p>}
            {matches.items.map(row => {
              const key = row.type + row.id
              const linked = key in saved
              return <div className="flex flex-wrap items-center gap-2 py-1" key={key}>
                <Link className="flex-1 min-w-[10rem]" onClick={close}
                  to={root + '?item=' + (row.type === 'file' ? 'f-' : 'p-') + row.id}>
                  <span className="underline underline-offset-2">{row.title}</span>
                  {!linked && <p className="text-xs opacity-80 mt-1">{row.excerpt}</p>}
                </Link>
                {linked && <span role="status" className="text-xs">{l('Связано','Linked','Звязана')}</span>}
                {(!linked || saved[key]) && <button className="btn-ghost" disabled={change.isPending}
                  onClick={() => change.mutate(row)}>
                  {linked ? l('Отменить','Undo','Адмяніць') : l('Связать','Link','Звязаць')}
                </button>}
              </div>
            })}
          </>)}
      </section>}
    </div>}
  </Modal>
}
