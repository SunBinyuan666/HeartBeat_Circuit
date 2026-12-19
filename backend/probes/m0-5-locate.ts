import { probe, student } from './lib.ts'

await probe('m0-5','定位 D1 和手动查找兜底',async()=>{
  const adapter = await student()
  const led = await adapter.locate('D1')
  const missing = await adapter.locate('D999999')
  return {pass:led.located && !missing.located && missing.fallback === '复制位号 D999999',details:{led,missing}}
})
