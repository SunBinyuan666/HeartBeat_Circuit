import {isDeepStrictEqual} from 'node:util'
import type {z} from 'zod'
import type {Provider} from '../ai/provider.ts'
import {designSchema,most,type Design,type Device,type Problem} from './model.ts'
import {rules,planPrompt,planSchema,repairPrompt,repairSchema,selectPrompt,selectSchema,wirePrompt,wiringSchema} from './prompts.ts'
import {known,normalize,search,readDevice,shelfFor,type Candidate,type Eda} from './library.ts'
import type {Prefs} from './cost.ts'
import {misfit,polarity,verify} from './verify.ts'
import {draw} from './draw.ts'
import {tidyLayout} from './tidy.ts'

type Plan=z.infer<typeof planSchema>
type Wiring=z.infer<typeof wiringSchema>
type Repair=z.infer<typeof repairSchema>
export type Event={stage:'plan'|'search'|'select'|'pins'|'wire'|'verify'|'repair'|'review'|'draw'|'readback'|'done'|'failed'
  message:string;refs:string[];design?:Design;plan?:Outline}
// 选料前就能给用户看的方案。
type Outline=Pick<Design,'title'|'summary'|'assumptions'|'blocks'> & {parts:Pick<Design['parts'][number],'ref'|'kind'|'role'|'why'>[]}
export type Options={provider:Provider;eda:Eda|((title:string)=>Promise<Eda>);prefs?:Prefs;signal?:AbortSignal;learned?:Learned[];onEvent?:(event:Event)=>void}
// 以前现搜到并核对过的元件，和常用件一样直接点名用。
export type Learned={lcsc:string;kind:string;name:string;use:string}
export type Resume={plan:Plan;picks:[string,Candidate][];tried:[string,string[]][];last?:Wiring
  problems:Problem[];doubts:string[];notes:string[];answers:string[]}
// 开工前的两个选择，由程序写进要求里。用户在原话里点名的封装优先。
const wish=({make,size}:Prefs)=>`\n小电阻、小电容和 LED 用 ${size} 封装。`
  +(make==='hand'?'用户自己手工焊，同样功能选引脚间距大的封装，不选 QFN、BGA。':'由工厂贴片，同样功能优先选贴片件，少用插件。')
  +'用户原话点名了别的封装或型号就照原话。'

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

