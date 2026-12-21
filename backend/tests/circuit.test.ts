import assert from 'node:assert/strict'
import {test} from 'node:test'
import blink from './fixtures/blink-circuit.json' with {type:'json'}
import wiring from './fixtures/wiring.json' with {type:'json'}
import {buildCircuit,type RawCircuit,type Pin} from '../src/circuit.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'
import {runRules} from '../src/rules.ts'
import {classifyDrc,drcIssues,EdaAdapter} from '../src/eda/adapter.ts'

for (const {raw,nets} of [blink,wiring]) test('与嘉立创网表逐对比对 '+Object.keys(nets).length+' 脚',()=>{
  const c=buildCircuit(raw)
  const pins=new Map(c.parts.flatMap(p=>p.pins.map(q=>[p.designator+'.'+q.number,c.net(q)] as const)))
  for (const [a,x] of Object.entries(nets)) for (const [b,y] of Object.entries(nets))
    assert.equal(!!pins.get(a) && pins.get(a)===pins.get(b),!!x && x===y,a+' '+b)
})

function board() {
  const raw:RawCircuit=structuredClone(blink.raw)
  const page=raw.pages[0]!
  const part=(id:string)=>page.parts.find(p=>p.designator===id)!
  const pin=(id:string)=>{
    const [d,name]=id.split('.')
    return part(d!).pins.find(p=>p.name===name || p.name.split('-')[0]===name || p.number===name)!
  }
  const point=(p:Pin)=>[p.x,p.y]
  function cut(id:string) {
    const {x,y}=pin(id)
    page.wires=page.wires.filter(w=>!w.points.some(([a,b])=>a===x && b===y))
  }
  const remove=(id:string)=>{page.parts=page.parts.filter(p=>p.designator!==id)}
  function join(a:string,b:string,id='bridge') {
    page.wires.push({primitiveId:id,net:null,points:[point(pin(a)),point(pin(b))]})
  }
  function move(a:string,b:string) {cut(a);join(a,b)}
  const circuit=()=>buildCircuit(raw)
  const goal=(name:typeof goals[number])=>checkGoal(name,circuit())
  return {page,part,pin,cut,remove,join,move,circuit,goal}
}
type Board=ReturnType<typeof board>
const missing=['U1','U1.VBAT','C1.1','D1.C','R1.1','R2.2','C6.1','J2.3']
goals.forEach((name,i)=>test(name+' 画对和未完成',()=>{
  const b=board()
  assert.equal(b.goal(name).status,'pass')
  if (!i) b.remove('U1')
  else b.cut(missing[i]!)
  if (i===2) b.cut('C2.1')
  assert.equal(b.goal(name).status,'incomplete')
}))

