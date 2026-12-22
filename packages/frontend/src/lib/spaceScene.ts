import {createSpaceGpu} from './spaceGpu'
import {PerspectiveCamera,Vector3} from 'three'
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js'

export type Dot={id:string;title:string;type:string;group?:string;color:string}
export type MapCard={id:string;left:number;top:number;width:number;height:number}
export type CameraView={position:number[];target:number[]}
export type Scene={updateLabels:(dots:Dot[])=>void;snapshot:()=>CameraView;restore:(view:CameraView)=>void;dispose:()=>void;highlight:(id:string,move:boolean)=>void;zoom:(factor:number)=>void;reset:()=>void}

// Coordinates are independent of the editable board. Group centres follow a
// spiral, members a Fibonacci sphere.
export function mountScene(canvas:HTMLCanvasElement,dots:Dot[],links:[string,string][],pick:(id:string)=>void,suggestions:[string,string][]=[],onScale?:(percent:number)=>void,onCards?:(cards:MapCard[])=>void):Scene{
  const ctx=canvas.getContext('2d')!
  const camera=new PerspectiveCamera(48,1,.1,100000)
  const controls=new OrbitControls(camera,canvas)
  const groups=new Map<string,Dot[]>()
  const nodes=dots.map(dot=>{
    const key=dot.group??''
    const group=groups.get(key)??[]
    group.push(dot)
    groups.set(key,group)
    return {...dot,p:new Vector3(),x:0,y:0,r:0,dist:0}
  })
  let gpu:ReturnType<typeof createSpaceGpu>=null
  if(nodes.length)try{gpu=createSpaceGpu(nodes)}catch{ /* keep the software renderer */ }
  canvas.dataset.renderer=gpu?'webgl2':'canvas'
  const byId=new Map(nodes.map(n=>[n.id,n]))
  const edges=links.flatMap(([s,t])=>{
    const a=byId.get(s),b=byId.get(t)
    return a&&b&&a!==b?[[a,b]]:[]
  })
  let index=0
  const golden=2.399963
  const spacing=Math.max(120,...Array.from(groups.values(),g=>Math.sqrt(g.length)*55))
  for(const group of groups.values()){
    const a=index*golden,d=groups.size===1?0:Math.sqrt(index+.45)*spacing
    const center=new Vector3(Math.cos(a)*d*1.36,Math.sin(a)*d,Math.sin(a*2)*d*.4)
    const members=group.filter(n=>n.type!=='project')
    let i=0
    for(const dot of group){
      const n=byId.get(dot.id)!
      n.p.copy(center)
      if(dot.type!=='project'){
        const z=1-2*(i+.5)/members.length
        const r=35*Math.sqrt(members.length)
        const xy=Math.sqrt(1-z*z)*r
        n.p.add(new Vector3(Math.cos(i*golden)*xy,Math.sin(i*golden)*xy,z*r))
        i++
      }

    }
    index++
  }
  const low=new Vector3(Infinity,Infinity,Infinity),high=new Vector3(-Infinity,-Infinity,-Infinity)
  for(const n of nodes){low.min(n.p);high.max(n.p)}
  const midpoint=nodes.length?low.add(high).multiplyScalar(.5):new Vector3()
  for(const n of nodes)n.p.sub(midpoint)
  const hasHubs=nodes.some(n=>n.type==='project')
  let w=0,h=0,home=1,selected='',frame=0
  const projected=new Vector3()
  const sorted=nodes.slice()
  let labels:{x:number;y:number;half:number;id:string}[]=[]
  let detailTimer=0
  let details:MapCard[]=[]
  // Defer previews until the camera rests. No network requests for nodes passing through.
  function draw(settled=false){
    frame=0
    const scale=home/controls.getDistance()
    onScale?.(Math.round(scale*100))
    if(!settled){
      clearTimeout(detailTimer)
      if(details.length){details=[];onCards?.([])}
      if(onCards && scale>=1.25)detailTimer=window.setTimeout(()=>draw(true),180)
    }
    ctx.clearRect(0,0,w,h)
    camera.updateMatrixWorld()
    for(const n of nodes){
      projected.copy(n.p).project(camera)
      n.x=(projected.x+1)*w/2;n.y=(1-projected.y)*h/2
      n.dist=camera.position.distanceTo(n.p)
      n.r=Math.abs(projected.z)>1?0:(n.type==='project'?14:n.type==='board'?10:6)*Math.min(2.3,Math.max(.55,home/n.dist))
    }
    for(const [a,b] of edges){
      if(!a.r||!b.r)continue
      const active=selected===a.id||selected===b.id
      ctx.lineWidth=active?2:1
      ctx.strokeStyle=active?'#fbaf98':selected?'#9898da26':'#8681e3a1'
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke()
    }
    ctx.setLineDash([6,5])
    ctx.strokeStyle='#ee7958';ctx.lineWidth=2
    for(const [from,to] of suggestions){
      const a=byId.get(from),b=byId.get(to)
      if(a?.r&&b?.r){ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke()}
    }
    ctx.setLineDash([])
    sorted.sort((a,b)=>b.dist-a.dist)
    for(const n of sorted){
      const {x,y,r,color}=n
      if(!r||x< -50||y< -50||x>w+50||y>h+50)continue
      if(n.type==='project'){
        ctx.save()
        ctx.translate(x,y);ctx.rotate(-.45)
        ctx.strokeStyle='#9472efbb';ctx.lineWidth=1.25
        ctx.beginPath();ctx.ellipse(0,0,r*2.1,r*.8,0,0,Math.PI*2);ctx.stroke()
        ctx.restore()
      }
      const glow=ctx.createRadialGradient(x,y,0,x,y,r*4)
      glow.addColorStop(0,color+'a0');glow.addColorStop(1,color+'00')
      ctx.fillStyle=glow;ctx.fillRect(x-r*4,y-r*4,r*8,r*8)
      if(n.id===selected||n.type==='project'){
        ctx.strokeStyle=n.id===selected?'#ff9677':color;ctx.lineWidth=1.5
        ctx.beginPath();ctx.arc(x,y,r+5,0,Math.PI*2);ctx.stroke()
      }
    }
    let rendered=false
    if(gpu)try{rendered=gpu.render(ctx,camera,w,h,selected)}catch{gpu.dispose();gpu=null}
    if(!rendered){
      canvas.dataset.renderer='canvas'
      for(const {x,y,r,color} of sorted){
        if(!r||x< -50||y< -50||x>w+50||y>h+50)continue
        const sphere=ctx.createRadialGradient(x-r*.34,y-r*.4,0,x,y,r)
        sphere.addColorStop(0,'#fff');sphere.addColorStop(.56,color);sphere.addColorStop(1,'#52408f')
        ctx.fillStyle=sphere;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()
      }
    }
    ctx.font='500 12px system-ui'
    ctx.textAlign='center'
    labels=[]
    const occupied=labels
    const left=details.length||settled?canvas.offsetLeft:0,top=details.length||settled?canvas.offsetTop:0
    if(settled && onCards){
      const width=w<600?156:202,height=w<600?100:118
      const limit=w<600?2:w<950?4:6
      const reserved=Array.from(canvas.parentElement!.querySelectorAll<HTMLElement>(
        '.space-search,.space-info,.space-camera,.space-layers,.space-hint'
      ),el=>({left:el.offsetLeft-left,top:el.offsetTop-top,width:el.offsetWidth,height:el.offsetHeight}))
      const inFrame=sorted.filter(n=>n.r&&n.x>=0&&n.x<=w&&n.y>=0&&n.y<=h)
      // Closest first, with a bounded number of placement attempts on dense maps.
      const candidates=inFrame.slice().reverse().filter(n=>n.id!==selected&&(n.type==='page'||n.type==='file')).slice(0,32)
      for(const n of candidates){
        const gap=n.r+10
        // Put the excerpt on the outside of the cluster so links stay visible.
        const hub=n.group?byId.get(n.group):undefined
        const cx=hub?.x??w/2,cy=hub?.y??h/2
        const vertical=[[n.x-width/2,n.y+gap],[n.x-width/2,n.y-gap-height]]
        const horizontal=[[n.x+gap,n.y-height/2],[n.x-width-gap,n.y-height/2]]
        if(n.y<cy)vertical.reverse()
        if(n.x<cx)horizontal.reverse()
        const positions=Math.abs(n.x-cx)>Math.abs(n.y-cy)?
          [horizontal[0],...vertical,horizontal[1]]:[vertical[0],...horizontal,vertical[1]]
        for(const [x,y] of positions){
          if(x<6||y<6||x+width>w-6||y+height>h-6)continue
          if(reserved.some(b=>x<b.left+b.width+8&&x+width+8>b.left&&y<b.top+b.height+8&&y+height+8>b.top))continue
          if(inFrame.some(b=>b!==n&&Math.abs(b.x-x-width/2)<width/2+b.r+4&&Math.abs(b.y-y-height/2)<height/2+b.r+4))continue
          reserved.push({left:x,top:y,width,height})
          details.push({id:n.id,left:left+x,top:top+y,width,height})
          break
        }
        if(details.length>=limit)break
      }
      onCards(details)
    }
    // Reuse the depth ordering: selection first, then project hubs, then nearest labels.
    function label(n:typeof nodes[number]){
      if(!n.r||n.x<0||n.x>w||n.y<0||n.y>h)return
      if(details.some(card=>card.id===n.id))return
      if(hasHubs&&nodes.length>40&&n.type!=='project'&&n.type!=='board'&&n.id!==selected&&n.dist>home*.62)return
      const text=n.title.length>23?n.title.slice(0,22)+'…':n.title
      const half=ctx.measureText(text).width/2+9
      const x=Math.min(w-half,Math.max(half,n.x))
      const offsets=n.type==='project'||n.id===selected?[n.r+20,-n.r-20]:[n.r+20]
      const y=offsets.map(dy=>n.y+dy).find(y=>y>=12&&y<=h-12&&
        !details.some(card=>Math.abs(card.left-left+card.width/2-x)<half+card.width/2+4&&Math.abs(card.top-top+card.height/2-y)<card.height/2+15)&&
        !occupied.some(box=>Math.abs(box.x-x)<half+box.half+3&&Math.abs(box.y-y)<26))
      if(y===undefined)return
      occupied.push({x,y,half,id:n.id})
      ctx.fillStyle=n.id===selected?'#5f42c5':n.type==='project'?'#39276a':'#171934d9'
      ctx.beginPath();ctx.roundRect(x-half,y-12,2*half,23,8);ctx.fill()
      ctx.fillStyle='#fff';ctx.fillText(text,x,y+4)
    }
    const active=byId.get(selected)
    if(active)label(active)
    for(const hubs of [true,false]){
      if(hubs&&!hasHubs)continue
      for(let i=sorted.length-1;i>=0&&occupied.length<80;i--){
        const n=sorted[i]
        if(n!==active&&(n.type==='project')===hubs)label(n)
      }
    }
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(()=>draw())}
  let animation=0
  function cancel(){cancelAnimationFrame(animation)}
  function fly(target:Vector3,position:Vector3){
    cancel()
    const start=performance.now()
    const from=camera.position.clone(),origin=controls.target.clone()
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
    function step(){
      const t=reduced?1:Math.min(1,(performance.now()-start)/420)
      const ease=t*t*(3-2*t)
      controls.target.lerpVectors(origin,target,ease)
      camera.position.lerpVectors(from,position,ease)
      controls.update();schedule()
      if(t<1)animation=requestAnimationFrame(step)
    }
    step()
  }
  function reset(){
    cancel()
    controls.target.set(0,0,0)
    camera.position.set(0,0,home)
    controls.update();schedule()
  }
  function resize(){
    if(w===canvas.clientWidth&&h===canvas.clientHeight)return
    w=canvas.clientWidth;h=canvas.clientHeight
    if(!w||!h)return
    const ratio=Math.min(devicePixelRatio,2)
    canvas.width=w*ratio;canvas.height=h*ratio;ctx.setTransform(ratio,0,0,ratio,0,0)
    camera.aspect=w/h;camera.updateProjectionMatrix()
    home=180
    for(const {p} of nodes)home=Math.max(home,p.z+(nodes.length<=4?3.85:2.85)*Math.max((Math.abs(p.x)+24)/camera.aspect,Math.abs(p.y)+26))
    controls.minDistance=12;controls.maxDistance=home*3
    if(selected && byId.has(selected)) {
      cancel()
      const direction=camera.position.clone().sub(controls.target).normalize()
      camera.position.copy(controls.target).addScaledVector(direction,Math.min(controls.getDistance(),home*.66))
      controls.update();schedule()
    }else reset()
  }
  let down=[0,0]
  function start(e:PointerEvent){down=[e.clientX,e.clientY]}
  function end(e:PointerEvent){
    if(e.button!==0||Math.hypot(e.clientX-down[0],e.clientY-down[1])>5)return
    const x=e.offsetX,y=e.offsetY
    const hit=sorted.slice().reverse().find(n=>n.r&&Math.hypot(n.x-x,n.y-y)<n.r+9)
    const label=labels.find(b=>Math.abs(x-b.x)<=b.half&&Math.abs(y-b.y)<12)
    const card=details.find(b=>x+canvas.offsetLeft>=b.left&&x+canvas.offsetLeft<=b.left+b.width&&
      y+canvas.offsetTop>=b.top&&y+canvas.offsetTop<=b.top+b.height)
    pick(card?.id??label?.id??hit?.id??'')
  }
  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  const panels=new ResizeObserver(schedule)
  canvas.parentElement!.querySelectorAll('.space-search,.space-info').forEach(el=>panels.observe(el))
  const changes=new MutationObserver(records=>{
    for(const record of records){
      for(const node of Array.from(record.addedNodes)){
        if(node instanceof HTMLElement && node.matches('.space-info'))panels.observe(node)
      }
      for(const node of Array.from(record.removedNodes)){
        if(node instanceof HTMLElement && node.matches('.space-info'))panels.unobserve(node)
      }
    }
  })
  changes.observe(canvas.parentElement!,{childList:true})
  canvas.addEventListener('pointerdown',start);canvas.addEventListener('pointerup',end)
  controls.addEventListener('start',cancel)
  controls.addEventListener('change',schedule)
  resize()
  return {
    updateLabels(updated){
      let changed=false
      for(const {id,title} of updated){
        const node=byId.get(id)
        if(node&&node.title!==title){node.title=title;changed=true}
      }
      if(changed)schedule()
    },
    // Store relative coordinates so a resized viewport retains the same zoom.
    snapshot:()=>({
      position:camera.position.clone().divideScalar(home).toArray(),
      target:controls.target.clone().divideScalar(home).toArray(),
    }),
    restore(view){
      cancel()
      camera.position.fromArray(view.position).multiplyScalar(home)
      controls.target.fromArray(view.target).multiplyScalar(home)
      controls.update();schedule()
    },
    reset:()=>fly(new Vector3(),new Vector3(0,0,home)),
    highlight(id,move){
      selected=id
      const n=byId.get(id)
      if(n&&move){
        const direction=camera.position.clone().sub(controls.target).normalize()
        fly(n.p,n.p.clone().addScaledVector(direction,Math.min(controls.getDistance(),home*.66,Math.max(280,Math.sqrt(groups.get(n.group??"")?.length??1)*85))))
      }
      schedule()
    },
    zoom(factor){
      fly(controls.target.clone(),camera.position.clone().sub(controls.target).multiplyScalar(factor).add(controls.target))
    },
    dispose(){
      cancel();gpu?.dispose()
      controls.removeEventListener('start',cancel)
      controls.removeEventListener('change',schedule);controls.dispose();observer.disconnect();panels.disconnect();changes.disconnect()
      canvas.removeEventListener('pointerdown',start);canvas.removeEventListener('pointerup',end)
      clearTimeout(detailTimer);cancelAnimationFrame(frame)
    },
  }
}
