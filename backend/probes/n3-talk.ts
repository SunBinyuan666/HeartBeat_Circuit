// 小芯讲解和随时提问，只用 AI，不碰嘉立创。node probes/n3-talk.ts <codex|claude|deepseek> <design.json>
import {readFile} from 'node:fs/promises'
import {createProvider,vendors,type History} from '../src/ai/provider.ts'
import {designSchema} from '../src/design/model.ts'
import {answer,tell} from '../src/design/talk.ts'
const vendor=vendors.find(v=>v===process.argv[2])
if(!vendor) throw Error('缺少 AI 来源')
const d=designSchema.parse(JSON.parse(await readFile(process.argv[3]!,'utf8')))
const provider=createProvider(vendor,vendor==='claude'?process.env.ANTHROPIC_API_KEY:process.env.DEEPSEEK_API_KEY)
const history:History=[]
try{
  let t=Date.now()
  const story=await tell(d,provider)
  console.log('讲解',Date.now()-t,'ms',d.blocks.map(b=>b.name+' '+JSON.stringify(story[b.id])).join('\n'))
  for(const said of ['为什么要用比较器，不能直接用光敏电阻开灯吗','那 RV1 往哪边拧更容易亮','换成 12V 供电行不行，帮我改','能不能直接接 220V 的灯']){
    t=Date.now()
    const r=await answer(d,said,{stage:'done',issues:[],canChange:true},{provider,history})
    console.log(said,Date.now()-t,'ms',JSON.stringify(r))
    if(r.ok) history.push({said,reply:r.value.reply})
  }
}finally{provider.dispose?.()}
