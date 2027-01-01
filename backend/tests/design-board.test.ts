import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectBoard,makeBoard,type BoardEvent} from '../src/design/board.ts'
import {groundVias,mend} from '../src/design/ground.ts'
import {layout,limits} from '../src/design/layout.ts'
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
function fake(d:Design,{raw=board(),rats=0,island=[] as string[]}={}) {
  const ops:string[]=[],widths:unknown[]=[],edges:unknown[]=[]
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
      // 正常时布线器跳过地，最后一次才让它连地一起布。
      const {skipNets,classes,layers}=(op.config ?? {}) as {skipNets?:string[];layers?:{cost:number}[];classes?:{nets:string[];widths:number[]}[]}
      if (op.config) assert.ok(layers![1]!.cost>layers![0]!.cost,'背面要留给地')
      if (op.config) assert.deepEqual([skipNets,classes![0]!.nets],[['GND'],['VCC','LAMP_NEG']])
      else assert.deepEqual(op.power,['VCC','LAMP_NEG','GND'])
      if (op.config) edges.push((op.config as {rules:{edge?:number}}).rules.edge)
      widths.push([op.config?'plane':'all',(classes?.[0]!.widths ?? op.widths)![0]])
      if (rats-->0) raw.rats=[{net:'CTRL',x1:0,y1:0,x2:1,y2:1}]
    }
    if (op.kind==='undo') raw=structuredClone(op.target)
    if (op.kind==='ground') {
      raw.vias.push(...op.vias.map((v,i)=>({...v,id:'v'+raw.vias.length+i,net:op.net})))
      raw.tracks.push(...op.stubs.map((t,i)=>({...t,layer:t.layer as 1|2,id:'t'+raw.tracks.length+i,net:op.net})))
    }
    if (op.kind==='pour') {
      // 头一次铺铜后有两个地脚连不上，补过线就好了。
      const [a,b]=island.splice(0).map(ref=>raw.parts.find(p=>p.ref===ref)!.pads.find(q=>q.net==='GND')!)
      raw.rats=a && b?[{net:'GND',x1:a.x,y1:a.y,x2:b.x,y2:b.y}]:raw.rats.filter(r=>r.net!=='GND')
    }
    if (op.kind==='pour') raw.pours=[1,2].map(layer=>({id:'p'+layer,net:op.net!,layer:layer as 1|2}))
    return {raw,...(op.kind==='drc'?{violations:[]}:{})}
  }
  return {execute,ops,widths,edges,raw:()=>raw}
}

