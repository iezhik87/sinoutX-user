import type { Prisma, Task } from '@prisma/client'
import { createTaskSchema, type UpdateTaskInput } from './task.schema.js'

type State = Pick<Task,'status'|'priority'|'assignee'>
type Rule = { trigger:string; action:string; triggerValue?:string|null; actionValue?:string|null }
const status=createTaskSchema.shape.status.removeDefault()
const priority=createTaskSchema.shape.priority.removeDefault()
export function validRule(rule:Rule){
  if(['page_updated','file_added','file_updated'].includes(rule.trigger))
    return rule.action==='request_review'&&!rule.actionValue&&!rule.triggerValue
  if(rule.trigger==='status_changed_to'&&!status.safeParse(rule.triggerValue).success)return false
  if(rule.trigger==='priority_changed_to'&&!priority.safeParse(rule.triggerValue).success)return false
  if(rule.action==='set_status')return status.safeParse(rule.actionValue).success
  if(rule.action==='set_priority')return priority.safeParse(rule.actionValue).success
  if(rule.action==='set_due_today')return true
  return ['send_notification','add_tag'].includes(rule.action)&&!!rule.actionValue?.trim()
}

// Evaluate only the incoming transition. Rule outputs never trigger another
// rule, and task changes, internal notifications and history commit together.
export async function planTaskRules(tx:Prisma.TransactionClient,projectId:string,actor:string,
  previous:State|null,input:UpdateTaskInput){
  const triggers:Prisma.AutomationRuleWhereInput[]=[]
  if(!previous)triggers.push({trigger:'task_created'})
  if(previous&&input.status&&input.status!==previous.status)
    triggers.push({trigger:'status_changed_to',triggerValue:input.status})
  if(previous&&input.priority&&input.priority!==previous.priority)
    triggers.push({trigger:'priority_changed_to',triggerValue:input.priority})
  if(input.assignee&&input.assignee!==previous?.assignee)triggers.push({trigger:'task_assigned'})
  if(!triggers.length)return
  const rules=await tx.automationRule.findMany({where:{projectId,enabled:true,OR:triggers,
    project:{status:'ACTIVE',trashedAt:null}},orderBy:[{createdAt:'asc'},{id:'asc'}],take:21})
  if(!rules.length)return
  const {workspaceId}=await tx.project.findUniqueOrThrow({where:{id:projectId},select:{workspaceId:true}})
  const changes:Pick<UpdateTaskInput,'status'|'priority'|'dueDate'>={}
  const accepted=rules.slice(0,20).filter(validRule)
  const last=new Map(accepted.map(rule=>[rule.action,rule.id]))
  const applied=accepted.filter(rule=>['add_tag','send_notification'].includes(rule.action)||last.get(rule.action)===rule.id)
  for(const rule of applied){
    if(rule.action==='set_status')changes.status=status.parse(rule.actionValue)
    if(rule.action==='set_priority')changes.priority=priority.parse(rule.actionValue)
    if(rule.action==='set_due_today'&&input.moveDays===undefined&&input.moveMilliseconds===undefined)
      changes.dueDate=new Date().toISOString()
  }
  return {changes, async record(task:{id:string;title:string}){
    for(const rule of applied){
      if(rule.action==='add_tag'){
        const name=rule.actionValue!.trim()
        const tag=await tx.tag.upsert({where:{workspaceId_name:{workspaceId,name}},update:{},create:{workspaceId,name}})
        await tx.taskTag.createMany({data:[{taskId:task.id,tagId:tag.id}],skipDuplicates:true})
      }
      if(rule.action==='send_notification'){
        await tx.notification.create({data:{workspaceId,userId:actor,type:'task',title:rule.actionValue!,
          body:task.title,link:'/projects/'+projectId+'?item=tasks&taskId='+task.id}})
      }
    }
    const history=rules.slice(0,20).map(rule=>({taskId:task.id,actor,oldValue:rule.id,newValue:rule.name,
      action:applied.includes(rule)&&(rule.action!=='set_due_today'||changes.dueDate)?'automation_applied':'automation_skipped'}))
    if(rules.length>20)history.push({taskId:task.id,actor,action:'automation_limit',oldValue:'',newValue:'20'})
    await tx.taskActivity.createMany({data:history})
  }}
}
