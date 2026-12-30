import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectBoard,makeBoard,type BoardEvent} from '../src/design/board.ts'
import {layout} from '../src/design/layout.ts'
import {designSchema,type Design} from '../src/design/model.ts'
import {rotate,silk,type RawBoard} from '../src/pcb/board.ts'
import {script,type Execute} from '../src/pcb/scripts.ts'
import light from './fixtures/street-light.json' with {type:'json'}

// 封装外框、焊盘和网表来自真实嘉立创和真实 AI 的试跑结果。
const blocks={sense:['LDR1','R1','RV1','C1'],timer:['U1','C2','C3'],drive:['Q1','R2','R3','J2','LED1','R4'],power:['J1','C4','LED2','R5']}
const board=():RawBoard=>({uuid:'b',strings:[],outlines:[],holes:[],tracks:[],vias:[],pours:[],rats:[],extra:[],parts:[]})
function design():Design {
  return designSchema.parse({request:'光敏电阻自动路灯',title:'自动路灯',summary:'天黑开灯',assumptions:[],questions:[],doubts:[],nc:light.nc,
    blocks:Object.entries(blocks).map(([id,refs])=>({id,name:id,purpose:id,refs})),
    parts:Object.entries(light.devices).map(([ref,d])=>({ref,kind:ref[0]==='J'?'connector':'other',role:ref,why:ref,spec:ref,
      device:{...d,uuid:ref,libraryUuid:'lib',description:'',props:{}}})),
    nets:light.nets.map(n=>({...n,voltage:null,kind:n.name==='GND'?'ground':n.name==='VCC'?'power':n.name==='LAMP_NEG'?'load':'signal'})),
    layout:{edge:[{ref:'LDR1',why:'要见光'},{ref:'RV1',why:'要拧'}],
      near:[{ref:'C3',to:'U1',why:'去耦'},{ref:'R3',to:'Q1',why:'下拉'}],apart:[{ref:'LDR1',from:'LED1',why:'避光'}]}})
}
function imported(d:Design):RawBoard {
  const net=new Map(d.nets.flatMap(n=>n.pins.map(p=>[p,n.name] as const)))
  return {...board(),parts:structuredClone(light.parts).map(p=>({...p,id:'id-'+p.ref,rot:0,layer:1,box:p.box as [number,number,number,number],
    pads:p.pads.map(q=>({...q,net:net.get(p.ref+'.'+q.number) ?? null}))}))}
}
function fake(d:Design,{raw=board(),rats=false}={}) {
  const ops:string[]=[]
  const execute:Execute=async(_,op,before)=>{
    ops.push(op.kind)
    if (before) assert.deepEqual(before,raw)
    raw=structuredClone(raw)
    if (op.kind==='board') {
      if (op.importParts) raw.parts=imported(d).parts
      const {width:w,height:h}=op.size ?? {width:0,height:0}
      if (op.frame) raw.outlines=[{id:'o',points:[{x:0,y:0},{x:w,y:0},{x:w,y:-h},{x:0,y:-h},{x:0,y:0}]}]
      raw.holes=op.holes.map((h,i)=>({...h,id:String(i)}))
    }
    if (op.kind==='place') for (const m of op.moves) {
      const p=raw.parts.find(p=>p.id===m.id)!,turn=(x:number,y:number)=>{
        const a=rotate(x-p.x,y-p.y,m.rotation-p.rot); return {x:a.x+m.x,y:a.y+m.y}}
      const a=turn(p.box[0],p.box[1]),b=turn(p.box[2],p.box[3])
      p.pads=p.pads.map(q=>({...q,...turn(q.x,q.y)}))
      Object.assign(p,{x:m.x,y:m.y,rot:m.rotation,label:{id:'t',...m.label,...silk,visible:true},
        box:[Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y)]})
    }
    if (op.kind==='route') {
      assert.deepEqual(op.power,['VCC','GND','LAMP_NEG'])
      if (rats) raw.rats=[{net:'CTRL',x1:0,y1:0,x2:1,y2:1}]
    }
    if (op.kind==='pour') raw.pours=[1,2].map(layer=>({id:'p'+layer,net:op.net!,layer:layer as 1|2}))
    return {raw,...(op.kind==='drc'?{violations:[]}:{})}
  }
  return {execute,ops,raw:()=>raw}
}