test('按用途摆：不重叠不出界，接口和光敏靠边，去耦贴芯片，光敏避开灯，结果可重复',async()=>{
  const d=design(),{execute,ops}=fake(d),events:BoardEvent[]=[]
  const r=await makeBoard(d,'p',execute,{onEvent:e=>events.push(e),pause:0})
  assert.deepEqual(r.issues,[])
  assert.equal(r.ok,true)
  assert.deepEqual(ops,['read','board','board','place','place','place','place','ground','route','ground','pour','drc'])
  assert.deepEqual([...new Set(events.flatMap(e=>e.block ?? []))],Object.keys(blocks))
  assert.ok(r.layout!.width<=2600 && r.layout!.height<=2000,'板子不能太大')
  assert.deepEqual(await layout(d,imported(d)),await layout(d,imported(d)))
  const moves=r.layout!.groups.flatMap(g=>g.moves)
  assert.equal(new Set(moves.map(m=>m.label.x+','+m.label.y)).size,moves.length)
  // 接线端子的一排脚要顺着它靠的那条板边。
  for (const ref of ['J1','J2']) {
    const p=r.raw.parts.find(p=>p.ref===ref)!,[a,b]=p.pads as [typeof p.pads[0],typeof p.pads[0]]
    const side=Math.min(p.box[0],r.layout!.width-p.box[2])<Math.min(-p.box[3],p.box[1]+r.layout!.height)
    assert.equal(Math.abs(a.y-b.y)>Math.abs(a.x-b.x),side,ref)
  }
})
test('接口多、又都想靠近同一个元件时，每个接口仍然贴着板边',async()=>{
  const d=design()
  for (const ref of ['LDR1','RV1','C4','Q1']) {
    d.parts.find(p=>p.ref===ref)!.kind='connector'
    for (let i=0;i<2;i++) d.layout.near.push({ref,to:'U1',why:'信号线短'})
  }
  const raw=imported(d),l=await layout(d,raw)
  for (const m of l.groups.flatMap(g=>g.moves)) {
    if (d.parts.find(p=>p.ref===m.ref)!.kind!=='connector') continue
    const p=raw.parts.find(p=>p.ref===m.ref)!
    const at=[[0,1],[2,3],[0,3],[2,1]].map(([x,y])=>rotate(p.box[x!]!-p.x,p.box[y!]!-p.y,m.rotation-p.rot))
    const xs=at.map(q=>q.x+m.x),ys=at.map(q=>q.y+m.y)
    const gap=Math.min(...xs,...xs.map(x=>l.width-x),...ys.map(y=>-y),...ys.map(y=>l.height+y))
    assert.ok(gap<=150,m.ref+' 离板边 '+gap)
  }
})
test('开发板上十个接口分成两排，也都贴着板边，不会留在板子中间',async()=>{
  const d=design(),raw=imported(d),extra=['J3','J4','J5','J6','J7','J8','J9','J10']
  const j2=d.parts.find(p=>p.ref==='J2')!,shape=raw.parts.find(p=>p.ref==='J2')!
  for (const ref of extra) {
    d.parts.push({...structuredClone(j2),ref})
    d.blocks[2]!.refs.push(ref)
    raw.parts.push({...structuredClone(shape),ref,id:'id-'+ref})
  }
  d.layout.rows=[{refs:extra.slice(0,4),why:'通信接口'},{refs:extra.slice(4,7),why:'模拟接口'}]
  d.layout.near.push({ref:'J7',to:'U1',why:'信号线短'})
  const l=await layout(d,raw)
  for (const m of l.groups.flatMap(g=>g.moves)) {
    if (d.parts.find(p=>p.ref===m.ref)!.kind!=='connector') continue
    const p=raw.parts.find(p=>p.ref===m.ref)!
    const at=[[0,1],[2,3],[0,3],[2,1]].map(([x,y])=>rotate(p.box[x!]!-p.x,p.box[y!]!-p.y,m.rotation-p.rot))
    const xs=at.map(q=>q.x+m.x),ys=at.map(q=>q.y+m.y)
    const gap=Math.min(...xs,...xs.map(x=>l.width-x),...ys.map(y=>-y),...ys.map(y=>l.height+y))
    assert.ok(gap<=limits.edge,m.ref+' 离板边 '+gap)
  }
})
test('写明一排的元件真的排成一排：同一条线、间隔相等、朝向一致，板子不因此变大',async()=>{
  const d=design(),raw=imported(d),before=await layout(d,raw)
  d.layout.rows=[{refs:['R4','R2','R3'],why:'一排'}]
  const l=await layout(d,raw),moves=new Map(l.groups.flatMap(g=>g.moves).map(m=>[m.ref,m]))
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

  const open=await makeBoard(d,'p',fake(d,{rats:9}).execute,{pause:0})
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
test('没布通就退回摆好的样子再布，电源线细一档，最后才让布线器连地一起布',async()=>{
  const d=design()
  for (const [rats,want] of [[1,[['plane',40],['plane',25]]],[2,[['plane',40],['plane',25],['all',25]]]] as const) {
    const {execute,ops,widths}=fake(d,{rats})
    const again:unknown[]=[]
    const r=await makeBoard(d,'p',execute,{pause:0,onEvent:e=>{if(e.stage==='route') again.push(e.again)}})
    assert.ok(r.ok)
    assert.deepEqual(again,[false,...Array(rats).fill(true)])
    assert.deepEqual(widths,want)
    assert.equal(ops.filter(o=>o==='undo').length,rats)
  }
})
test('只剩地没连上时保留信号线，单独给地补线再铺一次，不整板重布',async()=>{
  const d=design(),{execute,widths,ops}=fake(d,{island:['C4','C1']}),r=await makeBoard(d,'p',execute,{pause:0})
  assert.ok(r.ok,JSON.stringify(r.issues))
  assert.equal(widths.length,1,'信号线只布一次')
  assert.equal(ops.filter(o=>o==='pour').length,2)
})
test('给地补线：绕开别的线，正面过不去就打孔走背面；四面围死时不硬画',()=>{
  const pad=(ref:string,x:number,net:string)=>({id:ref,ref,x,y:-500,rot:0,layer:1,locked:false,box:[x-30,-530,x+30,-470],
    pads:[{id:ref,locked:false,net,layer:1,number:'1',x,y:-500,shape:['RECT',50,50],rot:0,w:50,h:50,hole:null}]})
  const wall=(layer:1|2,x:number,y1:number,y2:number)=>({id:layer+'w'+x,locked:false,net:'SIG',layer,x1:x,y1,x2:x,y2,width:10})
  const raw={...board(),parts:[pad('A',300,'GND'),pad('B',900,'GND')],tracks:[wall(1,600,-10,-990)]} as unknown as RawBoard
  const rats=[{net:'GND',x1:300,y1:-500,x2:900,y2:-500}],size={width:1200,height:1000},g=mend(raw,rats,'GND',size)!
  assert.equal(g.vias.length,2)
  assert.ok(g.stubs.some(s=>s.layer===2))
  for (const s of g.stubs) if (s.layer===1) assert.ok(Math.min(s.x1,s.x2)>600+5+5+7.9 || Math.max(s.x1,s.x2)<600-5-5-7.9,'正面的线穿过了墙')
  // 一段接一段，从 A 一直连到 B。
  assert.deepEqual([g.stubs[0]!.x1,g.stubs.at(-1)!.x2],[300,900])
  raw.tracks.push(wall(2,600,-10,-990) as RawBoard['tracks'][number])
  assert.equal(mend(raw,rats,'GND',size),undefined)
})
test('每个贴片地脚旁都有地孔：不压焊盘、不碰别的线、不出板，再在空处补孔缝地',async()=>{
  const d=design(),raw=imported(d),l=await layout(d,raw),size={width:l.width,height:l.height}
  raw.parts=raw.parts.map(p=>{
    const m=l.groups.flatMap(g=>g.moves).find(m=>m.ref===p.ref)!
    return {...p,pads:p.pads.map(q=>{
      const a=rotate(q.x-p.x,q.y-p.y,m.rotation-p.rot),turn=(m.rotation-p.rot)%180!==0
      return {...q,x:a.x+m.x,y:a.y+m.y,w:turn?q.h:q.w,h:turn?q.w:q.h}
    })}
  })
  const pads=raw.parts.flatMap(p=>p.pads),flat=pads.filter(q=>q.net==='GND' && q.hole==null)
  const pins=groundVias(raw,'GND',size,'pins')
  assert.ok(flat.length>1,String(flat.length))
  assert.equal(pins.stubs.length,flat.length)
  raw.tracks=[{id:'t',net:'VCC',layer:1,x1:100,y1:-l.height/2,x2:l.width-100,y2:-l.height/2,width:20}]
  raw.vias=pins.vias.map((v,i)=>({...v,id:'v'+i,net:'GND'}))
  const sew=groundVias(raw,'GND',size,'stitch')
  assert.ok(sew.vias.length>3 && !sew.stubs.length)
  for (const v of [...pins.vias,...sew.vias]) {
    assert.ok(v.x>40 && v.x<l.width-40 && v.y<-40 && v.y>40-l.height)
    for (const q of pads) assert.ok(Math.abs(v.x-q.x)-q.w/2>=12 || Math.abs(v.y-q.y)-q.h/2>=12 ||
      Math.hypot(Math.max(0,Math.abs(v.x-q.x)-q.w/2),Math.max(0,Math.abs(v.y-q.y)-q.h/2))>=16)
  }
  // 板边一圈的地孔：没东西挡着的上边，相邻不超过 5 mm。
  const top=[...new Set(sew.vias.filter(v=>v.y>-110).map(v=>v.x))].sort((a,b)=>a-b)
  assert.ok(top.length>=l.width/400,String(top))
  for (const v of sew.vias) assert.ok(v.x<80 || v.x>l.width-80 || Math.abs(v.y+l.height/2)>=30)
})
test('0.5 mm 脚距的芯片，每个地脚也打得上地孔，引线不碰旁边的脚',()=>{
  // 尺寸取自真实的 LQFP-100：脚距 19.7 mil，焊盘 11.8 x 63 mil。
  const pads=Array.from({length:25},(_,i)=>({id:String(i),locked:false,net:i%6===2?'GND':'S'+i,layer:1 as const,number:String(i+1),
    x:1000+i*19.7,y:-1000,shape:['OVAL',11.8,63],rot:0,w:11.8,h:63,hole:null}))
  const raw={...board(),parts:[{id:'u',ref:'U1',x:1236,y:-1200,rot:0,layer:1,locked:false,box:[990,-1440,1480,-960],pads}]} as unknown as RawBoard
  const {vias,stubs}=groundVias(raw,'GND',{width:3000,height:3000},'pins')
  for (const q of pads.filter(q=>q.net==='GND')) {
    const s=stubs.find(t=>t.x1===q.x && t.y1===q.y)
    assert.ok(s,q.number+' 脚没有地孔')
    assert.ok(vias.some(v=>v.x===s.x2 && v.y===s.y2))
    for (const o of pads) if (o.net!=='GND') for (let k=0;k<=20;k++) {
      const x:number=s.x1+(s.x2-s.x1)*k/20,y:number=s.y1+(s.y2-s.y1)*k/20
      const gap:number=Math.hypot(Math.max(0,Math.abs(x-o.x)-o.w/2),Math.max(0,Math.abs(y-o.y)-o.h/2))-s.width/2
      assert.ok(gap>=7.9,q.number+' 脚的引线离 '+o.number+' 脚只有 '+gap)
    }
  }
})
test('有上百个密脚的芯片时，旁边的细线放宽到 0.127 mm，电源线只许收窄一小截；别的板子照旧 0.25 mm',async()=>{
  const d=design(),raw=imported(d),thin=(net:string,width:number,long:number)=>({id:'t',locked:false,net,layer:1 as const,x1:0,y1:0,x2:long,y2:0,width})
  const ids=(tracks:ReturnType<typeof thin>[],dense:boolean)=>{
    const now=structuredClone(raw)
    now.tracks=tracks
    if (dense) now.parts[0]!.pads=Array.from({length:40},()=>({...now.parts[0]!.pads[0]!,w:11.8,h:63}))
    return inspectBoard(d,now,'route').map(i=>i.id.split(':')[0]).filter(id=>['width','neck'].includes(id!))
  }
  assert.deepEqual(ids([thin('CTRL',5,900)],false),['width'])
  assert.deepEqual(ids([thin('CTRL',5,900)],true),[])
  assert.deepEqual(ids([thin('CTRL',4,900)],true),['width'])
  assert.deepEqual(ids([thin('VCC',5,200)],true),[])
  assert.deepEqual(ids([thin('VCC',5,200),thin('VCC',5,200)],true),['neck'])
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
test('USB 座朝外的一面正好贴齐板边，位号不压在焊盘上',async()=>{
  const d=design(),raw=imported(d),j=raw.parts.find(p=>d.parts.find(q=>q.ref===p.ref)!.kind==='connector')!
  // 外壳往下多伸出 70 mil，和真实的 USB-C 座一样。
  const xs=j.pads.map(q=>q.x),ys=j.pads.map(q=>q.y)
  j.box=[Math.min(...xs)-40,Math.min(...ys)-110,Math.max(...xs)+40,Math.max(...ys)+40]
  const l=await layout(d,raw),moves=new Map(l.groups.flatMap(g=>g.moves).map(m=>[m.ref,m]))
  const place=(ref:string,x:number,y:number)=>{
    const p=raw.parts.find(p=>p.ref===ref)!,m=moves.get(ref)!,a=rotate(x-p.x,y-p.y,m.rotation-p.rot)
    return {x:a.x+m.x,y:a.y+m.y}
  }
  const a=place(j.ref,j.box[0],j.box[1]),b=place(j.ref,j.box[2],j.box[3])
  const edge=Math.min(a.x,b.x,l.width-a.x,l.width-b.x,-a.y,-b.y,l.height+a.y,l.height+b.y)
  assert.ok(Math.abs(edge)<0.01,String(edge))
  const pads=raw.parts.flatMap(p=>p.pads.map(q=>place(p.ref,q.x,q.y)))
  for (const m of moves.values()) for (const q of pads)
    assert.ok(Math.abs(q.x-m.label.x)>m.ref.length*22 || Math.abs(q.y-m.label.y)>30,m.ref)
  // 位号离自己的元件最近，读板子时才不会认错。太挤的地方允许个别例外。
  const far=(m:{ref:string;label:{x:number;y:number}},ref:string)=>{
    const p=raw.parts.find(p=>p.ref===ref)!,u=place(ref,p.box[0],p.box[1]),v=place(ref,p.box[2],p.box[3]),w=m.ref.length*22
    return Math.max(Math.min(u.x,v.x)-m.label.x-w,m.label.x-w-Math.max(u.x,v.x),Math.min(u.y,v.y)-m.label.y-30,m.label.y-30-Math.max(u.y,v.y))
  }
  const wrong=[...moves.values()].filter(m=>raw.parts.some(p=>p.ref!==m.ref && far(m,p.ref)<far(m,m.ref)-1))
  assert.ok(wrong.length<=1,wrong.map(m=>m.ref).join())
})
test('有晶振时先画好禁止布线区再布线，没有就不画；三次都会在空处补地孔',async()=>{
  const plain=fake(design())
  await makeBoard(design(),'p',plain.execute,{pause:0})
  assert.ok(!plain.ops.includes('keepout'))
  const d=design(); d.parts.find(p=>p.ref==='LDR1')!.kind='crystal'
  const {execute,ops,edges}=fake(d,{rats:2})
  await makeBoard(d,'p',execute,{pause:0})
  assert.deepEqual(edges,[42,undefined],'布不通就不强求离板边 1 mm')
  assert.ok(ops.indexOf('keepout')>0 && ops.indexOf('keepout')<ops.indexOf('route'))
  assert.equal(ops.filter(o=>o==='keepout').length,1)
  assert.deepEqual(ops.slice(ops.lastIndexOf('route')),['route','ground','pour','drc'])
  assert.match(script({kind:'keepout',zones:[]}),/pcb_PrimitiveRegion\.create\(12,shape,\[5\]/)
})
