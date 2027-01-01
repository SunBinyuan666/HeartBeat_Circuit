import type {Undo} from '../eda/adapter.ts'
import {openCopyPage} from '../eda/scripts.ts'
import {onPage,type Eda} from './library.ts'
import {designSchema,type Design} from './model.ts'
import {verify} from './verify.ts'

// columns 是这一行里已经摆过的列，y 是列里下一个空位的上沿。
type Cursor={columns:{x:number;w:number;y:number}[];x:number;top:number;height:number;block:string;left:number;right:number;bottom:number}
type Batch={undo:Undo;cursor:Cursor}
// 快照和多脚器件可能超过 Windows 命令行长度，随脚本走 stdin。
const inline=(data:unknown)=>'JSON.parse('+JSON.stringify(JSON.stringify(data))+')'
const edit=(batch:object[])=>onPage+`
const parts=${inline(batch)}
const {cursor,offset,wireCount}=__CLI__.args
const before=await snapshot(pageId)
if(before.parts.length!==offset||before.lines.length!==wireCount)
  throw Error(offset?'原理图已变化':'需要空白原理图')
const added=new Set(),drawn=new Set()
const deadline=Date.now()+115000
function checkTime(){
  if(Date.now()>deadline) throw Error('编辑即将超时')
}
async function delta(){
  const now=await snapshot(pageId)
  return changes(pageId,{parts:[],lines:[]},{
    parts:now.parts.filter(x=>added.has(x.id)),lines:now.lines.filter(x=>drawn.has(x.id))})
}
async function pinsOf(id){
  const [pins]=await readComplete(async()=>[await components.getAllPinsByPrimitiveId(id)])
  return pins.map(q=>({number:String(q.getState_PinNumber()),name:q.getState_PinName?.()??'',
    x:q.getState_X(),y:q.getState_Y(),rotation:q.getState_Rotation?.()}))
}
// 视野只影响看，动不了就算了。
async function look(a){
  try{ await eda.dmt_EditorControl.zoomToRegion(a.minX,a.maxX,a.maxY,a.minY) }catch{}
}
try{
  if(!offset){
    const sheet=(await components.getAll(undefined,false)).find(p=>p.getState_ComponentType?.()==='sheet')
    const box=sheet&&await eda.sch_Primitive?.getPrimitivesBBox([sheet.getState_PrimitiveId()])
    if(box){
      cursor.x=cursor.left=box.minX+45
      cursor.top=box.maxY-45
      cursor.right=box.maxX-45
      cursor.bottom=box.minY+120
    }
    else{
      // 练习工程是「无图纸」，没有边界：排不下就往下接着排，有上百个脚的芯片时再放宽一点。
      cursor.bottom=-100000
      if(__CLI__.args.wide) cursor.right=1710
    }
    await look(box??{minX:0,maxX:cursor.right+60,minY:0,maxY:825})
  }
  for(const p of parts){
    checkTime()
    await ensure(pageId,false)
    // 先在右边的空地上量尺寸再搬过来。大芯片有几百格高，直接放在旁边会盖住画好的元件，搬动时还会牵动它们的导线。
    const sx=Math.round(cursor.right/5)*5+1000,sy=Math.round(cursor.top/5)*5-400
    const id=await put({...p,x:sx,y:sy,rotation:0,mirror:false},id=>added.add(id))
    const measured=await pinsOf(id)
    const box=await eda.sch_Primitive?.getPrimitivesBBox([id])
    const xs=measured.map(q=>q.x),ys=measured.map(q=>q.y)
    // 有引脚的一边要留引线的位置，元件多时没引脚的一边只留写字的位置。
    const margin=a=>!__CLI__.args.dense?40:measured.some(q=>q.rotation===a)?35:20
    const left=Math.min(sx-10,box?.minX??sx,...xs)-margin(180),right=Math.max(sx+10,box?.maxX??sx,...xs)+margin(0)
    const top=Math.max(sy+10,box?.maxY??sy,...ys)+margin(90),bottom=Math.min(sy-10,box?.minY??sy,...ys)-margin(270)
    const w=right-left,h=top-bottom
    // 元件多时，矮的往同一行高芯片旁边的空处叠，一张图纸才放得下。
    const column=__CLI__.args.dense&&cursor.columns.find(c=>w<=c.w&&c.y-h>=cursor.top-cursor.height)
    if(!column&&cursor.block && cursor.block!==p.block){
      cursor.x+=30
      if(cursor.x+w+120*(p.groupSize-1)>cursor.right && w+120*(p.groupSize-1)<=cursor.right-cursor.left &&
        !__CLI__.args.dense) cursor.x=cursor.right
    }
    if(!column&&cursor.x+w>cursor.right){
      cursor.columns=[]
      cursor.x=cursor.left
      cursor.top-=cursor.height+10
      cursor.height=0
    }
    const at=column?{x:column.x,y:column.y}:{x:cursor.x,y:cursor.top}
    if(at.x+w>cursor.right||at.y-h<cursor.bottom) throw Error('图纸放不下 '+p.designator)
    const x=Math.round((at.x+sx-left)/5)*5,y=Math.round((at.y+sy-top)/5)*5
    if(!Number.isFinite(x+y)||!await components.modify(id,{x,y})) throw Error('移动失败 '+p.designator)
    const pins=await pinsOf(id)
    // 库里脚名只写了编号的（继电器、电解电容），设计里用的是核对过的名字，这里只能对编号。
    if(pins.length!==p.pins.length || !p.pins.every(q=>pins.some(a=>a.number===q.number&&[q.name,a.number].includes(a.name))))
      throw Error(p.designator+' 实际脚号或脚名与设计不一致：库里是 '+pins.map(a=>a.number+'='+a.name).join('、'))
    for(const q of pins){
      const net=p.pins.find(a=>a.number===q.number).net
      if(!net) continue
      checkTime()
      const dir={0:[30,0],90:[0,30],180:[-30,0],270:[0,-30]}[q.rotation]
      if(!dir) throw Error(p.designator+' 引脚朝向未知')
      const ex=q.x+dir[0],ey=q.y+dir[1]
      if(![q.x,q.y,ex,ey].every(Number.isFinite)||Math.min(q.x,ex)<at.x||Math.max(q.x,ex)>at.x+w||
         Math.max(q.y,ey)>at.y||Math.min(q.y,ey)<at.y-h) throw Error(p.designator+' 引脚或导线越界')
      await line([q.x,q.y,ex,ey],net,id=>drawn.add(id))
    }
    cursor.block=p.block
    if(column) column.y-=h+10
    else{
      cursor.columns.push({x:at.x,w,y:at.y-h-10})
      cursor.height=Math.max(cursor.height,h)
      cursor.x+=w+10
    }
  }
  await ensure(pageId)
  const low=cursor.top-cursor.height
  if(low<0) await look({minX:0,maxX:cursor.right+60,minY:low-40,maxY:825})
  const undo=await delta()
  if(undo.added.length!==parts.length||undo.after.length!==drawn.size||
     parts.some(p=>!undo.added.some(a=>a.designator===p.designator))) throw Error('图元回读不完整')
  return {undo,cursor}
}catch(error){
  await ensure(pageId,false)
  await restore(await delta(),await snapshot(pageId))
  const left=await delta()
  if(left.added.length||left.after.length) throw Error(String(error)+'；本批图元未清除')
  throw error
}
`

