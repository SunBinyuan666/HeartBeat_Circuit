import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {createCli} from '../src/eda/cli.ts'
import {erase} from '../src/design/draw.ts'
import {buildCircuit} from '../src/circuit.ts'
import {checkGoal} from '../src/lesson/goals.ts'
import {planGoal,type PinLayouts,type Plan} from '../src/lesson/plan.ts'

const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
const device={uuid:'r',libraryUuid:'lib'}
const resistor={lcsc:'C23228',designator:'R1',x:900,y:600,pins:[{number:'1',name:'1',x:880,y:600},{number:'2',name:'2',x:920,y:600}]}
const plan:Plan={pageId:'a',parts:[resistor],removeParts:[],removeWires:[],wires:[{points:[[880,600],[860,600]],net:'PA5'}]}

function canvas(fail='',now=Date.now){
  const calls:string[]=[],events:string[]=[]
  const delays:number[]=[]
  const wait=(resolve:()=>void,ms:number)=>{delays.push(ms);resolve()}
  const views:number[][]=[]
  let next=0,active='pcb'
  const parts=[{id:'old',designator:'R8',x:100,y:200,rotation:90,mirror:true,device,value:'4k7'}]
  const wires=[{id:'oldwire',line:[50,40,30,40],net:'GND'}]
  let busy=false
  const placements:string[]=[]
  function pinsOf(p:typeof parts[number]) {
    const led=p.designator.startsWith('D')
    return (led?['A','C']:['1','2']).map((pinName,i)=>({
      pinId:p.id+'.'+i,pinNumber:i+1,pinName,x:p.x+(i?20:-20),y:fail==='pin'?0:p.y-(led?5:0)
    }))
  }
  const state=(p:typeof parts[number])=>({
    getState_PrimitiveId:()=>p.id,getState_Designator:()=>p.designator,getState_Device:()=>p.device,
    getState_X:()=>p.x,getState_Y:()=>p.y,getState_Rotation:()=>p.rotation,getState_Mirror:()=>p.mirror,
    getState_OtherProperty:()=>({Value:p.value})
  })
  const wire=(w:typeof wires[number])=>({
    getState_PrimitiveId:()=>w.id,getState_Line:()=>w.line,getState_Net:()=>w.net
  })
  const remove=(rows:{id:string}[])=>(ids:string[])=>{
    for(const id of ids){
      events.push('删除 '+id)
      const i=rows.findIndex(p=>p.id===id)
      assert.ok(i>=0)
      rows.splice(i,1)
    }
    return true
  }
  const eda={
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'u'})},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:active,parentProjectUuid:'u',documentType:active==='pcb'?3:1})},
    dmt_Schematic:{
      getAllSchematicPagesInfo:()=>(fail==='missingPage'?['b']:['a','b']).map(uuid=>({uuid,name:uuid,parentSchematicUuid:'sch',titleBlockData:{}})),
      getSchematicInfo:(id:string)=>{events.push(id);return {name:'原理图'}}
    },
    sch_SelectControl:{clearSelected:()=>events.push('清空选择')},
    dmt_EditorControl:{
      zoomToRegion:(...area:number[])=>{
        views.push(area)
        if (fail==='zoom') throw Error('缩放失败')
        events.push('缩放')
        return true
      },
      openDocument:(id:string)=>{events.push('打开 '+id);return id},
      waitForDocumentReady:(id:string)=>{active=id;return true}
    },
    lib_Device:{getByLcscIds:()=>{
      events.push('查器件')
      return [{...device,uuid:'other',otherProperty:{'Supplier Part':'C232280'}},
        ...['C23228','C14663','C72044'].map(id=>({...device,otherProperty:{'Supplier Part':id}}))]
    }},
    sch_Document:{
      waitForAllDocsConsistent:()=>{events.push('同步');return {ok:true}},
      getElementsInRegion:({schematicName,pageName}:{schematicName:string;pageName:string})=>{
        assert.equal(schematicName,'原理图')
        assert.ok(['a','b'].includes(pageName))
        if(fail==='read') throw Error('读取失败')
        return {ok:true,value:pageName==='a'?[
          ...parts.map(p=>({primitiveId:p.id,type:'Component'})),
          ...wires.map(w=>({primitiveId:w.id,type:'Wire',net:w.net,line:[w.line.slice(0,2),w.line.slice(2)]}))
        ]:[]}
      }
    },
    sch_SourcePrimitiveComponent:{get:({primitiveId}:{primitiveId:string})=>{
      const p=parts.find(p=>p.id===primitiveId)!
      return {ok:true,value:{designator:p.designator,pins:pinsOf(p),
        properties:{Description:p.designator.startsWith('D')?'LED':'',Value:p.value}}}
    }},
    sch_PrimitiveComponent:{
      getAll:()=>{events.push('读元件');return parts.map(state)},delete:remove(parts),
      create:async(d:typeof device,x:number,y:number,_unit:string,rotation:number,mirror:boolean)=>{
        assert.deepEqual(d,device)
        events.push('开始 '+x)
        if(x===500) throw Error('放置失败')
        // 上一个元件还没改完属性就创建，即使拿到了 id 也无法从画布取回。
        const lost=busy
        busy=true
        placements.push('create '+x)
        await new Promise(resolve=>setTimeout(resolve,5))
        const p={id:'p'+next++,x,y,rotation,mirror,device:d,designator:'',value:'680Ω'}
        events.push('放好 '+x)
        if(!lost) parts.push(p)
        return state(p)
      },
      modify:async(id:string,props:{designator:string;otherProperty?:{Value:string}})=>{
        await Promise.resolve()
        const p=parts.find(p=>p.id===id)
        if(!p) throw Error('丢失元件 '+id)
        p.designator=props.designator
        if(props.otherProperty) p.value=props.otherProperty.Value
        placements.push('modify '+p.x)
        busy=false
        return true
      },
      getAllPinsByPrimitiveId:async(id:string)=>{
        await Promise.resolve()
        const p=parts.find(p=>p.id===id)!
        placements.push('pins '+p.x)
        return pinsOf(p).map(q=>({
          getState_PinNumber:()=>q.pinNumber,getState_PinName:()=>q.pinName,getState_X:()=>q.x,getState_Y:()=>q.y
        }))
      }
    },
    sch_PrimitiveWire:{
      getAll:()=>wires.map(wire),delete:remove(wires),
      create:(line:number[],net:string)=>{
        events.push('画线')
        if(fail==='line' && net==='PA5' || fail==='restore') return false
        const old=wires.find(w=>w.line[0]===line[0] && w.line[1]===line[1])
        if(old){
          wires.splice(wires.indexOf(old),1)
          line=[...old.line,...line.slice(2)]
        }
        const w={id:'w'+next++,net,line}
        if(fail!=='missingWire' || net!=='PA5') wires.push(w)
        return wire(w)
      }
    }
  }
  const cli=createCli({command:'fake', run:async(_,args,code)=>{
    calls.push(args.at(-1)!)
    const input=JSON.parse(args[args.indexOf('--args')+1]!)
    assert.doesNotMatch(code,/getNetlist|\.save\(|Source\w+\.add\(/)
    const value=await new AsyncFunction('eda','__CLI__','Date','setTimeout',code)(eda,{args:input},{now},wait)
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  return {eda,views,adapter:new EdaAdapter('s',cli),parts,wires,events,calls,delays,placements}
}

test('清图失败后恢复旋转、镜像、阻值和长导线快照，页面切换时不动图',async()=>{
  const {eda,parts,wires}=canvas()
  wires[0]!.net='长网络'.repeat(12000)
  const original=structuredClone({parts,wires})
  let saves=0
  Object.assign(eda.sch_Document,{save:()=>++saves>1})
  const session={projectId:'u',pageId:'a',run(code:string,args:object,ms:number){
    assert.deepEqual(args,{projectId:'u',pageId:'a'})
    assert.ok(ms<=150000)
    return new AsyncFunction('eda','__CLI__',code)(eda,{args})
  }}
  await assert.rejects(erase(session),/工程或页面已切换/)
  assert.deepEqual({parts,wires},original)
  eda.dmt_EditorControl.waitForDocumentReady('a')
  await assert.rejects(erase(session),/保存失败$/)
  assert.equal(saves,2)
  assert.deepEqual(parts,[{...original.parts[0],id:parts[0]!.id}])
  assert.deepEqual(wires,[{...original.wires[0],id:wires[0]!.id}])
})

test('单次调用切页、匹配器件和回读，空标题栏按原理图只查一次',async()=>{
  const {adapter,calls,events}=canvas()
  const {raw,undo}=await adapter.draw('u',plan)
  assert.deepEqual(calls,['150000'])
  assert.deepEqual(events,['打开 a','缩放','查器件','同步','读元件','开始 900','放好 900','同步','画线','同步','读元件','sch'])
  assert.deepEqual(raw.pages.map(p=>p.id),['a','b'])
  assert.equal(raw.pages[0]!.parts.at(-1)?.designator,'R1')
  assert.deepEqual(undo.before,[])
  assert.equal(undo.after.length,1)
  assert.deepEqual((await adapter.readCircuit()),raw)
  await assert.rejects(adapter.draw('wrong',plan),/工程已切换/)
  await assert.rejects(adapter.undo([undo,{...undo,projectId:'wrong'}]),/工程已切换/)
  await assert.rejects(adapter.draw('u',{...plan,parts:[{...resistor,lcsc:'C23'}]}),/器件库/)
})
test('前两次快照分别缺元件和导线，第三次读全才开始画',async()=>{
  const {adapter,eda,events,delays}=canvas()
  const parts=eda.sch_PrimitiveComponent.getAll,lines=eda.sch_PrimitiveWire.getAll
  let partReads=0,wireReads=0
  Object.assign(eda.sch_PrimitiveComponent,{getAll:()=>++partReads===1?[undefined]:parts()})
  Object.assign(eda.sch_PrimitiveWire,{getAll:()=>{
    if(++wireReads<=3) assert.ok(!events.includes('开始 900'))
    return wireReads===2?[undefined]:lines()
  }})
  const {undo}=await adapter.draw('u',plan)
  assert.deepEqual(delays,[200,200])
  assert.equal(partReads,4)
  assert.equal(wireReads,4)
  assert.deepEqual(undo.added.map(p=>p.designator),['R1'])
  assert.deepEqual(undo.after.map(w=>w.net),['PA5'])
})
test('快照持续读不全，重读十次后报错，不删、不画也不回滚',async()=>{
  for(const bad of [[undefined],[null],new Array(1),undefined]){
    const {adapter,eda,events,parts,wires,delays}=canvas()
    const original=structuredClone({parts,wires})
    let reads=0
    Object.assign(eda.sch_PrimitiveComponent,{getAll:()=>{reads++;return bad}})
    await assert.rejects(adapter.draw('u',{...plan,removeParts:['old'],removeWires:['oldwire']}),
      /嘉立创还没准备好，没读全图，请再试一次/)
    assert.equal(reads,11)
    assert.deepEqual(delays,Array(10).fill(200))
    assert.deepEqual(events,['打开 a','缩放','查器件','同步'])
    assert.deepEqual({parts,wires},original)
  }
})
test('画后、回滚前后都重读不完整的快照，恢复原图并保留原始错误',async()=>{
  const {adapter,eda,parts,wires,delays}=canvas('read')
  const original=structuredClone({parts,wires})
  const lines=eda.sch_PrimitiveWire.getAll
  let reads=0
  Object.assign(eda.sch_PrimitiveWire,{getAll:()=>++reads%2===0?undefined:lines()})
  await assert.rejects(adapter.draw('u',plan),/读取失败$/)
  assert.deepEqual(delays,[200,200,200])
  assert.deepEqual({parts,wires},original)
})
test('定位时重读画布和选中列表，不重复选中',async()=>{
  const {adapter,eda,delays}=canvas()
  const parts=eda.sch_PrimitiveComponent.getAll
  let reads=0,selections=0,checks=0
  Object.assign(eda.sch_PrimitiveComponent,{getAll:()=>++reads===1?[undefined]:parts()})
  Object.assign(eda.dmt_EditorControl,{zoomToSelectedPrimitives:()=>({left:90,right:110,top:210,bottom:190})})
  Object.assign(eda.sch_SelectControl,{
    doSelectPrimitives:()=>{selections++},
    getAllSelectedPrimitives:()=>++checks===1?[undefined]:[
      {getState_PrimitiveType:()=>'Component',getState_PrimitiveId:()=>'old'}
    ]
  })
  assert.deepEqual(await adapter.locate(['old'],'a'),{located:true})
  assert.deepEqual(delays,[200,200])
  assert.equal(selections,1)
})
test('从脚本启动累计到快照结束，超过 60 秒不删不画，也不进入回滚',async()=>{
  let now=1_800_000_000_000
  const {adapter,eda,events,parts,wires}=canvas('',()=>now)
  const original=structuredClone({parts,wires})
  const project=eda.dmt_Project.getCurrentProjectInfo
  eda.dmt_Project.getCurrentProjectInfo=()=>{
    eda.dmt_Project.getCurrentProjectInfo=project
    now+=20_000
    return project()
  }
  const sync=eda.sch_Document.waitForAllDocsConsistent
  eda.sch_Document.waitForAllDocsConsistent=()=>{now+=20_000;return sync()}
  const lines=eda.sch_PrimitiveWire.getAll
  eda.sch_PrimitiveWire.getAll=()=>{now+=20_001;return lines()}
  await assert.rejects(adapter.draw('u',{...plan,removeParts:['old'],removeWires:['oldwire']}),
    /嘉立创反应太慢，还没开始画，图没有变/)
  assert.deepEqual(events,['打开 a','缩放','查器件','同步','读元件'])
  assert.deepEqual({parts,wires},original)
})
test('60 秒内已开始写入，后续同步跨过期限仍完成画线和回读',async()=>{
  let now=0
  const {adapter,eda}=canvas('',()=>now)
  eda.sch_Document.waitForAllDocsConsistent=()=>{now+=now===0?59_999:10_000;return {ok:true}}
  const {undo}=await adapter.draw('u',plan)
  assert.equal(now,79_999)
  assert.equal(undo.after.length,1)
})
test('只补导线时快照后直接写入，画完仍同步',async()=>{
  const {adapter,events}=canvas()
  await adapter.draw('u',{...plan,parts:[]})
  assert.deepEqual(events,['打开 a','缩放','同步','读元件','画线','同步','读元件','sch'])
})
test('切页后立即核对页面和工程，同步期间切页也不能写入',async()=>{
  for(const stage of ['page','project','sync']){
    const {adapter,eda,events}=canvas()
    const switchPage=()=>eda.dmt_EditorControl.waitForDocumentReady('b')
    if(stage==='sync') eda.sch_Document.waitForAllDocsConsistent=()=>{
      events.push('同步')
      switchPage()
      return {ok:true}
    }
    else {
      const ready=eda.dmt_EditorControl.waitForDocumentReady
      eda.dmt_EditorControl.waitForDocumentReady=id=>{
        if(stage==='project') eda.dmt_Project.getCurrentProjectInfo=()=>({uuid:'other'})
        return ready(stage==='page'?'b':id)
      }
    }
    await assert.rejects(adapter.draw('u',plan),/工程或页面已切换/)
    assert.deepEqual(events,stage==='sync'?['打开 a','缩放','查器件','同步']:['打开 a'])
  }
})
test('撤销数据经 JSON 往返、字段重排后仍能识别未改图元',async()=>{
  const {adapter,parts,wires,calls,events}=canvas()
  const {undo}=await adapter.draw('u',plan)
  events.length=0
  const sorted=JSON.parse(JSON.stringify(undo,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).reverse()) : v))
  assert.equal((await adapter.undo([sorted])).kept,0)
  assert.deepEqual(calls,['150000','150000'])
  assert.deepEqual(events.slice(0,2),['同步','读元件'])
  assert.deepEqual(parts.map(p=>p.id),['old'])
  assert.deepEqual(wires.map(w=>w.id),['oldwire'])
})
test('改过的元件和合并线保留并计数，撤销未改动的线',async()=>{
  const {adapter,parts,wires}=canvas()
  const {undo}=await adapter.draw('u',{...plan,wires:[...plan.wires,{points:[[50,40],[70,40]],net:'GND'}]})
  parts.at(-1)!.x++
  wires.at(-1)!.net='自己改的'
  const result=await adapter.undo([undo])
  assert.equal(result.kept,2)
  assert.equal(result.raw.pages[0]!.parts.length,2)
  assert.deepEqual(wires.map(w=>w.net),['自己改的'])
})
test('学生续画导致导线再次换号，跨回合只保留并计数一次',async()=>{
  const {adapter,wires}=canvas()
  const a=await adapter.draw('u',plan)
  const b=await adapter.draw('u',{...plan,parts:[],wires:[{points:[[880,600],[880,620]],net:'PA5'}]})
  const edited=wires.at(-1)!
  edited.id='student'
  edited.line.push(920,620)
  assert.equal((await adapter.undo([a.undo,b.undo])).kept,1)
  assert.deepEqual(wires.map(w=>w.id),['oldwire','student'])
})
test('倒序撤销跟踪合并换号、元件替换，恢复位号、坐标、旋转、镜像和阻值',async()=>{
  const {adapter,parts,wires}=canvas()
  const original=structuredClone(parts[0])
  const first=await adapter.draw('u',{...plan,removeParts:['old']})
  const second=await adapter.draw('u',{...plan,removeParts:[first.undo.added[0]!.id],parts:[],
    wires:[{points:[[880,600],[880,620]],net:'PA5'}]})
  assert.deepEqual(second.undo.before,first.undo.after)
  assert.notEqual(second.undo.after[0]!.id,first.undo.after[0]!.id)
  const result=await adapter.undo([first.undo,second.undo])
  assert.equal(result.kept,0)
  assert.deepEqual(parts,[{...original,id:parts[0]!.id}])
  assert.deepEqual(wires.map(w=>w.id),['oldwire'])
})
test('替换后学生又改过元件时，不把旧元件恢复到同一位置',async()=>{
  const {adapter,parts}=canvas()
  Object.assign(parts[0]!,{x:900,y:600})
  const {undo}=await adapter.draw('u',{...plan,removeParts:['old']})
  parts[0]!.value='470Ω'
  assert.equal((await adapter.undo([undo])).kept,1)
  assert.deepEqual(parts.map(p=>p.value),['470Ω'])
})
test('顺序创建中途失败，坐标、连线、回读失败同次恢复',async()=>{
  for(const stage of ['create','pin','line','read','missingWire','missingPage','restore']){
    const {adapter,calls,events,parts,wires}=canvas(stage)
    const original=structuredClone(parts[0])
    const batch=stage==='create'?[resistor,{...resistor,x:500,designator:'R2'}]:[resistor]
    await assert.rejects(adapter.draw('u',{...plan,parts:batch,removeParts:['old'],removeWires:['oldwire']}),
      stage==='restore'?/恢复不完整/:/放置失败|坐标|画线失败|读取失败|导线回读不一致|没有读到示范所在页/)
    if(stage==='create') assert.ok(events.indexOf('开始 500')>events.indexOf('放好 900'))
    assert.deepEqual(calls,['150000'])
    assert.deepEqual(parts,[{...original,id:parts[0]!.id}])
    if(stage!=='restore') assert.deepEqual(wires.map(w=>w.net),['GND'])
  }
})

test('假画布会丢并发元件，三颗电容逐一放置、修改、核脚，撤销时也逐一恢复',async()=>{
  const api=canvas().eda.sch_PrimitiveComponent
  const create=(x:number)=>api.create(device,x,100,'',0,false)
  const [one,lost]=await Promise.all([create(100),create(200)])
  const modifying=api.modify(one.getState_PrimitiveId(),{designator:'C1'})
  const another=await create(300)
  await modifying
  for(const p of [lost,another]) await assert.rejects(api.modify(p.getState_PrimitiveId(),{designator:'C2'}),/丢失元件/)

  const {adapter,placements,parts}=canvas()
  const result=planGoal('decoupling',await adapter.readCircuit())
  assert.ok(result.ok)
  const {undo}=await adapter.draw('u',result.plan)
  assert.deepEqual(undo.added.map(p=>p.designator),['C1','C2','C3'])
  const xs=[150,250,350]
  assert.deepEqual(placements,xs.flatMap(x=>['create '+x,'modify '+x,'pins '+x]))
  const removed=await adapter.draw('u',{...plan,parts:[],wires:[],removeParts:undo.added.map(p=>p.id)})
  placements.length=0
  await adapter.undo([removed.undo])
  assert.deepEqual(placements,xs.flatMap(x=>['create '+x,'modify '+x,'pins '+x]))
  assert.deepEqual(parts.map(p=>p.designator),['R8','C1','C2','C3'])
})
test('恢复元件出错后仍尝试其余元件和所有导线，保留第一个错误，不返回布局',async()=>{
  const {adapter,parts,wires,eda}=canvas('pin')
  parts.unshift({...parts[0]!,id:'bad',designator:'R9',x:500})
  wires.push({id:'another',line:[10,30,40,30],net:'3V3'})
  const create=eda.sch_PrimitiveWire.create
  eda.sch_PrimitiveWire.create=(line,net)=>{
    if(net==='GND') throw Error('恢复地线失败')
    return create(line,net)
  }
  await assert.rejects(adapter.draw('u',{...plan,removeParts:['bad','old'],removeWires:['oldwire','another']}),
    {code:'PROCESS_ERROR',message:/恢复不完整：Error: 放置失败$/})
  assert.deepEqual(parts.map(p=>[p.designator,p.value]),[['R8','4k7']])
  assert.deepEqual(wires.map(w=>w.net),['3V3'])
})
test('恢复旧元件时即使属性相同，引脚变动也必须报恢复不完整',async()=>{
  const {adapter,eda,wires}=canvas()
  const api=eda.sch_PrimitiveComponent
  const read=api.getAllPinsByPrimitiveId
  api.getAllPinsByPrimitiveId=async id=>{
    const pins=await read(id)
    if(id==='old') pins[0]!.getState_Y=()=>195
    return pins
  }
  await assert.rejects(adapter.draw('u',{...plan,parts:[{...resistor,y:605}],removeParts:['old'],removeWires:['oldwire']}),
    {code:'PROCESS_ERROR',message:/恢复不完整：Error: R8 恢复后的引脚与原图不一致/})
  assert.deepEqual(wires.map(w=>w.net),['GND'])
})
test('旧版 LED 计划遇到新符号，完整恢复后返回实际布局，重读重画后 C 接地、A 悬空',async()=>{
  const {adapter,events}=canvas()
  const old={C72044:[{number:'1',name:'C',dx:20,dy:-8},{number:'2',name:'A',dx:-20,dy:-8}]}
  const raw=await adapter.readCircuit()
  const first=planGoal('led',raw,old)
  assert.ok(first.ok)
  assert.deepEqual(first.plan.wires,[{net:'GND',points:[[1020,592],[1040,592]]}])
  let layouts:PinLayouts={}
  await assert.rejects(adapter.draw('u',first.plan),(e:Error & {code:string;layouts:PinLayouts})=>{
    assert.equal(e.code,'PIN_LAYOUT')
    layouts=e.layouts
    assert.deepEqual(layouts,{C72044:[{number:'1',name:'A',dx:-20,dy:-5},{number:'2',name:'C',dx:20,dy:-5}]})
    return true
  })
  assert.ok(!events.includes('画线'))
  const restored=await adapter.readCircuit()
  assert.deepEqual(restored,raw)
  const retry=planGoal('led',restored,layouts)
  assert.ok(retry.ok)
  assert.deepEqual(retry.plan.wires,[{net:'GND',points:[[1020,595],[1040,595]]}])
  const graph=buildCircuit((await adapter.draw('u',retry.plan)).raw)
  assert.deepEqual(checkGoal('led',graph),{status:'pass'})
  const pins=graph.parts.find(p=>p.designator==='D1')!.pins
  assert.deepEqual(pins.map(q=>[q.number,q.name,graph.names(graph.net(q))]),[['1','A',[]],['2','C',['GND']]])
})
test('一次收齐脚名对调及坐标变化的全部器件，按立创编号返回并还原替换内容',async()=>{
  const {adapter,parts,wires}=canvas()
  const led={designator:'D1',lcsc:'C72044',x:1000,y:600,pins:[
    {number:'1',name:'C',x:980,y:595},{number:'2',name:'A',x:1020,y:595}
  ]}
  const original=structuredClone(parts[0])
  await assert.rejects(adapter.draw('u',{...plan,parts:[led,{...resistor,y:605}],removeParts:['old'],removeWires:['oldwire']}),{
    code:'PIN_LAYOUT',layouts:{
      C72044:[{number:'1',name:'A',dx:-20,dy:-5},{number:'2',name:'C',dx:20,dy:-5}],
      C23228:[{number:'1',name:'1',dx:-20,dy:0},{number:'2',name:'2',dx:20,dy:0}]
    }
  })
  assert.deepEqual(parts,[{...original,id:parts[0]!.id}])
  assert.deepEqual(wires,[{id:wires[0]!.id,line:[50,40,30,40],net:'GND'}])
})
test('写入前按新引脚和线端点取景，整图包括旧图元且不选中，视野失败照常画',async()=>{
  const {adapter,views,events}=canvas()
  await adapter.draw('u',plan)
  assert.deepEqual(views,[[710,1070,708,492]])
  events.length=0
  assert.deepEqual(await adapter.locate([],'a',true),{located:true})
  assert.deepEqual(events,['同步','读元件','清空选择','缩放'])
  assert.deepEqual(views[1],[-415,1365,880,-240])
  assert.equal((await canvas('zoom').adapter.draw('u',plan)).undo.added.length,1)
})
