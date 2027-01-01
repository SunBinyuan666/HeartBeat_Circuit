import test from 'node:test'
import assert from 'node:assert/strict'
import {layout,prepare} from '../src/design/layout.ts'
import type {Design} from '../src/design/model.ts'
import {rotate,type RawBoard} from '../src/pcb/board.ts'

function board(count=3) {
  const raw:RawBoard={uuid:'b',parts:[],strings:[],outlines:[],holes:[],tracks:[],vias:[],pours:[],rats:[],extra:[]}
  const d:Design={request:'控制板',title:'控制板',summary:'控制板',assumptions:[],questions:[],nc:[],doubts:[],confirm:[],changes:[],
    parts:[],blocks:[],nets:[],layout:{edge:[],near:[],apart:[],rows:[]}}
  function add(ref:string,kind:Design['parts'][number]['kind'],nets:string[],w:number,h:number,spec=ref) {
    const pins=nets.map((net,k)=>({number:String(k+1),name:net==='VCC'?'VDD':net}))
    d.parts.push({ref,kind,spec,role:ref,why:ref,device:{pins,uuid:ref,name:spec,libraryUuid:'lib',lcsc:'C100',footprint:'',description:'',props:{}}})
    const pads=nets.map((net,k)=>{
      const number=String(k+1)
      let n=d.nets.find(n=>n.name===net)
      if (!n) {
        n={name:net,kind:net==='GND'?'ground':net==='VCC'?'power':net==='OUT'?'load':'signal',voltage:null,pins:[]}
        d.nets.push(n)
      }
      n.pins.push(ref+'.'+number)
      return {number,net,x:w*((k+0.5)/nets.length-0.5),y:0,w:12,h:16,hole:null}
    })
    raw.parts.push({id:ref,ref,x:0,y:0,rot:0,box:[-w/2,-h/2,w/2,h/2],layer:1,pads})
  }
  add('U1','mcu',Array.from({length:100},(_,i)=>i===0?'VCC':i===1?'CLK':i===2?'OUT':'N'+i),500,490)
  add('U2','regulator',['VCC','VCC','GND'],160,120)
  add('C1','capacitor',['VCC','GND'],81.5,50,'100nF')
  add('C2','capacitor',['VCC','GND'],110,66,'10uF')
  add('Y1','crystal',['CLK','GND'],120,90)
  const plugs=Array.from({length:count},(_,i)=>'J'+(i+1))
  for (const ref of plugs) add(ref,'connector',['OUT','GND'],420,100)
  d.blocks=[['U1','Y1'],['U2','C1','C2'],plugs].map((refs,i)=>({id:String(i),name:'组',purpose:'组',refs}))
  d.layout={edge:[{ref:'U2',why:'供电'}],near:[{ref:'Y1',to:'U1',why:'时钟'},{ref:'C1',to:'U2',why:'滤波'}],
    apart:[{ref:'U2',from:'Y1',why:'避热'}],rows:[{refs:plugs.slice(0,3),why:'一排'}]}
  return {d,raw}
}

test('七种走法接受和撤销后，增量分数、间距和建议数始终与整板重算一致',()=>{
  const {d,raw}=board(),p=prepare(d,raw).start(2200,1700,[{x:130,y:-130,d:126}],17)
  // 同一组初始位置由旧版 cost(30) 独立计算，防止增量和重算一起改了权重。
  assert.ok(Math.abs(p.total.base+30*p.total.clash-63155.287585699116)<1e-6)
  const check=(s:typeof p.total)=>{
    const all=p.full()
    for (const k of ['wrong','dry','bad'] as const) assert.equal(s[k],all[k],k)
    for (const penalty of [1,30,531]) assert.ok(Math.abs(s.base-all.base+(s.clash-all.clash)*penalty)<1e-6)
  }
  const accepted=new Set<string>(),rejected=new Set<string>()
  for (let k=0;k<5000;k++) {
    const before=p.spots.slice(),kind=p.propose(1-k/5000),trial=p.preview()
    check(trial)
    if (k%3) {
      accepted.add(kind)
      p.finish(trial)
    } else {
      rejected.add(kind)
      p.finish()
      assert.deepEqual(p.spots,before)
    }
    check(p.total)
  }
  const kinds=new Set(['hook','dock','row','block','swap','turn','single'])
  assert.deepEqual(accepted,kinds)
  assert.deepEqual(rejected,kinds)
})

test('面积按 grow 放大，保留 50 mil 取整和四角孔，打乱导入顺序不影响摆法',async()=>{
  const {d,raw}=board(),a=await layout(d,raw)
  raw.parts.reverse()
  assert.deepEqual(await layout(d,raw,undefined,{grow:1}),a)
  const b=await layout(d,raw,undefined,{grow:2})
  assert.deepEqual([a.width,a.height,b.width,b.height],[1600,1200,2200,1700])
  for (const {width,height,holes} of [a,b]) {
    assert.equal(width%50+height%50,0)
    assert.deepEqual(holes,[130,width-130].flatMap(x=>[-130,130-height].map(y=>({x,y,d:126}))))
  }
})

test('起始板边挤不下十个接口时放大板子，每个接口都留在板边',async()=>{
  const {d,raw}=board(10)
  const {width,height,groups}=await layout(d,raw,undefined,{grow:0.2})
  assert.ok(2*(width+height)-8*250>=10*(420+20))
  const moves=groups.flatMap(g=>g.moves)
  assert.equal(moves.length,raw.parts.length)
  const boxes=moves.map(m=>{
    const [l,b,r,t]=raw.parts.find(p=>p.ref===m.ref)!.box
    const a=rotate(l,b,m.rotation),c=rotate(r,t,m.rotation)
    const box=[m.x+Math.min(a.x,c.x),m.y+Math.min(a.y,c.y),m.x+Math.max(a.x,c.x),m.y+Math.max(a.y,c.y)] as const
    const gap=Math.min(box[0],width-box[2],-box[3],height+box[1])
    assert.ok(gap>=-1e-6)
    if (m.ref.startsWith('J')) {
      assert.ok(gap<=30.001,m.ref+' 离边 '+gap)
      const vertical=Math.min(box[0],width-box[2])<Math.min(-box[3],height+box[1])
      assert.equal(m.rotation%180===90,vertical)
    }
    return box
  })
  for (const [i,a] of boxes.entries()) for (const b of boxes.slice(0,i))
    assert.ok(Math.max(a[0]-b[2],b[0]-a[2],a[1]-b[3],b[1]-a[3])>=19.999)
})

test('退火期间让出主线程，可以在第一轮搜索中止',async()=>{
  const {d,raw}=board(95),controller=new AbortController()
  setImmediate(()=>setImmediate(()=>controller.abort()))
  await assert.rejects(layout(d,raw,controller.signal),{name:'AbortError'})
})
