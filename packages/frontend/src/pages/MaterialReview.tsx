import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'

import { api } from '@/api/client'

type Row = {
  title:string; key:string; linkId:string; token:string; comparable:boolean; partial:boolean
  compared:number
  status:'unchecked'|'changed'|'reviewed'
  differences:{ label:string; number:string; unit:string; other:string }[]
}
type Review = {items:Row[]; partial:boolean; unavailable:number}
type Props = { root:string; params:{type:string;itemId:string}; close:()=>void
  l:(ru:string,en:string,be:string)=>string }

export function MaterialReview({root,params,close,l}:Props){
  const [open,setOpen]=useState(false)
  const [selected,setSelected]=useState<string[]>([])
  const [undo,setUndo]=useState<{batch:string;ids:string[]}>()
  const client=useQueryClient()
  const path=root+'/connections/review'
  const query=useQuery({queryKey:[path,params],enabled:open,gcTime:0,retry:false,refetchOnWindowFocus:false,
    queryFn:()=>api.get<Review>(path,{params}).then(r=>r.data)})
  const rows=query.data?.items??[]
  const save=useMutation({
    retry:false,
    mutationFn:async(revert:boolean)=>{
      const ids=revert&&undo?undo.ids:selected
      const items=rows.filter(r=>ids.includes(r.linkId)).map(({linkId,token})=>({linkId,token}))
      if(!items.length||items.length!==ids.length)throw new Error('Review changed')
      return api.post<{batch:string}>(path,{...params,items,undo:revert?undo?.batch:undefined})
    },
    onSuccess:async({data},revert)=>{
      setUndo(revert?undefined:{batch:data.batch,ids:selected})
      setSelected([])
      await Promise.all([query.refetch(),client.invalidateQueries({queryKey:['connections',root]})])
    },
  })
  const busy=query.isFetching||save.isPending
  const refresh=()=>{setSelected([]);setUndo(undefined);save.reset();void query.refetch()}
  const status={
    changed:l('Версия изменилась','Version changed','Версія змянілася'),
    reviewed:l('Проверено','Reviewed','Праверана'),
    unchecked:l('Ещё не проверено','Not reviewed yet','Яшчэ не праверана'),
  }
  return <section className="text-sm">
    <button className="btn-ghost" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
      {open?l('Скрыть сверку','Hide comparison','Схаваць параўнанне'):l('Сверить документы','Compare documents','Параўнаць дакументы')}
    </button>
    {open&&<div className="space-y-2 py-2" aria-busy={busy}>
      <p className="text-xs opacity-80">{l(
        'Слева значение в открытом документе, справа — в связанном. Сверяются строки вида «Сумма: 120 BYN». Различия требуют проверки.',
        'Current value on the left, linked value on the right. Checks lines like “Total: 120 BYN”. Review differences manually.',
        'Злева значэнне ў адкрытым дакуменце, справа — у звязаным. Звяраюцца радкі кшталту «Сума: 120 BYN». Адрозненні патрабуюць праверкі.')}</p>
      {busy&&<span>…</span>}
      {(query.isError||save.isError)&&<div role="alert">
        {l('Проверьте актуальность данных.','Check for changes.','Праверце актуальнасць даных.')}
        <button className="btn-ghost" onClick={refresh}>{l('Обновить','Refresh','Абнавіць')}</button>
      </div>}
      {query.data?.partial&&<p>{l('Показана часть связей','Some links omitted','Паказана частка сувязяў')}</p>}
      {!!query.data?.unavailable&&<p>{l('Недоступные связи','Unavailable links','Недаступныя сувязі')} · {query.data.unavailable}</p>}
      {!rows.length&&query.data&&<p>{l('Нет доступных пар документов','No accessible document pairs','Няма даступных пар дакументаў')}</p>}
      {rows.map(r=><div key={r.linkId} className="border-t border-current/15 py-2 space-y-1">
        <Link className="underline" to={root+'?item='+r.key} onClick={close}>{r.title}</Link>
        <div className="text-xs">{status[r.status]}</div>
        {r.differences.map((d,i)=><p key={i} className="font-medium">{d.label} · {d.number} {d.unit} ↔ {d.other} {d.unit}</p>)}
        <div className="text-xs opacity-80">
          {!r.comparable?l('Нет актуального текста для сверки','No current text to compare','Няма актуальнага тэксту для параўнання'):
            r.compared===0?l('Нет однозначно сопоставимых полей','No unambiguous fields to compare','Няма адназначна супастаўных палёў'):
            !r.differences.length?l('Явных расхождений в сопоставимых полях не найдено','No differences found in comparable fields','Яўных разыходжанняў у супастаўных палях не знойдзена'):null}
          {r.partial&&<p>{l('Сверка неполная','Partial comparison','Няпоўнае параўнанне')}</p>}
        </div>
        {r.status!=='reviewed'&&<label className="flex gap-2 items-center">
          <input type="checkbox" disabled={busy} checked={selected.includes(r.linkId)}
            onChange={e=>setSelected(e.target.checked?[...selected,r.linkId]:selected.filter(id=>id!==r.linkId))}/>
          {l('Я проверил эту пару','I reviewed this pair','Я праверыў гэтую пару')}
        </label>}
      </div>)}
      {!!selected.length&&<button className="btn-primary" disabled={busy} onClick={()=>save.mutate(false)}>
        {l('Подтвердить проверку','Confirm review','Пацвердзіць праверку')} · {selected.length}
      </button>}
      {undo&&<button className="btn-ghost" disabled={busy} onClick={()=>save.mutate(true)}>
        {l('Отменить последнюю отметку','Undo last review','Адмяніць апошнюю адзнаку')}
      </button>}
    </div>}
  </section>
}
