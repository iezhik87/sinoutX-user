// Run after building packages/backend. No external connections.
const assert = require('node:assert/strict')
const {graphRoutes} = require('../packages/backend/dist/modules/graph/graph.routes.js')
const {GraphService} = require('../packages/backend/dist/modules/graph/graph.service.js')
const app = require('fastify')()
const workspaceId='cworkspace000000000000001', projectId='cproject00000000000000001'
const first='cpage00000000000000000001',second='cpage00000000000000000002',file='cfile00000000000000000001'
const links=[]
let role='MEMBER'
const db={
 workspaceMember:{findUnique:async()=>role?{role}:null},
 project:{findUnique:async()=>({workspaceId})},
 page:{
   findMany:async({where})=>{
     assert.equal(where.project.trashedAt,null)
     assert.equal(where.isMemory,false)
     return [first,second].map(id=>({id,projectId,title:id,type:'PAGE'}))
   },
   findUnique:async()=>({projectId,content:{content:['/pages/'+second,'/projects/'+projectId+'?item=p-'+second].map(href=>({marks:[{type:'link',attrs:{href}}]}))}}),
   findFirst:async({where})=>{
     assert.equal(where.project.workspaceId,workspaceId)
     return {content:{content:[{type:'paragraph',content:[{text:'Heading',attrs:{secret:'private'}}]}]}}
   },
 },
 link:{findMany:async({where})=>where.linkType==='REFERENCE'?links:links.filter(l=>where.linkType.in.includes(l.linkType)),create:async({data})=>links.push(data)},
 attachment:{findMany:async()=>[{id:file,projectId,pageId:second,filename:'sample.pdf'}]},
 task:{findMany:async()=>[]},note:{findMany:async()=>[]},
 $queryRaw:async sql=>{assert.match(sql.join(''),/s.storage_path = a.storage_path/);return [{body:'First\nSecond'}]},
}
async function run(){
 app.addHook('onRequest',async req=>{req.authUser={id:'user'}})
 await graphRoutes(app,db)
 await new GraphService(db).syncContentLinks(first)
 assert.equal(links.length,1)
 const graph=()=>app.inject({url:'/graph',query:{workspaceId,projectId}})
 const preview=type=>app.inject({url:'/graph/preview',query:{workspaceId,id:type==='file'?file:first,type}})
 const data=(await graph()).json()
 assert.deepEqual(data.edges.map(e=>[e.source,e.target]),[[second,file],[first,second]])
 assert.deepEqual((await preview('file')).json().rows.map(r=>r.text),['First','Second'])
 role='VIEWER'
 assert.deepEqual((await preview('page')).json().rows,[{kind:'text',text:'Heading'}])
 assert.equal((await preview('file')).statusCode,403)
 assert.equal((await graph()).json().nodes.length,2)
 role=null
 assert.equal((await graph()).statusCode,403)
 assert.equal((await preview('page')).statusCode,403)
 console.log('Map links, previews and permissions OK')
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>app.close())
