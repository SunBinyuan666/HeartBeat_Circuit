import { probe, student } from './lib.ts'

await probe('m0-5','定位 D1 和识别已删除图元',async()=>{
  const adapter = await student()
  const raw = await adapter.readCircuit()
  const page = raw.pages.find(p=>p.parts.some(d=>d.designator==='D1'))
  const d = page?.parts.find(p=>p.designator==='D1')
  if (!d) throw Error('未找到 D1')
  const led = await adapter.locate([d.primitiveId],page?.id)
  const missing = await adapter.locate(['missing'],page?.id)
  return {pass:led.located && !!missing.missing,details:{led,missing}}
})
