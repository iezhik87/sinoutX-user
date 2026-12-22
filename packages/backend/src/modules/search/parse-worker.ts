import {parentPort, workerData} from 'node:worker_threads'
import AdmZip from 'adm-zip'

const limit=200_000
// One worker per attachment. Keep the searchable body independent of the visual excerpt.
let preview:{name:string;rows:string[][]}|null=null
// Offsets are UTF-16 positions in the normalized search body. Only non-empty
// visible rows/pages are tagged. Never infer a location outside its range.
const locations:{start:number;end:number;page?:number;sheetName?:string;row?:number}[]=[]
function append(text:string,raw:string,where:{page:number}|{sheetName:string;row?:number}){
  const value=raw.replace(/\0/g,' ').replace(/\s+/g,' ').trim()
  if(!value||text.length>=limit)return text
  const start=text.length+(text?1:0)
  const next=(text+(text?' ':'')+value).slice(0,limit)
  if(locations.length<5000&&start<next.length)locations.push({...where,start,end:next.length})
  return next
}
async function parse(bytes:Buffer,ext:string){
  if(ext==='pdf'){
    // Keep native dynamic import when TypeScript targets CommonJS.
    const loadPdf=new Function("return import('pdfjs-dist/legacy/build/pdf.mjs')") as ()=>Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')>
    const pdf=await loadPdf()
    const task=pdf.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,verbosity:0})
    try{
      const doc=await task.promise
      let text=''
      for(let i=1;i<=Math.min(doc.numPages,200)&&text.length<limit;i++){
        const page=await doc.getPage(i)
        const {items}=await page.getTextContent()
        text=append(text,items.map(piece=>'str' in piece?piece.str:'').join(' '),{page:i})
        page.cleanup()
      }
      return text
    }finally{await task.destroy()}
  }
  if(ext==='docx'||ext==='xlsx'){
    const entries=new AdmZip(bytes).getEntries()
    if(entries.length>3000||entries.reduce((n,e)=>n+e.header.size,0)>40*1024*1024)throw Error()
    if(ext==='docx'){
      const mammoth=await import('mammoth')
      return (await mammoth.extractRawText({buffer:bytes})).value
    }
    const {Workbook}=await import('exceljs')
    const book=new Workbook()
    await book.xlsx.load(bytes as unknown as ArrayBuffer)
    let text=''
    for(const sheet of book.worksheets){
      if(sheet.state!=='visible')continue
      text=append(text,sheet.name,{sheetName:sheet.name})
      const columns:number[]=[]
      const rows:string[][]=[]
      const width=sheet.columnCount
      for(let col=1;col<=width && columns.length<4;col++){
        if(!sheet.getColumn(col).hidden)columns.push(col)
      }
      sheet.eachRow(row=>{
        if(text.length>=limit||row.hidden)return
        if(!preview && rows.length<5){
          const cells=columns.map(col=>{
            const cell=row.findCell(col)
            if(!cell || (cell.isMerged && cell.master!==cell))return ''
            return cell.text.replace(/\s+/g,' ').trim().slice(0,48)
          })
          if(cells.some(Boolean))rows.push(cells)
        }
        let line=''
        row.eachCell(cell=>{
          if(text.length+line.length<limit&&(!cell.isMerged||cell.master===cell)&&!sheet.getColumn(cell.col).hidden)line+=cell.text+' '
        })
        text=append(text,line,{sheetName:sheet.name,row:row.number})
      })
      if(rows.length)preview={name:sheet.name,rows}
      if(text.length>=limit)break
    }
    return text
  }
  return bytes.toString('utf8')
}
if(parentPort)void parse(Buffer.from(workerData.bytes),workerData.ext).then(text=>{
  parentPort!.postMessage({preview,locations,body:text.replace(/\0/g,' ').replace(/\s+/g,' ').trim().slice(0,limit)})
}).catch(()=>parentPort!.postMessage(null))