const RETRY=2
// 一根线都没写，多半是把话写进了 doubts。当场退回重写，不当成电路有错去改。改板子时可以没有新网络。
const unwired=(w:Wiring)=>w.nets.length||w.nc.length||w.removeNets.length?[]:['nets 不能为空，要写出全部网络。方案已经定好，这一步只管接线']
async function run(text:string,options:Options,previous?:Design,again?:{from:Resume;answer:string}){
  const {provider,signal,onEvent,learned=[],prefs:chosen={make:'hand',size:'0805'}}=options
  // 用户在原话里只点了一种大小，就按原话。
  const named=(['0805','0603'] as const).filter(s=>text.includes(s))
  const prefs:Prefs={...chosen,...(named.length===1&&{size:named[0]!})}
  const max=Math.max(prefs.max??60,previous?.parts.length??0)
  // 改板子时只动用户点到的地方，不顺手换封装。
  const hint=previous?'':wish(prefs)
  const from=again?.from
  let problems:Problem[]=from?.problems??[],doubts:string[]=from?.doubts??[],design:Design|undefined
  let plan:Plan|undefined=from&&structuredClone(from.plan),last=from?.last
  const selected=new Map<string,Candidate>(from?.picks),tried=new Map<string,string[]>(structuredClone(from?.tried))
  // 空的答复只是接着做，不改要求。
  const answers=again?[...from!.answers,again.answer].filter(Boolean):[],notes=[...from?.notes??[]]
  // 停下来时把做好的都带上，用户拿了主意就从这里接着做。
  const resume=():Resume|undefined=>plan&&{plan,picks:[...selected],tried:[...tried],last,problems,doubts,notes,answers}
  const fail=(reason:string,message:string,stuck:string[]=[...new Set(problems.flatMap(p=>p.refs))])=>{
    onEvent?.({stage:'failed',message,refs:stuck})
    return {ok:false as const,reason,message,problems,doubts,design,
      stuck:stuck.map(ref=>({ref,role:plan?.parts.find(p=>p.ref===ref)?.role??previous?.parts.find(p=>p.ref===ref)?.role??''})),
      resume:reason==='unsupported'?undefined:resume()}
  }
  const unsupported=(message:string)=>fail('unsupported',message+` 建议改成 5V 直流供电、低速有线控制的 LED 演示板，使用成品低压电源，控制在 ${max} 件以内。`,[])
  function event(stage:Event['stage'],message:string,refs:string[]=[]){
    signal?.throwIfAborted()
    onEvent?.({stage,message,refs,design:stage==='review'?structuredClone(design):undefined})
    signal?.throwIfAborted()
  }
  function note(s:string){
    if(s.trim()&&!notes.includes(s.trim())) notes.push(s.trim())
  }
  async function ask<T>(schema:z.ZodType<T>,prompt:string,data:object,faulty?:(value:T)=>string[]){
    signal?.throwIfAborted()
    const stop=Promise.withResolvers<never>()
    const abort=()=>stop.reject(signal?.reason)
    signal?.addEventListener('abort',abort,{once:true})
    let input=data
    try{
      // DeepSeek 只保证是 JSON，不保证字段。格式错了把错处告诉它重写，不因为一个字段废掉整块板。
      for(let left=RETRY;;left--){
        const result=await Promise.race([stop.promise,
          provider({system:rules(max)+prompt,user:JSON.stringify(input),schema,signal,timeoutMs:480000})])
        signal?.throwIfAborted()
        if(!result.ok&&(result.reason!=='invalid_output'||!left))
          throw Object.assign(Error('AI 请求失败 '+result.reason),{reason:result.reason})
        const parsed=result.ok?schema.safeParse(result.value):undefined
        const errors=parsed?.success?faulty?.(parsed.data)??[]:
          parsed?.error.issues.slice(0,20).map(e=>e.path.join('.')+' '+e.message)??['不是完整的 JSON']
        if(parsed?.success&&!errors.length) return parsed.data
        if(!left) throw Object.assign(Error('AI 输出格式错误 '+errors.join('；')),{reason:'invalid_output'})
        input={...data,format:{note:'上次的回答格式不对，按 errors 改好，完整重写一份。',errors,answer:result.ok?result.value:undefined}}
      }
    }finally{
      signal?.removeEventListener('abort',abort)
    }
  }
  try{
    const show=({device,...p}:Design['parts'][number])=>({...p,device:compact(device),pins:device.pins})
    const context={request:text,previous:previous&&{...previous,parts:previous.parts.map(show)},...(answers.length&&{answers})}
    const mine=learned.filter(p=>!known.has(p.lcsc)),direct=new Set([...known.keys(),...mine.map(p=>p.lcsc)])
    const shelf=[...shelfFor(prefs.size),...mine].map(({lcsc,kind,name,use})=>[lcsc,kind,name,use].join(' '))
    const original=previous?.parts??[]
    const retained=(p=plan!)=>original.filter(q=>!p.remove.includes(q.ref)&&!p.parts.some(x=>x.ref===q.ref))
    const count=(p:Plan)=>p.parts.length+retained(p).length
    function faulty(p:Plan){
      const refs=p.parts.map(x=>x.ref)
      if(p.unsupported!==null||count(p)>max) return []
      return refs.length+retained(p).length===0?['parts 不能为空']:refs.flatMap((r,i)=>!/^[A-Z]+\d+$/.test(r)?['位号格式不对 '+r]:
        refs.indexOf(r)!==i?['位号重复 '+r]:p.remove.includes(r)?['位号同时在 parts 和 remove 里 '+r]:[])
    }
    function boundary(p:Plan){
      if(count(p)>max||/元件超限|(?:元件数|器件数|件数)量?(?:超过|超出|过多)|超过\s*\d+\s*件/.test(p.unsupported??''))
        return fail('unsupported',`元件数量超过当前上限 ${max} 件。`+(max<most?'可以在开始页调高上限。':''),[])
      if(p.unsupported!==null) return unsupported(p.unsupported||'需求超出范围')
    }
    const outline=(message:string,stage:Event['stage'],refs:string[]=[])=>onEvent?.({stage,message,refs,
      plan:{title:plan!.title,summary:plan!.summary,assumptions:plan!.assumptions,blocks:plan!.blocks,
        parts:[...retained(),...plan!.parts].map(({ref,kind,role,why})=>({ref,kind,role,why}))}})
    if(!plan){
      event('plan',previous?'确定需要修改的器件和连线':'理解需求并拟定低压方案')
      plan=await ask(planSchema,planPrompt+hint,{...context,shelf},faulty)
    }
    signal?.throwIfAborted()
    const blocked=boundary(plan)
    if(blocked) return blocked
    outline('方案定好了','plan')
    // 新工程不能事后改名。续做可能跳过搜件，直接从读脚或画图开始。
    let session:Eda|undefined
    async function eda(){
      signal?.throwIfAborted()
      session??=typeof options.eda==='function'?await options.eda(plan!.title):options.eda
      signal?.throwIfAborted()
      return session
    }

    const cache=new Map<string,Candidate[]>()
    const devices=new Map<string,Device>(),banned=new Set<string>(),rejected:Problem[]=[]
    // 只是资料没写正负极的，实在找不到更好的再用，标出来让用户确认。
    const vague=new Map<string,Candidate>()
    const idOf=(c:Candidate)=>c.libraryUuid+':'+c.uuid
    async function read(ref:string,c:Candidate){
      const key=idOf(c)
      if(!devices.has(key)){
        event('pins','核对器件真实引脚',[ref])
        devices.set(key,await readDevice(await eda(),c))
      }
      return devices.get(key)!
    }
    // 选中就读真实引脚。符号、焊盘或丝印对不上的不能用，退回去换一个。
    async function inspect(){
      for(const [ref,c] of [...selected]){
        const p=plan!.parts.find(p=>p.ref===ref)
        if(!p){selected.delete(ref);continue}
        const bad=misfit({...p,device:await read(ref,c)})
        if(!bad.length||vague.get(ref)===c) continue
        if(bad.every(x=>x.code==='polarity_unknown')) vague.set(ref,c)
        banned.add(idOf(c))
        rejected.push(...bad)
        selected.delete(ref)
      }
    }
    // 给每个位号选定真实元件。搜两轮还没有就换型号或换做法，再不行才停下来问用户。
    async function pick(){
      let end=5,nudge=!!again
      for(let round=1;round<=end;round++){
        const open=plan!.parts.filter(p=>!selected.has(p.ref))
        if(!open.length) break
        const refs=open.map(p=>p.ref)
        event('search','第 '+round+' 轮批量检索',refs)
        const words=[]
        for(const {ref,searches} of open){
          const history=tried.get(ref)??[]
          for(const s of searches.slice(0,3)){
            const key=normalize(s)
            if(!key) continue
            if(!history.includes(key)) history.push(key)
            if(!cache.has(key)) words.push(s)
          }
          tried.set(ref,history)
        }
        for(const [k,v] of await search(await eda(),words,signal)) cache.set(k,v)
        // 从常用件表里点名的直接用，不再问一遍 AI。
        for(const {ref,searches} of open){
          const id=searches[0]?.trim().toUpperCase() ?? ''
          const c=direct.has(id)?cache.get(normalize(id))?.[0]:undefined
          if(c&&!banned.has(idOf(c))) selected.set(ref,c)
        }
        await inspect()
        const rest=refs.filter(ref=>!selected.has(ref))
        if(!rest.length) break
        const pools=new Map(rest.map(ref=>[ref,new Map(tried.get(ref)!.toReversed()
          .flatMap(k=>cache.get(k)??[]).filter(c=>!banned.has(idOf(c))).map(c=>[c.uuid,c]))]))
        const stuck=round>2||nudge
        nudge=false
        event('select','第 '+round+' 轮核对规格并选料',rest)
        const named:string[]=[]
        // 每个检索词可能带回十个候选。按内容长度分批，同一轮内选完，不占换词的机会。
        for(let i=0;i<rest.length;){
          const candidates=new Map<string,ReturnType<typeof compact>[]>()
          let length=0
          do{
            const ref=rest[i]!,list=[...pools.get(ref)!.values()].map(compact)
            length+=JSON.stringify(list).length
            if(length>32000&&candidates.size) break
            candidates.set(ref,list)
            i++
          }while(i<rest.length)
          const batch=[...candidates.keys()]
          const choice=await ask(selectSchema,selectPrompt+hint,{...context,shelf,plan,rejected:rejected.map(p=>p.message),
            candidates:Object.fromEntries(candidates),tried:Object.fromEntries(batch.map(r=>[r,tried.get(r)])),
            stuck:stuck?batch:[],selected:Object.fromEntries([...selected].map(([ref,{name,lcsc,footprint}])=>[ref,{name,lcsc,footprint}]))},
            c=>c.change?faulty(c.change):[])
          note(choice.note)
          if(choice.change){
            const old=plan!,stop=boundary(choice.change)
            if(stop) return stop
            plan=choice.change
            for(const p of old.parts){
              const now=plan.parts.find(q=>q.ref===p.ref)
              if(now&&now.spec===p.spec&&now.kind===p.kind) continue
              for(const m of [selected,tried,vague]) m.delete(p.ref)
            }
            // 换了做法，新加的件也要有机会搜。
            end=Math.min(9,Math.max(end,round+3))
            outline('方案有调整','select',batch)
          }
          // 编造的、重复的都不算，这一只下一轮再选。
          for(const {ref,uuid} of choice.picks){
            const c=pools.get(ref)?.get(uuid)
            if(c&&candidates.has(ref)&&!selected.has(ref)&&plan!.parts.some(p=>p.ref===ref)) selected.set(ref,c)
          }
          for(const a of choice.again){
            const p=plan!.parts.find(p=>p.ref===a.ref)
            if(p&&candidates.has(a.ref)&&!selected.has(a.ref)) p.searches=a.searches
          }
          named.push(...choice.named.filter(r=>candidates.has(r)))
          if(choice.change) break
        }
        await inspect()
        // 用户点名的不能自作主张换掉，先停下来问。
        if(stuck&&!again&&named.some(r=>!selected.has(r))) break
      }
      for(const {ref} of plan!.parts){
        const c=vague.get(ref)
        if(!selected.has(ref)&&c){selected.set(ref,c);await read(ref,c)}
      }
      const missing=plan!.parts.filter(p=>!selected.has(p.ref)).map(p=>p.ref)
      if(!missing.length) return
      problems=rejected.filter(p=>p.refs.some(r=>missing.includes(r)))
      last=undefined
      return fail('selection','没有选到 '+missing.join('、'),missing)
    }
    const parts=()=>[...retained(),...plan!.parts.map(({searches,...p})=>({...p,device:devices.get(idOf(selected.get(p.ref)!))!}))]
    const wire=()=>{
      const all=parts()
      event('wire','根据实际脚号编写网表',all.map(p=>p.ref))
      return ask(wiringSchema,wirePrompt,{...context,plan,parts:all.map(show),last,problems,doubts},w=>previous?[]:unwired(w))
    }
    // 换掉、加上或去掉几个件，其余已经选好的都不动。
    function change(r:Repair){
      const p=plan=structuredClone(plan!),gone=new Set(r.remove)
      for(const {block,...x} of r.parts){
        const i=p.parts.findIndex(q=>q.ref===x.ref)
        if(i<0) p.parts.push(x)
        else p.parts[i]=x
        if(!p.blocks.some(b=>b.refs.includes(x.ref))) p.blocks.find(b=>b.id===block)?.refs.push(x.ref)
        for(const m of [selected,tried,vague]) m.delete(x.ref)
      }
      p.parts=p.parts.filter(q=>!gone.has(q.ref))
      p.remove=[...new Set([...p.remove.filter(x=>!r.parts.some(q=>q.ref===x)),...r.remove.filter(x=>original.some(q=>q.ref===x))])]
      p.blocks=p.blocks.map(b=>({...b,refs:b.refs.filter(x=>!gone.has(x))})).filter(b=>b.refs.length)
      for(const x of gone) selected.delete(x)
    }

    const ready=!!last&&plan.parts.every(p=>selected.has(p.ref))
    // 接着做的时候元件是存下来的，引脚要重新读一遍。
    await inspect()
    let stop=await pick()
    if(stop) return stop
    // 元件和接线都在、也没有要改的，就从画图接着做，不再问一遍。
    const reuse=ready&&!problems.length&&!again?.answer
    let good:Design|undefined,asked=false,best=Infinity,stale=0,extra=0
    for(let i=ready&&!reuse?1:0;;i++){
      let w:Wiring
      if(!i) w=reuse?last!:await wire()
      else{
        event('repair','第 '+i+' 次修正检查结果',problems.flatMap(p=>p.refs))
        const all=parts()
        const r=await ask(repairSchema,repairPrompt+hint,{...context,shelf,plan,parts:all.map(show),last,problems,doubts,stuck:stale>0},r=>[
          ...r.parts.flatMap(p=>!/^[A-Z]+\d+$/.test(p.ref)?['位号格式不对 '+p.ref]:r.remove.includes(p.ref)?['位号同时在 parts 和 remove 里 '+p.ref]:[]),
          ...(new Set(r.parts.map(p=>p.ref)).size<r.parts.length?['parts 里位号重复']:[]),
          ...(r.wiring&&!previous?unwired(r.wiring):[]),
          ...(problems.length&&!r.parts.length&&!r.remove.length&&!r.wiring?['还有 problems，parts、remove、wiring 不能都空着']:[]),
        ])
        note(r.note)
        if(r.parts.length||r.remove.length){
          const before=plan
          change(r)
          stop=boundary(plan!)??await pick()
          if(stop){
            if(!good) return stop
            plan=before
            break
          }
          outline('方案有调整','select',r.parts.map(p=>p.ref))
          w=await wire()
        }else if(r.wiring) w=r.wiring
        else if(good) break
        else w=last!
      }
      w=tidyNets(w,previous)
      last=w
      const all=parts(),{title,summary,assumptions,questions,blocks}:Plan=plan!
      event('verify','逐脚核对连接、极性和电气参数',all.map(p=>p.ref))
      const nets=mergeNets(previous,w)
      if(nets.some(n=>Math.abs(n.voltage??0)>24)) return unsupported('网络电压超过 24V。')
      const base=tidyLayout({request:previous?previous.request+'\n'+text:text,title,summary,assumptions,questions,blocks,parts:all,...w,nets,changes:notes})
      const result=designSchema.safeParse(base)
      if(!result.success){
        problems=result.error.issues.map(e=>({code:'schema',message:'格式不对 '+e.path.join('.')+' '+JSON.stringify(e.path.reduce<any>((v,k)=>v?.[k],base))+' '+e.message,refs:[]}))
        doubts=w.doubts
        design=undefined
      }else{
        design=result.data
        const report=verify(design)
        problems=report.problems
        design.doubts=report.doubts
        design.confirm=report.confirm
        doubts=[...report.doubts,...report.confirm.map(c=>c.ref+' '+c.message)]
        if(previous) checkRevision(previous,design,plan!,problems)
      }
      if(!problems.length){
        good=design
        // 拿不准的让它再想一轮，还在就写给用户看。
        if(!doubts.length||asked) break
        asked=true
        continue
      }
      // 已经有一版通过的，再改也只多试两次，改坏了就用通过的那版。
      if(good&&++extra>1) break
      stale=problems.length<best?0:stale+1
      best=Math.min(best,problems.length)
      if(stale>2||i>=6) break
    }
    if(!good) return fail('verification','改了几遍仍未通过 '+problems[0]!.message)
    design=good
    problems=[]
    const refs=design.parts.map(p=>p.ref)
    event('review','设计已通过检查',refs)
    const changes=previous?diff(previous,design):undefined
    const undo=previous?[]:await draw(design,await eda(),signal,group=>group.length?
      event('draw','分组放置并连接原理图',group):event('readback','逐脚比对嘉立创网表',refs))
    onEvent?.({stage:'done',message:previous?'局部修改已通过检查':'原理图网表回读一致',refs})
    return {ok:true as const,design,problems,doubts:design.doubts,diff:changes,undo}
  }catch(error){
    const e=error as Error & {reason?:string}
    return fail(signal?.aborted?'aborted':e?.reason??'error',e?.message??String(error))
  }
}

