import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {crc32,deflateRawSync} from 'node:zlib'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {buildCircuit} from '../src/circuit.ts'
import {boardView,Fixable,H,W,holes,placement,placed,type RawBoard} from '../src/pcb/board.ts'
import {inspect,drcIssues,connections} from '../src/pcb/check.ts'
import {gerber,produce,missingNumbers,orderUrl,verifyFiles} from '../src/pcb/files.ts'
import {orphans,poll,script,type Operation} from '../src/pcb/scripts.ts'
import {watch,type EditorStatus} from '../src/eda/watch.ts'
import circuit from './fixtures/pcb-circuit.json' with {type:'json'}
import fixture from './fixtures/pcb.json' with {type:'json'}
import layers from './fixtures/pcb-export/layers.json' with {type:'json'}

// dump-final.json 中的绝对坐标、位号、独立文字和实际走线。板框和安装孔按同次导出的 GKO / NPTH 补齐。
function sample(){
  const c=buildCircuit(structuredClone(circuit.raw))
  const data=structuredClone(fixture)
  const raw:RawBoard={uuid:'b',parts:data.parts.map(p=>({...p,box:p.box as [number,number,number,number]})),
    strings:data.strings,tracks:data.tracks.map(t=>({...t,layer:t.layer as 1|2})),vias:data.vias,
    outlines:[{id:'o',points:[{x:0,y:0},{x:W,y:0},{x:W,y:-H},{x:0,y:-H},{x:0,y:0}]}],
    pours:[{id:'1',net:'GND',layer:1},{id:'2',net:'GND',layer:2}],holes:holes.map((h,i)=>({...h,id:String(i)})),rats:[],extra:[]}
  const part=(ref:string)=>raw.parts.find(p=>p.ref===ref)!
  return {c,raw,part,report:()=>inspect(c,raw)}
}

