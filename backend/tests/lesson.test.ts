import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {EdaAdapter,type Parts} from '../src/eda/adapter.ts'
import {readParts} from '../src/eda/scripts.ts'
import {lesson,schema} from '../src/lesson/content.ts'
import {checkGoal,goals} from '../src/lesson/goals.ts'
import {initial,progress,reduce,view} from '../src/lesson/engine.ts'

test('八回合配置和示例内容严格校验',()=>{
  assert.deepEqual(lesson.rounds.map(r=>r.goal),goals)
  for (const mutate of [
    (d:typeof lesson)=>d.rounds.pop(),
    (d:typeof lesson)=>d.rounds[0]!.id=d.rounds[1]!.id,
    (d:typeof lesson)=>d.rounds[0]!.question.answer=3,
    (d:typeof lesson)=>d.rounds[0]!.match=2,
    (d:typeof lesson)=>d.rounds[0]!.hints.pop(),
    (d:typeof lesson)=>d.steps.modules.pop(),
    (d:typeof lesson)=>d.steps.modules[0]!.answer=2,
    (d:typeof lesson)=>Object.assign(d.steps.issues[0]!,{extra:1})
  ]) {
    const copy=structuredClone(lesson)
    mutate(copy)
    assert.equal(schema.safeParse(copy).success,false)
  }
})

