import type { AgendaItem } from '@/api/client'

type Entry = Pick<AgendaItem,'kind'|'startAt'|'endAt'|'allDay'|'status'>

// Count open tasks separately. A task deadline does not reserve working time.
// Clip reservations to the visible interval, then sweep their endpoints once.
export function calendarLoad(items: Entry[], range:{from:string;to:string}) {
  const from=Date.parse(range.from), to=Date.parse(range.to)
  const points: [number, number][]=[]
  let tasks=0, events=0
  for(const item of items){
    if(item.kind==='reminder'||item.status==='CANCELLED'||item.status==='DONE') continue
    if(item.kind==='task'){ tasks++; continue }
    events++
    if(item.allDay||!item.endAt)continue
    const start=Math.max(from,Date.parse(item.startAt))
    const end=Math.min(to,Date.parse(item.endAt))
    if(start<end) points.push([start,1],[end,-1])
  }
  points.sort(([a],[b])=>a-b)
  let previous=from, active=0, busy=0, overlap=0
  for(const [time,delta] of points){
    if(active>0)busy+=time-previous
    if(active>1)overlap+=time-previous
    active+=delta
    previous=time
  }
  return {tasks,events,busy:Math.round(busy/60000),overlap:Math.round(overlap/60000)}
}
