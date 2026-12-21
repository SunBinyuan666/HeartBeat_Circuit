import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import template from '../content/practice.json' with {type:'json'}
import {buildCircuit} from '../src/circuit.ts'
import {EdaAdapter,type Undo} from '../src/eda/adapter.ts'
import {createPractice} from '../src/eda/practice.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {openProject,invoke,closeSession} from '../src/eda/session.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'
import {planGoal,type Plan} from '../src/lesson/plan.ts'
import {runRules} from '../src/rules.ts'

async function hashes(path:string) {
  const result:Record<string,string>={}
  for(const file of Object.keys(template)){
    const data=await readFile(file==='project.eprj3'?path:join(dirname(path),file))
    result[file]=createHash('sha256').update(data).digest('hex')
  }
  return result
}

async function probe(path:string) {
  // 直接持有新窗口的会话编号，清理时不会误关同名工程。
  const {sessionId,project}=await openProject(path,{headless:false})
  try {
    const pageId=await invoke<string>(sessionId,openCopyPage,{pcb:false})
    const adapter=new EdaAdapter(sessionId)
    let raw=await adapter.readCircuit()
    const before=await hashes(path)
    const history:Undo[]=[]
    const plans=new Map<string,Plan>()
    async function demo(goal:typeof goals[number]) {
      const start=performance.now()
      const result=planGoal(goal,raw)
      assert.ok(result.ok,JSON.stringify(result))
      const {raw:next,undo}=await adapter.draw(project.uuid,result.plan)
      raw=next
      console.log(goal,Math.round(performance.now()-start),'ms')
      assert.deepEqual(checkGoal(goal,buildCircuit(raw)),{status:'pass'})
      history.push(undo)
      plans.set(goal,result.plan)
    }
    for(const goal of goals){
      await demo(goal)
      assert.deepEqual(await hashes(path),before,'示范改动了磁盘文件')
    }
    assert.deepEqual(runRules(buildCircuit(raw)).issues,[])
    const {items,blocking}=await adapter.runDrc()
    console.log('DRC 共',items.length,'条，阻断',blocking.length,'条')
    const undone=await adapter.undo(history)
    assert.equal(undone.kept,0)
    for(const p of undone.raw.pages) assert.deepEqual([...p.parts,...p.wires,...p.ports],[])
    console.log('磁盘哈希未变，撤销后图为空')
    assert.deepEqual(blocking,[])

    // 用一条折线跨过电阻接到灯，模拟画布已经合线的情况。
    const r=plans.get('resistor')!
    const led=plans.get('led')!
    const fault=await adapter.draw(project.uuid,{pageId,removeParts:[],removeWires:[],
      parts:[...plans.get('mcu')!.parts,...led.parts,...r.parts],
      wires:[...led.wires,r.wires.find(w=>w.net==='PA5' && w.points[0]![0]===465)!,
        {net:'PA5',points:[[880,600],[920,600],[920,592],[980,592]]}]})
    raw=fault.raw
    function expect(goal:'resistor'|'led',id:string) {
      const result=checkGoal(goal,buildCircuit(raw))
      assert.ok(result.status==='problem' && result.id===id,JSON.stringify(result))
    }
    expect('resistor','bypass')
    await demo('resistor')
    const page=raw.pages.find(p=>p.id===pageId)!
    const leads=page.wires.filter(w=>w.points.some(([x,y])=>y===592 && (x===980 || x===1020)))
    assert.equal(leads.length,2)
    raw=(await adapter.draw(project.uuid,{pageId,parts:[],removeParts:[],removeWires:leads.map(w=>w.primitiveId),
      wires:leads.map(w=>({points:w.points,net:w.net==='GND'?'LED_A':'GND'}))})).raw
    expect('led','led_reversed')
    await demo('led')
    console.log('旁路、灯接反均已修好')
  } finally {
    await closeSession(sessionId,true)
  }
}

const dir=await mkdtemp(join(tmpdir(),'heartbeat-m6-'))
try {
  await probe(await createPractice(dir))
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
