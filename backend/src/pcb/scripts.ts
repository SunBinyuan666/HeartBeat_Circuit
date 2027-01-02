import {region} from '../eda/scripts.ts'
import {outline} from './outline.ts'
import {W,H,holes,placed,same,silk,type Move,type Point,type RawBoard} from './board.ts'
import {via,type Stub} from '../design/ground.ts'
import {polygons,type Print} from '../design/print.ts'
import type {Violation} from './check.ts'

type Size={width:number;height:number}
export type Operation =
  | {kind:'undo';target:RawBoard}
  | {kind:'clear'}
  | {kind:'layers';count:2|4;names?:string[]}
  | {kind:'read'|'save'|'drc'|'export'|'orderCn'|'shop'}
  | {kind:'route';power?:string[];widths?:number[];config?:object}
  | {kind:'keepout';zones:{name:string;box:[number,number,number,number]}[]}
  | {kind:'ground';net:string;vias:Point[];stubs:Stub[]}
  | {kind:'pour';size?:Size;net?:string;power?:string}
  | {kind:'board';importParts:boolean;frame:boolean;holes:typeof holes;keep:string[];size?:Size}
  | {kind:'place';moves:Move[]}
  | {kind:'print';print:Print;remove:string[]}
  | {kind:'locate';refs:string[]}
export type Result = {raw:RawBoard;violations?:Violation[];files?:string[];url?:string;path?:string;made?:string[]}
export type Execute=(projectId:string,op:Operation,before?:RawBoard,signal?:AbortSignal)=>Promise<Result>

