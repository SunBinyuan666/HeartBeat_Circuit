// 从一句话（或已存的设计 JSON）一直做到电路板检查通过，全程在隐藏的临时工程里。
// 对已存设计写「换 R1 C25804」只换那一个元件，不问 AI。开工前的选择用环境变量 PREFS=factory,0603。
// PRINT=<字> 另外在正反两面各印一次字和一个圆形图案，擦掉一次，再从生产文件里核对。
// LAYERS=4 做四层板，GROW=1.35 把板子放大。REDO=1 先备份、清空，再在同一个工程里重画一遍，看旧工程能不能接着用。
// 在 app 目录运行：node ../backend/probes/n2-board.ts <codex|claude|deepseek|design.json> ["<需求，或对已存设计的修改>"]
import {review} from '../src/design/review.ts'
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createProvider,vendors} from '../src/ai/provider.ts'
import {tune,type Level} from '../src/ai/models.ts'
import {backup,createPractice} from '../src/eda/practice.ts'
import {closeSession,invoke,openProject} from '../src/eda/session.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {estimate,type Prefs} from '../src/design/cost.ts'
import {designBoard,exchange,revise,type Event} from '../src/design/agent.ts'
import {makeBoard} from '../src/design/board.ts'
import {draw,erase,front,keep} from '../src/design/draw.ts'
import {designSchema,type Design} from '../src/design/model.ts'
import {produce} from '../src/pcb/files.ts'
import {boardView,same} from '../src/pcb/board.ts'
import {arrange,printed,printMarks,type Print} from '../src/design/print.ts'
import {removeLater} from '../../app/tests/leftover.ts'

const [,,from='',text='',level='careful',model='']=process.argv
const saved=from.endsWith('.json')
const [make='hand',size='0805']=(process.env.PREFS??'').split(',').filter(Boolean)
const prefs={make,size} as Prefs
const swap=saved?text.match(/^换 (\S+) (C\d+)$/):null
const vendor=saved?text&&!swap?'codex':undefined:vendors.find(v=>v===from)
if(!saved&&!(vendor&&text)) throw Error('n2-board <codex|claude|deepseek|design.json> ["<需求>"] [fast|normal|careful] [型号]')
const layers=process.env.LAYERS==='4'?4:2,grow=Number(process.env.GROW??1)
const out='.artifacts/n2'
await mkdir(out,{recursive:true})
const provider=vendor&&createProvider(vendor,vendor==='claude'?process.env.ANTHROPIC_API_KEY:process.env.DEEPSEEK_API_KEY,
  tune(vendor,level as Level,model))
