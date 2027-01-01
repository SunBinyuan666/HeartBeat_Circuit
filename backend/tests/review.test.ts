import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {collect,target} from '../scripts/pcb-rules.ts'
import {clockZone,crosses,review,supplies} from '../src/design/review.ts'
import {consult,rulebook} from '../src/design/rulebook.ts'
import {answer} from '../src/design/talk.ts'
import {designSchema} from '../src/design/model.ts'
import type {Provider} from '../src/ai/provider.ts'
import type {RawBoard,RawPart} from '../src/pcb/board.ts'

const device=(pins:string[])=>({lcsc:'C1',name:'x',footprint:'F',uuid:'u',libraryUuid:'l',description:'',props:{},pins:pins.map((name,i)=>({number:String(i+1),name}))})
const design=designSchema.parse({request:'测试',title:'测试',summary:'测',assumptions:[],questions:[],doubts:[],nc:[],
  blocks:[{id:'a',name:'a',purpose:'a',refs:['U1','C1','C2','Y1','J1']}],
  parts:([['U1','mcu',['VDD','GND','X1','X2','RST']],['C1','capacitor',['1','2']],['C2','capacitor',['1','2']],['Y1','crystal',['1','2']],['J1','connector',['1','2']]] as const)
    .map(([ref,kind,pins])=>({ref,kind,role:ref,why:ref,spec:ref==='C2'?'10uF':'100nF',device:device([...pins])})),
  nets:[['VCC','power',['U1.1','C1.1','C2.1','J1.1','U1.5']],['GND','ground',['U1.2','C1.2','C2.2','J1.2']],['X1','signal',['U1.3','Y1.1']],['X2','signal',['U1.4','Y1.2']]]
    .map(([name,kind,pins])=>({name,kind,pins,voltage:null})),
  layout:{edge:[],near:[],apart:[],rows:[]}})
const net=new Map(design.nets.flatMap(n=>n.pins.map(p=>[p,n.name] as const)))
const part=(ref:string,x:number,y:number,pads:[number,number][],r=40):RawPart=>({ref,id:ref,x,y,rot:0,layer:1,box:[x-r,y-r,x+r,y+r],
  pads:pads.map(([dx,dy],i)=>({number:String(i+1),x:x+dx,y:y+dy,w:20,h:20,hole:null,net:net.get(ref+'.'+(i+1)) ?? null}))} as unknown as RawPart)
const two:[number,number][]=[[-20,0],[20,0]]
const line=(name:string,x1:number,y1:number,x2:number,y2:number,width=10)=>({id:name+x1,net:name,layer:1 as const,x1,y1,x2,y2,width})
const board=(patch:Partial<RawBoard>={}):RawBoard=>({uuid:'b',strings:[],holes:[],vias:[],pours:[],rats:[],extra:[],
  outlines:[{id:'o',points:[{x:0,y:0},{x:2000,y:0},{x:2000,y:-2000},{x:0,y:-2000}]}],
  parts:[part('U1',1000,-1000,[[-80,60],[-80,-60],[80,60],[80,-60],[0,90]],100),part('C1',860,-940,two),part('C2',700,-940,two),
    part('Y1',1300,-1000,[[-60,0],[60,0]],80),part('J1',100,-1000,two,60)],
  tracks:[line('VCC',840,-940,700,-940,20)],...patch} as RawBoard)
const of=(raw:RawBoard,rule:string)=>review(design,raw).find(r=>r.rule===rule)

test('规则数据和知识库一致，改了知识库没重新生成就报错；体检用到的规则都在里面',()=>{
  const now=JSON.parse(readFileSync(target,'utf8'))
  assert.deepEqual(now,collect(),'请运行 node scripts/pcb-rules.ts')
  assert.equal(now.length,120)
  for (const r of now) assert.ok(r.title && r.rule && r.plain && r.source,r.id)
  for (const r of review(design,board())) assert.ok(rulebook.has(r.rule),r.rule)
})
test('去耦电容按电源脚逐个量，接到电源的复位脚不算电源脚',()=>{
  assert.deepEqual(supplies(design).map(s=>[s.name,s.caps.map(c=>c.ref)]),[['VDD',['C1','C2']]])
  assert.equal(of(board(),'PLC-014')!.ok,true)
  const away=board()
  away.parts[1]=part('C1',500,-500,two); away.parts[2]=part('C2',500,-300,two)
  const r=of(away,'PLC-014')!
  assert.equal(r.ok,false)
  assert.match(r.message,/U1 的 VDD 脚离最近的电容 C1 有 [\d.]+ mm/)
})
test('晶振身下穿过别的线、贴着接口、线离板边太近、直角拐弯都量得出来',()=>{
  const zone=clockZone(board().parts[3]!)!
  assert.ok(zone[0]<1300 && zone[2]>1300)
  assert.equal(crosses({x1:1300,y1:-800,x2:1300,y2:-1200},zone),true)
  assert.equal(crosses({x1:1100,y1:-800,x2:1100,y2:-1200},zone),false)
  assert.equal(of(board(),'RTE-041')!.ok,true)
  assert.match(of(board({layers:4}),'RTE-041')!.message,/各层/)
  assert.equal(of(board({layers:4,tracks:[{...line('SIG',1300,-700,1300,-1300),layer:15}]}),'RTE-041')!.ok,false)
  const bad=board({tracks:[line('VCC',1300,-700,1300,-1300),line('VCC',1300,-1300,1600,-1300),line('X1',500,-20,900,-20)]})
  assert.equal(of(bad,'RTE-041')!.ok,false)
  assert.equal(of(bad,'RTE-017')!.ok,false)
  assert.equal(of(bad,'RTE-013')!.ok,false)
  const tight=board(); tight.parts[1]=part('C1',220,-1000,two)
  assert.equal(of(tight,'PLC-009')!.ok,false)
  assert.equal(of(board(),'PLC-009')!.ok,true)
  assert.equal(of(board(),'RTE-001')!.ok,null)
})
test('过孔打在小焊盘上要提，打在芯片肚子下的散热焊盘上不提',()=>{
  const raw=board({vias:[{id:'v',net:'GND',x:920,y:-1060,d:24,hole:12}] as unknown as RawBoard['vias']})
  assert.equal(of(raw,'RTE-026')!.ok,false)
  Object.assign(raw.parts[0]!.pads[1]!,{w:110,h:110})
  assert.equal(of(raw,'RTE-026')!.ok,true)
})
test('问布局布线能找到对应规则，别的话不硬套；小芯收到规则、依据和体检结果',async()=>{
  for (const [said,id] of [['拐弯为什么是斜的','RTE-017'],['为什么板边有一圈孔','RTE-039'],['晶振下面为什么不能走线','RTE-041'],['过孔能打在焊盘上吗','RTE-026']] as const)
    assert.ok(consult(said).some(r=>r.id===id),said)
  for (const said of ['你好','换成红色的灯','怎么下单','今天天气怎么样']) assert.deepEqual(consult(said),[],said)
  let seen:{rules:{title:string;source:string}[];review:unknown[];now:object}|undefined
  const provider=(async({user}:{user:string})=>{seen=JSON.parse(user);return {ok:true,value:{reply:'好',emotion:'happy',change:null,refs:[]}}}) as unknown as Provider
  const rows=review(design,board())
  await answer(design,'C1 为什么放这里',{stage:'done',issues:[],canChange:true,review:rows},{provider})
  assert.ok(seen!.rules.some(r=>/去耦/.test(r.title) && r.source))
  assert.equal(seen!.review.length,rows.length)
  assert.ok(!('review' in seen!.now))
})
