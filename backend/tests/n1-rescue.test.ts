import assert from 'node:assert/strict'
import test from 'node:test'
import {designBoard,learn,proceed,type Event} from '../src/design/agent.ts'
import {planSchema,repairSchema,selectSchema,wiringSchema} from '../src/design/prompts.ts'
import {tidyLayout} from '../src/design/tidy.ts'
import {verify} from '../src/design/verify.ts'
import {fake,plan,wiring} from './n1-fake.ts'

const text='路灯'
const part=(ref:string)=>plan.parts.find(p=>p.ref===ref)!
const without=(ref:string)=>({...plan,parts:plan.parts.map(p=>p.ref===ref?{...p,spec:'冷门件',searches:['NoHit']}:p)})
// 有候选的照常选。
const others=(data:any)=>Object.keys(data.candidates).filter(r=>data.candidates[r].length)
  .map(r=>({ref:r,uuid:data.candidates[r][0].uuid}))

test('搜两轮没有就要求换型号或做法，只动那一只，换了什么告诉用户',async()=>{
  const stuck:string[][]=[]
  const f=fake('',(s,data)=>{
    if(s===planSchema) return without('R1')
    if(s!==selectSchema) return
    stuck.push(data.stuck)
    return {picks:others(data),again:[],change:data.stuck.length&&!data.candidates.R1?.length?plan:null,note:data.stuck.length?'R1 换成常见型号，原来那只商城没有。':''}
  })
  const events:Event[]=[]
  const r=await designBoard(text,{...f,onEvent:e=>events.push(e)})
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.deepEqual(stuck.slice(0,3),[[],[],['R1']])
  assert.ok(stuck.length<=4)
  assert.deepEqual(r.design.changes,['R1 换成常见型号，原来那只商城没有。'])
  // 其余已经选好的不再搜一遍。
  assert.equal(f.words.length,new Set(f.words).size)
  assert.equal(events.filter(e=>e.plan).length,2)
})

test('用户点名的找不到就停下来问，拿了主意从原处接着做，不重新想方案',async()=>{
  let agreed=false
  const f=fake('',(s,data)=>{
    if(s===planSchema) return without('R1')
    if(s!==selectSchema) return
    agreed||=data.answers?.at(-1)==='换个做法'
    return {picks:others(data),again:[],change:agreed&&!data.candidates.R1?.length?plan:null,named:agreed?[]:['R1']}
  })
  const r=await designBoard(text,f)
  assert.ok(!r.ok)
  assert.equal(r.reason,'selection')
  assert.deepEqual(r.stuck.map(x=>[x.ref,x.role]),[['R1',part('R1').role]])
  assert.equal(f.requests.filter(q=>q.schema===selectSchema).length,3)
  assert.equal(f.parts.size,0)
  assert.equal(r.resume!.picks.length,plan.parts.length-1)
  const before=f.words.length
  // 存成 JSON 再读回来也要能接着做。
  const next=await proceed(JSON.parse(JSON.stringify(r.resume)),text,'换个做法',f)
  assert.ok(next.ok,JSON.stringify(next).slice(0,300))
  assert.equal(f.requests.filter(q=>q.schema===planSchema).length,1)
  assert.equal(f.words.length,before+2)
  assert.equal(f.parts.size,plan.parts.length)
})

test('问题出在元件上时换元件，再按新引脚接线，不反复改同一张网表',async()=>{
  // R4 先用成 100kΩ，灯太暗；光改接线救不回来。
  let asked=0
  const wrong=part('R1').searches[0]!
  const f=fake('',(s,data)=>{
    if(s===planSchema) return {...plan,parts:plan.parts.map(p=>p.ref==='R4'?{...p,searches:[wrong]}:p)}
    if(s!==repairSchema) return
    asked++
    assert.ok(data.problems.every((p:any)=>p.code==='led_current'))
    assert.ok(data.shelf.length)
    return {parts:[{...part('R4'),block:'2'}],remove:[],note:'R4 换成小一点的，原来的灯太暗。',wiring:null}
  })
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,400))
  assert.equal(asked,1)
  assert.equal(r.design.parts.find(p=>p.ref==='R4')!.device.name,part('R4').searches[0])
  assert.deepEqual(r.design.changes,['R4 换成小一点的，原来的灯太暗。'])
})

test('缺件可以补上，多余的可以去掉',async()=>{
  const full=structuredClone(wiring)
  const less={...plan,parts:plan.parts.filter(p=>p.ref!=='C3'),blocks:plan.blocks.map(b=>({...b,refs:b.refs.filter(r=>r!=='C3')}))}
  const f=fake('',(s,data)=>{
    if(s===planSchema) return less
    if(s===wiringSchema&&!data.plan.parts.some((p:any)=>p.ref==='C3'))
      return {...full,nets:full.nets.map(n=>({...n,pins:n.pins.filter(x=>!x.startsWith('C3.'))})),layout:{...full.layout,near:full.layout.near.filter(x=>x.ref!=='C3'&&x.to!=='U1'&&x.ref!=='U1')}}
    if(s===repairSchema&&data.problems.some((p:any)=>p.code==='decoupling'))
      return {parts:[{...part('C3'),block:'0'}],remove:[],note:'',wiring:null}
  })
  // C4 是总电源电容，先让它挨着接口，芯片就缺一只去耦电容。
  full.layout.near.push({ref:'C4',to:'J1',why:'储能'})
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,400))
  assert.ok(r.design.blocks[0]!.refs.includes('C3'))
})