export const find=`const list=await eda.dmt_Pcb.getAllPcbsInfo()
const pcb=list.find(p=>p.name==='PCB1') ?? (list.length===1 && list[0])`
const open=`
const {projectId,op}=__CLI__.args
const E=eda.dmt_EditorControl
async function project(){
  if((await eda.dmt_Project.getCurrentProjectInfo())?.uuid!==projectId) throw Error('工程已切换')
}
await project()
${find}
if(!pcb?.uuid || pcb.parentProjectUuid && pcb.parentProjectUuid!==projectId) throw Error('没找到当前工程的 PCB1')
const tab=await E.openDocument(pcb.uuid)
if(!tab || !await E.waitForDocumentReady(tab)) throw Error('打开 PCB1 超时')
await E.activateDocument(tab)
const D=eda.pcb_Document
async function ensure(){
  await project()
  const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo()
  if(doc?.uuid!==pcb.uuid || doc.documentType!==3 || doc.parentProjectUuid!==projectId) throw Error('工程或 PCB 页已切换')
}
await ensure()
`
export const read=`
const id=p=>p.getState_PrimitiveId(), xy=p=>({x:p.getState_X(),y:p.getState_Y()})
const all=async key=>(await eda['pcb_Primitive'+key].getAll()).sort((a,b)=>id(a).localeCompare(id(b)))
async function inner(){
  if(!eda.pcb_Layer) return []
  const layers=await eda.pcb_Layer.getAllLayers()
  return layers.filter(l=>l.type==='SIGNAL' && l.layerStatus===1)
    .map(l=>({id:l.id ?? l.layerId,name:l.name})).filter(l=>l.id>=15)
}
const item=p=>({id:id(p),locked:p.getState_PrimitiveLock?.(),net:p.getState_Net?.()||'',layer:p.getState_Layer?.()})
const lettering=p=>({...item(p),...xy(p),rot:p.getState_Rotation(),size:p.getState_FontSize(),
  align:p.getState_AlignMode(),width:p.getState_LineWidth(),mirror:p.getState_Mirror?.()})
async function read(inventory){
  const copper=[1,2,...(await inner()).map(l=>l.id)]
  const parts=[],strings=[],outlines=[],holes=[],tracks=[],vias=[],pours=[],rats=[],extra=[],images=[],pins=new Set()
  const collect=async key=>{
    let rows=await all(key)
    if(key==='Pad') rows=rows.filter(p=>!pins.has(id(p)) && !p.getState_ParentComponentPrimitiveId?.())
    if(inventory) inventory[key]=rows.map(id)
    return rows
  }
  const attrs=await collect('Attribute')
  for(const p of await collect('Component')){
    const box=await eda.pcb_Primitive.getPrimitivesBBox([id(p)])
    if(!box) throw Error('元件外框没读全')
    const pads=(await p.getAllPins()).map(q=>{
      pins.add(id(q))
      const shape=q.getState_Pad(),rot=q.getState_Rotation(),a=rot*Math.PI/180
      const special=!Number.isFinite(shape?.[1]) || !Number.isFinite(shape?.[2])
      const size=(w,h)=>Math.abs(w*Math.cos(a))+Math.abs(h*Math.sin(a))
      return {...item(q),number:String(q.getState_PadNumber()),net:q.getState_Net()||null,...xy(q),
        shape,rot,w:special?null:size(shape[1],shape[2]),h:special?null:size(shape[2],shape[1]),hole:q.getState_Hole()?.[1]??null}
    }).sort((a,b)=>a.id.localeCompare(b.id))
    for(const pad of pads) if(pad.w===null){
      const bounds=await eda.pcb_Primitive.getPrimitivesBBox([pad.id])
      if(!bounds) throw Error('无法读取异形焊盘的大小')
      pad.w=bounds.maxX-bounds.minX
      pad.h=bounds.maxY-bounds.minY
    }
    const ref=p.getState_Designator()||''
    const a=attrs.find(a=>a.getState_ParentPrimitiveId()===id(p) && (a.getState_Key()==='Designator'||a.getState_Value()===ref))
    parts.push({...item(p),ref,...xy(p),rot:p.getState_Rotation(),supplier:p.getState_SupplierId(),model:p.getState_ManufacturerId(),
      footprint:p.getState_Footprint()?.uuid,props:p.getState_OtherProperty(),value:p.getState_OtherProperty()?.Value,bom:p.getState_AddIntoBom(),
      box:[box.minX,box.minY,box.maxX,box.maxY],pads,
      label:a && {...lettering(a),visible:a.getState_ValueVisible()}})
  }
  for(const a of attrs) extra.push({...lettering(a),key:a.getState_Key(),value:a.getState_Value(),visible:a.getState_ValueVisible()})
  for(const s of await collect('String')) strings.push({...lettering(s),text:s.getState_Text(),font:s.getState_FontFamily?.()})
  for(const p of await collect('Pad')){
    const h=p.getState_Hole(),pad={...item(p),...xy(p),shape:p.getState_Pad(),hole:h,metal:p.getState_Metallization()}
    if(h?.[0]==='ROUND' && !pad.metal) holes.push({...pad,d:h[1]})
    else extra.push(pad)
  }
  for(const p of await collect('Polyline')){
    const poly=p.getState_Polygon(),data={...item(p),width:p.getState_LineWidth(),source:poly.getSource()}
    if(data.layer===11) {
      const points=(${outline})(data.source)
      outlines.push({...data,points})
    }
    else extra.push(data)
  }
  for(const p of [...await collect('Line'),...await collect('Arc')]){
    const line={...item(p),x1:p.getState_StartX(),y1:p.getState_StartY(),x2:p.getState_EndX(),y2:p.getState_EndY(),
      width:p.getState_LineWidth(),angle:p.getState_ArcAngle?.()}
    if(copper.includes(line.layer)) tracks.push(line)
    else extra.push(line)
  }
  for(const p of await collect('Via')) vias.push({...item(p),...xy(p),d:p.getState_Diameter(),hole:p.getState_HoleDiameter()})
  for(const p of await collect('Pour')) pours.push({...item(p),source:p.getState_ComplexPolygon().getSource(),
    name:p.getState_PourName(),priority:p.getState_PourPriority(),width:p.getState_LineWidth(),fill:p.getState_PourFillMethod()})
  for(const p of await collect('Image')) images.push({...item(p),...xy(p),w:p.getState_Width(),h:p.getState_Height(),
    rot:p.getState_Rotation(),mirror:p.getState_HorizonMirror(),pieces:p.getState_ComplexPolygon()?.length})
  for(const key of ['Fill','Region','Dimension','Object']){
    for(const p of await collect(key)) extra.push({...item(p),data:p,source:p.getState_ComplexPolygon?.()?.getSource()})
  }
  // 取消布线后，嘉立创会把飞线计算留在停用状态，不重新打开就读不到飞线。
  if(await D.getCalculatingRatlineStatus?.()==='inactive') await D.startCalculatingRatline()
  let cursor
  do {
    const page=await D.getRatlines({cursor})
    for(const {net,start,end} of page.items) rats.push({net,x1:start.x,y1:start.y,x2:end.x,y2:end.y})
    cursor=page.nextCursor
    if(page.hasMore && !cursor) throw Error('飞线没有读全')
  } while(cursor)
  await ensure()
  return {uuid:pcb.uuid,parts,strings,outlines,holes,tracks,vias,pours,extra,rats,...(images.length && {images}),
    ...(copper.length>2 && {layers:copper.length})}
}
async function focus(raw,refs){
  const S=eda.pcb_SelectControl
  await S.clearSelected()
  if(!refs.length) return D.zoomToBoardOutline()
  const parts=raw.parts.filter(p=>refs.includes(p.ref))
  if(parts.length!==refs.length) throw Error('没有找到指定的 PCB 元件')
  const ids=parts.map(p=>p.id)
  await S.doSelectPrimitives(ids)
  const selected=await S.getAllSelectedPrimitives_PrimitiveId()
  if(!ids.every(id=>selected.includes(id))) throw Error('没有选中指定的元件')
  const {left,right,top,bottom}=(${region})(parts.flatMap(({box:[l,b,r,t]})=>[[l,b],[r,t]]))
  return E.zoomToRegion(left,right,top,bottom,tab)
}
`
// 布线器会给焊盘加泪滴。走线删了，泪滴有时还留在板上，和新走线短路，也让飞线算错。
// 嘉立创没有列出泪滴的接口，只能从图页源码里找：每行是「头||内容|」，后面的行盖过前面的，内容为空就是删了。
// doomed 是马上要删的走线、过孔和元件，连着它们的泪滴也算。
export const orphans=(source:string,doomed:string[]=[])=>{
  const dead=new Set(doomed),live=new Map<string,string>(),drops=new Map<string,string[]>()
  for(const line of source.split('\n')){
    const at=line.indexOf('||')
    if(at<0) continue
    try {
      const {id,type}=JSON.parse(line.slice(0,at)),body=line.slice(at+2).replace(/\|\s*$/,'')
      if(!id) continue
      const gone=body.length<5
      if(gone) live.delete(id); else live.set(id,type)
      if(type==='TEARDROP' && !gone) drops.set(id,JSON.parse(body).refs ?? [])
      else drops.delete(id)
    } catch {}
  }
  // 元件焊盘的编号是元件编号（16 位）加焊盘编号。
  return [...drops].filter(([,refs])=>!refs.every(r=>[r,r.slice(0,16)].some(i=>live.has(i) && !dead.has(i)))).map(([id])=>id)
}
// 必须先删泪滴再删走线。反过来，泪滴会从源码里消失，规则检查却还看得见，再也删不掉。
const sweep=`
async function sweep(doomed=[]){
  const source=await eda.sys_FileManager?.getDocumentSource()
  const ids=source?(${orphans})(source,doomed):[]
  await ensure()
  if(ids.length) await eda.pcb_PrimitiveFill.delete(ids)
}
`
// 嘉立创 4.1.140 撤销布线命令组时会漏掉一部分走线，补删后再往前撤又会把它们放回来。
// 所以命令组只用来方便用户按 Ctrl+Z，面板自己按快照还原，再逐项核对。
const restore=sweep+`
async function restore(now,want){
  const kinds={pours:'Pour',tracks:'Line',vias:'Via',strings:'String',images:'Image',holes:'Pad',outlines:'Polyline',parts:'Component'}
  const has=(list,p)=>(list??[]).some(q=>q.id===p.id)
  for(const key of Object.keys(kinds)) if((want[key]??[]).some(p=>!has(now[key],p)))
    throw Error('有图元已被替换，面板没法还原，请在嘉立创里按 Ctrl+Z')
  // 真机上偶尔有一次没对上，重读后再补，三次都不行才算失败。只删开始时就有的，不碰用户刚画的。
  const first=now
  let left
  for(let i=0;i<3;i++){
    if(i){
      await new Promise(r=>setTimeout(r,400))
      now=await read()
    }
    await sweep(Object.keys(kinds).flatMap(key=>(now[key]??[]).filter(p=>has(first[key],p) && !has(want[key],p)).map(p=>p.id)))
    for(const [key,kind] of Object.entries(kinds)){
      await ensure()
      const added=(now[key]??[]).filter(p=>has(first[key],p) && !has(want[key],p))
      const arcs=added.filter(p=>key==='tracks' && p.angle!==undefined).map(p=>p.id)
      const ids=added.map(p=>p.id).filter(id=>!arcs.includes(id))
      if(arcs.length) await eda.pcb_PrimitiveArc.delete(arcs)
      if(ids.length) await eda['pcb_Primitive'+kind].delete(ids)
    }
    // 晶振禁布区在 extra 里，重画板框前要清掉旧位置的禁布区。
    const added=now.extra.filter(p=>has(first.extra,p) && !has(want.extra,p))
    if(added.length){
      const ids=(await all('Region')).filter(p=>has(added,{id:id(p)})).map(id)
      await ensure()
      if(ids.length) await eda.pcb_PrimitiveRegion.delete(ids)
    }
    for(const p of want.parts){
      const q=now.parts.find(q=>q.id===p.id),a=p.label
      if(geometry({p})===geometry({p:q})) continue
      await ensure()
      await eda.pcb_PrimitiveComponent.modify(p.id,{x:p.x,y:p.y,rotation:p.rot})
      if(a) await eda.pcb_PrimitiveAttribute.modify(a.id,{x:a.x,y:a.y,rotation:a.rot,alignMode:a.align,
        valueVisible:a.visible,keyVisible:false,fontSize:a.size,lineWidth:a.width,mirror:a.mirror})
    }
    const after=await read()
    left=Object.keys(want).filter(key=>key!=='rats' && geometry({v:after[key]})!==geometry({v:want[key]}))
    if(!left.length) return after
  }
  const names={parts:'元件',strings:'丝印',images:'图案',outlines:'板框',holes:'安装孔',tracks:'走线',vias:'过孔',pours:'铺铜',extra:'文字或禁布区'}
  throw Error('没能完全还原（'+left.map(key=>names[key]??key).join('、')+'），请核对电路板，或在嘉立创里按 Ctrl+Z')
}
`
const stack=`
async function setLayers(count,names=[]){
  await ensure()
  const L=eda.pcb_Layer
  if(!await L.setTheNumberOfCopperLayers(count)) throw Error('未能设为 '+count+' 层，请检查内层是否还有图元。')
  for(const [i,name] of names.entries()){
    await ensure()
    if(!await L.modifyLayer(15+i,{name})) throw Error('内层 '+(15+i)+' 命名失败。')
  }
  const active=await inner()
  if(active.length!==count-2 || count===4 && ![15,16].every((id,i)=>active.some(l=>l.id===id && (!names[i] || l.name===names[i]))))
    throw Error('铜层数或内层名称回读不符，请检查叠层。')
}
`
const clear=sweep+`
const labels={Line:'走线',Arc:'圆弧',Via:'过孔',Pour:'铺铜',Region:'禁布区',Fill:'填充',String:'丝印文字',
  Image:'图片',Polyline:'板框或多段线',Dimension:'尺寸',Object:'对象',Pad:'安装孔或独立焊盘',Component:'元件',Attribute:'属性文字'}
const names=(await inner()).sort((a,b)=>a.id-b.id).map(l=>l.name)
for(const key of Object.keys(labels)) if(key!=='Attribute' && inventory[key].length && !eda['pcb_Primitive'+key].delete)
  throw Error('嘉立创不支持清除'+labels[key]+'，已停止清板。')
async function cleared(){
  const rest={},after=await read(rest)
  const left=Object.keys(labels).filter(k=>rest[k].length).map(k=>labels[k]+' '+rest[k].length+' 个')
  if(after.rats.length) left.push('飞线 '+after.rats.length+' 条')
  if(left.length) throw Error('清板后还剩'+left.join('、')+'。')
  return after
}
const {groupId}=await D.beginCommandGroup('芯动回路 清空 PCB')
if(!groupId) throw Error('无法开始清板')
let committed=false
try {
  await sweep(Object.values(inventory).flat())
  for(const key of Object.keys(labels)){
    let ids=inventory[key]
    // 位号等属性随元件一起删除，只补删一开始就在板上的独立文字。
    if(key==='Attribute' && ids.length) ids=(await all(key)).map(id).filter(i=>ids.includes(i))
    if(!ids.length) continue
    await ensure()
    try {
      await eda['pcb_Primitive'+key].delete(ids)
    } catch(e) {
      throw Error('清除'+labels[key]+'失败：'+e.message)
    }
  }
  await cleared()
  if(raw.layers) await setLayers(2)
  if(!await D.commitCommandGroup(groupId)) throw Error('嘉立创未确认清板。')
  committed=true
  const after=await cleared()
  if(after.layers) throw Error('清板后仍有 '+after.layers+' 层。')
  return {raw:after}
} catch(e) {
  let reason=e.message,restored=false
  try {
    await ensure()
    if(!committed){
      if(raw.layers && !(await inner()).length) await setLayers(raw.layers,names)
      if(D.rollbackCommandGroup) await D.rollbackCommandGroup(groupId)
      else await D.commitCommandGroup(groupId)
    }
    restored=geometry(await read())===geometry(raw)
  } catch(r) {
    reason+=' '+r.message
  }
  if(restored) throw Error(reason+' 已核对，原板图元完整。')
  throw Error(reason+' 未能确认已还原，PCB 可能只清除了一部分，请核对叠层和图元，必要时在嘉立创里按 Ctrl+Z。')
}
`
const polygon=`
const {width:W,height:H}=op.size ?? {width:${W},height:${H}}
const poly=m=>eda.pcb_MathPolygon.createPolygon([m,-m,'L',W-m,-m,W-m,-H+m,m,-H+m,m,-m])
`
const edits={
  board:`
    if(op.importParts) {
      await D.importChanges(undefined,true)
      await ensure()
    }
    if(op.frame) await eda.pcb_PrimitivePolyline.create('',11,poly(0),10,false)
    for(const {x,y,d} of op.holes) await eda.pcb_PrimitivePad.create(12,'',x,y,0,['ELLIPSE',d,d],'',['ROUND',d],0,0,0,false)
  `,
  place:`
    const {layer,size,width,align,rot}=${JSON.stringify(silk)}
    for(const {id,x,y,rotation,label,strings} of op.moves){
      await ensure()
      const a=raw.parts.find(p=>p.id===id)?.label
      if(!a || a.locked) throw Error('没有找到可移动的丝印位号')
      await eda.pcb_PrimitiveComponent.modify(id,{x,y,rotation})
      await eda.pcb_PrimitiveAttribute.modify(a.id,{...label,rotation:rot,alignMode:align,valueVisible:true,
        keyVisible:false,fontSize:size,lineWidth:width,mirror:false})
      for(const s of strings??[]){
        if(raw.strings.some(q=>q.layer===layer && Math.hypot(q.x-s.x,q.y-s.y)<1)) continue
        await eda.pcb_PrimitiveString.create(layer,s.x,s.y,s.text,'default',size,width,align,rot,false,0,false,false)
      }
    }
  `,
  // 晶振身下不许走线，地铜照铺。区域留在工程里，用户以后自己改线也受它保护。
  keepout:`
    for(const {name,box:[l,b,r,t]} of op.zones){
      await ensure()
      const shape=eda.pcb_MathPolygon.createPolygon([l,t,'L',r,t,r,b,l,b,l,t])
      if(!await eda.pcb_PrimitiveRegion.create(12,shape,[5],name,10,false)) throw Error('禁止布线区没有画上')
    }
  `,
  ground:`
    for(const v of op.vias){await ensure();await eda.pcb_PrimitiveVia.create(op.net,v.x,v.y,${via.hole},${via.d})}
    for(const s of op.stubs){await ensure();await eda.pcb_PrimitiveLine.create(op.net,s.layer,s.x1,s.y1,s.x2,s.y2,s.width)}
  `,
  pour:`
    await sweep()
    const gnd=op.net ?? 'GND'
    for(const layer of raw.layers===4?[1,2,15,16]:[1,2]){
      const net=layer===16?op.power ?? gnd:gnd
      await ensure()
      // 四层板布线时，布线器会自己铺好内层。后来又打了孔，要重新铺一遍才会避开它们。
      const old=raw.pours.find(p=>p.layer===layer && p.net===net)
      const pour=old?(await all('Pour')).find(p=>id(p)===old.id):await eda.pcb_PrimitivePour.create(net,layer,poly(20),'solid',false,net+layer,0,10,false)
      await pour.rebuildCopperRegion()
    }
  `,
  // 先印新的再擦旧的，中途出错时旧的还在。
  print:`
    const {texts,stamps}=op.print
    for(const t of texts){
      await ensure()
      const p=await eda.pcb_PrimitiveString.create(t.layer,t.x,t.y,t.text,'default',t.size,t.width,5,0,false,0,false,false)
      const b=p && await eda.pcb_Primitive.getPrimitivesBBox([id(p)]),[l,d,r,u]=t.box
      if(!b) throw Error('文字没有印上去')
      if(b.minX<l-5 || b.minY<d-5 || b.maxX>r+5 || b.maxY>u+5) throw Error('字比预计的大，会压到旁边，请写短一点')
      made.push(id(p))
    }
    for(const s of stamps){
      await ensure()
      // 背面的图形由嘉立创自己翻面，起点是从正面看的右上角。
      const p=await eda.pcb_PrimitiveImage.create(s.layer===3?s.x:s.x+s.w,s.y,
        eda.pcb_MathPolygon.createComplexPolygon(s.shape),s.layer,s.w,s.h,0,false,false)
      const b=p && await eda.pcb_Primitive.getPrimitivesBBox([id(p)])
      if(!b || Math.abs(b.minX-s.x)>2 || Math.abs(b.maxY-s.y)>2 || Math.abs(b.maxX-b.minX-s.w)>2) throw Error('图案没有印到位')
      made.push(id(p))
    }
    for(const [key,kind] of [['strings','String'],['images','Image']]){
      const ids=(raw[key]??[]).filter(p=>op.remove.includes(p.id)).map(p=>p.id)
      if(ids.length) await eda['pcb_Primitive'+kind].delete(ids)
    }
  `,
  route:`
    const {jobId}=await D.startAutoRouting({optimization:2,existingPrimitiveMode:op.config?.keepExisting?'keep':undefined,engineConfig:op.config ?? {classes:[
      {name:'power',nets:op.power ?? ['3V3','GND'],widths:op.widths ?? [20,12,10],priority:5},{name:'sig',nets:['*'],width:10}]}})
    if(!jobId) throw Error('没有启动自动布线')
    return {jobId,groupId}
  `
}
export function script(op:Operation,before?:RawBoard) {
  // 大板的快照可能超过 Windows 命令行长度，随代码通过 stdin 传入。
  const writes=!['read','save','locate','drc','orderCn','shop','export','clear','layers'].includes(op.kind)
  const start=open+read+`const geometry=${same}
`+(writes?restore:'')+`
${op.kind==='clear'?'const inventory={}':''}
const raw=await read(${op.kind==='clear'?'inventory':''})
if(${before?'geometry(raw)!==geometry('+JSON.stringify(before)+')':'false'}) throw Error('板子已变化，已停止，请重新检查。')
if(${['orderCn','export','drc'].includes(op.kind)} && raw.rats.length) throw Error('还有飞线，请重新检查。')
`
  switch(op.kind){
    case 'read':return start+'return {raw}'
    case 'save':return start+'if(!await D.save(pcb.uuid)) throw Error("电路板没有保存成功。");return {raw}'
    case 'layers':return start+stack+`
      if((op.names?.length ?? 0)>op.count-2) throw Error('内层名称数量超出铜层数。')
      await setLayers(op.count,op.names)
      return {raw:await read()}`
    case 'clear':return start+stack+clear
    case 'locate':return start+'if(await focus(raw,op.refs)===false) throw Error("定位失败");return {raw}'
    case 'undo':return start+`
      return {raw:await restore(raw,${JSON.stringify(op.target)})}`
    case 'drc':return start+`
      const pass=await eda.pcb_Drc.check(true,false,false)
      const result=pass===true?null:await eda.pcb_Drc.checkDetailed()
      const violations=pass===true?[]:result?.violations?.length?result.violations:[{ruleName:'DRC 没有通过或结果不完整'}]
      return {raw:await read(),violations}`
    case 'orderCn':return start+'return {raw,url:await eda.pcb_ManufactureData.getPcbOrderUrl()}'
    case 'shop':return start+'return {raw,url:await eda.pcb_ManufactureData.getComponentsOrderUrl()}'
    case 'export':return start+`
      const M=eda.pcb_ManufactureData
      async function encode(f){
        if(!f?.size) throw Error('嘉立创未生成生产文件')
        const u=new Uint8Array(await f.arrayBuffer())
        let str=''
        for(let i=0;i<u.length;i+=8192) str+=String.fromCharCode(...u.subarray(i,i+8192))
        return btoa(str)
      }
      const files=[await encode(await M.getGerberFile('Gerber')),await encode(await M.getBomFile('bom','csv')),
        await encode(await M.getPickAndPlaceFile('pnp','csv'))]
      return {raw:await read(),files}`
    default:return start+polygon+`
      const {groupId}=await D.beginCommandGroup('芯动回路 '+op.kind)
      if(!groupId) throw Error('无法开始 PCB 编辑')
      let after
      const made=[]
      try {
        ${op.kind==='print'?'Object.assign(op,'+JSON.stringify({remove:op.remove,print:{texts:op.print.texts,
          stamps:op.print.stamps.map(({rows,...s})=>({...s,shape:polygons(rows)}))}})+')':''}
        ${edits[op.kind]}
        await ensure()
        after=await read()
        ${op.kind==='place'?`for(const m of op.moves) if(!(${placed})(after,m,${JSON.stringify(silk)}))
          throw Error(m.ref+' 的元件、位号或引脚文字回读不符，已停止摆放。')`:''}
        if(op.kind==='board' && raw.parts.some(p=>op.keep.includes(p.id) &&
          !after.parts.some(q=>q.ref===p.ref && Math.hypot(q.x-p.x,q.y-p.y)<1 && q.rot===p.rot)))
          throw Error('导入会影响原有元件，已停止，请检查电路板。')
        if(!await D.commitCommandGroup(groupId)) throw Error('嘉立创未确认写入')
      } catch(e) {
        await ensure()
        await D.commitCommandGroup(groupId).catch(()=>false)
        await restore(await read(),raw).catch(r=>{throw Error(e.message+'。'+r.message)})
        throw e
      }
      if(op.kind==='place') await focus(after,op.moves.map(m=>m.ref)).catch(()=>false)
      if(op.kind==='board') await D.zoomToBoardOutline()
      return {raw:after${op.kind==='print'?',made':''}}`
  }
}
// 取消后状态会先变成 canceled，走线却还在往板上写，写完又变回 completed。
// 所以取消只用于超时，并且要等走线数量不再变化才还原。
export const poll=(before:RawBoard)=>open+read+`const geometry=${same}
`+restore+`
const {jobId,groupId,cancel}=__CLI__.args
const over=s=>!s || ['completed','failed','canceled','cancelled'].includes(s.state)
let status=await D.getAutoJobStatus(jobId)
if(!cancel && !over(status)) return {pending:true}
if(!cancel && status?.state==='completed' && status.partial===false){
  if(!await D.commitCommandGroup(groupId)) throw Error('布线结果未确认')
  return {pending:false}
}
if(!over(status)) await D.cancelAutoJob(jobId).catch(()=>false)
let last,still=0
for(let i=0;i<50 && still<6;i++){
  await new Promise(r=>setTimeout(r,200))
  status=await D.getAutoJobStatus(jobId)
  const mark=[status?.state,status?.progress,(await all('Line')).length,(await all('Via')).length].join()
  still=over(status) && mark===last?still+1:0
  last=mark
}
if(still<6) throw Error('自动布线没有停下来，请检查电路板。')
await D.commitCommandGroup(groupId).catch(()=>false)
await restore(await read(),${JSON.stringify(before)})
throw Error('自动布线未完成，请检查飞线后再试。')
`
