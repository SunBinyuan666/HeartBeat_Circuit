import {isDeepStrictEqual} from 'node:util'
import type {z} from 'zod'
import type {Provider} from '../ai/provider.ts'
import {designSchema,type Design,type Device,type Problem} from './model.ts'
import {rules,planPrompt,planSchema,selectPrompt,selectSchema,wirePrompt,wiringSchema} from './prompts.ts'
import {known,normalize,search,readDevice,shelfFor,type Candidate,type Eda} from './library.ts'
import type {Prefs} from './cost.ts'
import {misfit,polarity,verify} from './verify.ts'
import {draw} from './draw.ts'

type Plan=z.infer<typeof planSchema>
type Wiring=z.infer<typeof wiringSchema>
export type Event={stage:'plan'|'search'|'select'|'pins'|'wire'|'verify'|'repair'|'review'|'draw'|'readback'|'done'|'failed'
  message:string;refs:string[];design?:Design;plan?:Outline}
// 选料前就能给用户看的方案。
type Outline=Pick<Design,'title'|'summary'|'assumptions'|'blocks'> & {parts:Pick<Design['parts'][number],'ref'|'kind'|'role'|'why'>[]}
export type Options={provider:Provider;eda:Eda;prefs?:Prefs;signal?:AbortSignal;onEvent?:(event:Event)=>void}
// 开工前的两个选择，由程序写进要求里。用户在原话里点名的封装优先。
const wish=({make,size}:Prefs)=>`\n小电阻、小电容和 LED 用 ${size} 封装。`
  +(make==='hand'?'用户自己手工焊，同样功能选引脚间距大的封装，不选 QFN、BGA。':'由工厂贴片，同样功能优先选贴片件，少用插件。')
  +'用户原话点名了别的封装或型号就照原话。'
const suggestion='建议改成 5V 直流供电、低速有线控制的 LED 演示板，使用成品低压电源，控制在 40 件以内。'

function diff(old:Design,next:Design){
  function compare<T>(a:T[],b:T[],key:(v:T)=>string){
    const before=new Map(a.map(x=>[key(x),x])),after=new Map(b.map(x=>[key(x),x]))
    return {added:[...after.keys()].filter(k=>!before.has(k)),removed:[...before.keys()].filter(k=>!after.has(k)),
      changed:[...after.keys()].filter(k=>before.has(k)&&!isDeepStrictEqual(before.get(k),after.get(k)))}
  }
  const nets=(d:Design)=>[...d.nets.map(n=>({...n,pins:n.pins.toSorted()})),{name:'(NC)',pins:d.nc.toSorted()}]
  return {parts:compare(old.parts,next.parts,p=>p.ref),nets:compare(nets(old),nets(next),n=>n.name)}
}

function compact({name,lcsc,uuid,description,footprint,props}:Omit<Device,'pins'>){
  return {name,lcsc,uuid,footprint,description:description.slice(0,220),
    props:Object.fromEntries(Object.entries(props).filter(([k])=>/value|voltage|current|resistance|class|type|color/i.test(k)))}
}

// AI 常把网络写成 +3.3V、USB_D-、~RESET。只是写法问题，程序改成合格的名字，不为它返工。
export function tidyNets(w:Wiring,previous?:Design):Wiring {
  const names=new Map<string,string>(),taken=new Set(previous?.nets.map(n=>n.name))
  function clean(raw:string){
    const old=names.get(raw)
    if(old) return old
    let name=raw.trim()
    if(!previous?.nets.some(n=>n.name===name)){
      name=name.toUpperCase().replace(/(\d+)\.(\d+)V/g,'$1V$2').replace(/^[~!/\\]+(?=[A-Z])/,'N_').replace(/-$/,'_N')
        .replace(/[^A-Z0-9_+]+/g,'_').replace(/^_+|_+$/g,'')||'NET'
      const base=name
      for(let i=2;taken.has(name);i++) name=base+'_'+i
      taken.add(name)
    }
    names.set(raw,name)
    return name
  }
  // 先认原名就合格的，免得它们被改过名的挤掉。
  for(const n of w.nets) if(/^[A-Z0-9_+]+$/.test(n.name)){names.set(n.name,n.name);taken.add(n.name)}
  return {...w,nets:w.nets.map(n=>({...n,name:clean(n.name)})),
    removeNets:w.removeNets.map(n=>previous?.nets.some(p=>p.name===n)?n:clean(n))}
}
function mergeNets(previous:Design|undefined,w:Wiring){
  const names=new Set([...w.removeNets,...w.nets.map(n=>n.name)])
  return [...(previous?.nets??[]).filter(n=>!names.has(n.name)),...w.nets]
}