test('引脚网络与实测焊盘相符，位号随电路角色变化，转向后仍能验封装',()=>{
  const {c,raw,part,report}=sample()
  assert.deepEqual(connections(c,raw),[])
  c.parts.find(p=>p.designator==='R1')!.designator=part('R1').ref='R38'
  assert.equal(placement(c,raw)[4]!.moves[1]!.ref,'R38')
  for(const {moves} of placement(c,raw)) for(const m of moves) assert.ok(placed(raw,m),m.ref)
  assert.deepEqual(report().issues,[])
  const {board,measures}=report()
  assert.equal(board.width,31.496)
  assert.equal(board.height,24.892)
  assert.equal(board.parts.find(p=>p.ref==='U1')?.y,11.684)
  assert.equal(measures.power,0.508)
  assert.equal(measures.decoupling.length,3)
  assert.equal(measures.tracks,132)
  assert.equal(measures.vias,7)
  assert.equal(placement(c,raw).length,6)
  part('J2').pads[0]!.x+=25
  assert.throws(()=>placement(c,raw),/焊盘/)
  part('J2').pads[0]!.x-=25
  c.parts[0]!.name='other'
  assert.throws(()=>placement(c,raw),/自己摆/)
  c.parts.push(c.parts[0]!)
  assert.throws(()=>placement(c,raw),/自己摆/)
})
test('按键封装有小差别照常摆，转了 90° 也摆正，放不下、锁定、在背面分别说清楚',()=>{
  const {c,raw,part}=sample(),key=part('SW1')
  const plan=()=>placement(c,raw).find(g=>g.group==='reset')!.moves[0]!
  const usual=plan()
  // 焊盘以元件中心为准，按 w × h 重摆，外框跟着变。
  const shape=(w:number,h:number,edge=33)=>{
    for(const [i,q] of key.pads.toSorted((a,b)=>+a.number-+b.number).entries()) {
      q.x=key.x+(i%2?w:-w); q.y=key.y+(i<2?h:-h)
    }
    key.box=[key.x-w-edge,key.y-h-edge,key.x+w+edge,key.y+h+edge]
  }
  shape(124,70)
  assert.deepEqual(plan(),usual)
  shape(150,73)
  assert.equal(plan().rotation,0)
  assert.ok(plan().label.x+65<plan().x-183,'位号要让开变宽的焊盘')

  // 逆时针转 90° 存库的同一封装，要转回来，复位脚仍朝上。
  shape(130,73)
  for(const q of key.pads) [q.x,q.y]=[key.x-(q.y-key.y),key.y+(q.x-key.x)]
  key.box=[key.x-106,key.y-163,key.x+106,key.y+163]
  assert.equal(plan().rotation,270)

  shape(130,140)
  assert.throws(plan,(e:Error)=>e instanceof Fixable && /SW1 的封装和课程用的不一样.*6\.60 × 3\.71 mm.*6\.60 × 7\.11 mm/.test(e.message) && !/锁定/.test(e.message))
  shape(130,73)
  key.locked=true
  assert.throws(plan,(e:Error)=>e instanceof Fixable && /锁定/.test(e.message) && !/封装/.test(e.message))
  key.locked=false
  key.layer=2
  assert.throws(plan,/背面/)
})
test('J2 按目标角度的物理顺序读网络，位号和小字均核对位置、方向和字形参数',()=>{
  const {c,raw,part}=sample(),port=part('J2')
  const plan=()=>placement(c,raw).find(g=>g.group==='swd')!.moves[0]!
  const m=plan()
  assert.deepEqual(m.strings?.map(s=>[s.text,s.x,s.y]),[
    ['GND',438,-75],['CLK',643,-161],['DIO',777,-161],['3V3',979,-75]])
  for (const field of ['size','width','align','layer','x','y','rot'] as const) {
    for (const obj of [port.label!,raw.strings[1]!]) {
      obj[field]++
      assert.equal(placed(raw,m),false,field)
      obj[field]--
    }
  }
  raw.strings.pop()
  assert.equal(placed(raw,m),false)
  port.rot=0
  for(const q of port.pads) q.x=2*port.x-q.x
  port.pads.reverse()
  const [a,b,d,e]=port.pads
  ;[a!.net,b!.net,d!.net,e!.net]=[e!.net,d!.net,b!.net,a!.net]
  assert.deepEqual(plan().strings?.map(s=>s.text),['3V3','DIO','CLK','GND'])
  for(const p of [port,part('U1')]) p.pads.find(q=>q.net==='SWDIO')!.net='$N123'
  assert.equal(plan().strings?.[1]?.text,'DIO')
  a!.net=null
  assert.throws(plan,/引脚网络/)
})
test('允许手工调整，发现重叠、距离、断线、主干变细和铺铜缺失',()=>{
  const {raw,part,report}=sample()
  const led=part('D1')
  led.x+=5;led.box[0]+=5;led.box[2]+=5
  for(const q of led.pads)q.x+=5
  assert.deepEqual(report().issues,[])
  led.box=[100,-350,200,-270]
  part('SW1').box=[570,-510,670,-410]
  part('J2').box=[500,-510,680,-430]
  part('C2').pads.find(p=>p.net==='3V3')!.x+=300
  raw.tracks.sort((a,b)=>Math.abs(b.x1-b.x2)-Math.abs(a.x1-a.x2))
  raw.tracks.find(t=>t.net==='3V3')!.width=12
  raw.rats.push({net:'PA5',x1:0,y1:0,x2:1,y2:1})
  raw.pours=[]
  const ids=report().issues.map(i=>i.id.split(':')[0])
  for(const prefix of ['led','edge','overlap','decouple','power','rats','pour1','pour2']) assert.ok(ids.includes(prefix),prefix)
})
test('单独检查电源扇出和信号线，0.245 mm 通过，5 mil 报最近位号，铺铜不计',()=>{
  const {c,raw,report}=sample()
  const fan={id:'fan',net:'GND',layer:1 as const,x1:543.2265,y1:-239.53,x2:547.1635,y2:-239.53,width:5}
  const signal={id:'sig',net:'PA5',layer:2 as const,x1:895,y1:-529,x2:902,y2:-529,width:0.24499/0.0254}
  raw.tracks.push(fan,signal)
  Object.assign(raw.pours[0]!,{width:8})
  assert.equal(report().first,'route')
  assert.deepEqual(inspect(c,raw,'place').issues,[])
  const issues=inspect(c,raw,'route').issues
  assert.deepEqual(issues.map(i=>i.refs),[['C2'],['R1']])
  assert.match(issues[0]!.message,/C2.*GND.*0\.127.*0\.25/)
  fan.width=signal.width=0.245/0.0254
  assert.deepEqual(report().issues,[])
})
test('空焊盘、网络不一致和 DRC 原规则名',()=>{
  const {c,raw,part}=sample()
  part('U1').pads=[]
  part('R1').pads[0]!.net='GND'
  assert.deepEqual(connections(c,raw).map(i=>i.refs[0]).sort(),['R1','U1'])
  const result=drcIssues(raw,[{ruleName:'UNTRANSLATED',obj1:'D1'},{ruleName:'clearance',obj1:'C1'}])
  assert.equal(result[0]?.title,'UNTRANSLATED')
  assert.match(result[1]!.title,/太近/)
  assert.equal(result[1]!.message,'C1：嘉立创规则 clearance')
})

