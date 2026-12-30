// 从一句话（或已存的设计 JSON）一直做到电路板检查通过，全程在隐藏的临时工程里。
// 对已存设计写「换 R1 C25804」只换那一个元件，不问 AI。开工前的选择用环境变量 PREFS=factory,0603。
// 在 app 目录运行：node ../backend/probes/n2-board.ts <codex|claude|deepseek|design.json> ["<需求，或对已存设计的修改>"]
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createProvider,vendors} from '../src/ai/provider.ts'
import {tune,type Level} from '../src/ai/models.ts'
import {createPractice} from '../src/eda/practice.ts'
import {closeSession,invoke,openProject} from '../src/eda/session.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {estimate,type Prefs} from '../src/design/cost.ts'
import {designBoard,exchange,revise,type Event} from '../src/design/agent.ts'
import {makeBoard} from '../src/design/board.ts'
import {draw} from '../src/design/draw.ts'
import {designSchema,type Design} from '../src/design/model.ts'
import {produce} from '../src/pcb/files.ts'
import {boardView} from '../src/pcb/board.ts'
import {removeLater} from '../../app/tests/leftover.ts'

const [,,from='',text='',level='careful',model='']=process.argv
const saved=from.endsWith('.json')
const [make='hand',size='0805']=(process.env.PREFS??'').split(',').filter(Boolean)
const prefs={make,size} as Prefs
const swap=saved?text.match(/^换 (\S+) (C\d+)$/):null
const vendor=saved?text&&!swap?'codex':undefined:vendors.find(v=>v===from)
if(!saved&&!(vendor&&text)) throw Error('n2-board <codex|claude|deepseek|design.json> ["<需求>"] [fast|normal|careful] [型号]')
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
      process.exitCode=1
    }
  }else{
    design=old!
    await draw(design,eda)
    log('原理图画好')
  }
  if(design) await writeFile(join(out,name+'.design.json'),JSON.stringify(design))
  if(design){
    log('封装',design.parts.map(p=>p.ref+' '+p.device.footprint).join('，'))
    const {rows,...cost}=estimate(design,prefs.make)
    log('估价',JSON.stringify(cost))
  }
  if(design&&!process.exitCode){
    log('原理图通过',design.title,design.parts.length+' 件',JSON.stringify(design.doubts))
    let last=''
    const r=await makeBoard(design,project.uuid,new EdaAdapter(id).pcb,{pause:0,onEvent:e=>{if(e.stage!==last) log(last=e.stage)}})
    await writeFile(join(out,name+'.board.json'),JSON.stringify(r.raw))
    log(r.ok?'电路板通过':'电路板没通过',r.layout&&[r.layout.width,r.layout.height].map(v=>(v*.0254).toFixed(1)).join(' x ')+' mm',
      r.raw.tracks.length+' 段线',r.raw.vias.length+' 过孔',r.raw.rats.length+' 飞线')
    for(const i of r.issues) log(' ',i.title,i.message)
    if(!r.ok) process.exitCode=2
    else{
      const {raw,files}=await new EdaAdapter(id).pcb(project.uuid,{kind:'export'},r.raw)
      if(!files) throw Error('没有读到生产文件')
      await writeFile(join(out,name+'.gerber.zip'),Buffer.from(files[0]!,'base64'))
      const made=produce(join(dir,'out','board.eprj3'),files,boardView(raw))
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