function checkRevision(previous:Design,d:Design,plan:Plan,problems:Problem[]){
  const affected=new Set([...plan.remove,...plan.rewire,...plan.parts.map(p=>p.ref)])
  const pins=(d:Design)=>new Map(d.nets.flatMap(n=>n.pins.map(id=>[id,[n.name,n.kind,n.voltage]] as const)))
  const before=pins(previous),after=pins(d)
  for(const {ref,device} of previous.parts){
    if(affected.has(ref)) continue
    for(const q of device.pins){
      const id=ref+'.'+q.number
      if(!isDeepStrictEqual(before.get(id),after.get(id))) problems.push({code:'unrelated',message:'保留原接线和电压 '+id,refs:[ref]})
    }
  }
}

async function run(text:string,options:Options,previous?:Design){
  const {provider,eda,signal,onEvent,prefs:chosen={make:'hand',size:'0805'}}=options
  // 用户在原话里只点了一种大小，就按原话。
  const named=(['0805','0603'] as const).filter(s=>text.includes(s))
  const prefs:Prefs={...chosen,...(named.length===1&&{size:named[0]!})}
  // 改板子时只动用户点到的地方，不顺手换封装。
  const hint=previous?'':wish(prefs)
  let problems:Problem[]=[],doubts:string[]=[],design:Design|undefined
  const fail=(reason:string,message:string)=>{
    onEvent?.({stage:'failed',message,refs:[...new Set(problems.flatMap(p=>p.refs))]})
    return {ok:false as const,reason,message,problems,doubts,design}
  }
  const unsupported=(message:string)=>fail('unsupported',message+' '+suggestion)
  function event(stage:Event['stage'],message:string,refs:string[]=[]){
    signal?.throwIfAborted()
    onEvent?.({stage,message,refs,design:stage==='review'?structuredClone(design):undefined})
    signal?.throwIfAborted()
  }
  async function ask<T>(schema:z.ZodType<T>,prompt:string,data:object){
    signal?.throwIfAborted()
    const stop=Promise.withResolvers<never>()
    const abort=()=>stop.reject(signal?.reason)
    signal?.addEventListener('abort',abort,{once:true})
    let input=data
    try{
      // DeepSeek 只保证是 JSON，不保证字段。格式错了把错处告诉它重写，不因为一个字段废掉整块板。
      for(let left=2;;left--){
        const result=await Promise.race([stop.promise,
          provider({system:rules+prompt,user:JSON.stringify(input),schema,signal,timeoutMs:480000})])
        signal?.throwIfAborted()
        if(!result.ok&&(result.reason!=='invalid_output'||!left))
          throw Object.assign(Error('AI 请求失败 '+result.reason),{reason:result.reason})
        const parsed=result.ok?schema.safeParse(result.value):undefined
        if(parsed?.success) return parsed.data
        const errors=parsed?.error.issues.slice(0,20).map(e=>e.path.join('.')+' '+e.message)??['不是完整的 JSON']
        if(!left) throw Object.assign(Error('AI 输出格式错误 '+errors.join('；')),{reason:'invalid_output'})
        input={...data,format:{note:'上次的回答格式不对，按 errors 改好，完整重写一份。',errors,answer:result.ok?result.value:undefined}}
      }
    }finally{
      signal?.removeEventListener('abort',abort)
    }
  }
  try{
    event('plan',previous?'确定需要修改的器件和连线':'理解需求并拟定低压方案')
    const context={request:text,previous}
    const shelf=shelfFor(prefs.size).map(({lcsc,kind,name,use})=>[lcsc,kind,name,use].join(' '))
    let plan=await ask(planSchema,planPrompt+hint,{...context,shelf})
    const selected=new Map<string,Candidate>(),tried=new Map<string,string[]>()
    const cache=new Map<string,Candidate[]>()
    const devices=new Map<string,Device>(),banned=new Set<string>(),rejected:Problem[]=[]
    const idOf=(c:Candidate)=>c.libraryUuid+':'+c.uuid
    // 选中就读真实引脚。符号、焊盘或丝印对不上的不能用，退回去换一个。
    async function inspect(){
      for(const [ref,c] of [...selected]){
        const p=plan.parts.find(p=>p.ref===ref)
        if(!p) continue
        const key=idOf(c)
        if(!devices.has(key)){
          event('pins','核对器件真实引脚',[ref])
          devices.set(key,await readDevice(eda,c))
        }
        const bad=misfit({...p,device:devices.get(key)!})
        if(!bad.length) continue
        banned.add(key)
        rejected.push(...bad)
        selected.delete(ref)
      }
    }
    const original=previous?.parts??[]
    const retained=()=>original.filter(p=>!plan.remove.includes(p.ref)&&!plan.parts.some(q=>q.ref===p.ref))
    function boundary(){
      if(plan.unsupported!==null) return unsupported(plan.unsupported||'需求超出范围')
      if(plan.parts.length+retained().length>40) return unsupported('器件超过 40 个。')
      const refs=plan.parts.map(p=>p.ref)
      if(new Set(refs).size!==refs.length||refs.some(r=>!/^([A-Z]+)\d+$/.test(r)||plan.remove.includes(r)))
        return fail('plan','位号重复或格式错误')
    }
    let stop=boundary()
    if(stop) return stop
    onEvent?.({stage:'plan',message:'方案定好了',refs:[],plan:{title:plan.title,summary:plan.summary,assumptions:plan.assumptions,blocks:plan.blocks,
      parts:[...retained(),...plan.parts].map(({ref,kind,role,why})=>({ref,kind,role,why}))}})
    for(let round=1;round<=5;round++){
      const open=plan.parts.filter(p=>!selected.has(p.ref))
      if(!open.length) break
      const refs=open.map(p=>p.ref)
      event('search','第 '+round+' 轮批量检索',refs)
      const words=[]
      for(const {ref,searches} of open){
        const history=tried.get(ref)??[]
        for(const s of searches.slice(0,3)){
          const key=normalize(s)
          if(!key||history.includes(key)) continue
          history.push(key)
          if(!cache.has(key)) words.push(s)
        }
        tried.set(ref,history)
      }
      for(const [k,v] of await search(eda,words,signal)) cache.set(k,v)
      // 从常用件表里点名的直接用，不再问一遍 AI。
      for(const {ref,searches} of open){
        const id=searches[0]?.trim().toUpperCase() ?? ''
        const c=known.has(id)?cache.get(normalize(id))?.[0]:undefined
        if(c&&!banned.has(idOf(c))) selected.set(ref,c)
      }
      await inspect()
      const rest=refs.filter(ref=>!selected.has(ref))
      if(!rest.length) break
      const pools=new Map(rest.map(ref=>[ref,new Map(tried.get(ref)!.toReversed()
        .flatMap(k=>cache.get(k)??[]).filter(c=>!banned.has(idOf(c))).map(c=>[c.uuid,c]))]))
      const candidates=Object.fromEntries([...pools].map(([r,m])=>[r,[...m.values()].map(compact)]))
      event('select','第 '+round+' 轮核对规格并选料',rest)
      const choice=await ask(selectSchema,selectPrompt+hint,{...context,shelf,plan,rejected:rejected.map(p=>p.message),candidates,tried:Object.fromEntries(tried),
        selected:Object.fromEntries([...selected].map(([ref,c])=>[ref,compact(c)]))})
      if(choice.change){
        const old=plan
        plan=choice.change
        stop=boundary()
        if(stop) return stop
        for(const ref of selected.keys()){
          const p=plan.parts.find(p=>p.ref===ref),q=old.parts.find(p=>p.ref===ref)
          if(!p||p.spec!==q?.spec||p.kind!==q.kind) selected.delete(ref)
        }
      }
      for(const {ref,uuid} of choice.picks){
        const c=pools.get(ref)?.get(uuid)
        if(!c||selected.has(ref)||!plan.parts.some(p=>p.ref===ref)) return fail('invalid_pick','无效或重复的选料 '+ref+' '+uuid)
        selected.set(ref,c)
      }
      for(const a of choice.again){
        const p=plan.parts.find(p=>p.ref===a.ref)
        if(p&&!selected.has(a.ref)) p.searches=a.searches
      }
      await inspect()
    }
    const missing=plan.parts.filter(p=>!selected.has(p.ref)).map(p=>p.ref)
    if(missing.length) problems=rejected.filter(p=>p.refs.some(r=>missing.includes(r)))
    if(missing.length) return fail('selection','5 轮仍未选到 '+missing.join('、'))
    const parts=retained()
    for(const {searches,...p} of plan.parts){
      parts.push({...p,device:devices.get(idOf(selected.get(p.ref)!))!})
    }
    const refs=parts.map(p=>p.ref)
    const {title,summary,assumptions,questions,blocks}=plan
    const base={request:previous?previous.request+'\n'+text:text,title,summary,assumptions,questions,blocks,parts}
    let last:Wiring|undefined
    for(let i=0;i<=3;i++){
      event(i?'repair':'wire',i?'第 '+i+' 次修正检查结果':'根据实际脚号编写网表',i?problems.flatMap(p=>p.refs):refs)
      const w=tidyNets(await ask(wiringSchema,wirePrompt,{...context,plan,parts:parts.map(({device,...p})=>
        ({...p,device:compact(device),pins:device.pins})),last,problems,doubts}),previous)
      last=w
      event('verify','逐脚核对连接、极性和电气参数',refs)
      const nets=mergeNets(previous,w)
      if(nets.some(n=>Math.abs(n.voltage??0)>24)) return unsupported('网络电压超过 24V。')
      // 一个元件排不成一排，去掉就好，不用为它返工。
      const layout={...w.layout,rows:w.layout.rows.filter(r=>r.refs.length>1)}
      const result=designSchema.safeParse({...base,...w,layout,nets})
      if(!result.success){
        problems=result.error.issues.map(e=>({code:'schema',message:'格式不对 '+e.path.join('.')+' '+JSON.stringify(e.path.reduce<any>((v,k)=>v?.[k],{...base,...w,layout,nets}))+' '+e.message,refs:[]}))
        doubts=w.doubts
        design=undefined
        continue
      }
      design=result.data
      const report=verify(design)
      problems=report.problems
      doubts=report.doubts
      design.doubts=doubts
      if(previous) checkRevision(previous,design,plan,problems)
      // 查得出的问题必须改完。AI 自己拿不准的让它再想一轮，还在就写给用户看。
      if(problems.length||doubts.length&&i===0) continue
      event('review','设计已通过检查',refs)
      const changes=previous?diff(previous,design):undefined
      const undo=previous?[]:await draw(design,eda,signal,group=>group.length?
        event('draw','分组放置并连接原理图',group):event('readback','逐脚比对嘉立创网表',refs))
      onEvent?.({stage:'done',message:previous?'局部修改已通过检查':'原理图网表回读一致',refs})
      return {ok:true as const,design,problems,doubts,diff:changes,undo}
    }
    return fail('verification','修正 3 轮仍未通过 '+(problems[0]?.message??doubts[0]))
  }catch(error){
    const e=error as Error & {reason?:string}
    return fail(signal?.aborted?'aborted':e?.reason??'error',e?.message??String(error))
  }
}

