import {setTimeout as delay} from 'node:timers/promises'
import shelf from '../../content/shelf.json' with {type:'json'}
import {canvas} from '../eda/scripts.ts'
import {deviceSchema,type Device} from './model.ts'

export type Eda={
  projectId:string
  pageId:string
  run<T>(code:string,args:object,timeoutMs:number):Promise<T>
}
type Link={uuid:string;libraryUuid:string}
type Hit=Link & {
  supplierId?:string;name:string;description?:string;otherProperty?:Record<string,unknown>
  classification?:string[]
  symbol?:Link;symbolUuid?:string;footprint?:Link & {name?:string};footprintUuid?:string;footprintName?:string
}
export type Candidate=Omit<Device,'pins'> & {symbol?:Link;package?:Link}
export const onPage=canvas+`
const {pageId}=__CLI__.args
if(projectId!==__CLI__.args.projectId) throw Error('工程已切换')
await ensure(pageId)
`

const searchScript=`
const rows=[]
for(const key of __CLI__.args.keys){
  for(let i=0;;i++){
    try{
      // 立创编号要逐个精确取，模糊搜索会混进数字相近的别的器件。
      if(/^C\\d+$/i.test(key)) rows.push((await eda.lib_Device.getByLcscIds([key.toUpperCase()]) ?? []).slice(0,1).map(h=>({...h,supplierId:key.toUpperCase()})))
      else rows.push(await eda.lib_Device.search(key,undefined,undefined,undefined,10,1) ?? [])
      break
    }catch(e){
      if(i>=5 || !/DOCUMENT_NOT_READY/.test(e?.code+' '+e)) throw e
      await new Promise(resolve=>setTimeout(resolve,500))
    }
  }
}
return rows
`
// 核对过引脚和封装的常用件。库里有些条目没写参数，以这里的为准。
export const known=new Map(shelf.map(p=>[p.lcsc,p]))
type Known=typeof shelf[number]
const sizeOf=(p:Known)=>p.use.match(/^0[68]0[35]/)?.[0]
const twin=(p:Known)=>sizeOf(p)?shelf.find(q=>q!==p && q.kind===p.kind && q.name===p.name && sizeOf(q)):undefined
// 同一阻值有大小两种封装时，只把用户选的那种给 AI 看。
export const shelfFor=(size:string)=>shelf.filter(p=>!twin(p) || sizeOf(p)===size)
// 功能相同、只是外形不同的几组，换的时候由 AI 重新接线。
const swaps=[['C330432','C209779'],['C2480','C8678'],['C2146','C20526'],['C474881','C20079','C492401']]
export function alternatives(lcsc:string):Known[] {
  const p=known.get(lcsc)
  if (!p) return []
  const other=twin(p)
  return other?[other]:swaps.find(g=>g.includes(lcsc))?.filter(id=>id!==lcsc).map(id=>known.get(id)!) ?? []
}
export const normalize=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase()

// 嘉立创刚启动时元件库还没准备好，等一会儿就行，不算失败。
async function patient<T>(work:()=>Promise<T>):Promise<T>{
  for(let left=10;;left--) try{return await work()}catch(e){
    if(!left||!/尚未初始化/.test(String((e as Error)?.message))) throw e
    await delay(1000)
  }
}

export async function search(eda:Eda,words:string[],signal?:AbortSignal) {
  const unique=new Map(words.filter(s=>s.trim()).map(s=>[normalize(s),s.trim()]))
  const found=new Map<string,Candidate[]>()
  const all=[...unique.values()]
  for(let i=0;i<all.length;i+=10){
    signal?.throwIfAborted()
    const keys=all.slice(i,i+10)
    const rows=await patient(()=>eda.run<Hit[][]>(searchScript,{keys},60000))
    signal?.throwIfAborted()
    for(const [j,key] of keys.entries()){
      const hits=new Map<string,Candidate>()
      for(const h of rows[j]??[]){
        const lcsc=h.supplierId
        if(!lcsc || !/^C(?!99)\d+$/.test(lcsc) || !h.uuid || !h.libraryUuid || !h.name || hits.has(h.uuid)) continue
        const props=Object.fromEntries(Object.entries(h.otherProperty??{}).filter(([,v])=>v!=null)
          .map(([k,v])=>[k,String(v)]))
        if(Array.isArray(h.classification)) props.classification=h.classification.join('/')
        Object.assign(props,known.get(lcsc)?.props)
        const link=(item:Link|undefined,uuid?:string)=>uuid ? {uuid,libraryUuid:item?.libraryUuid||h.libraryUuid} : undefined
        hits.set(h.uuid,{uuid:h.uuid,libraryUuid:h.libraryUuid,lcsc,name:h.name,description:h.description||known.get(lcsc)?.use||'',
          footprint:h.footprintName??h.footprint?.name??'',props,
          symbol:link(h.symbol,h.symbol?.uuid||h.symbolUuid||props.Symbol),
          package:link(h.footprint,h.footprint?.uuid||h.footprintUuid||props.Footprint)})
      }
      found.set(normalize(key),[...hits.values()])
    }
  }
  return found
}