const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
test('脚本逐个可编译，订单调用隔离、无保存和清板，必须开页、等就绪、激活',async()=>{
  const ops:Operation[]=[{kind:'board',importParts:true,frame:true,holes,keep:[]},{kind:'read'},{kind:'route'},
    {kind:'place',moves:[]},{kind:'ground',net:'GND',vias:[],stubs:[]},{kind:'pour'},{kind:'locate',refs:[]},{kind:'undo',target:sample().raw},{kind:'export'},{kind:'drc'},{kind:'orderCn'}]
  for(const op of ops){
    const code=script(op,sample().raw)
    new AsyncFunction('eda','__CLI__',code)
    assert.doesNotMatch(code,/\.save\(|clearRouting|undoLast|rollback/)
    assert.equal(/\.delete\(/.test(code),['board','route','place','ground','pour','undo'].includes(op.kind))
    assert.match(code,/openDocument[^]*waitForDocumentReady[^]*activateDocument/)
    assert.equal(code.includes('getPcbOrderUrl'),op.kind==='orderCn')
  }
  const events:string[]=[]
  const eda={dmt_Project:{getCurrentProjectInfo:()=>({uuid:'p'})},dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:'b',name:'PCB1'}]},
    dmt_EditorControl:{openDocument:()=>1,waitForDocumentReady:()=>true,activateDocument:()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'b',documentType:3,parentProjectUuid:'p'})},
    pcb_Document:{getAutoJobStatus:()=>({state:'completed',partial:true}),cancelAutoJob:async()=>events.push('cancel'),
      commitCommandGroup:async()=>events.push('commit'),
      getCalculatingRatlineStatus:()=>'inactive',startCalculatingRatline:()=>events.push('ratline'),
      getRatlines:()=>({items:[]})}}
  const lines:object[]=[]
  for(const k of ['Component','Attribute','Pad','String','Polyline','Line','Arc','Via','Pour','Fill','Region','Image','Dimension','Object'])
    Object.assign(eda,{['pcb_Primitive'+k]:{getAll:()=>k==='Line'?[...lines]:[],delete:(ids:string[])=>{
      events.push('delete '+k+ids)
      lines.length=0
    }}})
  const before={uuid:'b',parts:[],strings:[],outlines:[],holes:[],tracks:[],vias:[],pours:[],extra:[],rats:[]}
  const run=new AsyncFunction('eda','__CLI__',poll(before))
  const args={projectId:'p',jobId:'j',groupId:'g'}
  await assert.rejects(run(eda,{args}),/布线未完成/)
  eda.pcb_Document.getAutoJobStatus=()=>({state:'completed',partial:false})
  await run(eda,{args})
  assert.deepEqual(events.filter(e=>e!=='ratline'),['commit','commit'])
  await assert.rejects(run(eda,{args:{...args,projectId:'other'}}),/工程已切换/)
  // 真机上取消后状态先变 canceled，走线还在写：要等数量稳定，再把晚到的走线删干净。
  events.length=0
  let n=0
  eda.pcb_Document.getAutoJobStatus=()=>{
    if(++n===4) lines.push(Object.fromEntries(Object.entries({PrimitiveId:'late',Net:'3V3',Layer:1,StartX:0,StartY:0,
      EndX:9,EndY:0,LineWidth:10}).map(([k,v])=>['getState_'+k,()=>v])))
    return {state:n===1?'running':n<4?'canceled':'completed',partial:false}
  }
  await assert.rejects(run(eda,{args:{...args,cancel:true}}),/布线未完成/)
  assert.deepEqual(events,['cancel','commit','ratline','delete Linelate','ratline'])
})

// 钻孔和板框保留原文，其余图层保留真实文件名及格式头。
function zip(input:Record<string,string>=layers){
  const ext=Object.entries(input)
  const files:Buffer[]=[],directory:Buffer[]=[]
  let offset=0
  for(const [file,text] of ext){
    const name=Buffer.from(file),body=Buffer.from(text),data=deflateRawSync(body)
    const header=Buffer.alloc(30),entry=Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50);header.writeUInt16LE(8,8);header.writeUInt32LE(crc32(body),14)
    header.writeUInt32LE(data.length,18);header.writeUInt32LE(body.length,22);header.writeUInt16LE(name.length,26)
    entry.writeUInt32LE(0x02014b50);header.copy(entry,6,4);entry.writeUInt32LE(offset,42)
    files.push(header,name,data);directory.push(entry,name)
    offset+=header.length+name.length+data.length
  }
  const end=Buffer.alloc(22),central=Buffer.concat(directory)
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(ext.length,8);end.writeUInt16LE(ext.length,10)
  end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16)
  return Buffer.concat([...files,central,end])
}

