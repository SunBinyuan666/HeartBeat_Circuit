import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildCircuit,type RawCircuit} from '../src/circuit.ts'
import {lesson} from '../src/lesson/content.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'
import {planGoal,type Plan} from '../src/lesson/plan.ts'
import {sketch} from '../src/lesson/sketch.ts'
import {runRules} from '../src/rules.ts'
import {board,faults} from './board.ts'

const reference=board()
const expected=board().circuit()
// 保留原始样图供旧符号回归。新画的图独立对照当前库符号和两根引线。
Object.assign(reference.pin('D1.A'),{number:'1',x:980,y:595})
Object.assign(reference.pin('D1.C'),{number:'2',x:1020,y:595})
for (const w of reference.page.wires) {
  if (w.points[0]![1]===592) w.points=w.points.map(([x])=>[x!,595])
}
const centers:Record<string,[string,number,number]>={
  C8734:['U1',550,420],C14663:['C1',150,150],C72044:['D1',1000,600],C23228:['R1',900,600],
  C25804:['R2',900,450],C318884:['SW1',200,700],C124378:['J2',900,250]
}
const blank=()=>({parts:[],wires:[],ports:[]})
const empty=():RawCircuit=>({projectId:'p',pages:[{id:'sheet',...blank()}]})
// 用参考板独立还原库器件，不依赖规划器模拟的引脚或属性。
function apply(raw:RawCircuit,plan:Plan) {
  const page=raw.pages.find(p=>p.id===plan.pageId)!
  page.parts=page.parts.filter(p=>!plan.removeParts.includes(p.primitiveId))
  page.wires=page.wires.filter(w=>!plan.removeWires.includes(w.primitiveId))
  for(const p of plan.parts){
    const [key,x,y]=centers[p.lcsc]!
    const part=structuredClone(reference.part(key))
    part.primitiveId=part.designator=p.designator
    for(const q of part.pins){
      q.x+=p.x-x
      q.y+=p.y-y
      q.id=p.designator+'.'+q.number
      assert.deepEqual(p.pins.find(a=>a.number===q.number),{number:q.number,name:q.name,x:q.x,y:q.y})
    }
    assert.equal(p.pins.length,part.pins.length)
    page.parts.push(part)
  }
  for(const w of plan.wires) page.wires.push({...w,primitiveId:'new'+page.wires.length})
  return buildCircuit(raw)
}
type Goal=typeof goals[number]
function draw(raw:RawCircuit,goal:Goal) {
  const before=structuredClone(raw)
  const result=planGoal(goal,raw)
  assert.deepEqual(raw,before)
  assert.ok(result.ok,JSON.stringify(result))
  const c=apply(raw,result.plan)
  assert.equal(checkGoal(goal,c).status,'pass',goal)
  return result.plan
}
test('空白图逐回合对照参考板，八回合全过，规则零问题',()=>{
  const raw=empty()
  for(const goal of goals){
    const plan=draw(raw,goal)
    assert.deepEqual([...plan.removeParts,...plan.removeWires],[])
    if(goal==='led') assert.deepEqual(plan.wires.map(w=>w.net),['GND'])
    if(goal==='decoupling') assert.equal(plan.parts.length,3)
    for(const p of plan.parts){
      const fixture=reference.part(p.designator)
      for(const q of p.pins) {
        const a=fixture.pins.find(a=>a.number===q.number)!
        assert.deepEqual([q.x,q.y],[a.x,a.y])
      }
    }
    for(const w of plan.wires) assert.ok(reference.page.wires.some(a=>a.net===w.net && String(a.points)===String(w.points)),JSON.stringify(w))
  }
  const c=buildCircuit(raw)
  for(const goal of goals) assert.equal(checkGoal(goal,c).status,'pass')
  assert.deepEqual(runRules(c).issues,[])
  assert.equal(c.parts.length,10)
  assert.equal(raw.pages[0]!.wires.length,36)
})
test('未读和空图全虚，逐回合按示范画图，只有已画部分变实',()=>{
  const raw=empty()
  const blank=sketch(undefined)
  assert.deepEqual(sketch(buildCircuit(raw)),blank)
  assert.equal(Object.keys(blank.parts).length,10)
  assert.ok(Object.values(blank.parts).every(p=>!p.present && !p.ids.length))
  assert.ok(Object.values(blank.links).every(l=>!l.on))
  assert.ok(Object.values(blank.goals).every(g=>g.status==='incomplete'))
  const done=new Set<Goal>()
  for (const goal of goals) {
    draw(raw,goal)
    done.add(goal)
    const s=sketch(buildCircuit(raw))
    assert.equal(s.goals[goal].status,'pass')
    for (const [slot,p] of Object.entries(s.parts)) {
      assert.equal(p.present,done.has(p.goal),slot)
      assert.deepEqual(p.ids,p.present?[slot]:[])
    }
    for (const [name,l] of Object.entries(s.links)) assert.equal(l.on,done.has(l.goal),name)
    assert.ok(!('bypass' in s.links))
  }
  raw.pages[0]!.parts=[]
  assert.deepEqual(sketch(buildCircuit(raw)),blank)
})
test('物料清单按位号展开，数量、立创编号和八回合实际放置一致',()=>{
  const raw=empty()
  const placed=goals.flatMap(goal=>draw(raw,goal).parts.map(p=>[p.designator,p.lcsc]))
  const bom=lesson.steps.modules.flatMap(m=>m.bom)
  assert.equal(bom.length,8)
  const expected=bom.flatMap(({ref,count,lcsc,name})=>{
    const refs=ref.split('、')
    assert.equal(refs.length,count)
    if(lcsc==='C14663') assert.match(name,/100 nF/)
    return refs.map(id=>[id,lcsc])
  })
  assert.deepEqual(placed.map(([id])=>id).sort(),['C1','C2','C3','C6','D1','J2','R1','R2','SW1','U1'])
  assert.deepEqual(placed.sort(),expected.sort())
})
test('已通过只返回空计划',()=>{
  for(const goal of goals) {
    const plan=draw(board().raw,goal)
    assert.deepEqual([plan.parts,plan.wires,plan.removeParts,plan.removeWires],[[],[],[],[]])
  }
})
test('旧灯按脚名接线，新灯避开障碍后两端仍精确落在 5 单位网格',()=>{
  const old=board()
  assert.equal(old.pin('D1.C').number,'1')
  old.cut('D1.C')
  assert.deepEqual(draw(old.raw,'led').wires,[{net:'GND',points:[[1020,592],[1040,592]]}])
  assert.equal(old.goal('resistor').status,'pass')
  const raw=empty()
  draw(raw,'mcu')
  raw.pages[0]!.wires.push({primitiveId:'block',points:[[1020,595],[1040,595]],net:'blocked'})
  const led=draw(raw,'led')
  const {x,y}=led.parts[0]!
  assert.deepEqual([x,y],[1000,635])
  assert.deepEqual(led.wires,[{net:'GND',points:[[x+20,y-5],[x+40,y-5]]}])
  const lamp=draw(raw,'resistor').wires.find(w=>w.net==='LED_A' && w.points[0]![0]===x-20)
  assert.deepEqual(lamp?.points,[[x-20,y-5],[x-40,y-5]])
  const blocked=empty()
  draw(blocked,'led')
  blocked.pages[0]!.wires=[{primitiveId:'near',net:'other',points:[[1035,595],[1035,605]]}]
  assert.deepEqual(draw(blocked,'led').wires,[{net:'GND',points:[[1020,595],[1030,595]]}])
})
test('布局按脚名校验数量和集合，不能根据脚号推断 LED 极性',()=>{
  const a={number:'1',name:'A',dx:-20,dy:-5}
  const c={number:'2',name:'C',dx:20,dy:-5}
  for(const pins of [[a],[a,{...c,name:'K'}],[a,{...c,name:'A'}],[a,{...c,name:''}],[a,c,{...c,number:'3'}]]){
    assert.deepEqual(planGoal('led',empty(),{C72044:pins}),
      {ok:false,message:'器件库里的 D1 符号变了，暂时画不了这一步。'})
  }
  const swapped=planGoal('led',empty(),{C72044:[{...a,name:'C'},{...c,name:'A'}]})
  assert.ok(swapped.ok)
  assert.deepEqual(swapped.plan.wires,[{net:'GND',points:[[980,595],[960,595]]}])
  const caps=[{...c,name:'',dy:5},{...a,name:'',dy:5}]
  const result=planGoal('decoupling',empty(),{C14663:caps})
  assert.ok(result.ok)
  assert.deepEqual(result.plan.wires.slice(0,2),[
    {net:'3V3',points:[[130,155],[110,155]]},{net:'GND',points:[[170,155],[190,155]]}
  ])
  assert.deepEqual(planGoal('decoupling',empty(),{C14663:[a,{...c,number:'3'}]}),
    {ok:false,message:'器件库里的 C1 符号变了，暂时画不了这一步。'})
})
for(const [goal,id,mutate] of faults) test('规划修复 '+id,()=>{
  const b=board()
  mutate(b)
  const passed=goals.filter(g=>b.goal(g).status==='pass')
  const result=planGoal(goal,b.raw)
  if(!result.ok){
    assert.equal(id,'dup_mcu')
    assert.match(result.message,/请/)
    return
  }
  const c=apply(b.raw,result.plan)
  for(const g of [...passed,goal]) assert.equal(checkGoal(g,c).status,'pass',g)
  if(['bypass','power_short','wrong_pin','r_short'].includes(id)) assert.deepEqual(result.plan.removeWires,['bridge'])
  if(id==='wrong_pin') assert.equal(c.net(b.pin('U1.PC13')),null)
  if(id==='wrong_mcu' || id==='r_value') assert.equal(result.plan.removeParts.length,1)
})
test('主控页布线，跨页位号避重，避开导线和元件，沿用自定义网络名',()=>{
  const b=board()
  b.page.id='chip'
  b.raw.pages.unshift({...blank(),id:'other',parts:[b.part('R1')]})
  b.remove('R1')
  for(const w of b.page.wires){
    if(w.net==='PA5') w.net='Drive'
    if(w.net==='LED_A') w.net='Lamp'
  }
  const plan=draw(b.raw,'resistor')
  assert.equal(plan.pageId,'chip')
  assert.equal(plan.parts[0]?.designator,'R3')
  assert.notEqual(plan.parts[0]?.y,600)
  assert.deepEqual(plan.wires.map(w=>w.net),['Drive','Lamp'])
  const raw=empty()
  raw.pages[0]!.parts.push({...reference.part('C5'),pins:reference.part('C5').pins.map(q=>({...q,y:420}))})
  const [p]=draw(raw,'mcu').parts
  assert.ok(p && (Math.abs(p.x-550)>105 || Math.abs(p.y-420)>115))
})
test('旋转镜像后的主控向外引线，电源沿用 +3V3，短线避开顶点',()=>{
  const raw=empty()
  draw(raw,'mcu')
  const page=raw.pages[0]!
  for(const q of page.parts[0]!.pins) [q.x,q.y]=[550+q.y-420,420+q.x-550]
  page.wires.push({primitiveId:'other',points:[[665,315],[675,315]],net:'+3V3'})
  const plan=draw(raw,'power')
  assert.equal(plan.wires.length,9)
  for(const {points,net} of plan.wires){
    const [[x,y]=[],[u,v]=[]]=points
    assert.equal(x,u)
    assert.ok(Math.abs(v!-420)>Math.abs(y!-420))
    assert.ok(net==='GND' || net==='+3V3')
    if(x===665 && y===335) assert.ok(v!>315)
  }
})
test('去耦只替换接在电源和地之间的错误容值，保留现有引线',()=>{
  const b=board()
  b.remove('C4')
  b.part('C1').value='47nF'
  const id=b.part('C1').primitiveId
  const plan=draw(b.raw,'decoupling')
  assert.deepEqual(plan.removeParts,[id])
  assert.deepEqual(plan.wires,[])
  assert.equal(plan.parts[0]?.lcsc,'C14663')
})
test('引脚被挡住时明确拒绝，不在别的顶点上引线',()=>{
  const b=board()
  b.cut('U1.VBAT')
  b.page.wires.push({primitiveId:'block',net:'blocked',points:[[460,535],[460,565]]})
  const result=planGoal('power',b.raw)
  assert.ok(!result.ok && /挪开/.test(result.message))
})
test('已有网络接到了其他主控脚，不能给 PA5 沿用这个名字',()=>{
  const b=board()
  b.cut('U1.PA5')
  b.move('R1.1','U1.PC13')
  b.page.wires.at(-1)!.net='PC13'
  const plan=draw(b.raw,'resistor')
  assert.deepEqual(plan.removeWires,['bridge'])
  assert.equal(b.circuit().net(b.pin('U1.PC13')),null)
})
test('准备新画的信号名被其他主控脚占用时拒绝短接',()=>{
  const b=board()
  b.cut('U1.PA5')
  b.cut('R1.1')
  b.page.wires.push({primitiveId:'pc',net:'PA5',points:[[465,525],[445,525]]})
  const result=planGoal('resistor',b.raw)
  assert.ok(!result.ok && /别的主控脚/.test(result.message))
})
test('下拉和复位支路已经接好时，只补主控端的同名引线',()=>{
  for(const [goal,name] of [['boot0','BOOT0'],['reset','NRST']] as const){
    const b=board()
    b.cut('U1.'+name)
    for(const w of b.page.wires) if(w.net===name) w.net='MySignal'
    const plan=draw(b.raw,goal)
    assert.deepEqual([...plan.parts,...plan.removeParts,...plan.removeWires],[])
    assert.deepEqual(plan.wires.map(w=>w.net),['MySignal'])
  }
})
test('排针已有信号名时沿用，未命名直引线从端点续画',()=>{
  const b=board()
  b.cut('U1.PA13')
  b.page.wires.find(w=>w.net==='SWDIO')!.net='MyData'
  b.page.wires.push({primitiveId:'stub',net:null,points:[[635,395],[655,395]]})
  const plan=draw(b.raw,'swd')
  assert.deepEqual(plan.removeWires,[])
  assert.deepEqual(plan.wires,[{points:[[655,395],[675,395]],net:'MyData'}])
})
test('补线会激活悬空电源标志，沿用 +3V3，拒绝连上 5V',()=>{
  const raw=empty()
  draw(raw,'mcu')
  const port={primitiveId:'port',net:'5V',x:465,y:535}
  raw.pages[0]!.ports.push(port)
  const result=planGoal('power',raw)
  assert.ok(!result.ok && /标号/.test(result.message))
  port.net='+3V3'
  assert.ok(draw(raw,'power').wires.every(w=>w.net==='+3V3' || w.net==='GND'))
})
test('未命名网络补名，不动原线，已连两脚只补一次',()=>{
  const raw=empty()
  draw(raw,'mcu')
  raw.pages[0]!.wires.push({primitiveId:'x',net:'$auto',points:[[465,535],[465,455]]})
  const plan=draw(raw,'power')
  assert.equal(plan.wires.length,8)
  assert.deepEqual(plan.removeWires,[])
})
test('固定种子乱画 200 次，保留已过目标和无关网络的连通关系',()=>{
  let seed=4261,success=0
  const random=(n:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed*n/2**32)}
  const involved:Record<Goal,string[]>={
    mcu:[],power:['GND','3V3'],decoupling:['GND','3V3'],led:['GND','LED_A'],
    resistor:['PA5','LED_A','GND'],boot0:['BOOT0','GND'],reset:['NRST','GND'],swd:['SWDIO','SWCLK','3V3','GND']
  }
  for(let i=0;i<200;i++){
    const b=board(),{parts,wires}=b.page
    const pins=parts.flatMap(p=>p.pins)
    const point=()=>{const p=pins[random(pins.length)]!;return [p.x,p.y]}
    for(let j=0;j<4;j++) switch(random(4)){
      case 0:wires.push({primitiveId:'extra'+j,net:null,points:[point(),point()]});break
      case 1:wires.splice(random(wires.length),1);break
      case 2:parts[random(parts.length)]!.value=String(random(2000));break
      case 3:parts.splice(random(parts.length),1)
    }
    const c=b.circuit()
    const passed=goals.filter(g=>checkGoal(g,c).status==='pass')
    const failed=goals.filter(g=>!passed.includes(g))
    const goal=failed[random(failed.length)] ?? 'power'
    const result=planGoal(goal,b.raw)
    if(!result.ok){assert.match(result.message,/[一-龥]/);continue}
    success++
    const after=apply(b.raw,result.plan)
    for(const g of [...passed,goal]) assert.equal(checkGoal(g,after).status,'pass',i+' '+g)
    const others=c.parts.flatMap(p=>p.pins).filter(q=>after.parts.some(p=>p.pins.includes(q)) &&
      !expected.names(expected.net(q)).some(n=>involved[goal].includes(n)))
    for(const a of others) for(const b of others) if(a!==b)
      assert.equal(!!after.net(a) && after.net(a)===after.net(b),!!c.net(a) && c.net(a)===c.net(b),i+' '+goal+' '+a.name+' '+b.name)
  }
  assert.ok(success>100)
})