export function designBoard(text:string,options:Options){
  return run(text,options)
}

export function revise(design:Design,text:string,options:Options){
  return run(text,options,design)
}

// 同一种元件只换大小时不用问 AI，换完照样逐项检查。引脚对不上就返回空，交给 revise 重新接线。
export async function exchange(design:Design,ref:string,lcsc:string,{eda,signal}:Pick<Options,'eda'|'signal'>) {
  const part=design.parts.find(p=>p.ref===ref),own=known.get(lcsc)
  if(!part||!own||part.kind!==own.kind||known.get(part.device.lcsc)?.name!==own.name) return
  const found=(await search(eda,[lcsc],signal)).get(normalize(lcsc))?.[0]
  if(!found) return
  const device=await readDevice(eda,found)
  signal?.throwIfAborted()
  // 有正负极的按正负极对应，两种封装的脚号顺序可能相反；其余要求脚号脚名都一样。
  const from=polarity(part),to=polarity({device}),pins=(d:Device)=>d.pins.map(p=>p.number+' '+p.name).sort()
  const poles=device.pins.length===2&&part.device.pins.length===2&&from.plus&&from.minus&&to.plus&&to.minus
  if(!poles&&!isDeepStrictEqual(pins(device),pins(part.device))) return
  const next=structuredClone(design),mine=next.parts.find(p=>p.ref===ref)!
  if(poles){
    const turn=(id:string)=>id===ref+'.'+from.plus?ref+'.'+to.plus:id===ref+'.'+from.minus?ref+'.'+to.minus:id
    for(const n of next.nets) n.pins=n.pins.map(turn)
    next.nc=next.nc.map(turn)
  }
  Object.assign(mine,{device,spec:own.name+' '+own.use})
  const report=verify(next)
  if(report.problems.length) return
  next.doubts=report.doubts
  return {ok:true as const,design:next,...report,diff:diff(design,next),undo:[]}
}

export function createDesigner(options:Options){
  return {
    designBoard:(text:string)=>designBoard(text,options),
    revise:(design:Design,text:string)=>revise(design,text,options)
  }
}
