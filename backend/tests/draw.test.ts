import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {createCli} from '../src/eda/cli.ts'
import type {Plan} from '../src/lesson/plan.ts'

const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
const device={uuid:'r',libraryUuid:'lib'}
const resistor={lcsc:'C23228',designator:'R1',x:900,y:600,pins:[{number:'1',x:880,y:600},{number:'2',x:920,y:600}]}
const plan:Plan={pageId:'a',parts:[resistor],removeParts:[],removeWires:[],wires:[{points:[[880,600],[860,600]],net:'PA5'}]}

function canvas(fail=''){
  const calls:string[]=[],events:string[]=[]
  const views:number[][]=[]
  let next=0,active='pcb'
  const parts=[{id:'old',designator:'R8',x:100,y:200,rotation:90,mirror:true,device,value:'4k7'}]
  const wires=[{id:'oldwire',line:[50,40,30,40],net:'GND'}]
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
        if (fail==='order') events.push('缩放')
        return true
      },
      openDocument:(id:string)=>{events.push('打开 '+id);return id},
      waitForDocumentReady:(id:string)=>{active=id;return true}
    },
    lib_Device:{getByLcscIds:()=>[{...device,uuid:'other',otherProperty:{'Supplier Part':'C232280'}},
      {...device,otherProperty:{'Supplier Part':'C23228'}}]},
    sch_Document:{
      waitForAllDocsConsistent:()=>({ok:true}),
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
    sch_SourcePrimitiveComponent:{get:({primitiveId}:{primitiveId:string})=>({ok:true,value:{
      designator:parts.find(p=>p.id===primitiveId)!.designator,pins:[]
    }})},
    sch_PrimitiveComponent:{
      getAll:()=>parts.map(state),delete:remove(parts),
      create:async(d:typeof device,x:number,y:number,_unit:string,rotation:number,mirror:boolean)=>{
        assert.deepEqual(d,device)
        events.push('开始 '+x)
        if(x===500) throw Error('放置失败')
        await new Promise(resolve=>setTimeout(resolve,5))
        const p={id:'p'+next++,x,y,rotation,mirror,device:d,designator:'',value:'680Ω'}
        events.push('放好 '+x)
        parts.push(p)
        return state(p)
      },
      modify:(id:string,props:{designator:string;otherProperty?:{Value:string}})=>{
        const p=parts.find(p=>p.id===id)!
        p.designator=props.designator
        if(props.otherProperty) p.value=props.otherProperty.Value
        return true
      },
      getAllPinsByPrimitiveId:()=>resistor.pins.map(q=>({
        getState_PinNumber:()=>Number(q.number),getState_X:()=>q.x,getState_Y:()=>fail==='pin'?0:q.y
      }))
    },
    sch_PrimitiveWire:{
      getAll:()=>wires.map(wire),delete:remove(wires),
      create:(line:number[],net:string)=>{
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
  const cli=createCli({run:async(_,args,code)=>{
    calls.push(args.at(-1)!)
    const input=JSON.parse(args[args.indexOf('--args')+1]!)
    assert.doesNotMatch(code,/getNetlist|\.save\(|Source\w+\.add\(/)
    const value=await new AsyncFunction('eda','__CLI__',code)(eda,{args:input})
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  return {views,adapter:new EdaAdapter('s',cli),parts,wires,events,calls}
}

test('单次调用切页、匹配器件和回读，空标题栏按原理图只查一次',async()=>{
  const {adapter,calls,events}=canvas()
  const {raw,undo}=await adapter.draw('u',plan)
  assert.deepEqual(calls,['45000'])
  assert.deepEqual(events,['打开 a','开始 900','放好 900','sch'])
  assert.deepEqual(raw.pages.map(p=>p.id),['a','b'])
  assert.equal(raw.pages[0]!.parts.at(-1)?.designator,'R1')
  assert.deepEqual(undo.before,[])
  assert.equal(undo.after.length,1)
  assert.deepEqual((await adapter.readCircuit()),raw)
  await assert.rejects(adapter.draw('wrong',plan),/工程已切换/)
  await assert.rejects(adapter.undo([undo,{...undo,projectId:'wrong'}]),/工程已切换/)
  await assert.rejects(adapter.draw('u',{...plan,parts:[{...resistor,lcsc:'C23'}]}),/器件库/)
})
test('撤销数据经 JSON 往返、字段重排后仍能识别未改图元',async()=>{
  const {adapter,parts,wires}=canvas()
  const {undo}=await adapter.draw('u',plan)
  const sorted=JSON.parse(JSON.stringify(undo,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).reverse()) : v))
  assert.equal((await adapter.undo([sorted])).kept,0)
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
test('创建失败等全部落定再清理，坐标、连线、回读失败同次恢复',async()=>{
  for(const stage of ['parallel','pin','line','read','missingWire','missingPage','restore']){
    const {adapter,calls,events,parts,wires}=canvas(stage)
    const original=structuredClone(parts[0])
    const batch=stage==='parallel'?[resistor,{...resistor,x:500,designator:'R2'}]:[resistor]
    await assert.rejects(adapter.draw('u',{...plan,parts:batch,removeParts:['old'],removeWires:['oldwire']}),
      stage==='restore'?/恢复不完整/:/放置失败|坐标|画线失败|读取失败|导线回读不一致|没有读到示范所在页/)
    if(stage==='parallel') assert.ok(events.indexOf('开始 500')<events.indexOf('放好 900'))
    assert.deepEqual(calls,['45000'])
    assert.deepEqual(parts,[{...original,id:parts[0]!.id}])
    if(stage!=='restore') assert.deepEqual(wires.map(w=>w.net),['GND'])
  }
})

test('写入前按新引脚和线端点取景，整图包括旧图元且不选中，视野失败照常画',async()=>{
  const {adapter,views,events}=canvas('order')
  await adapter.draw('u',plan)
  assert.deepEqual(views,[[710,1070,708,492]])
  assert.ok(events.indexOf('缩放')<events.indexOf('开始 900'))
  assert.deepEqual(await adapter.locate([],'a',true),{located:true})
  assert.deepEqual(events.slice(-2),['清空选择','缩放'])
  assert.deepEqual(views[1],[-415,1365,880,-240])
  assert.equal((await canvas('zoom').adapter.draw('u',plan)).undo.added.length,1)
})
