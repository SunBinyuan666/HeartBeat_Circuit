import { setTimeout as delay } from 'node:timers/promises'
import type { EdaAdapter } from '../src/eda/adapter.ts'
import { createFault } from '../src/eda/scripts.ts'
import { invoke } from '../src/eda/session.ts'
import { probe, withCopy } from './lib.ts'

type Drc = Awaited<ReturnType<EdaAdapter['runDrc']>>
type Kind = 'overlap' | 'powerShort'

function key(row:Drc['items'][number]) {
  return JSON.stringify([row.rule,row.primitives.map(p=>p.primitiveId).sort()])
}

export function assess(kind:Kind, before:Drc, after:Drc) {
  const warnings = before.items.filter(row=>row.type === 'warn')
  const known = new Set(before.items.map(key))
  const rule = kind === 'overlap' ? 'OVERLAPPIN' : 'GLOBALNETSHORTED'
  const findings = after.items.filter(row=>row.rule === rule && !known.has(key(row))).map(row=>({
    rule:row.rule,type:row.type,blocking:after.blocking.includes(row),
    designators:row.primitives.map(p=>p.designator || (kind === 'overlap' ? p.name : null)).filter(Boolean),
    primitives:row.primitives
  }))
  const matched = findings.some(row=>row.blocking && (kind === 'powerShort' ||
    (row.type === 'fatalError' && row.designators.includes('R8') && row.designators.includes('R9'))))
  const pass = matched && warnings.some(row=>row.primitives.some(p=>p.primitiveId))
  return {kind,rule,warnings,findings,matched,pass}
}

async function checkFault(kind:Kind) {
  return withCopy(async (adapter,id)=>{
    const before = await adapter.runDrc()
    if (!await invoke<boolean>(id,createFault,{kind})) throw Error('故障未写入')
    const deadline = Date.now()+5000
    for (;;) {
      const result = assess(kind,before,await adapter.runDrc())
      if (result.matched || Date.now()+200 > deadline) return result
      await delay(200)
    }
  }).catch(error=>({kind,pass:false,error:String(error)}))
}

if (import.meta.main) await probe('m0-7','原理图 DRC 阻断分级',async ()=>{
  const overlap = await checkFault('overlap')
  const powerShort = await checkFault('powerShort')
  return {pass:overlap.pass && powerShort.pass,details:{overlap,powerShort}}
})