const exported=(name:string)=>readFileSync(new URL('./fixtures/pcb-export/'+name,import.meta.url))
test('实测 Gerber 分开核对两类钻孔，过孔不重复统计，顶层锡膏必需，板框比对读板尺寸',()=>{
  const {board}=sample().report()
  const verify=(files:Record<string,string>)=>gerber(zip(files),board)
  assert.deepEqual(verify(layers),{pth:11,npth:4})
  const without=(name:keyof typeof layers)=>verify({...layers,[name]:''})
  assert.deepEqual(without('Drill_PTH_Through_Via.DRL'),{pth:11,npth:4})
  assert.throws(()=>without('Drill_PTH_Through.DRL'),/Drill_PTH_Through/)
  assert.throws(()=>without('Drill_NPTH_Through.DRL'),/Drill_NPTH_Through/)
  assert.throws(()=>without('Gerber_BottomLayer.GBL'),/底层铜/)
  assert.throws(()=>verify({...layers,'Gerber_TopPasteMaskLayer.GTP':'','bottom.GBP':'G04*'}),/锡膏/)
  assert.throws(()=>gerber(zip(),{...board,width:32}),/板框尺寸/)
  assert.throws(()=>gerber(zip(),{...board,height:25}),/板框尺寸/)
  const key='Drill_NPTH_Through.DRL',data=layers[key]
  const npth=(s:string)=>verify({...layers,[key]:s})
  assert.throws(()=>npth('M48\n'+data),/NON_PLATED/)
  assert.throws(()=>npth(data.replace('X2.54Y-2.54','')),/少了 1 个直径 2.21/)
  // 元件自带的定位孔可以多出来。
  npth(data.replace('M30','X1Y2\nM30'))
  for (const d of ['2.20','2.22']) npth(data.replace('T01C2.20980','T01C'+d))
  assert.throws(()=>npth(data.replace('T01C2.20980','T01C2.199')),/直径/)
  assert.throws(()=>npth(data.replace('T01C2.20980','T01C2.221')),/直径/)
  assert.throws(()=>npth(data.replace('T01C','T02C1.1\nT01C').replace('X28.956Y-2.54','T02\nX28.956Y-2.54')),/直径/)
  // 定制板的安装孔是 3.2 mm，按这块板读到的尺寸核对，不能沿用第一课的 2.21 mm。
  const big={...board,holes:board.holes.map(h=>({...h,d:3.2004}))}
  gerber(zip({...layers,[key]:data.replace('T01C2.20980','T01C3.20040')}),big)
  assert.throws(()=>gerber(zip(),big),/3.20/)
  // 真机上 USB-C 座的长圆孔就是这样写的。
  const pth='Drill_PTH_Through.DRL',slot='X4.08813Y-16.00454G85X3.28803Y-16.00454'
  assert.deepEqual(verify({...layers,[pth]:layers[pth].replace('M30',slot+'\nM30')}),{pth:12,npth:4})
  assert.throws(()=>verify({...layers,[pth]:layers[pth].replace('M30','X4.08813Y-16.00454G85\nM30')}),/孔位或刀具/)
  const bad=zip()
  bad[60]=bad[60]!^255
  assert.throws(()=>gerber(bad,board),/损坏/)
})
test('四层 Gerber 两个内层铜文件都要有内容，两层文件不受影响',()=>{
  const {board}=sample().report(),four={...board,layers:4}
  assert.equal(board.layers,2)
  const a='Gerber_InnerLayer1.G1',b='Gerber_InnerLayer2.G2'
  assert.throws(()=>gerber(zip(),four),/内层铜.*G1/)
  assert.throws(()=>gerber(zip({...layers,[a]:'x',[b]:''}),four),/内层铜.*G2/)
  assert.deepEqual(gerber(zip({...layers,[a]:'x',[b]:'y'}),four),gerber(zip(),board))
})
test('自己的丝印要在交给工厂的文件里真的找得到，印在哪面就查哪面',()=>{
  const {board}=sample().report(),top=Object.keys(layers).find(n=>/\.GTO$/i.test(n))!
  const mark={name:'小明',layer:3,box:[4,5,10,8] as [number,number,number,number]}
  const frame=layers[Object.keys(layers).find(n=>/\.(GKO|GM1)$/i.test(n))! as keyof typeof layers]
  const at=[...frame.matchAll(/X([+-]?\d+)Y([+-]?\d+)D0[12]\*/g)].map(m=>[Number(m[1])/1e5,Number(m[2])/1e5])
  const left=Math.min(...at.map(p=>p[0]!)),high=Math.max(...at.map(p=>p[1]!))
  const dot=(x:number,y:number)=>'G36*\nX'+Math.round((left+x)*1e5)+'Y'+Math.round((high-y)*1e5)+'D02*\nX'+Math.round((left+x)*1e5)+'Y'+Math.round((high-y)*1e5)+'D01*\nG37*'
  gerber(zip({...layers,[top]:dot(6,6)}),board,[mark])
  assert.throws(()=>gerber(zip({...layers,[top]:dot(20,6)}),board,[mark]),/没有找到丝印「小明」/)
  assert.throws(()=>gerber(zip({...layers,[top]:dot(6,6)}),board,[{...mark,layer:4}]),/没有找到丝印/)
})
test('实测 UTF-16LE 制表符文件，Supplier Part 缺失时保留整组位号，坐标逐件核对数量和角度',()=>{
  const path=mkdtempSync(join(tmpdir(),'pcb-test-'))
  try{
    const {board}=sample().report()
    const bom=exported('bom.csv'),pnp=exported('pnp.csv')
    for (const bytes of [bom,pnp]) {
      assert.equal(bytes.readUInt16LE(0),0xfeff)
      assert.ok(bytes.toString('utf16le').includes('\t'))
    }
    assert.deepEqual(missingNumbers(bom),[])
    const replace=(b:Buffer,from:string|RegExp,to:string)=>Buffer.from(b.toString('utf16le').replace(from,to),'utf16le')
    assert.deepEqual(missingNumbers(replace(bom,'C14663','')),['C1,C2,C3,C6'])
    assert.deepEqual(missingNumbers(Buffer.from('Designator,Supplier Part,Value\r\n"R1,R2",C123,"1,000"\r\nC3,,C100\n')),['C3'])
    const input=[zip(),bom,pnp].map(b=>b.toString('base64'))
    const file=join(path,'板子','板子.eprj3')
    const change=(from:string|RegExp,to:string)=>produce(file,[input[0]!,input[1]!,replace(pnp,from,to).toString('base64')],board)
    assert.throws(()=>change(/"C1".*\r?\n/,''),/元件数/)
    assert.throws(()=>change('"C2"','"C1"'),/位号/)
    assert.throws(()=>change('"270"','"90"'),/C1 角度/)
    assert.throws(()=>change('"0"','""'),/角度/)
    assert.deepEqual(readdirSync(path),[])
    const {files,hashes}=produce(file,input,board)
    assert.equal(files.dir,join(path,'板子_生产文件'))
    assert.deepEqual(readdirSync(files.dir).sort(),files.names.toSorted())
    assert.throws(()=>produce(file,input,board),/保留/)
    produce(file,input,board,hashes)
    assert.ok(verifyFiles(files.dir,hashes))
    writeFileSync(join(files.dir,'BOM.csv'),'改过')
    assert.throws(()=>produce(file,input,board,hashes),/保留/)
    assert.equal(verifyFiles(files.dir,hashes),false)
  }finally{rmSync(path,{recursive:true,force:true})}
})
test('下单只放行指定 HTTPS 主机',()=>{
  for(const host of ['jlc.com','order.jlcpcb.com','a.b.szlcsc.com'])assert.ok(orderUrl('https://'+host))
  for(const url of [undefined,'http://jlc.com','https://jlc.com.example.org','https://notjlc.com',
    'https://jlc.com@evil.org','file:///jlc.com','javascript:alert(1)']) assert.throws(()=>orderUrl(url))
})

