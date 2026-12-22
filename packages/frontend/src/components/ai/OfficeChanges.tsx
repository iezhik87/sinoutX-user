import {useState} from 'react'
import {useQuery,useQueryClient} from '@tanstack/react-query'
import {api} from '@/api/client'
import {useLanguageStore} from '@/stores/languageStore'
import {Modal} from '@/components/common/Modal'
import {FileText,Sheet} from 'lucide-react'

type Proposal={token:string;partial:boolean;changes:{id:number;location:string;before:string;after:string}[]}
type Versions = {key:string;versions:Array<{id:string;createdAt:string;size:number}>}

interface Props{
  fileId:string
  instruction:string
  setInstruction:(value:string)=>void
  busy:boolean
  setBusy:(value:boolean)=>void
  onSaved:(message:string)=>void
}
function useLabel(){
  const language=useLanguageStore(s=>s.language)
  return (ru:string,en:string,be:string)=>language==='en'?en:language==='be'?be:ru
}

export function OfficeChanges({fileId,instruction,setInstruction,busy,setBusy,onSaved}:Props){
  const l=useLabel()
  const [notice,setNotice]=useState('')
  const [proposal,setProposal]=useState<(Proposal&{key:string})|null>(null)
  const [selected,setSelected]=useState<number[]>([])
  const qc=useQueryClient()
  const history=useQuery({queryKey:['office-history',fileId],
    queryFn:()=>api.get<Versions>('/office/history/'+fileId).then(r=>r.data),retry:false,staleTime:0})
  async function editWithAgent(){
    if(busy||!history.data||!instruction.trim()||instruction.length>2000)return
    const key=history.data.key
    setBusy(true)
    setNotice('')
    try{
      const path='/office/agent/'+fileId
      if(!proposal){
        const {data}=await api.post<Proposal>(path,{key,instruction:instruction.trim()},{timeout:90000})
        if(data.changes.length){setSelected(data.changes.map(c=>c.id));setProposal({...data,key})}
        else setNotice(l('Нет подходящих замен. Уточните запрос или откройте редактор.',
          'No matching edits. Refine your request or open the editor.',
          'Няма прыдатных замен. Удакладніце запыт або адкрыйце рэдактар.'))
      }else{
        await api.post(path,{key:proposal.key,token:proposal.token,selected,changes:proposal.changes.map(({id,after})=>({id,after}))})
        onSaved(l('Изменения сохранены. Для отката откройте версии.',
          'Changes saved. Use Versions to undo.','Змены захаваны. Для адкату адкрыйце версіі.'))
        void qc.invalidateQueries({queryKey:['attachments']})
        await history.refetch()
      }
    }catch(e){
      const status=(e as {response?:{status:number}}).response?.status
      setNotice(status===409?l('Файл изменился или время просмотра истекло. Запросите правки заново.',
        'File changed or preview expired. Request a fresh preview.',
        'Файл змяніўся або час прагляду скончыўся. Запытайце праўкі нанова.'):
        status===413?l('Файл слишком большой или закончилось место.','File too large or storage full.','Файл завялікі або скончылася месца.'):
        l('Не удалось выполнить правку. Проверьте версии и настройки ИИ.',
          'Edit failed. Check versions and AI settings.','Не ўдалося выканаць праўку. Праверце версіі і налады ШІ.'))
      setProposal(null)
      await history.refetch()
    }finally{setBusy(false)}
  }

  return <div className="mx-3 mb-2 rounded-xl border border-primary-500/30 bg-surface-900 p-3 space-y-2 text-sm max-h-[55vh] overflow-auto">
      <p className="text-xs text-slate-400">{l('Текст или значения заполненных ячеек будут переданы настроенной модели. Действуют обычные расходы на ИИ. Формулы не редактируются.',
        'Text or populated cell values will be sent to the configured model. Normal AI charges apply. Formulas are excluded.',
        'Тэкст або значэнні запоўненых ячэек будуць перададзены наладжанай мадэлі. Дзейнічаюць звычайныя выдаткі на ШІ. Формулы не рэдагуюцца.')}</p>
      {notice&&<p role="status">{notice}</p>}
      {history.isError&&<p role="alert">{l('Не удалось загрузить версию файла.','Could not load the file version.','Не ўдалося загрузіць версію файла.')}</p>}
      {instruction.length>2000&&<p role="alert">{l('Сократите запрос до 2000 символов.','Shorten the request to 2,000 characters.','Скараціце запыт да 2000 сімвалаў.')}</p>}
      <textarea className="rounded-lg bg-surface-800 p-2 w-full" rows={2} maxLength={2000}
        placeholder={l('Что изменить в файле?','What should change in the file?','Што змяніць у файле?')}
        disabled={busy} value={instruction} onChange={e=>{setInstruction(e.target.value);setProposal(null);setNotice('')}}/>
      {proposal?.partial&&<p role="alert">{l('Модели доступна только часть файла.','Only part of the file was available to the model.','Мадэлі даступная толькі частка файла.')}</p>}
      {proposal?.changes.map(c=><div key={c.id} className="border-t border-slate-700 pt-2">
        <label className="flex items-center gap-2 cursor-pointer mb-1">
          <input type="checkbox" disabled={busy} checked={selected.includes(c.id)}
            onChange={e=>setSelected(ids=>e.target.checked?[...ids,c.id]:ids.filter(id=>id!==c.id))}/>
          <strong className="text-xs">{c.location}</strong>
        </label>
        <div className="grid sm:grid-cols-2 gap-2 whitespace-pre-wrap break-words">
          <div className="rounded-lg bg-red-500/10 p-2"><b>{l('Было','Before','Было')}</b> · {c.before}</div>
          <div className="rounded-lg bg-emerald-500/10 p-2"><b>{l('Станет','After','Стане')}</b> · {c.after}</div>
        </div>
      </div>)}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary text-xs" disabled={busy||!instruction.trim()||instruction.length>2000||!history.data||history.isFetching||!!proposal&&!selected.length} onClick={()=>void editWithAgent()}>
          {busy?'…':proposal?l('Применить изменения','Apply changes','Прымяніць змены')+' · '+selected.length:
            l('Показать изменения','Preview changes','Паказаць змены')}
        </button>
        {proposal&&<button className="btn-ghost text-xs" disabled={busy} onClick={()=>setProposal(null)}>{l('Отклонить','Discard','Адхіліць')}</button>}
      </div>
    </div>
}

