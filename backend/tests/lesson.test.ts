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
    (d:typeof lesson)=>d.rounds[0]!.hello=' ',
    (d:typeof lesson)=>d.rounds[0]!.id=d.rounds[1]!.id,
    (d:typeof lesson)=>d.rounds[0]!.question.answer=3,
    (d:typeof lesson)=>d.rounds[0]!.match=2,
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

test('首次作答记录按时间排列，喜好和改选不记，问题卡不依赖最新报告',()=>{
  let s=initial()
  for(const index of [0,1,2]) s=reduce(s,{type:'choose',index,value:1})
  s=reduce(s,{type:'next'})
  assert.deepEqual(s.mistakes,[])
  for(const index of [1,0,2,3,4]){
    s=reduce(s,{type:'open',index})
    const {answer}=lesson.steps.modules[index]!
    for(const value of [index===1?1:answer,1-answer,answer,1-answer])
      s=reduce(s,{type:'choose',index,value})
  }
  assert.deepEqual(s.mistakes,[{id:'module:2',chosen:1}])
  s=reduce(s,{type:'next'})
  for(const r of lesson.rounds){
    s=reduce(s,{type:'intent',text:r.title})
    s=reduce(s,{type:'answer',value:r.id==='led'?2:r.question.answer})
    s=reduce(s,{type:'draw'})
    s=reduce(check(s,{status:'pass'}),{type:'next'})
  }
  const issue={id:'a',rule:'R01' as const,title:'灯',message:'',primitiveIds:[]}
  s=checked(s,{issues:[issue],at:1,warnings:0})
  s=reduce(reduce(s,{type:'open',index:0}),{type:'next'})
  for(const value of [1,0,1]) s=reduce(s,{type:'choose',index:0,value})
  s=reduce(reduce(s,{type:'next'}),{type:'fix'})
  s=checked(s,{issues:[],at:2,warnings:0})
  s=progress.parse(reduce(s,{type:'answer',value:0}))
  assert.deepEqual(s.mistakes,[{id:'module:2',chosen:1},{id:'round:led',chosen:2},
    {id:'card:R01',chosen:1},{id:'explain',chosen:0}])
  const list=view(s).archive.mistakes
  assert.deepEqual(list.map(m=>m.where),['看方案 · 主控模块','回合 4 · 放灯','弄懂原因 · R01','复检 · 解释你的设计'])
  assert.deepEqual(list.map(m=>m.why),[lesson.steps.modules[1]!.detail,lesson.rounds[3]!.question.right,
    lesson.steps.questions.R01.why,lesson.steps.explain.right])
  assert.deepEqual(list.map(m=>m.chosen),['导线','VDD','在电阻两端再接一根线','让芯片复位'])
  assert.deepEqual(list.map(m=>m.correct),['主控芯片','PA5','把电阻串进灯的支路','限制流过灯和引脚的电流'])
  assert.deepEqual(initial().mistakes,[])
})
test('旧进度补空错题，拒绝重复、未知题号、越界和正确选项',()=>{
  const old={...initial(),mistakes:undefined,firstCorrect:undefined}
  for(const version of [1,2]){
    const state=version===1 ? {...old,report:undefined} : old
    const file=JSON.stringify({version,projectId:'p',projectName:'',state})
    assert.deepEqual(saved.parse(JSON.parse(file)).state,initial())
  }
  const wrong={id:'module:2',chosen:1}
  for(const mistakes of [[wrong,wrong],[{...wrong,id:'need:1'}],[{...wrong,id:'card:R99'}],
    [{...wrong,chosen:2}],[{...wrong,chosen:0}],Array(31).fill(wrong)])
    assert.ok(!progress.safeParse({...initial(),mistakes}).success)
})
test('引导看已过回合，自由画图按实际通过项统计，掌握方式按示范、提示、独立排序',()=>{
  let s=start()
  assert.equal(view(s).archive.status,'new')
  s=reduce(check(reduce(draw(s),{type:'hint'}),{status:'pass'}),{type:'next'})
  assert.equal(view(s).archive.status,'learning')
  assert.deepEqual(view(s).archive.topics.map(t=>t.status),['learning','new','new','new'])
  const results=sketch().goals
  for(const goal of ['mcu','led','resistor','swd'] as const) results[goal]={status:'pass'}
  const free=progress.parse(reduce(s,{type:'free'},results))
  assert.deepEqual(free.mistakes,s.mistakes)
  const a=view(free).archive
  assert.equal(a.mastered,2)
  assert.deepEqual(a.topics.map(t=>t.status),['learning','mastered','new','mastered'])
  assert.deepEqual(a.topics.map(t=>t.method),[undefined,'independent',undefined,'independent'])
  s=progress.parse(reduce(free,{type:'guided'},results))
  assert.equal(view(s).archive.mastered,0)
  s=reduce(reduce(draw(s),{type:'demoed',round:1}),{type:'next'})
  s=check(draw(s),{status:'pass'})
  assert.equal(view(s).archive.topics[0]!.method,'demo')
  for(const goal of goals) results[goal]={status:'pass'}
  const all=progress.parse(reduce(s,{type:'free'},results))
  assert.equal(view(all).archive.mastered,4)
  assert.equal(view(all).archive.status,'mastered')
  assert.deepEqual(view(reduce(all,{type:'next'})).archive,view(all).archive)
})
test('切换模式重答，保留第一次答错的选项，第一次答对的题也不会误记',()=>{
  for(const value of [0,1]){
    const ask=reduce(start(),{type:'intent',text:'主控'})
    const first=reduce(ask,{type:'answer',value})
    const free=reduce(first,{type:'free'},sketch().goals)
    const again=reduce(reduce(free,{type:'guided'}),{type:'intent',text:'主控'})
    const last=reduce(again,{type:'answer',value:2})
    assert.equal(last.answer,2)
    assert.deepEqual(last.mistakes,first.mistakes)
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
test('三项选齐才显示摘要，只说明不同的选择，下一步不保留需求',()=>{
  let s=initial()
  for(const [index,value] of [1,0,1].entries()){
    assert.equal(view(s).summary,undefined)
    s=reduce(s,{type:'choose',index,value})
  }
  const summary=view(s).summary!
  assert.deepEqual(summary.items.map(v=>v.choice),['两盏','外接 3.3 V','串口'])
  assert.deepEqual(summary.items.map(v=>v.note),[lesson.steps.needs[0]!.note,undefined,lesson.steps.needs[2]!.note])
  assert.match(summary.message,/第一课先按一盏灯、外接 3.3 V、SWD 来做/)
  s=reduce(s,{type:'choose',index:0,value:0})
  assert.equal(view(s).summary!.items[0]!.note,undefined)
  assert.equal(view(s).cards[0]!.feedback,undefined)
  s=reduce(s,{type:'next'})
  assert.equal(view(s).summary,undefined)
  for(const [index,item] of lesson.steps.modules.entries()){
    s=reduce(s,{type:'open',index})
    assert.equal(view(s).cards[index]!.bom,undefined)
    s=reduce(s,{type:'choose',index,value:1-item.answer})
    const card=view(s).cards[index]!
    assert.deepEqual(card.bom,item.bom)
    assert.ok(card.feedback!.includes('「'+item.options[item.answer]+'」'))
    s=reduce(s,{type:'choose',index,value:item.answer})
    assert.ok(view(s).cards[index]!.correct && view(s).cards[index]!.feedback)
  }
  assert.equal(view(s).cards.flatMap(c=>c.bom!).length,8)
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
  assert.equal(view(s).round?.hello,lesson.rounds[s.round]!.hello)
  assert.equal(view(s).round?.question,undefined)
  for(const event of [{type:'draw'},{type:'intent',text:' '},{type:'intent',text:'x'.repeat(201)},{type:'next'},null])
    assert.equal(reduce(s,event),s)
  s=reduce(s,{type:'intent',text:'先玩一下'})
  assert.equal(view(s).round?.question?.feedback,undefined)
  assert.equal(view(s).round?.task,undefined)
  assert.equal(view(s).round?.card,undefined)
  assert.equal(view(s).round?.calculator,false)
  s=reduce(s,{type:'answer',value:1})
  assert.equal(reduce(s,{type:'answer',value:2}),s)
  assert.equal(s.phase,'watch')
  const q=lesson.rounds[s.round]!.question
  assert.equal(view(s).round?.question?.feedback,q.answer===1?q.right:q.wrong)
  const {card,calculator}=view(s).round!
  const r=lesson.rounds[s.round]!
  assert.equal(calculator,r.goal==='resistor')
  if(r.card){
    const {title,why,steps,source}=lesson.steps.questions[r.card]
    const {doc,name}=lesson.manuals[source!.manual]!
    assert.deepEqual(card,{title,why,steps,source:{...source,doc,name}})
  } else assert.equal(card,undefined)
  return reduce(s,{type:'draw'})
}
test('第一级提示不直接给阻值和网络名',()=>{
  for(const r of lesson.rounds) assert.doesNotMatch(r.hints[0]!,/Ω|GND|3V3|LED_A|\d+\s*(?:欧|nF)/i)
})
test('第 5 步按规则去重，旧存档恢复后答过的卡才有讲解，DRC 无手册',()=>{
  const issues=(['R01','DRC','R01','R04'] as const).map(rule=>({rule,id:rule,title:rule,message:'',primitiveIds:[]}))
  const state={...initial(),step:5,round:7,completed:Array(8).fill('independent'),choices:[null,0,1],
    report:{at:1,warnings:0,issues}}
  const old={version:2,projectId:'p',projectName:'板',state}
  const s=saved.parse(old).state
  assert.deepEqual(s,state)
  const cards=view(s).cards
  assert.equal(cards.length,3)
  const [first,drc,crystal]=cards
  assert.equal(first!.calculator,false)
  for(const field of ['why','steps','source','feedback'] as const) assert.equal(first![field],undefined)
  assert.equal(drc!.source,undefined)
  assert.equal(drc!.why,lesson.steps.questions.DRC.why)
  assert.equal(crystal!.source!.doc,lesson.manuals.hardware!.doc)
  assert.equal(crystal!.calculator,false)
  const answered=view(reduce(s,{type:'choose',index:0,value:1})).cards[0]!
  const q=lesson.steps.questions.R01
  assert.equal(answered.why,q.why)
  assert.deepEqual(answered.steps,q.steps)
  assert.ok(answered.feedback!.endsWith(q.detail))
  assert.equal(answered.calculator,true)
  assert.equal(answered.source!.page,64)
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
  assert.deepEqual(view(s).archive.topics.map(t=>t.method),['hinted','independent','independent','independent'])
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