test('执行读板和摆放脚本，焊盘不算安装孔，文字回读失败回滚，用户改过不撤销',async()=>{
  const events:string[]=[]
  function object(data:Record<string,unknown>){
    return Object.fromEntries(Object.entries(data).map(([k,v])=>['getState_'+k,()=>v]))
  }
  const {c,raw:board,part}=sample()
  const m=placement(c,board).find(g=>g.group==='swd')!.moves[0]!
  const pads=part('J2').pads.map(q=>object({PrimitiveId:'pin'+q.number,X:q.x,Y:q.y,Pad:['RECT',30,50],
    Rotation:90,PadNumber:q.number,Net:q.net,Hole:['ROUND',43.308]}))
  const loose=object({PrimitiveId:'h',X:10,Y:10,Pad:['ELLIPSE',87,87],Hole:['ROUND',87],Metallization:false})
  let x=10,fail=true
  const component=()=>({...object({PrimitiveId:m.id,X:x,Y:m.y,Rotation:180,Layer:1,Designator:'J2',SupplierId:'C1',
    ManufacturerId:'port',OtherProperty:{},Footprint:{uuid:'f'},AddIntoBom:true}),getAllPins:()=>pads})
  const attr={PrimitiveId:'a',ParentPrimitiveId:m.id,X:8,Y:-30,Key:'Designator',Value:'J2',Layer:3,
    Rotation:90,ValueVisible:false,FontSize:32,LineWidth:5,AlignMode:1,Mirror:false}
  const strings:Record<string,unknown>[]=[]
  const eda={
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'p'})},dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:'b',name:'PCB1'}]},
    dmt_EditorControl:{openDocument:()=>events.push('open'),waitForDocumentReady:()=>events.push('wait'),
      activateDocument:()=>events.push('activate'),zoomToRegion:()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'b',documentType:3,parentProjectUuid:'p'})},
    pcb_SelectControl:{clearSelected:()=>true,doSelectPrimitives:()=>true,getAllSelectedPrimitives_PrimitiveId:()=>[m.id]},
    pcb_Document:{getRatlines:()=>({items:[]}),beginCommandGroup:()=>({groupId:'g'}),
      commitCommandGroup:async()=>events.push('commit')},
    pcb_Primitive:{getPrimitivesBBox:()=>({minX:1,minY:-40,maxX:20,maxY:-20})},
    pcb_PrimitivePad:{getAll:()=>[...pads,loose]},
    pcb_PrimitiveComponent:{getAll:()=>[component()],modify:(_:string,m:{x:number})=>{x=m.x}},
    pcb_PrimitiveAttribute:{getAll:()=>[object(attr)],modify:(_:string,data:Record<string,unknown>)=>{
      for(const [key,v] of Object.entries(data)) Object.assign(attr,{[key[0]!.toUpperCase()+key.slice(1)]:v})
    }},
    pcb_PrimitiveString:{getAll:()=>strings.map(object),create:(...args:unknown[])=>{
      const [Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation]=args
      assert.deepEqual(args,[3,X,Y,Text,'default',60,6,5,0,false,0,false,false])
      if(!fail) strings.push({PrimitiveId:'s'+Text,Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation})
    },delete:(ids:string[])=>{for(const id of ids) strings.splice(strings.findIndex(s=>s.PrimitiveId===id),1)}}
  }
  for(const k of ['Polyline','Line','Arc','Via','Pour','Fill','Region','Image','Dimension','Object'])
    Object.assign(eda,{['pcb_Primitive'+k]:{getAll:()=>[],getAllPrimitiveId:()=>[]}})
  const run=async(op:Operation,before?:RawBoard):Promise<RawBoard>=>{
    const result=await new AsyncFunction('eda','__CLI__',script(op,before))(eda,{args:{projectId:'p',op}})
    return JSON.parse(JSON.stringify(result.raw))
  }
  const raw=await run({kind:'read'})
  assert.deepEqual(events,['open','wait','activate'])
  assert.equal(raw.holes.length,1)
  assert.equal(raw.parts[0]!.pads[0]!.w,50)
  // 跟随用户拖动：只读当前页，不切换页面，位置一变就把整块板带回来。
  events.length=0
  Object.assign(eda.dmt_EditorControl,{getSplitScreenTree:()=>null})
  const look=async(previous?:EditorStatus,board=true):Promise<{state:EditorStatus;raw?:RawBoard}>=>
    JSON.parse(JSON.stringify(await new AsyncFunction('eda',watch(previous,{wait:0,board}))(eda)))
  const first=await look()
  assert.deepEqual(first.raw,raw)
  assert.equal((await look(first.state)).raw,undefined)
  x+=100
  const box=eda.pcb_Primitive.getPrimitivesBBox
  Object.assign(eda.pcb_Primitive,{getPrimitivesBBox:()=>null})
  assert.deepEqual(await look(first.state),{state:first.state},'没读全时保留旧摘要，下一轮再读')
  eda.pcb_Primitive.getPrimitivesBBox=box
  const dragged=await look(first.state)
  assert.equal(dragged.raw!.parts[0]!.x,raw.parts[0]!.x+100)
  assert.equal((await look(dragged.state)).raw,undefined)
  x-=100
  assert.equal((await look(dragged.state,false)).state.board,undefined)
  const current=eda.dmt_SelectControl.getCurrentDocumentInfo
  eda.dmt_SelectControl.getCurrentDocumentInfo=()=>({...current(),uuid:'c'})
  assert.equal((await look()).raw,undefined,'别的电路板不跟')
  eda.dmt_SelectControl.getCurrentDocumentInfo=current
  assert.deepEqual(events,[])
  const op:Operation={kind:'place',moves:[m]}
  await assert.rejects(run(op,raw),/回读/)
  assert.deepEqual(await run({kind:'read'}),raw)
  fail=false
  const after=await run(op)
  assert.ok(placed(after,m))
  assert.equal(events.at(-1),'commit')
  assert.equal((await run(op,after)).strings.length,4)
  attr.X++
  await assert.rejects(run({kind:'undo',target:raw},after),/板子已变化/)
  attr.X--
  strings[0]!.Text='改过'
  await assert.rejects(run({kind:'undo',target:raw},after),/板子已变化/)
  assert.equal(strings.length,4)
  strings[0]!.Text=after.strings.find(q=>q.id===strings[0]!.PrimitiveId)!.text
  // 命令组撤销在真机上会漏掉走线，还原必须只删自己加的，再把位置放回去。
  assert.deepEqual(await run({kind:'undo',target:raw},after),raw)
  assert.equal(strings.length,0)
  await assert.rejects(run({kind:'undo',target:after},raw),/按 Ctrl\+Z/)
  // 真机上偶尔第一次没还原到位，要重读后再补一次。
  const again=await run(op,raw)
  const modify=eda.pcb_PrimitiveComponent.modify
  let skip=1
  eda.pcb_PrimitiveComponent.modify=(id,m)=>{if(skip) skip--;else modify(id,m)}
  assert.deepEqual(await run({kind:'undo',target:raw},again),raw)
  const third=await run(op,raw)
  eda.pcb_PrimitiveComponent.modify=()=>{}
  await assert.rejects(run({kind:'undo',target:raw},third),/没能完全还原（元件）/)
})

