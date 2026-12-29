import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createProvider,vendors} from '../src/ai/provider.ts'
import {createPractice} from '../src/eda/practice.ts'
import {closeSession,invoke,openProject} from '../src/eda/session.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {designBoard} from '../src/design/agent.ts'
import {removeLater} from '../../app/tests/leftover.ts'

const vendor=vendors.find(v=>v===process.argv[2]),text=process.argv[3]?.trim()
if(!vendor||!text) throw Error('node probes/n1-design.ts <codex|claude|deepseek> "<需求>"')
const root=fileURLToPath(new URL('../../app/.artifacts/',import.meta.url))
const dir=await mkdtemp(join(tmpdir(),'heartbeat-n1-'))
await removeLater(dir,Date.now(),join(root,'leftover.json'))
const path=await createPractice(dir)
const provider=createProvider(vendor,vendor==='claude'?process.env.ANTHROPIC_API_KEY:process.env.DEEPSEEK_API_KEY)
let start=Date.now(),step='打开临时工程'
function lap(next:string){
  console.log(step,Date.now()-start,'ms')
  step=next
  start=Date.now()
}
const open=()=>openProject(path,{headless:true,timeoutMs:60000})
const {sessionId:id,project}=await open().catch(error=>{
  if(!/TIMEOUT|超时/i.test(error?.code+' '+error)) throw error
  console.log('首次打开超时，重试一次')
  return open()
})
try{
  const pageId=await invoke<string>(id,openCopyPage,{pcb:false})
  if(!pageId) throw Error('原理图未打开')
  const result=await designBoard(text,{provider,eda:{projectId:project.uuid,pageId,
    run:(code,args,ms)=>invoke(id,code,args,ms)},onEvent:e=>lap([e.stage,e.message,...e.refs].join(' '))})
  lap('结束')
  console.log('问题',result.problems,'doubts',result.doubts)
  const d=result.design
  if(d){
    console.table(d.parts.map(p=>({ref:p.ref,role:p.role,name:p.device.name,lcsc:p.device.lcsc,footprint:p.device.footprint})))
    console.table(d.nets.map(n=>({...n,pins:n.pins.join(' ')})))
    console.log('NC',d.nc)
    const file=join(root,'n1',vendor+'-'+Date.now()+(result.ok?'':'-failed')+'.json')
    await mkdir(join(root,'n1'),{recursive:true})
    await writeFile(file,JSON.stringify(d,null,2)+'\n')
    console.log(file)
  }
  if(!result.ok){
    console.error(result.reason,result.message)
    process.exitCode=1
  }
}finally{
  provider.dispose?.()
  await closeSession(id,true)
}