const readback=onPage+`
const rows=Object.values(JSON.parse(await eda.sch_Netlist.getNetlist()).components)
await ensure(pageId)
return rows.flatMap(c=>Object.entries(c.pinInfoMap).map(([k,p])=>
  [c.props.Designator+'.'+(p.number??k),p.net??'']))
`

type Sheet={parts:Undo['removed'];lines:Undo['before']}
const save=`
if(!await eda.sch_Document.save()) throw Error('保存失败')
return true`
// 做完电路板后，嘉立创停在 PCB 那一页。要动原理图，先切回来。
export const front=(eda:Eda)=>eda.run<string>(openCopyPage,{pcb:false},30000)
// 留备份前先存盘，用户在嘉立创里改了还没保存的也要备进去。
export async function keep(eda:Eda){
  await front(eda)
  await eda.run<true>(onPage+save,{projectId:eda.projectId,pageId:eda.pageId},60000)
}

export async function erase(eda:Eda,signal?:AbortSignal):Promise<void>{
  const page={projectId:eda.projectId,pageId:eda.pageId}
  async function run<T>(code:string){
    const result=await eda.run<T>(onPage+code,page,150000)
    if(result==null) throw Error('工程已关闭')
    return result
  }
  signal?.throwIfAborted()
  const before=await run<Sheet>('return await snapshot(pageId)')
  signal?.throwIfAborted()
  try{
    for(const key of ['lines','parts'] as const){
      const rows=before[key]
      for(let i=0;i<rows.length;i+=64){
        const batch=rows.slice(i,i+64)
        await run(`
const batch=${inline(batch)},now=(await snapshot(pageId)).${key}
if(!batch.every(p=>now.some(q=>q.id===p.id&&same(p,q)))) throw Error('原理图已变化')
await remove(${key==='lines'?'wires':'components'},batch.map(p=>p.id))
return true`)
        signal?.throwIfAborted()
      }
    }
    await run(`
const back=await snapshot(pageId)
if(back.parts.length||back.lines.length) throw Error('原理图未清空')
${save}`)
    signal?.throwIfAborted()
  }catch(error){
    // 删除可能只完成了一部分。先补元件再补导线，按画图时的批量限制恢复。
    try{
      const now=await run<Sheet>('return await snapshot(pageId)')
      const removed=before.parts.filter(p=>!now.parts.some(q=>q.id===p.id))
      const lines=before.lines.filter(w=>!now.lines.some(q=>q.id===w.id))
      const failures=[]
      while(removed.length||lines.length){
        const batch=removed.splice(0,6)
        const item={...page,added:[],after:[],removed:batch,before:batch.length?[]:lines.splice(0,48)}
        try{await run(`await restore(${inline(item)},await snapshot(pageId))
return true`)}catch(e){failures.push(String(e))}
      }
      if(failures.length) throw Error(failures.join('、'))
      await run(`
const before=${inline(before)},back=await snapshot(pageId)
function matches(a,b){
  if(a.length!==b.length) return false
  for(const p of a){
    const i=b.findIndex(q=>same(p,q))
    if(i<0) return false
    b.splice(i,1)
  }
  return true
}
if(!matches(before.parts,back.parts)||!matches(before.lines,back.lines)) throw Error('画布与原图不一致')
${save}`)
    }catch(e){throw Error(String(error)+'；恢复不完整 '+String(e))}
    throw error
  }
}

