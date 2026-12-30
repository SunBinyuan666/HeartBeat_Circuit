import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {arrange,badText,polygons,printed,printMarks,printView,raster,type Picture,type Print,type Wish} from '../src/design/print.ts'
import {script} from '../src/pcb/scripts.ts'
import type {RawBoard} from '../src/pcb/board.ts'

const lamp=JSON.parse(readFileSync(new URL('./fixtures/street-light.json',import.meta.url),'utf8'))
const [W,H]=[1800,1400]
// 真实封装排成几行，元件之间留着不大的空。
function board():RawBoard {
  let x=60,y=-60,row=0
  const parts=lamp.parts.map((p:any,i:number)=>{
    const [l,b,r,t]=p.box,w=r-l,h=t-b
    if (x+w>W-60) {x=60;y-=row+90;row=0}
    const [dx,dy]=[x-l,y-t]
    x+=w+90;row=Math.max(row,h)
    return {...p,id:'p'+i,rot:0,layer:1,x:p.x+dx,y:p.y+dy,box:[l+dx,b+dy,r+dx,t+dy],
      pads:p.pads.map((q:any)=>({...q,net:'N',x:q.x+dx,y:q.y+dy})),
      label:{id:'l'+i,x:l+dx+w/2,y:b+dy-40,size:60,width:6,align:5,rot:0,layer:3,visible:true}}
  })
  const corner=[[0,0],[W,0],[W,-H],[0,-H]].map(([x,y])=>({x:x!,y:y!}))
  return {uuid:'P',parts,strings:[],outlines:[{id:'o',points:corner}],holes:[{id:'h',x:100,y:-1300,d:126}],
    tracks:[],vias:[],pours:[],rats:[],extra:[]}
}
const disc:Picture={w:60,h:60,rows:Array.from({length:60},(_,j)=>Array.from({length:60},(_,i)=>Math.hypot(i-30,j-30)<28?'1':'0').join(''))}
const wish=(patch:Partial<Wish>={}):Wish=>({text:'路灯 小明 V1.0',side:'front',picture:null,...patch})
const place=(raw:RawBoard,w:Wish,skip?:string[]):Print=>{
  const r=arrange(raw,w,skip)
  assert.ok('print' in r,JSON.stringify(r))
  return r.print
}
const boxes=(p:Print)=>[...p.texts.map(t=>t.box),...p.stamps.map(s=>[s.x,s.y-s.h,s.x+s.w,s.y])]
const hit=(a:number[],b:number[],gap=0)=>a[0]!-gap<b[2]! && b[0]!<a[2]!+gap && a[1]!-gap<b[3]! && b[1]!<a[3]!+gap