test('按用途摆：不重叠不出界，接口和光敏靠边，去耦贴芯片，光敏避开灯，结果可重复',async()=>{
  const d=design(),{execute,ops}=fake(d),events:BoardEvent[]=[]
  const r=await makeBoard(d,'p',execute,{onEvent:e=>events.push(e),pause:0})
  assert.deepEqual(r.issues,[])
  assert.equal(r.ok,true)
  assert.deepEqual(ops,['read','board','board','place','place','place','place','route','pour','drc'])
  assert.deepEqual([...new Set(events.flatMap(e=>e.block ?? []))],Object.keys(blocks))
  assert.ok(r.layout!.width<=2600 && r.layout!.height<=2000,'板子不能太大')
  assert.deepEqual(layout(d,imported(d)),layout(d,imported(d)))
  const moves=r.layout!.groups.flatMap(g=>g.moves)
  assert.equal(new Set(moves.map(m=>m.label.x+','+m.label.y)).size,moves.length)
  // 接线端子的一排脚要顺着它靠的那条板边。
  for (const ref of ['J1','J2']) {
    const p=r.raw.parts.find(p=>p.ref===ref)!,[a,b]=p.pads as [typeof p.pads[0],typeof p.pads[0]]
    const side=Math.min(p.box[0],r.layout!.width-p.box[2])<Math.min(-p.box[3],p.box[1]+r.layout!.height)
    assert.equal(Math.abs(a.y-b.y)>Math.abs(a.x-b.x),side,ref)
  }
})
test('接口多、又都想靠近同一个元件时，每个接口仍然贴着板边',()=>{
  const d=design()
  for (const ref of ['LDR1','RV1','C4','Q1']) {
    d.parts.find(p=>p.ref===ref)!.kind='connector'
    for (let i=0;i<2;i++) d.layout.near.push({ref,to:'U1',why:'信号线短'})
  }
  const raw=imported(d),l=layout(d,raw)
  for (const m of l.groups.flatMap(g=>g.moves)) {
    if (d.parts.find(p=>p.ref===m.ref)!.kind!=='connector') continue
    const p=raw.parts.find(p=>p.ref===m.ref)!
    const at=[[0,1],[2,3],[0,3],[2,1]].map(([x,y])=>rotate(p.box[x!]!-p.x,p.box[y!]!-p.y,m.rotation-p.rot))
    const xs=at.map(q=>q.x+m.x),ys=at.map(q=>q.y+m.y)
    const gap=Math.min(...xs,...xs.map(x=>l.width-x),...ys.map(y=>-y),...ys.map(y=>l.height+y))
    assert.ok(gap<=150,m.ref+' 离板边 '+gap)
  }
})
test('写明一排的元件真的排成一排：同一条线、间隔相等、朝向一致，板子不因此变大',()=>{
  const d=design(),raw=imported(d),before=layout(d,raw)
  d.layout.rows=[{refs:['R4','R2','R3'],why:'一排'}]
  const l=layout(d,raw),moves=new Map(l.groups.flatMap(g=>g.moves).map(m=>[m.ref,m]))
  const row=d.layout.rows[0]!.refs.map(r=>moves.get(r)!)
  const spread=(k:'x'|'y')=>Math.max(...row.map(m=>m[k]))-Math.min(...row.map(m=>m[k]))
  const [main,cross]=spread('x')>spread('y')?['x','y'] as const:['y','x'] as const
  assert.ok(spread(cross)<=40,'偏离 '+spread(cross))
  // 电阻不分正负，调个头看起来一样。
  assert.equal(new Set(row.map(m=>m.rotation%180)).size,1)
  const steps=row.slice(1).map((m,i)=>m[main]-row[i]![main])
  assert.ok(steps.every(s=>Math.sign(s)===Math.sign(steps[0]!)),'要按写的先后顺序')
  assert.ok(Math.max(...steps.map(Math.abs))-Math.min(...steps.map(Math.abs))<=60,steps.join())
  assert.ok(l.width<=before.width*1.21)
})
test('有内容的板子不动，接错网、没布通、离得不对都不算完成',async()=>{
  const d=design(),used=board()
  used.outlines=[{id:'o',points:[]}]
  await assert.rejects(makeBoard(d,'p',fake(d,{raw:used}).execute),/已经有内容/)

  const open=await makeBoard(d,'p',fake(d,{rats:true}).execute,{pause:0})
  assert.equal(open.ok,false)
  assert.match(open.issues[0]!.message,/CTRL/)

  const raw=imported(d)
  raw.parts.find(p=>p.ref==='LED1')!.pads[0]!.net='GND'
  assert.match(inspectBoard(d,raw,'import')[0]!.message,/LED1 的 .*读到 GND/)
  raw.parts.pop()
  assert.ok(inspectBoard(d,raw,'import').some(i=>/缺失/.test(i.message)))

  const good=(await makeBoard(d,'p',fake(d).execute,{pause:0})).raw,led=good.parts.find(p=>p.ref==='LED1')!,ldr=good.parts.find(p=>p.ref==='LDR1')!
  led.box=[ldr.box[2]+20,ldr.box[1],ldr.box[2]+60,ldr.box[3]]
  assert.ok(inspectBoard(d,good).some(i=>i.id==='apart:LDR1:LED1' && /避光/.test(i.message)))
})
test('中途停止后不再写入',async()=>{
  const d=design(),{execute,ops}=fake(d),c=new AbortController()
  await assert.rejects(makeBoard(d,'p',execute,{signal:c.signal,pause:0,onEvent:e=>{if(e.stage==='place') c.abort()}}))
  assert.ok(!ops.includes('route'))
})
test('板框、铺铜和电源线宽按这块板来，第一课不传时照旧',()=>{
  assert.match(script({kind:'route'}),/op\.power \?\? \['3V3','GND'\]/)
  assert.match(script({kind:'pour'}),/width:1240,height:980/)
})
