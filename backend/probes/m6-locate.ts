import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildCircuit} from '../src/circuit.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {createPractice} from '../src/eda/practice.ts'
import {openCopyPage} from '../src/eda/scripts.ts'
import {openProject,invoke,closeSession} from '../src/eda/session.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'
import {planGoal} from '../src/lesson/plan.ts'

async function probe(path:string) {
  const {sessionId,project}=await openProject(path,{headless:false})
  try {
    const pageId=await invoke<string>(sessionId,openCopyPage,{pcb:false})
    const adapter=new EdaAdapter(sessionId)
    let raw=await adapter.readCircuit()
    for (const goal of goals) {
      const result=planGoal(goal,raw)
      assert.ok(result.ok,JSON.stringify(result))
      raw=(await adapter.draw(project.uuid,result.plan)).raw
      assert.equal(checkGoal(goal,buildCircuit(raw)).status,'pass')
    }
    const page=raw.pages.find(p=>p.id===pageId)!
    const lamp=page.parts.find(p=>p.designator==='D1')!
    const wire=page.wires.find(w=>w.net==='PA5')!
    const before=await adapter.readFingerprint()
    const r1=page.parts.find(p=>p.designator==='R1')!
    for (const items of [[lamp],[wire],[wire,r1]]) {
      const result=await adapter.locate(items.map(p=>p.primitiveId),pageId)
      const types=await invoke<string[]>(sessionId,`return (await eda.sch_SelectControl.getAllSelectedPrimitives())
        .map(p=>p.getState_PrimitiveType()).filter(t=>t!=='Attribute').sort()`)
      assert.deepEqual(result,{located:true},JSON.stringify(types))
      assert.deepEqual(types,items.map(p=>p===wire ? 'Wire' : 'Component').sort())
      assert.equal(await adapter.readFingerprint(),before)
      assert.deepEqual(await adapter.readCircuit(),raw)
      console.log('已定位',types.join('、'),'，原理图未变')
    }
    assert.deepEqual(await adapter.locate(['ffffffffffffffff'],pageId),{located:false,missing:true})
  } finally {
    await closeSession(sessionId,true)
  }
}

const dir=await mkdtemp(join(tmpdir(),'heartbeat-locate-'))
try {
  await probe(await createPractice(dir))
} finally {
  await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