test('字和图案不压元件、焊盘、位号、孔，也不互相压，都在板内',()=>{
  const raw=board(),print=place(raw,wish({picture:disc}))
  assert.equal(print.stamps.length,1)
  const all=boxes(print)
  for (const [i,a] of all.entries()) {
    assert.ok(a[0]!>=20 && a[2]!<=W-20 && a[3]!<=-20 && a[1]!>=20-H)
    for (const p of raw.parts) {
      assert.ok(!hit(a,p.box,5.9),p.ref)
      for (const q of p.pads) assert.ok(!hit(a,[q.x-q.w/2,q.y-q.h/2,q.x+q.w/2,q.y+q.h/2],5.9),'焊盘 '+p.ref)
      assert.ok(!hit(a,[p.label!.x-p.ref.length*15,p.label!.y-30,p.label!.x+p.ref.length*15,p.label!.y+30]),'位号 '+p.ref)
    }
    assert.ok(!hit(a,[100-63,-1363,100+63,-1237]))
    for (const b of all.slice(0,i)) assert.ok(!hit(a,b))
  }
})
test('背面只躲插件脚和孔，过孔能躲就躲，字高不小于下限',()=>{
  const raw=board(),back=place(raw,wish({side:'back',picture:disc}))
  assert.ok(back.texts.every(t=>t.layer===4 && t.size>=50 && t.width>=6))
  for (const a of boxes(back)) for (const p of raw.parts) for (const q of p.pads.filter(q=>q.hole))
    assert.ok(!hit(a,[q.x-q.w/2,q.y-q.h/2,q.x+q.w/2,q.y+q.h/2],5.9))
  const [first]=back.texts
  raw.vias=[{id:'v',net:'GND',x:first!.x,y:first!.y,d:24}]
  assert.ok(!boxes(place(raw,wish({side:'back'}))).some(a=>hit(a,[first!.x-12,first!.y-12,first!.x+12,first!.y+12])))
})
test('放不下、写太长、写表情、什么都没写都说清楚怎么办',()=>{
  const full=board()
  full.parts[0]!.box=[0,-H,W,0]
  assert.match((arrange(full,wish()) as any).problem,/正面没有放得下.*背面/)
  assert.ok('print' in arrange(full,wish({side:'back'})))
  assert.match((arrange(board(),wish({text:'  '})) as any).problem,/写几个字/)
  assert.match(badText('小'.repeat(25))!,/24/)
  for (const bad of ['你好😀','a\nb','①♥']) assert.match(badText(bad)!,/图标|图片/)
  for (const good of ['小明 V1.0','37.5℃ ±2%','Été—2026/12/30 #1']) assert.equal(badText(good),null,good)
})
test('图片按 0.15 mm 的格子重画，细线消失，四周空白去掉，长方形拼起来和原图一样大',()=>{
  const thin={w:100,h:100,rows:Array.from({length:100},(_,j)=>Array.from({length:100},(_,i)=>i===50||j>=20&&j<60&&i>=10&&i<40?'1':'0').join(''))}
  const grid=raster(thin,200)
  assert.ok(grid.length<=15 && grid[0]!.length<=11,'细线还在')
  assert.ok(grid.every(r=>r.includes('1')))
  assert.deepEqual(raster({w:9,h:9,rows:Array(9).fill('0'.repeat(9))},200),[])
  const rows=['1100','1101','0001'],shapes=polygons(rows)
  const cells=shapes.reduce((n,[x,y,,X,,,Y])=>n+(Number(X)-Number(x))*(Number(y)-Number(Y)),0)
  assert.equal(cells,6)
  assert.equal(shapes.length,2)
  // 每个都是闭合的，不含洞。
  for (const s of shapes) assert.deepEqual(s.slice(0,2),s.slice(-2))
})
test('重印时忽略旧的那份；挪动后按读到的位置，删掉一个就当没印',()=>{
  const raw=board(),print=place(raw,wish({side:'back',picture:disc}))
  const [t]=print.texts,[s]=print.stamps
  raw.strings=print.texts.map((t,i)=>({...t,id:'t'+i,align:5,rot:0}))
  raw.images=[{id:'i',x:s!.x+s!.w,y:s!.y,w:s!.w,h:s!.h,layer:4}]
  const ids=[...raw.strings.map(s=>s.id),'i']
  assert.deepEqual(place(raw,wish({side:'back',picture:disc}),ids),print)
  assert.notDeepEqual(place(raw,wish({side:'back',picture:disc})),print)
  assert.deepEqual(printed(raw,print,ids)!.stamps,print.stamps)
  raw.strings[0]!.x+=100
  assert.equal(printed(raw,print,ids)!.texts[0]!.x,t!.x+100)
  const view=printView(raw,print)
  assert.equal(view.side,'back')
  assert.ok(Math.abs(view.stamps[0]!.x-s!.x*0.0254)<0.001 && Math.abs(view.stamps[0]!.y+s!.y*0.0254)<0.001)
  assert.equal(printMarks(raw,print).length,ids.length)
  raw.images=[]
  assert.equal(printed(raw,print,ids),null)
})
test('先印新的再擦旧的，图片数据写在脚本里而不是参数里',()=>{
  const print=place(board(),wish({picture:disc})),code=script({kind:'print',print,remove:['old']},board())
  assert.ok(code.indexOf('PrimitiveImage.create')<code.indexOf('op.remove.includes'))
  assert.ok(code.includes('"remove":["old"]') && code.includes('"shape":[['))
  assert.ok(!code.includes('"rows"'))
})