test('读图不依赖当前页面，不保存，跳过图框，允许缺字段',async()=>{
  const run=new Function('eda','return (async()=>{'+readParts+'})()')
  const project={getCurrentProjectInfo:()=>({uuid:'p'})}
  assert.equal(await run({dmt_Project:{getCurrentProjectInfo:()=>undefined}}),null)
  assert.doesNotMatch(readParts,/getNetlist|save\(/)
  const data=await run({dmt_Project:project,
    sch_PrimitiveComponent:{getAll:(...args:unknown[])=>{
      assert.deepEqual(args,[undefined,true])
      return [{getState_ComponentType:()=>'sheet'},
        {getState_PrimitiveId:()=>'u',getState_Component:()=>({name:'U'}),getState_OtherProperty:()=>({Value:'x','Illumination Color':'红色'}),getState_Net:()=>'ignored'},
        {getState_ComponentType:()=>'Ground',getState_Net:()=>' GND ',getState_Component:()=>undefined}]
    }},
    sch_PrimitiveWire:{getAll:()=>['3V3','3V3','',undefined].map(n=>({getState_Net:()=>n}))}})
  assert.deepEqual(data,{projectId:'p',parts:[
    {primitiveId:'u',name:'U',type:null,value:'x',designator:null,led:true},
    {primitiveId:'',name:null,type:'Ground',value:null,designator:null,led:false}],nets:['3V3','GND']})
  await assert.rejects(new EdaAdapter('x',async<T>()=>null as T).readParts(),{code:'NO_PROJECT'})
})

type Component={props:Record<string,string>;pinInfoMap:Record<string,{net:string}>}
const fixture=JSON.parse(readFileSync(new URL('./fixtures/blink.jlceda.json',import.meta.url),'utf8'))
const components=Object.entries<Component>(fixture.components)
const blink:Parts={projectId:'p',parts:components.map(([primitiveId,{props:p}])=>({
  primitiveId,type:null,designator:p.Designator!,name:p.DeviceName!,value:p.Value??null,led:!!p['Illumination Color']
})),nets:[...new Set(components.flatMap(([,c])=>Object.values(c.pinInfoMap).map(p=>p.net).filter(Boolean)))]}
const empty:Parts={projectId:'p',parts:[],nets:[]}
for(const goal of goals)test(goal+' 点灯板与未完成',()=>{
  assert.equal(checkGoal(goal,blink).status,'pass')
  assert.equal(checkGoal(goal,empty).status,'incomplete')
})
test('不同位号、单位、型号与缺少的数量',()=>{
  const one=(designator:string,value:string):Parts=>({...empty,parts:[{primitiveId:'1',designator,value,type:null,name:null,led:false}]})
  for(const v of ['330','680Ω','680R','0.68k','1K'])assert.equal(checkGoal('resistor',one('R22',v)).status,'pass')
  assert.equal(checkGoal('boot0',one('R22','10kΩ')).status,'pass')
  assert.equal(checkGoal('led',one('D4','1N4148')).status,'incomplete')
  assert.equal(checkGoal('led',{...empty,parts:[{...one('D9','').parts[0]!,name:'KT-0603R',led:true}]}).status,'pass')
  for(const v of ['3V3','3.3V','+3V3','vcc3v3','vdd'])assert.equal(checkGoal('power',{...empty,nets:[v,'gnd']}).status,'pass')
  const parts=['100n','0.1µF'].flatMap(v=>one('C9',v).parts)
  assert.deepEqual(checkGoal('decoupling',{...empty,parts}),{status:'incomplete',message:'还差 1 个 100 nF 电容。'})
  for(const [goal,data,id] of [['mcu',one('U2','STM32F407'),'wrong_mcu'],['resistor',one('R3','4k7'),'r_value']] as const){
    const r=checkGoal(goal,data)
    assert.ok(r.status==='problem' && r.id===id)
    assert.deepEqual(r.primitiveIds,['1'])
  }
})

test('方案和问题卡的小问题给出对错，答错也能继续',()=>{
  let s=[0,1,2].reduce((s,index)=>reduce(s,{type:'choose',index,value:0}),initial())
  assert.equal(view(s).cards[0]!.feedback,undefined)
  s=reduce(reduce(s,{type:'next'}),{type:'open',index:0})
  assert.equal(view(s).cards[0]!.feedback,undefined)
  assert.match(view(reduce(s,{type:'choose',index:0,value:0})).cards[0]!.feedback!,/再想想.*不能/)
  assert.equal(view(reduce(s,{type:'choose',index:0,value:1})).cards[0]!.feedback,'答对了！')
})

function start(){
  let s=initial()
  for(const n of [3,5]){
    assert.equal(reduce(s,{type:'next'}),s)
    for(let index=0;index<n;index++){
      if(n===5){
        assert.equal(reduce(s,{type:'choose',index,value:1}),s)
        s=reduce(s,{type:'open',index})
      }
      s=reduce(s,{type:'choose',index,value:1})
    }
    s=reduce(s,{type:'next'})
  }
  return s
}
function draw(s=start()){
  assert.equal(view(s).round?.question,undefined)
  for(const event of [{type:'draw'},{type:'intent',text:' '},{type:'intent',text:'x'.repeat(201)},{type:'next'},null])
    assert.equal(reduce(s,event),s)
  s=reduce(s,{type:'intent',text:'先玩一下'})
  assert.equal(view(s).round?.question?.feedback,undefined)
  assert.equal(view(s).round?.task,undefined)
  s=reduce(s,{type:'answer',value:1})
  assert.equal(reduce(s,{type:'answer',value:2}),s)
  assert.equal(s.phase,'watch')
  return reduce(s,{type:'draw'})
}
function check(s:ReturnType<typeof initial>,result:unknown){
  const args={round:s.round,token:s.token+1}
  const pending=reduce(s,{type:'check',...args})
  assert.equal(pending.phase,'check')
  const event={type:'result',...args,result,quiet:false}
  assert.equal(reduce(pending,{...event,token:s.token}),pending)
  assert.equal(reduce(pending,{...event,round:s.round+1}),pending)
  return progress.parse(reduce(pending,event))
}
test('七步和八回合，提示按级显示，答案锁定',()=>{
  let s=start()
  for(let i=0;i<8;i++){
    assert.equal(s.round,i)
    s=draw(s)
    assert.equal(reduce(s,{type:'demo'}),s)
    if(!i){
      for(let n=1;n<=3;n++){
        s=reduce(s,{type:'hint'})
        assert.equal(view(s).round?.hints.length,n)
      }
      assert.equal(reduce(s,{type:'hint'}),s)
      assert.equal(reduce(s,{type:'demo'}).demo,true)
    }
    s=check(s,{status:'pass'})
    assert.equal(s.completed[i],i?'independent':'hinted')
    assert.match(s.message,/接线检查还没接入/)
    s=reduce(s,{type:'next'})
  }
  assert.equal(s.step,4)
  assert.equal(view(s).cards.length,0)
  s=reduce(s,{type:'scan'})
  for(const type of ['open','choose']){
    for(const index of [0,1]){
      assert.equal(reduce(s,{type:'next'}),s)
      s=reduce(s,type==='open'?{type,index}:{type,index,value:0})
    }
    s=reduce(s,{type:'next'})
  }
  assert.equal(view(reduce(reduce(s,{type:'fix'}),{type:'review'})).finished,true)
})
test('同题累计、换题重置、失败保留、未完成清零',()=>{
  let s=draw()
  for(const [id,count] of [['a',1],['a',2],['b',1],['b',2],['b',3]] as const){
    s=check(s,{status:'problem',id,message:id,primitiveIds:[]})
    assert.equal(s.count,count)
    s=check(s,null)
    assert.equal(s.count,count)
  }
  assert.equal(s.phase,'help')
  assert.ok(view(s).round?.canDemo)
  s=check(s,{status:'incomplete',message:'还差一个'})
  assert.equal(s.count,0)
  assert.equal(s.phase,'draw')
  assert.equal(s.mode,'hinted')
})