test('已经通过的方案，为了疑点再改时改坏了，就用通过的那版',async()=>{
  let n=0
  const f=fake('',s=>{
    if(s!==wiringSchema) return
    return n++?{...wiring,nc:['U1.99']}:{...wiring,doubts:['灯板电流没说']}
  })
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.deepEqual(r.design.nc,wiring.nc)
  assert.deepEqual(r.design.doubts,['灯板电流没说'])
  // 觉得不用改时直接收工，不再要一份一样的网表。
  let kept=0
  const same=await designBoard(text,fake('',s=>s===repairSchema?(kept++,{parts:[],remove:[],note:'',wiring:null}):s===wiringSchema?{...wiring,doubts:['灯板电流没说']}:undefined))
  assert.ok(same.ok&&kept===1)
})

test('分组、靠边、就近、避光漏写了由程序补，不返工',async()=>{
  const f=fake('',s=>s===wiringSchema?{...wiring,layout:{edge:[],near:[],apart:[{ref:'LDR1',from:'X9',why:''}],rows:[{refs:['LED1','LED1'],why:''}]}}:
    s===planSchema?{...plan,blocks:plan.blocks.map((b,i)=>({...b,id:'0',refs:i?[...b.refs.slice(1),'J1','X9']:b.refs}))}:undefined)
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,400))
  assert.equal(f.requests.filter(q=>q.schema===wiringSchema||q.schema===repairSchema).length,1)
  assert.deepEqual(verify(r.design).problems,[])
  assert.deepEqual(r.design.layout.edge.map(x=>x.ref).toSorted(),['J1','J2','RV1'])
  assert.equal(new Set(r.design.blocks.map(b=>b.id)).size,r.design.blocks.length)
  // 真的没有去耦电容时不替它编一个。
  const d=structuredClone(r.design)
  d.layout.near=[]
  for(const n of d.nets) if(n.kind==='ground') n.pins=n.pins.filter(p=>!/^C[1-4]\./.test(p))
  assert.ok(verify(tidyLayout(d)).problems.some(p=>p.code==='decoupling'))
})

test('资料没写正负极的电解，找不到更好的就照样画，写明现在怎么接，要用户确认',async()=>{
  const f=fake('numeric')
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.deepEqual(r.design.confirm.map(c=>c.ref).toSorted(),['C1','C4'])
  assert.match(r.design.confirm.find(c=>c.ref==='C4')!.message,/1 脚接 VCC，2 脚接 GND/)
  assert.equal(f.parts.size,plan.parts.length)
  // 没确认过的不记进常用件。
  assert.ok(!learn(r.design).some(p=>r.design.parts.some(q=>['C1','C4'].includes(q.ref)&&q.device.lcsc===p.lcsc)))
})

test('核对过的新元件记下来，下次直接点名，不再问 AI 选料',async()=>{
  const first=await designBoard(text,fake())
  assert.ok(first.ok)
  const learned=learn(first.design)
  assert.ok(learned.length&&learned.every(p=>/^C\d+$/.test(p.lcsc)&&p.use.length<=80))
  const u=first.design.parts.find(p=>p.ref==='U1')!
  const f=fake('',s=>s===planSchema?{...plan,parts:plan.parts.map(p=>p.ref==='U1'?{...p,searches:[u.device.lcsc]}:p)}:undefined)
  const run=f.eda.run
  f.eda.run=(code,args,ms)=>run('eda.lib_Device.getByLcscIds=()=>eda.lib_Device.search('+JSON.stringify(part('U1').searches[0])+').slice(2,3)\n'+code,args,ms)
  const r=await designBoard(text,{...f,learned})
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.ok(JSON.parse(f.requests[0]!.user).shelf.some((x:string)=>x.startsWith(u.device.lcsc+' ')))
  assert.ok(!('U1' in JSON.parse(f.requests[1]!.user).candidates))
})

test('请求中断也带着进度，接着做不重来',async()=>{
  const f=fake()
  let down=true
  const provider=f.provider
  const flaky:typeof provider=async q=>q.schema===wiringSchema&&down?{ok:false,reason:'timeout'}:provider(q)
  const r=await designBoard(text,{...f,provider:flaky})
  assert.ok(!r.ok&&r.reason==='timeout'&&r.resume)
  down=false
  const count=f.requests.length
  const next=await proceed(r.resume,text,'接着试',{...f,provider:flaky})
  assert.ok(next.ok,JSON.stringify(next).slice(0,300))
  assert.equal(f.requests.length,count+1)
})

test('一根线都没写当场退回重写，不算电路有错，也不进修正',async()=>{
  let n=0
  const f=fake('',(s,data)=>{
    if(s!==wiringSchema) return
    if(n++){assert.match(data.format.errors[0],/nets 不能为空/);return}
    return {...wiring,nets:[],nc:[],doubts:['我觉得不该做']}
  })
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  assert.equal(n,2)
  assert.ok(!f.requests.some(q=>q.schema===repairSchema))
})

test('规则说清无线用现成模块能做，自己画射频不做',async()=>{
  const {rules}=await import('../src/design/prompts.ts')
  assert.match(rules(60),/蓝牙[^\n]*支持/)
  assert.match(rules(60),/自己画天线或射频电路[^\n]*不支持/)
  assert.match(rules(60),/不要做成两条排母/)
})

test('嘉立创刚启动、元件库没准备好时等一会儿再查，别的错照样报',async()=>{
  const f=fake(),run=f.eda.run
  let cold=1
  f.eda.run=(code,args,ms)=>cold-->0?Promise.reject(Error('库列表尚未初始化完成，请稍后重试')):run(code,args,ms)
  const r=await designBoard(text,f)
  assert.ok(r.ok,JSON.stringify(r).slice(0,300))
  f.eda.run=()=>Promise.reject(Error('工程已切换'))
  const bad=await designBoard(text,f)
  assert.ok(!bad.ok&&bad.message==='工程已切换')
})
