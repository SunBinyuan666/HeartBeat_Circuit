// 同一块摆好的板子，用几种布线设置各布一遍，比较 GND 线、过孔和规则检查。在 app 目录运行：
// node ../backend/probes/n3-route.ts <design.json> [只跑哪几种，逗号分开] [结果存到的前缀] [照这份 board.json 摆放]
import {mkdtemp,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createPractice} from '../src/eda/practice.ts'
import {closeSession,invoke,openProject} from '../src/eda/session.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {makeBoard} from '../src/design/board.ts'
import {draw} from '../src/design/draw.ts'
import {groundVias} from '../src/design/ground.ts'
import {designSchema} from '../src/design/model.ts'
import type {RawBoard} from '../src/pcb/board.ts'
import type {Execute} from '../src/pcb/scripts.ts'
import {removeLater} from '../../app/tests/leftover.ts'

const design=designSchema.parse(JSON.parse(await readFile(process.argv[2]!,'utf8')))
const gnd=design.nets.find(n=>n.kind==='ground')?.name ?? 'GND'
const power=design.nets.filter(n=>n.kind!=='signal'&&n.name!==gnd).map(n=>n.name)
const pours=[1,2].map(layer=>({layer,net:gnd}))
const sig={name:'sig',nets:['*'],width:10}
const variants:Record<string,object|undefined>={
  skipB2:{layers:[{id:1,cost:1},{id:2,cost:2}],rules:{clearance:8,padClearance:8},skipNets:[gnd],keepExisting:true,classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig]},
  skipB4:{layers:[{id:1,cost:1},{id:2,cost:4}],rules:{clearance:8,padClearance:8},skipNets:[gnd],keepExisting:true,classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig]},
  skipB8:{layers:[{id:1,cost:1},{id:2,cost:8}],rules:{clearance:8,padClearance:8},skipNets:[gnd],keepExisting:true,classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig]},
  skip25:{rules:{clearance:8,padClearance:8},skipNets:[gnd],keepExisting:true,classes:[{name:'power',nets:power,widths:[25,15,10],priority:5},sig]},
  now:{classes:[{name:'power',nets:[...power,gnd],widths:[40,25,15,10],priority:5},sig]},
  pours:{pours,classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig],ground:{pattern:gnd}},
  clear:{pours,rules:{clearance:8,padClearance:8},classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig],ground:{pattern:gnd}},
  stitch:{pours,rules:{clearance:8,padClearance:8},classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig],
    ground:{pattern:gnd,stitch:{net:gnd,fill:{pitch:300}}}},
  skip:{rules:{clearance:8,padClearance:8},skipNets:[gnd],keepExisting:true,classes:[{name:'power',nets:power,widths:[40,25,15,10],priority:5},sig]},
}
const dir=await mkdtemp(join(tmpdir(),'heartbeat-hidden-'))
await removeLater(dir)
const {sessionId:id,project}=await openProject(await createPractice(dir),{headless:true,timeoutMs:60000})
try{
  const pageId=await invoke<string>(id,openCopyPage,{pcb:false})
  await draw(design,{projectId:project.uuid,pageId,run:<T>(code:string,args:object,ms:number)=>invoke<T>(id,code,args,ms)})
  const {pcb}=new EdaAdapter(id)
  const like=process.argv[5]?JSON.parse(await readFile(process.argv[5],'utf8')) as RawBoard:undefined
  let placed:RawBoard|undefined,size={width:0,height:0}
  const until:Execute=async(p,op,before,signal)=>{
    if(op.kind==='board'&&op.size) size=op.size
    if(['ground','route'].includes(op.kind)){placed=before;throw Error('摆好了')}
    return pcb(p,op,before,signal)
  }
  const r=await makeBoard(design,project.uuid,until,{pause:0}).catch(e=>{if(!placed) throw e})
  if(!placed) throw Error('没有摆好 '+JSON.stringify(r?.issues))
  if(like) placed=(await pcb(project.uuid,{kind:'place',moves:placed.parts.map(m=>{
    const p=like.parts.find(p=>p.ref===m.ref)!
    return {id:m.id,ref:m.ref,x:p.x,y:p.y,rotation:p.rot,label:{x:p.label!.x,y:p.label!.y}}
  })},placed)).raw
  console.log('板子',size.width,size.height)
  let now=placed
  const only=process.argv[3]?.split(',')
  for(const [name,config] of Object.entries(variants)) if(!only||only.includes(name)) try{
    const run=async(op:Parameters<Execute>[1])=>{const r=await pcb(project.uuid,op,now);now=r.raw;return r}
    const t=Date.now()
    const fresh=name.startsWith('skip')
    if(fresh) await run({kind:'ground',net:gnd,...groundVias(now,gnd,size,'pins')})
    await run({kind:'route',config})
    const took=Date.now()-t,early=now.rats.length
    if(fresh) await run({kind:'ground',net:gnd,...groundVias(now,gnd,size,'stitch')})
    await run({kind:'pour',size,net:gnd})
    const left=now.rats.map(r=>r.net)
    const pin=(x:number,y:number)=>now.parts.flatMap(p=>p.pads.filter(q=>Math.hypot(q.x-x,q.y-y)<2).map(q=>p.ref+'.'+q.number))[0] ?? Math.round(x)+','+Math.round(y)
    for(const r of now.rats) console.log('  没连上',r.net,pin(r.x1,r.y1),pin(r.x2,r.y2))
    const lone=now.parts.flatMap(p=>p.pads.filter(q=>q.net===gnd&&q.hole==null&&!now.tracks.some(t=>t.net===gnd&&Math.hypot(t.x1-q.x,t.y1-q.y)<2)).map(q=>p.ref+'.'+q.number))
    if(lone.length) console.log('  没打孔的地脚',lone.join(' '))
    const bad=left.length?[]:(await run({kind:'drc'})).violations ?? []
    const len=(on:boolean)=>Math.round(now.tracks.filter(t=>(t.net===gnd)===on).reduce((s,t)=>s+Math.hypot(t.x1-t.x2,t.y1-t.y2),0)*0.0254)
    console.log(name.padEnd(7),took+'ms','GND',now.tracks.filter(t=>t.net===gnd).length+'段',len(true)+'mm','其他',now.tracks.filter(t=>t.net!==gnd).length+'段',len(false)+'mm',
      'GND孔',now.vias.filter(v=>v.net===gnd).length,'孔',now.vias.length,'铺铜前飞线',early,'后',left.length,left.join(' '),'规则',bad.length,JSON.stringify(bad).slice(0,300))
    if(process.argv[4]&&process.argv[4]!=='-') await writeFile(process.argv[4]+name+'.json',JSON.stringify({raw:now,size,bad}))
    now=(await pcb(project.uuid,{kind:'undo',target:placed},now)).raw
  }catch(e){
    console.log(name,String(e))
    now=(await pcb(project.uuid,{kind:'read'})).raw
    now=(await pcb(project.uuid,{kind:'undo',target:placed},now)).raw
  }
}finally{await closeSession(id,true)}
