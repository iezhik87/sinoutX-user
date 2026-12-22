// Run after backend build and migrations on a disposable local database.
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { PrismaClient } from '@prisma/client'

const url = new URL(process.env.MEMORY_TEST_DATABASE_URL || 'http://invalid')
if (!['localhost','127.0.0.1'].includes(url.hostname) || !/^\/sinout_memory_test_[a-z0-9_]+$/.test(url.pathname)) throw Error('Disposable local DB required')
process.env.DATABASE_URL = url.href
const { projectBriefRoutes, projectBriefContext } = await import('../packages/backend/dist/modules/project/project-brief.js')
const db = new PrismaClient()
const app = Fastify()
const ws = await db.workspace.create({data:{name:'Brief test'}})
const user = await db.user.create({data:{name:'Tester',email:ws.id+'@example.invalid',passwordHash:'test'}})
app.addHook('onRequest', async req => { req.authUser = user; if (req.headers.blocked) req.authWorkspaceScope=['other'] })
projectBriefRoutes(app,db)
try {
  const project = await db.project.create({data:{name:'Test',workspaceId:ws.id}})
  const other = await db.project.create({data:{name:'Other',workspaceId:ws.id}})
  const projectId = project.id
  const root = '/projects/' + projectId
  const get = (path = '/brief') => app.inject(root + path)
  const patch = payload => app.inject({url:root+'/brief',method:'PATCH',payload})
  const profile = { action:'brief',version:0,goal:'Launch',stage:'Testing',nextStep:'Verify preview',blocker:'',taskId:null,pageId:null }
  assert.equal((await get()).statusCode,403)
  const member = await db.projectMember.create({data:{projectId,userId:user.id,role:'VIEWER'}})
  const first = await get()
  assert.equal(first.statusCode,200,first.body)
  assert.equal(first.json().writable,false)
  assert.equal((await patch(profile)).statusCode,403)
  assert.equal((await app.inject({url:root+'/brief',headers:{blocked:'1'}})).statusCode,403)
  assert.equal(await db.task.count({where:{projectId}}),0)
  assert.equal(await db.page.count({where:{projectId}}),0)
  assert.equal(await db.projectBrief.count({where:{projectId}}),0)
  await db.projectMember.update({where:{id:member.id},data:{role:'EDITOR'}})
  const page = await db.page.create({data:{projectId,title:'Review'}})
  const privatePage = await db.page.create({data:{projectId,title:'Private',isMemory:true}})
  const foreignPage = await db.page.create({data:{projectId:other.id,title:'Other page'}})
  const make = (title, extra={}) => db.task.create({data:{projectId,title,reminderAt:[],...extra}})
  const task = await make('Current',{pageId:page.id})
  const dependency = await make('Dependency')
  const foreign = await make('Other task',{projectId:other.id})
  const closed = await make('Done task',{status:'DONE'})
  await make('Cancelled task',{status:'CANCELLED'})
  await make('Trashed task',{isDeleted:true})
  await db.link.createMany({data:[dependency,foreign,closed].map(t => ({
    sourceType:'task',sourceId:t.id,targetType:'task',targetId:task.id,linkType:'BLOCKS',workspaceId:ws.id,
  }))})
  for (const fields of [{pageId:privatePage.id},{pageId:foreignPage.id},{taskId:closed.id},{taskId:foreign.id}]) {
    assert.equal((await patch({...profile,...fields})).statusCode,409)
  }
  const request = {...profile,taskId:task.id,pageId:page.id,rules:'Compare both estimates'}
  assert.equal((await patch({...request,rules:'x'.repeat(2001)})).statusCode,400)
  const writes = await Promise.all([patch(request),patch(request)])
  assert.deepEqual(writes.map(r=>r.statusCode).sort(),[200,409])
  const decision = {action:'decide',text:'Keep long-term support',reason:'Stable API',pageId:page.id}
  assert.equal((await patch(decision)).statusCode,200)
  assert.equal((await patch(decision)).statusCode,409)
  const state = (await get()).json()
  assert.equal(state.brief.rules,request.rules)
  assert.match(await projectBriefContext(db,projectId),/Compare both estimates/)
  assert.doesNotMatch(await projectBriefContext(db,other.id),/Compare both estimates/)
  assert.equal((await patch({...profile,version:state.brief.version,taskId:task.id,pageId:page.id})).statusCode,200)
  assert.equal((await get()).json().brief.rules,request.rules,'older clients must preserve rules')
  const edit={action:'rules',version:state.brief.version+1,rules:'Use signed estimates only'}
  assert.equal((await patch(edit)).statusCode,200)
  assert.equal((await patch({...edit,rules:'Stale draft'})).statusCode,409)
  const revised=(await get()).json().brief
  assert.equal(revised.goal,profile.goal)
  assert.equal(revised.taskId,task.id)
  assert.equal(revised.pageId,page.id)
  assert.equal(revised.rules,edit.rules)
  assert.doesNotMatch(await projectBriefContext(db,projectId),/Compare both estimates/)
  assert.equal(state.openCount,2)
  assert.equal(state.tasks[0].id,task.id)
  assert.deepEqual(state.tasks[0].blockedBy.map(t=>t.id),[dependency.id])
  assert.equal(state.decisions[0].page.id,page.id)
  assert.equal((await get('/brief/tasks?q=Current')).json().length,1)
  assert.doesNotMatch(JSON.stringify(state),/Done task|Other task|Cancelled task|Private|Trashed task/)
  assert.match(await projectBriefContext(db,projectId),/Stable API/)
  const archive = {action:'archive',id:state.decisions[0].id,archived:true}
  assert.equal((await patch(archive)).statusCode,200)
  assert.equal((await get('/decisions')).json().rows.length,1)
  assert.doesNotMatch(await projectBriefContext(db,projectId),/Stable API/)
  assert.equal((await patch({...archive,archived:false})).statusCode,200)
  await db.page.update({where:{id:page.id},data:{isDeleted:true}})
  await db.task.update({where:{id:task.id},data:{status:'DONE'}})
  const after = (await get()).json()
  assert.ok(after.staleTask && after.stalePage)
  assert.equal(after.decisions[0].page,null)
  assert.equal(after.brief.taskId,null)
  assert.doesNotMatch(await projectBriefContext(db,projectId),/Current|Verify preview|Review|Other task/)
  await db.project.update({where:{id:projectId},data:{status:'ARCHIVED'}})
  assert.equal((await patch(archive)).statusCode,409)
  assert.equal((await get()).json().writable,false)
  assert.equal(await projectBriefContext(db,projectId),'')
  await db.project.delete({where:{id:projectId}})
  assert.equal(await db.projectDecision.count({where:{projectId}}),0)
  assert.equal(await db.projectBrief.count({where:{projectId}}),0)
  console.log('PASS no implicit writes, access, concurrent saves, decisions, archive, live dependencies, stale links, project isolation, agent context and cascade')
} finally {
  await app.close()
  await db.workspace.delete({where:{id:ws.id}})
  await db.user.delete({where:{id:user.id}})
  await db.$disconnect()
}