test('脚本按启用状态读内层，设层回读核对，铺铜不改层类型，重摆撤掉旧禁布区，清板后才减层',async()=>{
  const stack=[15,16,17].map(id=>({id,name:'Inner'+(id-14),type:'SIGNAL',layerStatus:0}))
  const events:string[]=[]
  type Primitive={getState_PrimitiveId:()=>string}
  const rows=new Map<string,Primitive[]>(),shape={getSource:()=>[0,0,'L',100,0,100,-80,0,-80,0,0]}
  let saved=new Map<string,Primitive[]>(),stuck='',rename=true
  const eda={
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'p'})},dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:'b',name:'PCB1'}]},
    dmt_EditorControl:{openDocument:()=>1,waitForDocumentReady:()=>true,activateDocument:()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'b',documentType:3,parentProjectUuid:'p'})},
    pcb_Layer:{getAllLayers:()=>stack,setTheNumberOfCopperLayers:(count:number)=>{
      events.push('layers'+count)
      if (count===2 && rows.get('Pour')!.length) return false
      stack.forEach((l,i)=>l.layerStatus=Number(i<count-2))
      return true
    },modifyLayer:(id:number,{name}:{name:string})=>{
      if (rename) stack[id-15]!.name=name
      return true
    }},
    pcb_Document:{getRatlines:()=>({items:[]}),save:(id:string)=>events.push('save '+id),beginCommandGroup:()=>{
      saved=new Map(rows)
      return {groupId:'g'}
    },commitCommandGroup:async()=>true,rollbackCommandGroup:()=>{
      for (const [k,v] of saved) rows.set(k,v)
    }},
    pcb_MathPolygon:{createPolygon:(points:unknown[])=>({getSource:()=>points})},
    pcb_Primitive:{getPrimitivesBBox:()=>({minX:0,minY:-40,maxX:20,maxY:0})}
  }
  const add=(kind:string,id:string,fields:Record<string,unknown>={})=>{
    const data={X:0,Y:0,Rotation:0,Layer:1,StartX:0,StartY:0,EndX:10,EndY:10,LineWidth:10,Width:10,Height:10,
      HorizonMirror:false,Diameter:24,HoleDiameter:12,Hole:null,Pad:['RECT',20,20],PadNumber:1,Metallization:true,
      Net:'GND',Text:'test',FontSize:60,AlignMode:5,Polygon:shape,Designator:'R1',SupplierId:'C1',ManufacturerId:'R',
      Footprint:{uuid:'f'},OtherProperty:{},AddIntoBom:true,PourName:'p',PourPriority:0,PourFillMethod:'solid',...fields}
    const p={getState_PrimitiveId:()=>id,...Object.fromEntries(Object.entries(data).map(([k,v])=>['getState_'+k,()=>v]))}
    rows.get(kind)!.push(p)
    return p
  }
  for (const key of ['Line','Arc','Via','Pour','Region','Fill','String','Image','Polyline','Dimension','Object','Pad','Component','Attribute']) {
    rows.set(key,[])
    Object.assign(eda,{['pcb_Primitive'+key]:{
      getAll:()=>[...rows.get(key)!],
      delete:(ids:string[])=>{
        events.push(key+':'+ids.join())
        if (key===stuck) return false
        rows.set(key,rows.get(key)!.filter(p=>!ids.includes(p.getState_PrimitiveId())))
        if (key==='Component') rows.set('Pad',[])
        return true
      },
      create:(Net:string,Layer:number,ComplexPolygon:typeof shape)=>{
        assert.equal(key,'Pour')
        assert.equal(ComplexPolygon.getSource()[0],20)
        return Object.assign(add(key,'p'+Layer,{Net,Layer,ComplexPolygon}),{rebuildCopperRegion:()=>events.push('pour'+Layer)})
      }
    }})
  }
  const run=async(op:Operation,before?:RawBoard):Promise<RawBoard>=>{
    const result=await new AsyncFunction('eda','__CLI__',script(op,before))(eda,{args:{projectId:'p',op}})
    return JSON.parse(JSON.stringify(result.raw))
  }
  const empty=await run({kind:'read'})
  assert.equal(JSON.stringify(empty),'{"uuid":"b","parts":[],"strings":[],"outlines":[],"holes":[],"tracks":[],"vias":[],"pours":[],"extra":[],"rats":[]}')
  assert.deepEqual(await run({kind:'save'}),empty)
  assert.equal(events.at(-1),'save b')
  const op:Operation={kind:'layers',count:4,names:['GND','VCC']}
  rename=false
  await assert.rejects(run(op,empty),/回读/)
  rename=true
  const four=await run(op)
  assert.equal(four.layers,4)
  assert.deepEqual(stack.slice(0,2).map(l=>[l.name,l.type]),[['GND','SIGNAL'],['VCC','SIGNAL']])
  add('Region','old')
  assert.deepEqual(await run({kind:'undo',target:four}),four)
  const poured=await run({kind:'pour',net:'GND',power:'VCC'},four)
  assert.deepEqual(poured.pours.map(p=>[p.layer,p.net]).sort(),[[1,'GND'],[15,'GND'],[16,'VCC'],[2,'GND']])
  assert.equal(events.filter(e=>e.startsWith('pour')).length,4)
  // 已经铺好的也要重新铺，后来打的孔才会被避开，不然内层会和它们短路。
  assert.deepEqual(await run({kind:'pour',net:'GND',power:'VCC'},poured),poured)
  assert.equal(events.filter(e=>e.startsWith('pour')).length,8)
  await assert.rejects(run({kind:'layers',count:2},poured),/内层/)
  add('Line','top',{Layer:1})
  add('Line','unused',{Layer:17})
  add('Arc','inside',{Layer:16,ArcAngle:90})
  for (const key of ['Via','Fill','String','Region','Dimension','Object']) add(key,key)
  add('Image','img',{ComplexPolygon:[]})
  add('Polyline','frame',{Layer:11})
  add('Pad','hole',{Hole:['ROUND',100],Metallization:false})
  add('Pad','solo')
  const pin=add('Pad','pin')
  add('Pad','child',{ParentComponentPrimitiveId:'r'})
  Object.assign(add('Component','r'),{getAllPins:()=>[pin]})
  const full=await run({kind:'read'}),view=boardView(full)
  assert.deepEqual([view.layers,view.tracks.map(t=>t.layer)],[4,[1,16]])
  await assert.rejects(run({kind:'clear'},empty),/板子已变化/)
  stuck='Region'
  await assert.rejects(run({kind:'clear'},full),/还剩禁布区.*原板图元完整/)
  assert.deepEqual(await run({kind:'read'}),full)
  stuck=''
  events.length=0
  assert.deepEqual(await run({kind:'clear'},full),empty)
  assert.ok(events.includes('Pad:hole,solo'))
  assert.equal(events.at(-1),'layers2')
  assert.ok(events.includes('Arc:inside') && events.includes('Line:top,unused'))
  // 走线没了，泪滴还留在板上：清空、退回、铺铜时都要一起扫掉，还有主人的不动。
  const drop=(id:string,...refs:string[])=>JSON.stringify({type:'TEARDROP',ticket:1,id})+'||'+JSON.stringify({netName:'GND',refs})+'|'
  const source=[JSON.stringify({type:'LINE',ticket:1,id:'line'})+'||{"netName":"GND"}|',drop('kept','line'),drop('left','gone')].join('\n')
  Object.assign(eda,{sys_FileManager:{getDocumentSource:()=>source}})
  const wiped:string[][]=[],order:string[]=[],fill=(eda as unknown as Record<string,unknown>).pcb_PrimitiveFill as {delete:(ids:string[])=>unknown},was=fill.delete
  fill.delete=ids=>{wiped.push(ids);order.push('泪滴');return true}
  const clean=await run({kind:'read'})
  for (const op of [{kind:'clear'},{kind:'undo',target:clean},{kind:'pour',net:'GND'}] as Operation[]) {
    wiped.length=0
    await run(op)
    assert.deepEqual(wiped,[['left']],op.kind)
  }
  // 连着走线的泪滴要在走线之前删，反过来会留下删不掉的幽灵。
  const line=(eda as unknown as Record<string,unknown>).pcb_PrimitiveLine as typeof fill,cut=line.delete
  line.delete=ids=>{order.push('走线');return cut(ids)}
  for (const kind of ['undo','clear'] as const) {
    add('Line','line',{Layer:1})
    wiped.length=order.length=0
    await run(kind==='undo'?{kind,target:clean}:{kind})
    assert.deepEqual([wiped,order],[[['kept','left']],['泪滴','走线']],kind)
  }
  line.delete=cut
  fill.delete=was
  Object.assign(eda,{sys_FileManager:undefined})
  add('Via','v')
  add('Fill','f')
  stuck='Fill'
  Reflect.deleteProperty(eda.pcb_Document,'rollbackCommandGroup')
  await assert.rejects(run({kind:'clear'}),/还剩填充.*只清除了一部分.*Ctrl\+Z/)
})