type Point={x:number;y:number}
type Pad=Point & {padNumber:string}
type Geometry={pins:Device['pins'];pads:Pad[];source?:string}

// 封装几何只含焊盘。丝印的加号可能是文字，也可能是交叉的两条线。
function footprintData(source:string,pads:Pad[]) {
  const raw:Pad[]=[]
  const marks:Point[]=[],lines:{x1:number;y1:number;x2:number;y2:number}[]=[]
  for(const row of source.split(/\r?\n/)){
    try{
      const [head,body]=row.replace(/\|$/,'').split('||')
      const h=JSON.parse(head!),p=body?JSON.parse(body):h
      if(h.type==='PAD'&&p.num!=null) raw.push({padNumber:String(p.num),x:p.centerX,y:p.centerY})
      if(![3,4].includes(Number(p.layerId??p.layer))) continue
      if((p.text??p.value??p.content)?.toString().trim()==='+') marks.push(p)
      if(h.type==='LINE') lines.push({x1:p.startX??p.x1,x2:p.endX??p.x2,y1:p.startY??p.y1,y2:p.endY??p.y2})
      if(h.type==='POLY'&&p.path?.length===5&&p.path[2]==='L'){
        const [x1,y1,,x2,y2]=p.path
        lines.push({x1,y1,x2,y2})
      }
    }catch{continue}
  }
  for(const a of lines) for(const b of lines){
    if(a.x1===a.x2 && b.y1===b.y2 && (a.y1-b.y1)*(a.y2-b.y1)<0 && (b.x1-a.x1)*(b.x2-a.x1)<0 &&
      Math.abs(a.y1+a.y2-2*b.y1)<0.1 && Math.abs(b.x1+b.x2-2*a.x1)<0.1) marks.push({x:a.x1,y:b.y1})
  }
  const result=new Set<string>()
  for(const m of marks){
    const distance=(p:Point)=>Math.hypot(p.x-m.x,p.y-m.y)
    const [a,b]=(raw.length?raw:pads).toSorted((a,b)=>distance(a)-distance(b))
    if(a && b && distance(a)<distance(b)) result.add(a.padNumber)
  }
  return {numbers:[...new Set((pads.length?pads:raw).map(p=>String(p.padNumber??'')).filter(Boolean))],
    positive:result.size===1?[...result][0]:undefined}
}

const geometry=onPage+`
const {symbol,footprint,device}=__CLI__.args
let pins=[],pads=[],source
if(symbol) try{
  const g=await eda.lib_Symbol.getGeometry(symbol.uuid,symbol.libraryUuid)
  pins=g.pins.map(p=>({number:String(p.pinNumber??''),name:p.pinName??''}))
}catch{}
if(footprint){
  const {uuid,libraryUuid}=footprint
  try{pads=(await eda.lib_Footprint.getGeometry(uuid,libraryUuid))?.pads??[]}catch{}
  if(!pads.length||pads.length===2) try{source=await eda.lib_Footprint.getDocumentSource(uuid,libraryUuid)}catch{}
}
if(!pins.length || pins.some(p=>!p.number)){
  await ensure(pageId)
  const before=await snapshot(pageId)
  // 改板子时页面上已经有图，放到最右边的空处，不碰到别的线。
  const x=Math.max(0,...before.parts.map(p=>p.x),...before.lines.flatMap(w=>w.line.filter((_,i)=>i%2===0)))+1000
  const part=await components.create(device,x,400,'',0,false,true,true)
  const id=part?.getState_PrimitiveId()
  if(!id) throw Error('无法临时放置器件')
  try{pins=await readPins(id)}
  finally{
    await ensure(pageId,false)
    await remove(components,[id])
    await ensure(pageId)
    if((await snapshot(pageId)).parts.some(p=>p.id===id)) throw Error('临时器件未清除')
  }
}
return {pins,pads,source}
`

export async function readDevice(eda:Eda,c:Candidate):Promise<Device> {
  const {symbol,package:footprint,uuid,libraryUuid}=c
  const {pins,pads,source}=await patient(()=>eda.run<Geometry>(geometry,{projectId:eda.projectId,pageId:eda.pageId,
    symbol,footprint,device:{uuid,libraryUuid}},60000))
  const props={...c.props}
  delete props.padNumbers
  delete props.positivePad
  const {numbers,positive}=footprintData(source??'',pads)
  if(numbers.length) props.padNumbers=JSON.stringify(numbers)
  if(positive) props.positivePad=String(positive)
  // 库里的脚名只写了编号时，用核对过的名字，继电器和电解电容才分得清哪只脚是哪只。
  const names=known.get(c.lcsc)?.pins as Record<string,string>|undefined
  return deviceSchema.parse({...c,props,pins:names?pins.map(p=>({...p,name:names[p.number]??p.name})):pins})
}