export async function draw(design:Design,eda:Eda,signal?:AbortSignal,onBatch?:(refs:string[])=>void,tight=false):Promise<Undo[]> {
  const d=designSchema.parse(design)
  const {problems}=verify(d)
  if(problems.length) throw Error(problems[0]!.message)
  const expected=new Map(d.nets.flatMap(n=>n.pins.map(id=>[id,n.name] as const)))
  for(const id of d.nc) expected.set(id,'')
  const parts=d.blocks.flatMap(b=>b.refs.map(designator=>{
    const {uuid,libraryUuid,pins}=d.parts.find(p=>p.ref===designator)!.device
    return {block:b.id,groupSize:b.refs.length,designator,device:{uuid,libraryUuid},
      pins:pins.map(q=>({...q,net:expected.get(designator+'.'+q.number)}))}
  }))
  const page={projectId:eda.projectId,pageId:eda.pageId}
  let cursor:Cursor={columns:[],x:50,left:50,right:1110,top:780,bottom:120,height:0,block:''}
  const items:Undo[]=[]
  let reading=false
  try{
    for(let i=0;i<parts.length;){
      const offset=i
      let count=0
      do{count+=parts[i++]!.pins.length}while(i<parts.length&&i-offset<6&&count+parts[i]!.pins.length<=48)
      const batch=parts.slice(offset,i)
      onBatch?.(batch.map(p=>p.designator))
      signal?.throwIfAborted()
      const result:Batch=await eda.run(edit(batch),{...page,cursor,offset,dense:tight || parts.length>24,wide:parts.some(p=>p.pins.length>60),
        wireCount:items.reduce((n,item)=>n+item.after.length,0)},150000)
      items.push(result.undo)
      cursor=result.cursor
    }
    onBatch?.([])
    signal?.throwIfAborted()
    reading=true
    const actual=await eda.run<[string,string][]>(readback,page,150000)
    signal?.throwIfAborted()
    for(const [pin,net] of actual){
      if(expected.get(pin)!==net) throw Error('网表回读不一致 '+pin+' 预期 '+expected.get(pin)+' 实际 '+net)
      expected.delete(pin)
    }
    if(expected.size) throw Error('网表回读缺少 '+[...expected.keys()].join('、'))
    return items
  }catch(error){
    const failures=[]
    for(const item of items.reverse()){
      const code=onPage+`
const item=${inline(item)}
await restore(item,await snapshot(pageId))
const back=await snapshot(pageId)
if(item.added.some(p=>back.parts.some(x=>x.id===p.id))||item.after.some(w=>back.lines.some(x=>x.id===w.id)))
  throw Error('仍有本批图元，可能已被修改')
return true`
      try{await eda.run(code,page,150000)}catch(e){failures.push(String(e))}
    }
    // getNetlist 会存盘，失败时也要把撤销结果写回。
    if(reading) try{await eda.run(onPage+save,page,150000)}
    catch(e){failures.push(String(e))}
    if(failures.length) throw Error(String(error)+'；清理异常 '+failures.join('、'))
    // 元件不多但有大芯片时，宽松的排法也可能放不下，清干净后挤紧一点重画一次。
    if(!tight && parts.length<=24 && /图纸放不下/.test(String(error))) return draw(design,eda,signal,onBatch,true)
    throw error
  }
}