export type OfficeChoice={id:string;name:string;path:string}
export function OfficeChatDialog({files,attachedId,initial,onClose,onSaved,onOpen}:{
  files:OfficeChoice[];attachedId?:string;initial:string;onClose:()=>void;onSaved:()=>void;onOpen:(id:string)=>void
}){
  const l=useLabel()
  const [fileId,choose]=useState(()=>files.find(f=>f.id===attachedId)?.id??(files.length===1?files[0].id:''))
  const [instruction,setInstruction]=useState(initial)
  const [search,setSearch]=useState('')
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState('')
  const file=files.find(f=>f.id===fileId)
  const matches=files.filter(f=>(f.path+' '+f.name).toLowerCase().includes(search.toLowerCase().trim()))
  return <Modal open title={l('Правки в файле','Edit a file','Праўкі ў файле')}
    onClose={()=>{if(!busy)onClose()}} className="max-w-2xl">
    {file?<div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-words">
          <div className="text-xs text-slate-400">{file.path}</div>
          <strong>{file.name}</strong>
        </div>
        {!saved&&files.length>1&&<button className="btn-ghost text-xs" disabled={busy} onClick={()=>choose('')}>
          {l('Другой файл','Switch file','Іншы файл')}</button>}
      </div>
      {saved?<div className="space-y-3">
        <p role="status">{saved}</p>
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" onClick={()=>onOpen(file.id)}>{l('Открыть файл','Open file','Адкрыць файл')}</button>
          <button className="btn-ghost" onClick={onClose}>{l('Вернуться в чат','Back to chat','Вярнуцца ў чат')}</button>
        </div>
      </div>:<OfficeChanges key={file.id} fileId={file.id} instruction={instruction} setInstruction={setInstruction}
        busy={busy} setBusy={setBusy} onSaved={message=>{setSaved(message);onSaved()}}/>}
    </div>:<div className="space-y-2">
      <input autoFocus className="w-full bg-surface-800 rounded-lg px-3 py-2" type="search" value={search}
        onChange={e=>setSearch(e.target.value)} placeholder={l('Найти документ или таблицу','Find a document or spreadsheet','Знайсці дакумент або табліцу')}/>
      <div className="max-h-80 overflow-auto">
        {!matches.length&&<p>{l('Файлы не найдены','No files found','Файлы не знойдзены')}</p>}
        {matches.map(f=><button key={f.id} className="btn-ghost w-full text-left flex gap-3 justify-start" onClick={()=>choose(f.id)}>
          {/\.xlsx$/i.test(f.name)?<Sheet size={18}/>:<FileText size={18}/>}
          <span className="truncate">{f.name}<small className="block opacity-70 truncate">{f.path}</small></span>
        </button>)}
      </div>
    </div>}
  </Modal>
}