test('从图页源码里找出没有主人的泪滴',()=>{
  const row=(type:string,id:string,body:unknown='')=>JSON.stringify({type,ticket:1,id})+'||'+(body && JSON.stringify(body))+'|'
  const part='8ac11114c24578d8',track='6dd3bed5b8906868',via='028b771619afda8c',old='aaaaaaaaaaaaaaaa'
  const source=['{"type":"DOCTYPE"}||"x"|','坏行',row('COMPONENT',part,{x:100}),row('LINE',track,{netName:'GND'}),row('VIA',via,{netName:'GND'}),row('LINE',old,{netName:'GND'}),
    row('TEARDROP','good',{refs:[track,part+'e15']}),row('TEARDROP','hole',{refs:[track,via]}),
    row('TEARDROP','stale',{refs:[old,part+'e15']}),row('TEARDROP','gone',{refs:[old,via]}),
    // 后面的行盖过前面的：内容为空就是删掉了。
    row('LINE',old),row('TEARDROP','gone')].join('\n')
  assert.deepEqual(orphans(source),['stale'])
  assert.deepEqual(orphans(source,[via]),['hole','stale'])
  assert.deepEqual(orphans(source,[part]),['good','stale'])
  assert.deepEqual(orphans(''),[])
})
test('撤销整块板时，命令行参数里不带快照，免得超过 Windows 的长度上限',async()=>{
  let args:string[]=[],input=''
  const cli=async(a:string[],stdin='')=>{
    args=a;input=stdin
    throw Error('停在这里')
  }
  const raw=sample().raw
  await assert.rejects(new EdaAdapter('s',cli).pcb('p',{kind:'undo',target:raw},raw))
  assert.ok(args.length && args.join(' ').length<2000,String(args.join(' ').length))
  assert.ok(input.includes(raw.parts[0]!.id))
})
