import {getNodesBounds,type Node} from 'reactflow'

export async function exportBoard(element:HTMLElement,nodes:Node[],name:string,pdf:boolean){
  const view=element.querySelector<HTMLElement>('.react-flow__viewport')
  if(!view||!nodes.length)return
  const {toCanvas}=await import('html-to-image')
  const bounds=getNodesBounds(nodes)
  const w=Math.ceil(bounds.width+96),h=Math.ceil(bounds.height+96)
  const ratio=Math.min(2,6000/Math.max(w,h),Math.sqrt(16000000/(w*h)))
  const canvas=await toCanvas(view,{
    backgroundColor:getComputedStyle(element).getPropertyValue('--bg-surface').trim()||'#fff',
    pixelRatio:ratio,width:w,height:h,skipFonts:true,
    style:{transform:'translate('+(48-bounds.x)+'px,'+(48-bounds.y)+'px)',transformOrigin:'0 0'},
    filter:el=>!['react-flow__handle','react-flow__resize-control','no-export'].some(c=>el.classList?.contains(c)),
  })
  const filename=name.replace(/[\\/:*?"<>|]/g,'-').slice(0,100)||'canvas'
  if(pdf){
    const {jsPDF}=await import('jspdf')
    const doc=new jsPDF({orientation:w>h?'landscape':'portrait',unit:'pt',format:[canvas.width,canvas.height]})
    doc.addImage(canvas,'PNG',0,0,canvas.width,canvas.height,undefined,'FAST')
    doc.save(filename+'.pdf')
  }else{
    const a=document.createElement('a')
    a.href=canvas.toDataURL('image/png')
    a.download=filename+'.png'
    a.click()
  }
}