// 从上次停下的地方接着做，answer 是用户拿的主意。
export function proceed(from:Resume,text:string,answer:string,options:Options,previous?:Design){
  return run(text,options,previous,{from,answer})
}

// 这次现搜到、引脚和封装都核对过的元件，记下来下次直接用。
export function learn(design:Design):Learned[] {
  const unsure=new Set(design.confirm.map(c=>c.ref)),found=new Map<string,Learned>()
  for(const {ref,kind,spec,device:{lcsc,name,footprint}} of design.parts)
    if(!known.has(lcsc)&&!unsure.has(ref)) found.set(lcsc,{lcsc,kind,name,use:(spec+' '+footprint).replace(/\s+/g,' ').slice(0,80)})
  return [...found.values()]
}

export function designBoard(text:string,options:Options){
  return run(text,options)
}

export function revise(design:Design,text:string,options:Options){
  return run(text,options,design)
}

// 同一种元件只换大小时不用问 AI，换完照样逐项检查。引脚对不上就返回空，交给 revise 重新接线。
export async function exchange(design:Design,ref:string,lcsc:string,{eda,signal}:{eda:Eda;signal?:AbortSignal}) {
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
  next.confirm=report.confirm
  return {ok:true as const,design:next,...report,diff:diff(design,next),undo:[]}
}

export function createDesigner(options:Options){
  return {
    designBoard:(text:string)=>designBoard(text,options),
    revise:(design:Design,text:string)=>revise(design,text,options)
  }
}
