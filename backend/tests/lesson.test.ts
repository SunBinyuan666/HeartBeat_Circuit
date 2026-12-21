import assert from 'node:assert/strict'
import {test} from 'node:test'
import {saved} from '../src/lesson/protocol.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {readCircuit} from '../src/eda/scripts.ts'
import {lesson,schema} from '../src/lesson/content.ts'
import {goals} from '../src/lesson/goals.ts'
import {checked,initial,progress,reduce,view} from '../src/lesson/engine.ts'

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
    (d:typeof lesson)=>Object.assign(d.steps.questions.R01,{extra:1})
  ]) {
    const copy=structuredClone(lesson)
    mutate(copy)
    assert.equal(schema.safeParse(copy).success,false)
  }
})

test('读图不依赖当前页面，不保存，允许缺字段',async()=>{
  const run=new Function('eda','return (async()=>{'+readCircuit+'})()')
  assert.doesNotMatch(readCircuit,/getNetlist|save\(/)
  const result=await run({
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'a'})},
    dmt_Schematic:{getAllSchematicPagesInfo:()=>[{}]},
    sch_Document:{getElementsInRegion:()=>({ok:true,value:[{type:'Component',primitiveId:'a'}]})},
    sch_SourcePrimitiveComponent:{get:()=>({ok:true,value:{pins:[]}})}
  })
  assert.equal(result.pages[0].parts[0].name,null)
  await assert.rejects(new EdaAdapter('x',async<T>()=>null as T).readCircuit(),{code:'NO_PROJECT'})
})

test('原理图和页的名称优先取页面信息，缺失才回退到标题栏',async()=>{
  const run=new Function('eda','return (async()=>{'+readCircuit+'})()')
  const titleBlockData={'@Page Name':{value:'旧页'},'@Schematic Name':{value:'旧图'}}
  const names:string[][]=[]
  await run({
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'a'})},
    dmt_Schematic:{getAllSchematicPagesInfo:()=>[
      {titleBlockData,parentSchematicName:'新图',parentSchematicUuid:'s',name:'新页'},
      {titleBlockData,parentSchematicUuid:'s'},{titleBlockData}
    ]},
    sch_Document:{getElementsInRegion:({schematicName,pageName}:Record<string,string>)=>{
      names.push([schematicName!,pageName!])
      return {ok:true,value:[]}
    }}
  })
  assert.deepEqual(names,[['新图','新页'],['新图','旧页'],['旧图','旧页']])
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
      assert.equal(reduce(s,{type:'demo'}),s)
    }
    s=check(s,{status:'pass'})
    assert.equal(s.completed[i],i?'independent':'hinted')
    assert.match(s.message,/元件和接线都对了！|型号也对！/)
    s=reduce(s,{type:'next'})
  }
  assert.equal(s.step,4)
  assert.equal(view(s).cards.length,0)
  const old={version:1,projectId:'a',projectName:'板',state:{...s,step:6,report:undefined}}
  assert.deepEqual(saved.parse(JSON.parse(JSON.stringify(old))).state,s)
  const clear={issues:[],warnings:0,at:1}
  const direct=progress.parse(checked(s,clear))
  assert.equal(view(direct).step,7)
  assert.equal(view(reduce(direct,{type:'answer',value:2})).finished,true)
  s=progress.parse(checked(s,{...clear,issues:['a','b','c'].map(id=>({
    id,rule:id==='a'?'R02':'DRC',message:'接线',primitiveIds:[],title:'问题'
  }))}))
  for(const type of ['open','choose']){
    for(const index of type==='open'?[0,1,2]:[0,1]){
      assert.equal(reduce(s,{type:'next'}),s)
      s=reduce(s,type==='open'?{type,index}:{type,index,value:0})
    }
    s=reduce(s,{type:'next'})
  }
  assert.equal(s.step,6)
  s=progress.parse(reduce(s,{type:'fix'}))
  assert.equal(reduce(s,{type:'review'}),s)
  s=progress.parse(checked(s,clear))
  assert.equal(view(progress.parse(reduce(s,{type:'answer',value:1}))).finished,true)
})
test('示范只接受当前绘图回合的完成事件，旧进度仍可读',()=>{
  const event={type:'demoed',round:0}
  const s=draw()
  for(const state of [initial(),start(),reduce(s,{type:'check',round:0,token:1})]){
    assert.equal(reduce(state,event),state)
    assert.ok(!view(state).round?.canDemo)
  }
  const {report,...old}=reduce(s,{type:'hint'})
  const resumed=saved.parse({version:1,projectId:'a',projectName:'板',state:{...old,demo:true}}).state
  assert.equal(resumed.demo,true)
  for(const state of [s,resumed,progress.parse({...resumed,phase:'help',count:3})]){
    assert.equal(view(state).round?.canDemo,true)
    assert.equal(reduce(state,{type:'demo'}),state)
    assert.equal(reduce(state,{...event,round:1}),state)
    const done=progress.parse(reduce(state,event))
    assert.equal(done.phase,'passed')
    assert.equal(done.mode,'demo')
    assert.equal(done.message,'示范完成，元件和接线都对了！')
    assert.equal(view(done).round?.canDemo,false)
    assert.equal(reduce(done,event),done)
    assert.equal(view(progress.parse(reduce(done,{type:'next'}))).completed[0]?.mode,'demo')
  }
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
