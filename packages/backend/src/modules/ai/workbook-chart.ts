import AdmZip from 'adm-zip'
import type {Worksheet} from 'exceljs'

export type Chart={kind:'bar'|'line';category:string;value:string;lastRow?:number}
const ns='http://schemas.openxmlformats.org'
const rel=ns+'/officeDocument/2006/relationships'
const drawing=ns+'/drawingml/2006'
const esc=(v:string)=>v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
const relationship=(type:string,target:string)=>
  '<Relationships xmlns="'+ns+'/package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>'

// ExcelJS emits worksheets but has no writer for native charts. Add drawing
// parts only to freshly generated sheets with no pre-existing drawing relations.
export function addChart(zip:AdmZip,ws:Worksheet,n:number,spec:Chart){
  const last=spec.lastRow??ws.rowCount
  if(last>ws.rowCount||last<2||last>2001)throw Error('range')
  const ref=(col:string,numeric:boolean)=>{
    if(!/^[A-Z]$/.test(col)||col.charCodeAt(0)-64>ws.columnCount)throw Error('column')
    const range="'"+ws.name.replace(/'/g,"''")+"'!$"+col+'$2:$'+col+'$'+last
    const type=numeric?'num':'str'
    let points=''
    for(let i=2;i<=last;i++){
      const cell=ws.getCell(col+i)
      const val=cell.formula?cell.result:cell.value
      if(val==null||numeric&&typeof val!=='number')throw Error('series')
      points+='<c:pt idx="'+(i-2)+'"><c:v>'+esc(String(val))+'</c:v></c:pt>'
    }
    return '<c:'+type+'Ref><c:f>'+esc(range)+'</c:f><c:'+type+'Cache><c:ptCount val="'+(last-1)+'"/>'+points+'</c:'+type+'Cache></c:'+type+'Ref>'
  }
  const category=ref(spec.category,false),values=ref(spec.value,true)
  const kind=spec.kind+'Chart'
  const series='<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>'+esc(ws.getCell(spec.value+'1').text)+'</c:v></c:tx>'+
    '<c:cat>'+category+'</c:cat><c:val>'+values+'</c:val></c:ser>'
  const chart='<c:chartSpace xmlns:c="'+drawing+'/chart"><c:chart><c:plotArea><c:layout/><c:'+kind+'>'+
    (spec.kind==='bar'?'<c:barDir val="col"/><c:grouping val="clustered"/>':'<c:grouping val="standard"/>')+
    series+'<c:axId val="1"/><c:axId val="2"/></c:'+kind+'>'+
    '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>'+
    '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx>'+
    '</c:plotArea><c:legend><c:legendPos val="b"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>'
  const anchor=(col:number,row:number)=>'<xdr:col>'+col+'</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'+row+'</xdr:row><xdr:rowOff>0</xdr:rowOff>'
  const frame='<xdr:wsDr xmlns:xdr="'+drawing+'/spreadsheetDrawing" xmlns:a="'+drawing+'/main" xmlns:r="'+rel+'">'+
    '<xdr:twoCellAnchor><xdr:from>'+anchor(ws.columnCount+1,1)+'</xdr:from><xdr:to>'+anchor(ws.columnCount+9,17)+'</xdr:to>'+
    '<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>'+
    '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="'+drawing+'/chart">'+
    '<c:chart xmlns:c="'+drawing+'/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>'
  const sheet='xl/worksheets/sheet'+n+'.xml',path='xl/drawings/drawing'+n+'.xml',part='xl/charts/chart'+n+'.xml'
  const links='xl/worksheets/_rels/sheet'+n+'.xml.rels'
  if(zip.getEntry(links))throw Error('existing relationships')
  zip.addFile(part,Buffer.from(chart))
  zip.addFile(path,Buffer.from(frame))
  zip.addFile(links,Buffer.from(relationship('drawing','../drawings/drawing'+n+'.xml')))
  zip.addFile('xl/drawings/_rels/drawing'+n+'.xml.rels',Buffer.from(relationship('chart','../charts/chart'+n+'.xml')))
  zip.updateFile(sheet,Buffer.from(zip.readAsText(sheet).replace('</worksheet>','<drawing r:id="rId1"/></worksheet>')))
  const override=(file:string,type:string)=>'<Override PartName="/'+file+'" ContentType="application/vnd.openxmlformats-officedocument.drawing'+type+'+xml"/>'
  zip.updateFile('[Content_Types].xml',Buffer.from(zip.readAsText('[Content_Types].xml').replace('</Types>',override(path,'')+override(part,'ml.chart')+'</Types>')))
}