const faults:[typeof goals[number],string,(b:Board)=>void][]=[
  ['mcu','wrong_mcu',b=>b.part('U1').name='STM32F407'],
  ['mcu','dup_mcu',b=>b.page.parts.push({...b.part('U1'),designator:'U2',pins:[]})],
  ['power','power_short',b=>b.join('C1.1','C1.2')],
  ['power','power_swapped',b=>b.move('U1.VBAT','C1.2')],
  ['power','power_name',b=>{b.cut('U1.VBAT');b.page.wires.push({primitiveId:'5',net:'5V',points:[[465,535],[455,535]]})}],
  ['decoupling','cap_short',b=>b.move('C1.1','C1.2')],
  ['led','led_short',b=>b.join('D1.A','D1.C')],
  ['led','led_reversed',b=>{b.cut('D1.C');b.move('D1.A','C1.2')}],
  ['led','led_power',b=>b.move('D1.A','C1.1')],
  ['resistor','bypass',b=>b.join('R1.1','R1.2')],
  ['resistor','led_direct',b=>{b.remove('R1');b.join('U1.PA5','D1.A')}],
  ['resistor','r_value',b=>b.part('R1').value='4K7'],
  ['resistor','wrong_pin',b=>b.move('R1.1','U1.PC13')],
  ['boot0','boot0_high',b=>b.move('R2.2','C1.1')],
  ['boot0','r_short',b=>b.move('R2.2','R2.1')],
  ['reset','nrst_low',b=>b.join('U1.NRST','C1.2')],
  ['reset','key_high',b=>b.move('SW1.3','C1.1')],
  ['swd','swd_swapped',b=>{b.move('U1.PA13','J2.3');b.move('U1.PA14','J2.2')}],
  ['swd','swd_short',b=>b.join('U1.PA13','U1.PA14')]
]
for (const [goal,id,mutate] of faults) test(id,()=>{
  const b=board()
  mutate(b)
  const r=b.goal(goal)
  assert.ok(r.status==='problem',JSON.stringify(r))
  assert.equal(r.id,id)
  if(id==='bypass' || id==='power_short') assert.ok(r.primitiveIds.includes('bridge'))
})
test('PA5 经过 R1 到 D1，短路最短路径，极性和并联阻值',()=>{
  const b=board(),c=b.circuit()
  assert.ok(c.pins(c.net(b.pin('U1.PA5'))).includes(b.pin('R1.1')))
  assert.equal(c.net(b.pin('R1.2')),c.net(b.pin('D1.A')))
  b.page.parts.push({...b.part('R1'),designator:'R3'})
  assert.equal(b.goal('resistor').status,'pass')
  b.part('R3').value='330'
  assert.equal(b.goal('resistor').status,'problem')
  b.join('R1.1','U1.PA1','one')
  b.join('U1.PA1','R1.2','two')
  b.join('R1.1','R1.2')
  assert.deepEqual(b.circuit().path(b.pin('R1.1'),b.pin('R1.2')),['bridge'])
  b.pin('D1.A').name='2'
  assert.equal(b.goal('led').status,'incomplete')
})
test('三错逐个修复，缓存只重跑相关规则',()=>{
  const b=board()
  const original=structuredClone(b.page)
  const r=b.part('R1')
  b.remove('R1')
  b.join('U1.PA5','D1.A')
  b.cut('R2.2')
  b.cut('J2.3')
  let result=runRules(b.circuit())
  assert.deepEqual(result.issues.map(i=>i.rule),['R01','R02','R06'])
  b.page.parts.push(r)
  b.page.wires.pop()
  result=runRules(b.circuit(),result.cache)
  assert.equal(result.issues.length,2)
  b.join('R2.2','C1.2')
  result=runRules(b.circuit(),result.cache)
  assert.equal(result.issues.length,1)
  assert.ok(result.rerun.length<8 && !result.rerun.includes('R05'))
  b.page.wires=original.wires
  result=runRules(b.circuit(),result.cache)
  assert.deepEqual(result.issues,[])
  assert.deepEqual(runRules(b.circuit(),result.cache).rerun,[])
})
test('全局去耦、电源、复位、晶振两侧和 PC13 电流方向',()=>{
  const b=board()
  const ids=()=>runRules(b.circuit()).issues.map(i=>i.rule)
  assert.deepEqual(ids(),[])
  b.remove('C1');b.remove('C2');b.cut('U1.VSS_2');b.remove('SW1')
  assert.deepEqual(ids(),['R03','R07','R08'])
  b.move('R1.1','U1.PC13')
  assert.ok(ids().includes('R05'))
  b.move('R1.1','C3.1');b.move('D1.C','U1.PC13')
  assert.ok(!ids().includes('R05'))
  assert.ok(!ids().includes('R01'))
  b.page.parts.push({...b.part('C5'),designator:'X1',pins:b.part('C5').pins.map((p,i)=>({...p,id:'x'+i,x:100+i*50,y:900}))})
  b.join('X1.1','U1.PD0','in');b.join('X1.2','U1.PD1','out')
  assert.ok(ids().includes('R04'))
  b.move('C3.1','X1.1')
  assert.ok(ids().includes('R04'))
  b.move('C4.1','X1.2')
  assert.ok(!ids().includes('R04'))
})
test('固定种子连续 250 次改图，增量等于全量',()=>{
  let seed=781
  const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed*n/2**32)}
  let b=board(),result=runRules(b.circuit())
  for(let i=0;i<250;i++){
    if(i%10===0) b=board()
    const {parts,wires}=b.page
    const pins=parts.flatMap(p=>p.pins)
    const point=()=>{const p=pins[random(pins.length)]!;return [p.x,p.y]}
    switch(random(4)){
      case 0: wires.push({primitiveId:'extra'+i,net:null,points:[point(),point()]});break
      case 1: wires.splice(random(wires.length),1);break
      case 2: {
        const rs=parts.filter(p=>p.designator?.startsWith('R'))
        if(rs.length) rs[random(rs.length)]!.value=String(random(2000))
        break
      }
      case 3: parts.splice(random(parts.length),1)
    }
    const c=b.circuit()
    result=runRules(c,result.cache)
    assert.deepEqual(result.issues,runRules(c).issues,'第 '+i+' 次')
  }
})
test('DRC 中文、警告、短路去重和 PCB 页',async()=>{
  const primitives=[{primitiveId:'p',sheet:'a',name:'pin',designator:'R1'}]
  const rows=classifyDrc([{type:'warn',rule:'GLOBALNETSHORTED',primitives:[{...primitives[0]!,primitiveId:'bridge'}]},
    {type:'warn',rule:'GLOBALNETSHORTED',primitives},
    {type:'error',rule:'OVERLAPPIN',primitives},{type:'fatalError',rule:'OTHER',primitives},{type:'warn',rule:'WARN',primitives}])
  const b=board()
  b.join('C1.1','C1.2')
  const {issues,warnings}=drcIssues(rows,runRules(b.circuit()).issues)
  assert.equal(warnings,1)
  assert.deepEqual(issues.map(i=>i.title),['不同电源网络连在一起','引脚重叠','嘉立创报告的错误（OTHER）'])
  assert.match(issues[0]!.message,/R1/)
  await assert.rejects(new EdaAdapter('a',async()=>{throw Error('not support check sch drc')}).runDrc(),{code:'NEED_SCHEMATIC'})
})

