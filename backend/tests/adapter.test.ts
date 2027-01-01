import test from 'node:test'
import assert from 'node:assert/strict'
import {ascii,invoke,packed} from '../src/eda/session.ts'
import { readFileSync } from 'node:fs'
import { EdaAdapter } from '../src/eda/adapter.ts'
import { createCli } from '../src/eda/cli.ts'
import * as scripts from '../src/eda/scripts.ts'
import { expectedNets } from '../probes/blink-expected.ts'
import { summarize } from '../probes/m0-4-poll.ts'
import { assess } from '../probes/m0-7-drc.ts'
import { parseJlcNetlist } from '../src/circuit/netlist.ts'

const fixture = (name:string) => readFileSync(new URL('./fixtures/blink.'+name,import.meta.url),'utf8')
const demo = {designator:'R9',deviceName:'0603WAF6800T5E',x:900,y:700,nets:['DEMO_A','DEMO_B'] as [string,string]}
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor

function editor(fail = '') {
  const events:string[] = []
  const lines:number[][] = []
  const success = (value:unknown) => ({ok:true,value})
  const missing = {ok:false,error:{message:'不存在'}}
  let added = false
  const rows = JSON.parse(fixture('drc.json'))
  const doc = {uuid:'p',parentProjectUuid:'u',documentType:1}
  const device = {type:'part',uuid:'r',name:'电阻',label:'R',footprint:'0603',Value:'680Ω',updated:1}
  const parts = [
    {id:rows[0].primitives[0].primitiveId as string,designator:'D1',x:1,y:2,rotation:90,mirror:false},
    {id:'ground',designator:undefined,x:4,y:3,rotation:0,mirror:false,net:'GND'}
  ]
  const wires = [{id:'w2',line:[1,2,4,2],net:'GND'},{id:'w1',line:[4,2,4,3],net:'GND'}]
  const reads:(string|undefined)[] = []
  let selected:string[] = []
  const regions:number[][] = []
  const eda = {
    dmt_Project:{getCurrentProjectInfo:()=>fail === 'empty' ? undefined : {uuid:'u',friendlyName:'点灯板'}},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},
    dmt_Schematic:{getCurrentSchematicPageInfo:()=>({...doc,name:'P1'}),getSchematicInfo:()=>({name:'原理图'})},
    sch_Document:{waitForAllDocsConsistent:()=>({ok:true})},
    sch_Netlist:{getNetlist:(format?:string)=>{
      reads.push(format)
      if (format) return fixture('protel2.net')
      if (!added) return fixture('jlceda.json')
      const data = JSON.parse(fixture('jlceda.json'))
      data.components.extra = {props:{Designator:'R9'},pinInfoMap:{
        1:{net:'DEMO_A'},2:{net:fail === 'read' ? '' : 'DEMO_B'}}}
      return JSON.stringify(data)
    }},
    sch_Drc:{check:()=>[...rows,{...rows[0],type:'fatalError'},{...rows[0],type:'error'}]},
    sch_SourcePrimitiveComponent:{
      get:({designator}:typeof demo)=> designator === 'D1' ? success({primitiveId:'led'}) : missing,
      add:()=>{events.push('add'); added=true; return success({primitiveId:'r'})},
      remove:({primitiveId,withWires}:{primitiveId:string;withWires:boolean})=>{
        events.push(primitiveId+withWires); added=false; return success({})
      }
    },
    sch_SourcePin:{getGeometry:()=>success([{pinNumber:'2',side:'right',x:920,y:700},{pinNumber:'1',side:'left',x:880,y:700}])},
    sch_SourcePrimitiveWire:{
      add:({line}:{line:number[]})=>{
        lines.push(line)
        return fail === 'wire' && lines.length === 2 ? missing : success({primitiveId:'w'+lines.length})
      },
      remove:({primitiveId}:{primitiveId:string})=>{events.push(primitiveId); return success({})}
    },
    sch_SourceDocument:{waitForPersistReady:()=>{
      events.push('persist')
      return fail === 'persist' && added ? missing : success({})
    }},
    sch_SelectControl:{
      doSelectPrimitives:(ids:string[])=>{selected=ids; return true},
      getAllSelectedPrimitives:()=>selected.map(id=>({getState_PrimitiveType:()=>'Component',getState_PrimitiveId:()=>id})),
      getAllSelectedPrimitives_PrimitiveId:()=>fail==='select'?[]:['led']
    },
    dmt_EditorControl:{
      zoomToSelectedPrimitives:():unknown=>({left:20,right:40,top:-10,bottom:-50}),
      zoomToRegion:(...region:number[])=>{regions.push(region); return true}
    },
    sch_PrimitiveComponent:{getAll:()=>parts.map(p=>({
      getState_ComponentType:()=>p.designator ? device.type : 'Ground',
      getState_Component:()=>p.designator ? device : undefined,
      getState_Name:()=>p.designator ? device.label : undefined,getState_Net:()=>p.net,
      getState_Footprint:()=>p.designator ? {uuid:device.footprint} : undefined,
      getState_OtherProperty:()=>p.designator ? device : undefined,
      getState_PrimitiveId:()=>p.id,getState_Designator:()=>p.designator,
      getState_X:()=>p.x,getState_Y:()=>p.y,getState_Rotation:()=>p.rotation,getState_Mirror:()=>p.mirror
    }))},
    sch_PrimitiveWire:{getAll:()=>wires.map(w=>({
      getState_PrimitiveId:()=>w.id,getState_Line:()=>w.line,getState_Net:()=>w.net
    }))}
  }
  const cli = createCli({command:'fake', run:async (_,args,code)=>{
    const input = JSON.parse(args[args.indexOf('--args')+1]!)
    assert.ok(!code.includes('注入'))
    const value = await new AsyncFunction('eda','__CLI__',code)(eda,{args:input})
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  return {adapter:new EdaAdapter('id',cli),events,lines,eda,parts,wires,reads,device,rows,regions}
}

test('阻值、器件、封装和网络名改变指纹，图框和更新时间不影响指纹',async()=>{
  const {adapter,device,parts} = editor()
  parts[0]!.designator = 'R1'
  let last = await adapter.readFingerprint()
  device.updated++
  assert.equal(await adapter.readFingerprint(),last)
  for (const edit of [
    ()=>device.Value='10k', ()=>device.uuid='r2', ()=>device.name='电阻2',
    ()=>device.label='R2', ()=>device.footprint='0805', ()=>parts[1]!.net='VCC',
    ()=>device.type='symbol', ()=>device.type='sheet'
  ]) {
    edit()
    const next = await adapter.readFingerprint()
    assert.notEqual(next,last)
    last = next
  }
  device.Value='20k'
  parts[0]!.x++
  assert.equal(await adapter.readFingerprint(),last)
})

test('指纹忽略枚举顺序，保留无位号符号和导线状态，全程不取网表',async()=>{
  const {adapter,parts,wires,reads} = editor()
  const fingerprint = await adapter.readFingerprint()
  assert.match(fingerprint,/^[0-9a-f]{64}$/)
  parts.reverse()
  wires.reverse()
  assert.deepEqual(await adapter.readNetlistsIfChanged(fingerprint),{changed:false,fingerprint})
  const ground = parts[0]!
  let previous = fingerprint
  for (const edit of [
    ()=>ground.x++, ()=>ground.y++, ()=>ground.rotation+=90, ()=>ground.mirror=true,
    ()=>ground.id='power', ()=>parts[1]!.designator='D2',
    ()=>wires[0]!.line[2]=5, ()=>wires[0]!.net='VCC', ()=>wires[0]!.id='w3'
  ]) {
    edit()
    const next = await adapter.readFingerprint()
    assert.notEqual(next,previous)
    previous = next
  }
  assert.deepEqual(reads,[])
})

test('首次和画布变化时各取一次双格式网表',async()=>{
  const {adapter,reads,wires} = editor()
  const first = await adapter.readNetlistsIfChanged()
  assert.deepEqual(first,{changed:true,fingerprint:await adapter.readFingerprint(),
    jlc:fixture('jlceda.json'),protel2:fixture('protel2.net')})
  wires.pop()
  const next = await adapter.readNetlistsIfChanged(first.fingerprint)
  assert.notEqual(next.fingerprint,first.fingerprint)
  assert.deepEqual(next,{...first,fingerprint:await adapter.readFingerprint()})
  assert.deepEqual(reads,[undefined,'Protel2',undefined,'Protel2'])
})
test('当前文档只读、网表原文、快照与 DRC 严重程度',async()=>{
  await assert.rejects(editor('empty').adapter.getContext(),{code:'NO_PROJECT'})
  const {adapter} = editor()
  assert.equal((await adapter.getContext()).pageName,'P1')
  assert.deepEqual(await adapter.readNetlists(),{jlc:fixture('jlceda.json'),protel2:fixture('protel2.net')})
  assert.deepEqual(await adapter.snapshotComponents(),[{designator:'D1',x:1,y:2,rotation:90}])
  const {blocking,items} = await adapter.runDrc()
  assert.ok(items.length > blocking.length)
  assert.deepEqual(blocking.map(b=>b.type),['fatalError','error'])
  assert.equal(blocking[0]?.primitives[0]?.designator,'D1')
  assert.equal(items[1]?.primitives[0]?.designator,null)
  assert.ok(blocking[0]?.primitives[0]?.primitiveId)
})

test('电源短路警告阻断，探针要求新增故障、两个重叠位号及可定位的基线警告',async()=>{
  const {adapter,rows} = editor()
  const before = await adapter.runDrc()
  const primitives = ['R8','R9'].map(name=>({name,primitiveId:name,sheet:'p'}))
  rows.push({type:'warn',rule:'CHECKFLOATPIN',primitives},{type:'warn',rule:'SHOWFLOATING',primitives},
    {type:'warn',rule:'GLOBALNETSHORTED',primitives:[{name:'GND',primitiveId:'ground',sheet:'p'}]},
    {type:'fatalError',rule:'OVERLAPPIN',primitives})
  const after = await adapter.runDrc()
  assert.deepEqual(assess('powerShort',before,after).findings[0]?.designators,[])
  assert.deepEqual(after.blocking.filter(row=>row.type==='warn').map(row=>row.rule),['GLOBALNETSHORTED'])
  for (const kind of ['overlap','powerShort'] as const) {
    assert.ok(assess(kind,before,after).pass)
    assert.ok(!assess(kind,after,after).pass)
    assert.ok(!assess(kind,before,{...after,blocking:[]}).pass)
    assert.ok(!assess(kind,{items:[],blocking:[]},after).pass)
  }
  rows.at(-1).type = 'error'
  assert.ok(!assess('overlap',before,await adapter.runDrc()).pass)
  rows.at(-1).type = 'fatalError'
  primitives.pop()
  assert.ok(!assess('overlap',before,await adapter.runDrc()).pass)
})

test('副本等待原理图或 PCB 列表，超时不尝试打开',async()=>{
  const run = new AsyncFunction('eda','__CLI__','setTimeout','Date',scripts.openCopyPage)
  for (const pcb of [false,true]) {
    let now = 0
    const wait = (resolve:()=>void,ms:number)=>{ now+=ms; resolve() }
    const pages = ()=>now===0 ? undefined : now===200 ? [] : [{uuid:'p'}]
    const eda = {
      dmt_Pcb:{getAllPcbsInfo:pages},dmt_Schematic:{getAllSchematicPagesInfo:pages},
      dmt_EditorControl:{openDocument:(id:string)=>id,waitForDocumentReady:()=>true},
      sch_Document:{waitForAllDocsConsistent:()=>({ok:true})}
    }
    const open = ()=>run(eda,{args:{pcb}},wait,{now:()=>now})
    assert.equal(await open(),'p')
    assert.equal(now,400)
    eda.dmt_Pcb.getAllPcbsInfo = eda.dmt_Schematic.getAllSchematicPagesInfo = ()=>undefined
    await assert.rejects(open(),pcb ? /PCB 列表超时/ : /原理图页面列表超时/)
    assert.equal(now,10400)
  }
})

test('重叠电阻等待器件库，电源短路连接两个网络标识',async()=>{
  const {eda,lines} = editor()
  const placed:unknown[] = []
  let ready = false
  Object.assign(eda.sch_SourcePrimitiveComponent,{
    add:(part:unknown)=>{
      if (!ready) return {ok:false,error:{message:'库列表尚未初始化完成'}}
      placed.push(part)
      return {ok:true,value:{primitiveId:'r'}}
    },
    addNetFlag:(flag:unknown)=>{placed.push(flag); return {ok:true}}
  })
  const run = new AsyncFunction('eda','__CLI__','setTimeout',scripts.createFault)
  await run(eda,{args:{kind:'overlap'}},(resolve:()=>void)=>{ready=true; resolve()})
  await run(eda,{args:{kind:'powerShort'}})
  const ctx = {projectId:'u',schematicName:'原理图',pageName:'P1'}
  const resistor = {...ctx,libraryUuid:'0819f05c4eef4c71ace90d822a990e87',name:demo.deviceName,
    rotation:0,mirror:false,y:700}
  assert.deepEqual(placed,[
    {...resistor,designator:'R8',x:900},{...resistor,designator:'R9',x:940},
    {...ctx,type:'Power',net:'3V3',x:100,y:400},{...ctx,type:'Ground',net:'GND',x:100,y:340}
  ])
  assert.deepEqual(lines,[[100,400,100,340]])
})

test('探针脚本语法、计时读图和点灯板八网基准',async()=>{
  for (const code of Object.values(scripts)) new AsyncFunction('eda','__CLI__',code)
  const {eda,reads} = editor()
  const {editorMs,stallMs,...state} = await new AsyncFunction('eda',scripts.timedFingerprint)(eda)
  assert.ok(editorMs>=0 && stallMs>=0)
  assert.deepEqual(state,await new AsyncFunction('eda',scripts.fingerprint)(eda))
  assert.deepEqual(reads,[])
  const sample = await new AsyncFunction('eda',scripts.timedRead)(eda)
  assert.deepEqual(Object.fromEntries(parseJlcNetlist(sample.jlc).nets),expectedNets)
  assert.equal(sample.protel2,fixture('protel2.net'))
  assert.ok(sample.editorMs>=0 && sample.stallMs>=0)
})

test('轮询统计按 30、60、120 秒换算端到端和编辑器占用百分比',()=>{
  const result = summarize([600,300,1200].map(totalMs=>({totalMs,editorMs:totalMs/2,stallMs:3})))
  assert.deepEqual(result.totalMs,{p50:600,p95:1200,max:1200})
  assert.deepEqual(result.occupancyPercent.map(s=>[s.seconds,s.total.p50,s.editor.p95,s.editor.p50]),
    [[30,2,2,1],[60,1,1,.5],[120,.5,.5,.25]])
})

test('保存探针分别改动和保存当前文档，PCB 使用文档 uuid',async()=>{
  const run = new AsyncFunction('eda','__CLI__',scripts.editAndSave)
  for (const pcb of [true,false]) {
    const calls:string[] = []
    const eda = {
      dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:'doc',documentType:pcb?3:1})},
      pcb_PrimitiveLine:{create:()=>calls.push('line')},
      sch_PrimitiveWire:{create:()=>calls.push('wire')},
      pcb_Document:{save:(uuid:string)=>calls.push(uuid)>0},
      sch_Document:{save:()=>calls.push('sch')>0}
    }
    await assert.rejects(run(eda,{args:{pcb,uuid:'other'}}),/切换/)
    assert.equal((await run(eda,{args:{pcb,uuid:'doc'}})).saved,true)
    assert.deepEqual(calls,pcb?['line','doc']:['wire','sch'])
  }
})
test('画图和撤销都允许命令行等待 150 秒，并透传 REQUEST_TIMEOUT',async()=>{
  const error={code:'REQUEST_TIMEOUT',message:'gave up waiting; the code may still be running in the render'}
  const cli=createCli({command:'fake', run:async(_,args,code,timeout)=>{
    assert.equal(args[args.indexOf('--timeout')+1],'150000')
    assert.equal(timeout,155000)
    const input=JSON.parse(args[args.indexOf('--args')+1]!)
    assert.equal(input.startTimeoutMs,code===ascii(packed(scripts.draw))?60000:undefined)
    return {stdout:JSON.stringify({ok:false,error}),exitCode:1}
  }})
  const adapter=new EdaAdapter('id',cli)
  await assert.rejects(adapter.draw('u',{parts:[],wires:[],removeParts:[],removeWires:[]}),error)
  await assert.rejects(adapter.undo([]),error)
})
test('从 PCB 切页，只读选中元件和导线，导线换编号、拆段后按坐标核对',async()=>{
  const {adapter,eda,parts,events,reads}=editor()
  const doc=eda.dmt_SelectControl.getCurrentDocumentInfo()
  doc.documentType=3
  const ids=[parts[0]!.id,'w1']
  Object.assign(eda.dmt_EditorControl,{
    openDocument:(id:string)=>{events.push(id);return id},
    waitForDocumentReady:(uuid:string)=>Object.assign(doc,{uuid,documentType:1})
  })
  let selected:string[]=[]
  // 真机的选中列表给导线另一套编号，并附带网络名标签。
  const pick=(ids:string[])=>ids.flatMap(id=>{
    const wire=eda.sch_PrimitiveWire.getAll().find((w:any)=>w.getState_PrimitiveId()===id)
    // 按拐角拆成一段一段。
    const line:number[]=wire?.getState_Line().flat() ?? []
    const segments=Array.from({length:Math.max(0,line.length/2-1)},(_,i)=>line.slice(i*2,i*2+4))
    const item=(type:string,key:string,line?:number[])=>({getState_PrimitiveType:()=>type,getState_PrimitiveId:()=>key,
      getState_Line:()=>line})
    return wire ? [item('Attribute','标签'),...segments.map(line=>item('Wire','另一套',line))] : [item('Component',id)]
  })
  Object.assign(eda.sch_SelectControl,{
    doSelectPrimitives:(ids:string[])=>{selected=ids},
    getAllSelectedPrimitives:()=>pick(selected.toReversed())
  })
  assert.deepEqual(await adapter.locate(ids,'other'),{located:true})
  assert.deepEqual(selected,ids)
  assert.deepEqual(events,['other'])
  for (const actual of [['w1'],[...ids,'多选的']]) {
    Object.assign(eda.sch_SelectControl,{getAllSelectedPrimitives:()=>pick(actual)})
    assert.deepEqual(await adapter.locate(ids),{located:false})
  }
  assert.deepEqual(await adapter.locate(["注入'"]),{located:false,missing:true})
  assert.deepEqual(reads,[])
})
test('定位以选区中心退远，宽高各取两倍且至少 360 × 216，依次传左、右、上、下',async()=>{
  const {adapter,eda,parts,regions}=editor()
  const ids=[parts[0]!.id]
  assert.deepEqual(await adapter.locate(ids),{located:true})
  eda.dmt_EditorControl.zoomToSelectedPrimitives=()=>({left:-80,right:220,top:250,bottom:50})
  assert.deepEqual(await adapter.locate(ids),{located:true})
  eda.dmt_EditorControl.zoomToSelectedPrimitives=()=>({left:-80,right:220,top:160,bottom:140})
  assert.deepEqual(await adapter.locate(ids),{located:true})
  assert.deepEqual(regions,[[-150,210,78,-138],[-230,370,350,-50],[-230,370,258,42]])
})
test('视野调整失败或选区边界无效时保留框选定位结果',async()=>{
  const {adapter,eda,parts,regions}=editor()
  const control=eda.dmt_EditorControl
  const ids=[parts[0]!.id]
  control.zoomToRegion=(...region)=>{regions.push(region); return false}
  assert.deepEqual(await adapter.locate(ids),{located:true})
  control.zoomToRegion=(...region)=>{regions.push(region); throw Error('缩放失败')}
  assert.deepEqual(await adapter.locate(ids),{located:true})
  for (const top of [undefined,NaN,Infinity,'10']) {
    const bounds={left:0,right:20,bottom:0}
    control.zoomToSelectedPrimitives=()=>top===undefined ? bounds : {...bounds,top}
    assert.deepEqual(await adapter.locate(ids),{located:true})
  }
  assert.equal(regions.length,2)
  control.zoomToSelectedPrimitives=()=>null
  assert.deepEqual(await adapter.locate(ids),{located:false})
})
test('按脚号布线且先查重',async()=>{
  const {adapter,events,lines} = editor()
  await assert.rejects(adapter.demonstrateResistor({...demo,designator:'R1'}),/位号已存在/)
  assert.deepEqual(events,[])
  await adapter.demonstrateResistor(demo)
  assert.deepEqual(lines,[[880,700,860,700],[920,700,940,700]])
  assert.deepEqual(events,['add','persist'])
})
test('第二根线、落盘或回读失败都撤销本次写入并等待落盘',async()=>{
  for (const stage of ['wire','persist','read']) {
    const {adapter,events} = editor(stage)
    await assert.rejects(adapter.demonstrateResistor(demo),/不存在|回读不一致/)
    assert.deepEqual(events,['add',...(stage==='wire'?[]:['persist','w2']),'w1','rtrue','persist'])
  }
})
test('嘉立创返回的内容也只走英文字符，分段处不会多出乱码',async()=>{
  const value={parts:[{props:{说明:'工作电压:150V；±1%','引号':'a"b\\n'}}],空:null,n:1.5}
  const wire:string[]=[]
  const cli=async(_:string[],code:string)=>{
    const result=await new AsyncFunction('value0',code.replace('VALUE','value0'))(value)
    wire.push(code,JSON.stringify(result))
    return JSON.parse(JSON.stringify(result??null))
  }
  assert.deepEqual(await invoke('id','return VALUE // 末尾有注释',{},1000,cli as any),value)
  assert.ok(wire.every(x=>/^[\x00-\x7f]*$/.test(x)))
  assert.equal(await invoke('id','return null',{},1000,cli as any),null)
  assert.equal(await invoke('id','return',{},1000,cli as any),null)
  assert.equal(await invoke('id','return false',{},1000,cli as any),false)
})
