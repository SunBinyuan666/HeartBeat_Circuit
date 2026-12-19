import { isDeepStrictEqual } from 'node:util'
import { parseJlcNetlist } from '../src/circuit/netlist.ts'
import { saveSchematic } from '../src/eda/scripts.ts'
import { invoke } from '../src/eda/session.ts'
import { copyProject, probe, withCopy } from './lib.ts'

await probe('m0-6','示范电阻保存重开',async()=>{
  const file = await copyProject()
  const before = await withCopy(async (adapter,id)=>{
    const original = await adapter.snapshotComponents()
    await adapter.demonstrateResistor({
      designator:'R9',deviceName:'0603WAF6800T5E',x:900,y:700,nets:['DEMO_A','DEMO_B']
    })
    if (!await invoke<boolean>(id,saveSchematic)) throw Error('保存失败')
    return original
  },file)
  return withCopy(async adapter=>{
    const after = await adapter.snapshotComponents()
    const order = (a:{designator:string},b:{designator:string})=>a.designator.localeCompare(b.designator)
    const unchanged = before.length>0 && isDeepStrictEqual(before.toSorted(order),
      after.filter(p=>p.designator!=='R9').sort(order))
    const added = after.find(p=>p.designator==='R9')
    const conn = parseJlcNetlist((await adapter.readNetlists()).jlc)
    const nets = ['1','2'].map(n=>conn.components.get('R9')?.pins.get(n)?.net)
    const pass = unchanged && after.length===before.length+1 && added?.x===900 && added.y===700 &&
      nets[0]==='DEMO_A' && nets[1]==='DEMO_B' &&
      isDeepStrictEqual(conn.nets.get('DEMO_A'),['R9.1']) && isDeepStrictEqual(conn.nets.get('DEMO_B'),['R9.2'])
    return {pass,details:{before,after,unchanged,nets}}
  },file)
})