test('同名跳转不提示删线，端口只在顶点生效，自动名不跨页',()=>{
  const b=board()
  assert.deepEqual(b.circuit().path(b.pin('U1.PA5'),b.pin('R1.1')),[])
  b.page.ports.push({primitiveId:'port',net:'Alias',x:455,y:395})
  assert.equal(b.circuit().named('alias'),null)
  b.page.ports[0]!.x=445
  assert.equal(b.circuit().named('alias'),b.circuit().net(b.pin('U1.PA5')))
  const page=structuredClone(b.page)
  for (const p of page.parts) for (const q of p.pins) q.id+='copy'
  for (const pg of [page,b.page]) {
    pg.wires.find(w=>w.net==='SWCLK')!.net='$auto'
    pg.wires.find(w=>w.net==='SWDIO')!.net=pg===page?'swdio':'SWDIO'
  }
  const c=buildCircuit({projectId:'p',pages:[page,b.page]})
  const j=page.parts.find(p=>p.designator==='J2')!
  assert.equal(c.net(j.pins[1]),c.net(b.pin('J2.2')))
  assert.notEqual(c.net(j.pins[2]),c.net(b.pin('J2.3')))
})
test('容值、阻值、极性别名和 PA1 与 PA13',()=>{
  const b=board()
  for (const [i,value] of ['0.1µF','0.1μF','100n','0.1uF'].entries()) b.part('C'+(i+1)).value=value
  b.pin('D1.A').name='Anode'
  b.pin('D1.C').name='-'
  b.part('R1').value='1kΩ'
  b.part('R2').value='4K7'
  b.join('U1.PA1','C1.2')
  for(const goal of goals) assert.equal(b.goal(goal).status,'pass',goal)
})
test('PC13 已连灯时，改 BOOT0 下拉阻值也不重查 R05',()=>{
  const b=board()
  b.move('R1.1','U1.PC13')
  const result=runRules(b.circuit())
  b.part('R2').value='100'
  const next=runRules(b.circuit(),result.cache)
  assert.ok(!next.rerun.includes('R05'))
  assert.deepEqual(next.issues.map(i=>i.rule),['R02','R05'])
})

test('每颗灯单独查，R01 指出旁路，修完后仍报告另一颗断路',()=>{
  const b=board()
  const d=b.part('D1')
  b.page.parts.push({...d,designator:'D2',primitiveId:'other',pins:d.pins.map(p=>({...p,id:p.id+'2',x:p.x+100}))})
  b.join('R1.1','R1.2')
  const first=runRules(b.circuit())
  assert.deepEqual(first.issues.map(i=>i.id),['R01:D1:bypass','R01:D2:missing'])
  assert.deepEqual(first.issues[0]!.primitiveIds,['bridge',b.part('R1').primitiveId])
  b.page.wires.pop()
  assert.deepEqual(runRules(b.circuit(),first.cache).issues,first.issues.slice(1))
})

test('别的元件库写法也能认出引脚，认不出时只提醒一次',()=>{
  const b=board()
  for (const p of b.part('U1').pins) p.name=p.name.replace(/^(VDD|VSS)_\d$/,'$1').replace('-','/').replace(/^PA13$/,'PA13(JTMS/SWDIO)')
  for (const g of goals) assert.equal(b.goal(g).status,'pass',g)
  assert.deepEqual(runRules(b.circuit()).issues,[])
  for (const p of b.part('U1').pins) p.name=p.number
  assert.equal(b.goal('mcu').status,'pass')
  assert.equal(b.goal('power').status,'incomplete')
  assert.deepEqual(runRules(b.circuit()).issues.filter(i=>i.id.startsWith('R0') && i.message.includes('认不出')).length,1)
})
test('3V3 和 VDD 两个名字没有连在一起时要指出',()=>{
  const b=board()
  const {x,y}=b.pin('U1.VBAT')
  b.cut('U1.VBAT')
  b.page.wires.push({primitiveId:'v',net:'VDD',points:[[x,y],[x-10,y]]})
  const r=b.goal('power')
  assert.ok(r.status==='problem' && r.id==='power_split' && /VDD/.test(r.message) && /3V3/.test(r.message))
})
