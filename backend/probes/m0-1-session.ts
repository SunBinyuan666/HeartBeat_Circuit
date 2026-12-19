import { probe, student } from './lib.ts'

await probe('m0-1','读取学生工程和当前页',async()=>{
  const info = await (await student()).getContext()
  return {pass:!!(info.projectName && info.pageName),details:info}
})