const dir=await mkdtemp(join(tmpdir(),'heartbeat-hidden-'))
await removeLater(dir)
const began=Date.now()
const log=(...x:unknown[])=>console.log(((Date.now()-began)/1000).toFixed(1)+'s',...x)
const path=await createPractice(dir),open=()=>openProject(path,{headless:true,timeoutMs:60000})
const {sessionId:id,project}=await open().catch(()=>{log('首次打开超时，重试一次');return open()})
const name=(text||from).replace(/^.*[\\/]|\.json$/g,'').replace(/[\\/:*?"<>|\s]/g,'').slice(0,24)+'-'+Date.now()
let design:Design|undefined
try{
  const pageId=await invoke<string>(id,openCopyPage,{pcb:false})
  const eda={projectId:project.uuid,pageId,run:<T>(code:string,args:object,ms:number)=>invoke<T>(id,code,args,ms)}
  const old=saved?designSchema.parse(JSON.parse(await readFile(from,'utf8'))):undefined
  if(swap){
    const r=await exchange(old!,swap[1]!,swap[2]!,{eda})
    if(!r) throw Error('引脚对不上，要请 AI 重新接线')
    design=r.design
    log('换好',JSON.stringify(r.diff))
    await draw(design,eda)
  }else if(provider){
    const options={provider,eda,prefs,onEvent:(e:Event)=>{if(!['pins','draw'].includes(e.stage)) log(e.stage,e.message,e.refs.length>3?e.refs.length:e.refs.join(' '))
      if(e.plan) log(e.plan.parts.map(p=>p.ref+' '+p.role).join('，'))}}
    const r=old?await revise(old,text,options):await designBoard(text,options)
    design=r.design
    if(old&&r.ok) {
      log('改动',JSON.stringify(r.diff))
      await draw(r.design,eda)
    }
    if(!r.ok){
      log('原理图没通过',r.reason,r.message,JSON.stringify(r.problems),JSON.stringify(r.doubts))
      if(r.resume) log('停下来问',JSON.stringify(r.stuck),'试过',JSON.stringify(r.resume.tried.filter(([ref])=>r.stuck.some(x=>x.ref===ref))),'说明',JSON.stringify(r.resume.notes))
      process.exitCode=1
    }
  }else{
    design=old!
    await draw(design,eda)
    log('原理图画好')
    if(process.env.REDO){
      const pcb=new EdaAdapter(id).pcb
      const first=await makeBoard(design,project.uuid,pcb,{pause:0,layers,grow})
      log('第一版',first.ok,first.raw.tracks.length+' 段线')
      await keep(eda)
      await pcb(project.uuid,{kind:'save'})
      log('备份',await backup(path))
      const {raw}=await pcb(project.uuid,{kind:'clear'})
      await front(eda)
      await erase(eda)
      log('清空',raw.parts.length+raw.tracks.length+raw.pours.length+raw.vias.length,'层数',raw.layers??2)
      await draw(design,eda)
      log('原理图重画好')
    }
  }
  if(design) await writeFile(join(out,name+'.design.json'),JSON.stringify(design))
  if(design){
    log('封装',design.parts.map(p=>p.ref+' '+p.device.footprint).join('，'))
    const {rows,...cost}=estimate(design,prefs.make)
    log('估价',JSON.stringify(cost))
  }
  if(design&&!process.exitCode){
    log('原理图通过',design.title,design.parts.length+' 件',JSON.stringify(design.doubts))
    log('和最初方案不同',JSON.stringify(design.changes),'要确认',JSON.stringify(design.confirm))
    let last=''
    const r=await makeBoard(design,project.uuid,new EdaAdapter(id).pcb,{pause:0,layers,grow,onEvent:e=>{if(e.stage!==last) log(last=e.stage);if(e.grown) log('  放大板子重摆');if(e.issues?.length) log('  重布：',e.issues.map(i=>i.message).join('；').slice(0,300))}})
    await writeFile(join(out,name+'.board.json'),JSON.stringify(r.raw))
    log(r.ok?'电路板通过':'电路板没通过',r.layout&&[r.layout.width,r.layout.height].map(v=>(v*.0254).toFixed(1)).join(' x ')+' mm',
      r.raw.tracks.length+' 段线',r.raw.vias.length+' 过孔',r.raw.rats.length+' 飞线')
    log('层数',r.layers,'放大',r.grow.toFixed(2),'没做到的摆放要求',r.hints.map(i=>i.message).join('；')||'无')
    for(const i of r.issues) log(' ',i.title,i.message)
    for(const i of review(design,r.raw)) log(' ',i.ok===true?'好':i.ok===false?'差':'看',i.rule,i.title,i.message)
    if(!r.ok) process.exitCode=2
    else{
      const pcb=new EdaAdapter(id).pcb
      let now=r.raw,marks:ReturnType<typeof printMarks>=[]
      if(process.env.PRINT){
        const picture={w:100,h:100,rows:Array.from({length:100},(_,j)=>Array.from({length:100},(_,i)=>{
          const d=Math.hypot(i-50,j-50)
          return d<49&&(d>42||i>50&&d<30||Math.abs(j-50)<4)?'1':'0'
        }).join(''))}
        const put=async(side:'front'|'back',remove:string[]=[])=>{
          const a=arrange(now,{text:process.env.PRINT!,side,picture},remove)
          if('problem' in a) throw Error(a.problem)
          const {raw,made=[]}=await pcb(project.uuid,{kind:'print',print:a.print,remove},now)
          now=raw
          log('印好',side,a.print.texts.map(t=>t.text+' '+t.size+' mil').join(' / '),'图案',a.print.stamps[0]!.w+' mil',made.length)
          return {print:a.print as Print,made}
        }
        const first=await put('front')
        await put('front',first.made)
        const wiped=now.strings.length+(now.images?.length??0)
        const back=await put('back')
        now=(await pcb(project.uuid,{kind:'undo',target:r.raw},now)).raw
        log('重印后只剩一份',wiped,'全部擦掉后和原来一样',same(now)===same(r.raw))
        const again=[await put('front'),await put('back')]
        const drc=await pcb(project.uuid,{kind:'drc'},now)
        log('印后规则检查',drc.violations?.length?JSON.stringify(drc.violations).slice(0,600):'通过',back.made.length)
        now=drc.raw
        marks=again.flatMap(({print,made})=>printMarks(now,printed(now,print,made)!))
      }
      const {raw,files}=await pcb(project.uuid,{kind:'export'},now)
      if(!files) throw Error('没有读到生产文件')
      await writeFile(join(out,name+'.gerber.zip'),Buffer.from(files[0]!,'base64'))
      const made=produce(join(dir,'out','board.eprj3'),files,boardView(raw),[],marks)
      log('生产文件通过',made.files.names.join('、'),'缺编号',JSON.stringify(made.files.missing))
    }
  }
}catch(e){
  log('出错',e)
  process.exitCode=3
}finally{
  provider?.dispose?.()
  await closeSession(id,true)
}
