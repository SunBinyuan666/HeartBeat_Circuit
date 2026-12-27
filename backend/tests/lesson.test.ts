import assert from 'node:assert/strict'
import {test} from 'node:test'
import {saved} from '../src/lesson/protocol.ts'
import {EdaAdapter} from '../src/eda/adapter.ts'
import {readCircuit} from '../src/eda/scripts.ts'
import {ledCurrent} from '../src/lesson/calculator.ts'
import {lesson,schema} from '../src/lesson/content.ts'
import {goals} from '../src/lesson/goals.ts'
import {sketch} from '../src/lesson/sketch.ts'
import {checked,initial,progress,reduce,view} from '../src/lesson/engine.ts'

test('八回合配置和第一课内容严格校验',()=>{
  assert.deepEqual(lesson.rounds.map(r=>r.goal),goals)
  assert.deepEqual(lesson.topics.map(t=>[t.id,...t.rounds]),[
    ['power','mcu','power','decoupling'],['light','led','resistor'],['boot','boot0','reset'],['swd','swd']
  ])
  for (const mutate of [
    (d:typeof lesson)=>Reflect.deleteProperty(d,'topics'),
    (d:typeof lesson)=>d.topics.pop(),
    (d:typeof lesson)=>d.topics[0]!.summary=' ',
    (d:typeof lesson)=>d.topics[0]!.id=d.topics[1]!.id,
    (d:typeof lesson)=>d.topics[0]!.rounds.pop(),
    (d:typeof lesson)=>d.topics[0]!.rounds.push('swd'),
    (d:typeof lesson)=>d.topics[0]!.rounds[0]='led',
    (d:typeof lesson)=>d.topics[0]!.rounds[0]='unknown',
    (d:typeof lesson)=>d.archive.mastered=' ',
    (d:typeof lesson)=>d.rounds.pop(),
    (d:typeof lesson)=>d.rounds[0]!.watch=' ',
    (d:typeof lesson)=>d.rounds[0]!.id=d.rounds[1]!.id,
    (d:typeof lesson)=>d.rounds[0]!.question.answer=3,
    (d:typeof lesson)=>d.rounds[0]!.hints.pop(),
    (d:typeof lesson)=>Object.assign(d.rounds[1]!,{card:'R09'}),
    (d:typeof lesson)=>d.steps.needs[0]!.lesson=2,
    (d:typeof lesson)=>d.steps.needs[1]!.note=' ',
    (d:typeof lesson)=>d.steps.modules.pop(),
    (d:typeof lesson)=>d.steps.modules[0]!.answer=2,
    (d:typeof lesson)=>d.steps.modules[0]!.bom=[],
    (d:typeof lesson)=>d.steps.modules[0]!.bom[0]!.count=1.5,
    (d:typeof lesson)=>d.steps.modules[0]!.bom[0]!.lcsc='123',
    (d:typeof lesson)=>d.manuals.hardware!.url='https://www.st.com.invalid/file',
    (d:typeof lesson)=>d.manuals.datasheet!.url='http://www.st.com/file',
    (d:typeof lesson)=>d.manuals.hardware!.doc='',
    (d:typeof lesson)=>d.steps.questions.DRC.why='',
    (d:typeof lesson)=>d.steps.questions.R01.steps=[],
    (d:typeof lesson)=>d.steps.questions.R01.source!.page=0,
    (d:typeof lesson)=>d.steps.questions.R01.source!.page=1.5,
    (d:typeof lesson)=>d.steps.questions.R01.source!.manual='constructor',
    (d:typeof lesson)=>d.steps.questions.R01.source!.means='',
    (d:typeof lesson)=>delete d.steps.questions.R08.source,
    (d:typeof lesson)=>Object.assign(d.steps.questions.R01,{extra:1})
  ]) {
    const copy=structuredClone(lesson)
    mutate(copy)
    assert.equal(schema.safeParse(copy).success,false)
  }
})

