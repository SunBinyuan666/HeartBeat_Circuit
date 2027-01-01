import assert from 'node:assert/strict'
import test from 'node:test'
import prices from '../content/prices.json' with {type:'json'}
import shelf from '../content/shelf.json' with {type:'json'}
import {designBoard,exchange} from '../src/design/agent.ts'
import {estimate,priceOf} from '../src/design/cost.ts'
import {alternatives,shelfFor} from '../src/design/library.ts'
import {planSchema} from '../src/design/prompts.ts'
import {plain} from '../src/pcb/plate.ts'
import type {BoardView} from '../src/pcb/types.ts'
import {fake} from './n1-fake.ts'

const part=(ref:string,lcsc:string)=>({ref,device:{lcsc,name:lcsc,footprint:'F'}})
const board=(size:number,pads:object[])=>({width:size,height:size,parts:[{ref:'R1',pads}]}) as unknown as BoardView

test('价格表写明日期和来源，阶梯从少到多越买越便宜',()=>{
  assert.match(prices.at,/^\d{4}-\d\d-\d\d$/)
  for(const [id,p] of Object.entries(prices.parts)){
    assert.ok(['cn','global'].includes(p.from)&&p.pack>=1&&p.tiers.length,id)
    for(const [i,[count,price]] of p.tiers.entries()){
      assert.ok(price!>0,id)
      if(i) assert.ok(count!>p.tiers[i-1]![0]!&&price!<=p.tiers[i-1]![1]!,id)
    }
  }
  const missing=shelf.filter(p=>!(p.lcsc in prices.parts)).map(p=>p.lcsc)
  assert.ok(missing.length<=3,'没有价格的常用件：'+missing.join(' '))
})

test('自己买按整包算，工厂贴片按用量算',()=>{
  const p=prices.parts.C25804
  assert.equal(p.pack,100)
  const hand=estimate({parts:[part('R1','C25804')]} as any,'hand')
  assert.equal(hand.rows[0]!.buy,100)
  assert.equal(hand.parts,Math.round(100*p.tiers.findLast(t=>t[0]!<=100)![1]!*100)/100)
  assert.equal(estimate({parts:[part('R1','C25804')]} as any,'factory').rows[0]!.buy,5)
  assert.equal(priceOf('C25804',5),hand.parts)
})

test('查不到的价格写未知，不编数字，也不算进合计',()=>{
  const c=estimate({parts:[part('R1','C25804'),part('U1','C1')]} as any,'hand',board(120,[]))
  assert.equal(priceOf('C1',5),null)
  assert.deepEqual(c.unknown,['U1'])
  assert.equal(c.board,null)
  assert.equal(c.total,c.parts)
})

test('打板按选的工艺和数量算，元件跟着块数买',()=>{
  const d={parts:[part('U1','C8734')]} as any
  const one=estimate(d,'factory',board(50,[])),more=estimate(d,'factory',board(50,[]),{...plain,count:20,finish:'gold'})
  assert.deepEqual([one.boards,one.rows[0]!.buy,more.boards,more.rows[0]!.buy],[5,5,20,20])
  assert.ok(one.board!>15&&one.board!<30&&more.board!>150,JSON.stringify([one.board,more.board]))
})

test('四层板按四层的价算，元件费和贴片费不变，没看过的选法写未知',()=>{
  const d={parts:[part('R1','C25804')]} as any
  const b=board(50,[{hole:null}]),two=estimate(d,'factory',b),four=estimate(d,'factory',{...b,layers:4})
  assert.ok(four.board!>two.board!)
  assert.deepEqual([four.parts,four.assembly],[two.parts,two.assembly])
  const blue=estimate(d,'factory',{...b,layers:4},{...plain,color:'blue'})
  assert.equal(blue.board,null)
  assert.equal(blue.total,Math.round((four.parts+four.assembly!)*100)/100)
})

test('工厂贴片另算开机、钢网、换料和焊点，没画板前写未知',()=>{
  const d={parts:[part('R1','C25804')]} as any
  assert.equal(estimate(d,'factory').assembly,null)
  const smd=estimate(d,'factory',board(50,[{hole:null},{hole:null}]))
  const holes=estimate(d,'factory',board(50,[{hole:null},{hole:40}]))
  assert.ok(smd.assembly!>60&&holes.assembly!>smd.assembly!)
  assert.equal(estimate(d,'hand',board(50,[])).assembly,0)
  assert.equal(smd.total,Math.round((smd.parts+smd.board!+smd.assembly!)*100)/100)
})

test('选哪种大小就只给 AI 看哪种，另一种可以换',()=>{
  const big=shelfFor('0805').map(p=>p.lcsc),small=shelfFor('0603').map(p=>p.lcsc)
  assert.ok(big.includes('C17414')&&!big.includes('C25804'))
  assert.ok(small.includes('C25804')&&!small.includes('C17414'))
  for(const id of ['C8734','C45783']) assert.ok(big.includes(id)&&small.includes(id))
  assert.deepEqual(alternatives('C17414').map(p=>p.lcsc),['C25804'])
  assert.equal(alternatives('C474881').length,2)
  assert.deepEqual(alternatives('C8734'),[])
  for(const p of shelf) for(const o of alternatives(p.lcsc)) assert.equal(o.kind,p.kind)
})

test('开工前的选择写进要求',async()=>{
  const f=fake()
  await designBoard('路灯',{...f,prefs:{make:'factory',size:'0603'}})
  const plan=f.requests.find(r=>r.schema===planSchema)!
  assert.match(plan.system,/0603 封装/)
  assert.match(plan.system,/工厂贴片/)
  assert.ok(JSON.parse(plan.user).shelf.some((s:string)=>s.startsWith('C25804')))
})

test('换大小时按正负极对应脚号，对不上的交给 AI',async()=>{
  const r=await designBoard('路灯',fake())
  assert.ok(r.ok)
  const design=structuredClone(r.design)
  const led=design.parts.find(p=>p.ref==='LED1')!
  led.device.lcsc='C2286'
  led.device.pins=[{number:'1',name:'K'},{number:'2',name:'A'}]
  led.device.props={'Voltage - Forward(Vf)':'2V'}
  const net=(d:typeof design,pin:string)=>d.nets.find(n=>n.pins.includes(pin))?.name
  const before=[net(design,'LED1.1'),net(design,'LED1.2')]
  const run=(names:string[])=>async(code:string)=>code.includes('getByLcscIds')
    ?[[{uuid:'u',libraryUuid:'l',supplierId:'C84256',name:'NCD0805R1',symbolUuid:'s',footprintUuid:'f',footprintName:'LED0805'}]]
    :{pins:names.map((name,i)=>({number:String(i+1),name})),pads:[]}
  const swap=(names:string[])=>exchange(design,'LED1','C84256',{eda:{projectId:'p',pageId:'g',run:run(names) as any}})
  const done=await swap(['+','-'])
  assert.ok(done)
  assert.deepEqual([net(done.design,'LED1.2'),net(done.design,'LED1.1')],before)
  assert.equal(done.design.parts.find(p=>p.ref==='LED1')!.device.lcsc,'C84256')
  assert.equal(design.parts.find(p=>p.ref==='LED1')!.device.lcsc,'C2286')
  assert.equal(await swap(['1','2']),undefined)
  assert.equal(await exchange(design,'LED1','C84260',{eda:{} as any}),undefined)
})