test('引导看已过回合，自由画图按实际通过项统计，掌握方式按示范、提示、独立排序',()=>{
  let s=initial()
  assert.equal(view(s).archive.status,'new')
  s=reduce(check(reduce(s,{type:'hint'}),{status:'pass'}),{type:'next'})
  assert.equal(view(s).archive.status,'learning')
  assert.deepEqual(view(s).archive.topics.map(t=>t.status),['learning','new','new','new'])
  const results=sketch().goals
  for(const goal of ['mcu','led','resistor','swd'] as const) results[goal]={status:'pass'}
  const free=progress.parse(reduce(s,{type:'free'},results))
  assert.deepEqual(free.mistakes,s.mistakes)
  assert.deepEqual(free.work[0],{mode:'hinted',hints:1,passed:true})
  const a=view(free).archive
  assert.equal(a.mastered,2)
  assert.deepEqual(a.topics.map(t=>t.status),['learning','mastered','new','mastered'])
  assert.deepEqual(a.topics.map(t=>t.method),[undefined,'independent',undefined,'independent'])
  s=progress.parse(reduce(free,{type:'guided'},results))
  assert.equal(view(s).archive.mastered,0)
  s=reduce(reduce(s,{type:'demoed',round:1}),{type:'next'})
  s=check(s,{status:'pass'})
  assert.equal(view(s).archive.topics[0]!.method,'demo')
  for(const goal of goals) results[goal]={status:'pass'}
  const all=progress.parse(reduce(s,{type:'free'},results))
  assert.equal(view(all).archive.mastered,4)
  assert.equal(view(all).archive.status,'mastered')
  assert.deepEqual(view(reduce(all,{type:'next'})).archive,view(all).archive)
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
test('第一级提示不直接给阻值和网络名',()=>{
  for(const r of lesson.rounds) assert.doesNotMatch(r.hints[0]!,/Ω|GND|3V3|LED_A|\d+\s*(?:欧|nF)/i)
})
test('限流计算保留精度，教材中两处电流与显示一致',()=>{
  for(const [value,ohms] of [['680',680],[' ６８０Ω ',680],['680 欧',680],['1k',1000],['1kΩ',1000],['1.5 K',1500]] as const){
    const result=ledCurrent(value)
    assert.ok(result.ok)
    assert.equal(result.ohms,ohms)
    assert.equal(result.milliamps,1300/ohms)
    if(ohms===1000) assert.equal(result.milliamps.toFixed(2),'1.30')
  }
  const result=ledCurrent('680')
  assert.ok(result.ok)
  const current=result.milliamps.toFixed(2)
  assert.equal(current,'1.91')
  for(const q of [lesson.steps.questions.R01,lesson.steps.questions.R05])
    assert.ok(q.steps.some(line=>line.includes(current+' mA')))
})
test('限流计算拒绝无效输入，按原始电流分档，亮度不超界',()=>{
  for(const [value,message] of [['  ',/^先填一个阻值$/],['0Ω',/等于没装.*过大.*不能这样接/],
    ['-1k',/负/],['680abc',/数字/],['Infinity',/无穷大/],['∞',/无穷大/],['9'.repeat(400),/范围/]] as const){
    const result=ledCurrent(value)
    assert.ok(!result.ok)
    assert.match(result.message,message)
  }
  let level=1
  for(const [value,message] of [[100,/超出.*64 页 ±8 mA/],[162.49,/超出/],[162.5,/偏亮.*费电/],
    [1300/3.94,/偏亮/],[330,/合适/],[1300,/合适/],[1301,/偏暗/],[10000,/偏暗/]] as const){
    const result=ledCurrent(String(value))
    assert.ok(result.ok)
    assert.match(result.message,message)
    assert.ok(result.level>0 && result.level<=level)
    level=result.level
  }
})
function check(s:ReturnType<typeof initial>,result:unknown){
  const args={round:s.round,token:s.token+1}
  const pending=reduce(s,{type:'check',...args})
  assert.equal(pending.phase,'check')
  const event={type:'result',...args,result,quiet:false}
  assert.equal(reduce(pending,{...event,token:s.token}),pending)
  assert.equal(reduce(pending,{...event,round:s.round+1}),pending)
  return progress.parse(reduce(pending,event))
}
test('同题累计、换题重置、失败保留、未完成清零',()=>{
  let s=initial()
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

function finish(){
  let s=initial()
  for (let i=0;i<8;i++){
    const r=view(s).round!
    assert.equal(r.phase,'draw')
    assert.ok(r.canDemo && r.task && r.watch)
    assert.equal(r.quiz.answered,null)
    assert.equal(reduce(s,{type:'demoed',round:i+1}),s)
    s=check(s,{status:'pass'})
    assert.equal(view(s).round!.phase,'passed')
    s=progress.parse(reduce(s,{type:'next'}))
  }
  return s
}
const issues=(['R01','DRC','R01','R04'] as const).map(rule=>({rule,id:rule,title:rule,message:'',primitiveIds:[]}))
const report={at:1,warnings:0,issues}
test('不答题直接检查，按规则合并修复项，复查完成仍可补答',()=>{
  const done=finish()
  assert.equal(done.step,4)
  assert.equal(view(done).later.length,14)
  const fixes=progress.parse(checked(done,report))
  assert.deepEqual(fixes.seen,['R01','DRC','R04'])
  const [first,drc,crystal]=view(fixes).fixes
  assert.deepEqual(first!.issues,[0,2])
  assert.equal(first!.info.source!.page,64)
  assert.equal(drc!.info.source,undefined)
  assert.equal(crystal!.info.source!.doc,lesson.manuals.hardware!.doc)
  assert.equal(progress.parse(reduce(fixes,{type:'free'},sketch().goals)).step,3)
  const again=checked(fixes,{...report,issues:issues.slice(1,2)})
  assert.equal(again.message,'还剩 1 处')
  const completed=progress.parse(checked(again,{...report,issues:[]}))
  assert.equal(completed.step,8)
  assert.deepEqual(view(completed).fixes,[])
  assert.equal(view(completed).later.length,17)
  for(const state of [initial(),done,fixes,completed]){
    let s=state
    for(const [id,value] of [['module:2',1],['round:led',2],['card:R01',1],['explain',0],['pick:resistor',1]] as const){
      s=progress.parse(reduce(s,{type:'answer',id,value}))
      assert.equal(reduce(s,{type:'answer',id,value:0}),s)
      assert.equal(s.step,state.step)
      assert.equal(s.phase,state.phase)
    }
    assert.deepEqual(s.firstCorrect,['pick:resistor'])
    assert.deepEqual(view(s).archive.mistakes.map(m=>m.why),[lesson.steps.modules[1]!.detail,lesson.rounds[3]!.question.right,
      lesson.steps.questions.R01.why,lesson.steps.explain.right])
    if(s.step===6) assert.equal(view(s).fixes[0]!.quiz.answered!.feedback,lesson.steps.questions.R01.detail)
    if(s.step===8) assert.equal(view(s).later.length,12)
  }
})
test('自由画图按通过项推导稍后再学，选器件首次选项和反馈跨模式保留',()=>{
  const results=sketch().goals
  for(const goal of ['power','reset','led','resistor'] as const) results[goal]={status:'pass'}
  const s=reduce(initial(),{type:'free'},results)
  assert.deepEqual(view(s).later.map(q=>q.id),['round:power','round:led','pick:resistor','round:reset','module:1','module:3','module:5','explain'])
  const pick=reduce(s,{type:'focus',index:4},results)
  const q=view(pick).round!.quiz
  assert.equal(q.text,'PA5 和灯之间缺了谁？')
  assert.deepEqual(q.options,['电容','电阻','按键'])
  for (const value of [0,1,2]){
    const first=reduce(pick,{type:'answer',id:q.id,value})
    const again=reduce(first,{type:'answer',id:q.id,value:1})
    assert.deepEqual(view(again).round!.quiz.answered,{chosen:value,correct:value===1,answer:1,
      feedback:lesson.rounds[4]!.question[value===1?'right':'wrong']})
    assert.equal(view(again).later.length,7)
    assert.equal(reduce(again,{type:'guided'},results).mistakes,first.mistakes)
  }
})
test('拒绝未知题、无效选项、重复首次记录和伪造存档',()=>{
  const s=initial()
  for(const [id,value] of [['module:1',2],['round:resistor',1],['wrong',1],['explain',3]])
    assert.equal(reduce(s,{type:'answer',id,value}),s)
  for(const bad of [{firstCorrect:['unknown']},{firstCorrect:['module:2','module:2']},
    {mistakes:[{id:'pick:resistor',chosen:1}]},{step:8},{phase:'passed'},{free:true}])
    assert.ok(!progress.safeParse({...s,...bad}).success)
})

for(const version of [1,2]){
  for(const [step,phase,expected,clean=false] of [
    [1,'intent',3],[2,'intent',3],[3,'intent',3],[3,'ask',3],[3,'watch',3],
    [3,'draw',3],[3,'help',3],[3,'check',3],[3,'passed',3],
    [4,'intent',4,true],[4,'intent',4],[5,'intent',6],[6,'intent',6],
    [7,'intent',version===1?8:6],[7,'intent',8,true],[8,'intent',8,true]
  ] as const) test('迁移 v'+version+' 第 '+step+' 步 '+phase+(clean?' 无问题':''),()=>{
    const drawing=step===3 && ['draw','check','help','passed'].includes(phase)
    const scanned=step===4 && !clean
    const state={
      step,phase,round:step<3?0:step===3?1:7,free:false,work:[],
      choices:Array(step===1?3:step===2?5:scanned?4:step===5?3:0).fill(null),opened:[],scanned,
      intent:phase==='intent'?'':'接电源',answer:drawing || phase==='watch'||step===8?1:null,
      hints:drawing?2:0,demo:false,token:8,count:phase==='help'?3:0,problem:'',message:'',quiet:false,
      mode:drawing?'hinted':'independent',
      completed:step<3?[]:step===3?(phase==='passed'?['demo','hinted']:['demo']):Array(8).fill('demo'),
      mistakes:[{id:'module:2',chosen:1},{id:'round:resistor',chosen:2}],
      firstCorrect:['round:mcu'],
      ...(version===2 && {report:step<4 || step===4 && clean ? null : {...report,issues:clean?[]:issues}})
    }
    const data=saved.parse({version,projectName:'板',projectId:'a',state})
    assert.equal(data.version,3)
    assert.equal(data.state.step,expected)
    assert.equal(data.state.phase,drawing?phase:'draw')
    assert.equal(data.state.round,state.round)
    assert.equal(data.state.hints,state.hints)
    assert.deepEqual(data.state.completed,state.completed)
    assert.deepEqual(data.state.mistakes,[state.mistakes[0]])
    assert.deepEqual(data.state.firstCorrect,['round:mcu'])
    assert.deepEqual(data.state.seen,state.report?.issues.length?['R01','DRC','R04']:[])
    assert.ok(!('choices' in data.state || 'intent' in data.state || 'answer' in data.state))
  })
}
test('旧自由画图保留逐项提示，丢弃旧电阻题的答对记录',()=>{
  const work=goals.map((_,i)=>({mode:'hinted',passed:i===1,hints:1}))
  const state={step:3,phase:'draw',round:2,free:true,work,choices:[],opened:[],scanned:false,
    intent:'',answer:null,hints:1,demo:false,token:8,count:0,problem:'',message:'',quiet:false,
    mode:'hinted',completed:['hinted'],mistakes:[],firstCorrect:['round:resistor'],report:null}
  const data=saved.parse({version:2,projectName:'板',projectId:'a',state})
  assert.deepEqual(data.state.work,work)
  assert.deepEqual(data.state.firstCorrect,[])
})
