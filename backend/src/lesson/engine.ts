import { z } from 'zod'
import { lesson, rule } from './content.ts'
import type { Result } from './goals.ts'

const {steps,rounds} = lesson
const index = z.int().nonnegative()
const round = index.max(7)
export const action = z.discriminatedUnion('type',[
  z.strictObject({type:z.enum(['next','scan','demo','hint','review','free','guided'])}),
  z.strictObject({type:z.literal('focus'),index:round}),
  z.strictObject({type:z.literal('answer'),id:z.string(),value:index.max(2)})
])
const result = z.discriminatedUnion('status',[
  z.strictObject({status:z.literal('pass')}),
  z.strictObject({status:z.literal('incomplete'),message:z.string()}),
  z.strictObject({status:z.literal('problem'),id:z.string().min(1),message:z.string(),primitiveIds:z.array(z.string())})
])
const eventSchema = z.union([action,
  z.strictObject({type:z.literal('demoed'),round}),
  z.strictObject({type:z.literal('check'),round,token:index}),
  z.strictObject({type:z.literal('result'),round,token:index,result:result.nullable(),quiet:z.boolean()})
])
export type Action = z.infer<typeof action>
const mode = z.enum(['independent','hinted','demo'])
const report = z.strictObject({
  at:index,warnings:index,issues:z.array(z.strictObject({
    rule,id:z.string(),title:z.string(),message:z.string(),primitiveIds:z.array(z.string())
  }))
})
export type Report = z.infer<typeof report>
function reportRules(r:Report|null) {
  return [...new Set(r?.issues.map(i=>i.rule))]
}
export type Rule = z.infer<typeof rule>
export type Quiz = {id:string;where:string;text:string;options:string[];
  answered:null|{chosen:number;answer:number;correct:boolean;feedback:string}}
type Question = Omit<Quiz,'id'|'answered'> & {answer:number;why:string;right:string;wrong:string}
export const quizzes = new Map<string,Question>()
const roundId=(id:string)=>id==='resistor'?'pick:resistor':'round:'+id
for (const [i,c] of steps.modules.entries())
  quizzes.set('module:'+(i+1),{...c,where:'看方案 · '+c.title+'模块',why:c.detail,right:c.detail,wrong:c.detail})
for (const [i,r] of rounds.entries())
  quizzes.set(roundId(r.id),{...r.question,where:'回合 '+(i+1)+' · '+r.title,
    why:r.question.right.replace(/^(对喽|对|没错|是的)[，！]/,'')})
for (const [id,c] of Object.entries(steps.questions))
  quizzes.set('card:'+id,{...c,where:'弄懂原因 · '+id,right:c.detail,wrong:c.detail})
quizzes.set('explain',{...steps.explain,where:'复检 · 解释你的设计',why:steps.explain.right})

const quizId=z.string().refine(id=>quizzes.has(id))
const mistake=z.strictObject({id:quizId,chosen:index.max(2)}).refine(({id,chosen})=>{
  const q=quizzes.get(id)
  return q && chosen<q.options.length && chosen!==q.answer
})
export const fields = {
  round,hints:index.max(3),token:index,count:index,problem:z.string(),message:z.string(),quiet:z.boolean(),
  mode,completed:z.array(mode).max(8),free:z.boolean(),
  work:z.array(z.strictObject({mode,hints:index.max(3),passed:z.boolean()})).refine(items=>!items.length || items.length===8),
  report:report.nullable()
}
export const progress = z.strictObject({
  ...fields,step:z.literal([3,4,6,8]),phase:z.enum(['draw','check','help','passed']),
  mistakes:z.array(mistake),firstCorrect:z.array(quizId),seen:z.array(rule)
}).refine(s=>{
  const answered=[...s.firstCorrect,...s.mistakes.map(m=>m.id)]
  if (new Set(answered).size!==answered.length || new Set(s.seen).size!==s.seen.length) return false
  if (reportRules(s.report).some(id=>!s.seen.includes(id))) return false
  if (s.step!==3) return !s.free && s.phase==='draw' && s.round===7 && s.completed.length===8 &&
    (s.step===4 || (s.step===8 ? !s.report?.issues.length : !s.report || !!s.report.issues.length))
  if (s.report || s.phase==='help' && s.count<3 || s.hints && s.mode==='independent') return false
  if (s.free) {
    const item=s.work[s.round]
    const done=s.work.filter(v=>v.passed)
    return !!item && item.mode===s.mode && item.hints===s.hints && (s.phase==='passed')===(done.length===8) &&
      s.completed.length===done.length && done.every((v,i)=>s.completed[i]===v.mode)
  }
  return s.completed.length===s.round+Number(s.phase==='passed') &&
    (s.phase!=='passed' || s.mode===s.completed[s.round])
})
export type State = z.infer<typeof progress>
export function initial():State {
  return {free:false,work:[],report:null,step:3,round:0,phase:'draw',hints:0,token:0,count:0,
    problem:'',message:'',quiet:false,mode:'independent',completed:[],mistakes:[],firstCorrect:[],seen:[]}
}
export function answerHistory(s:State) {
  return {mistakes:s.mistakes,firstCorrect:s.firstCorrect,seen:s.seen}
}
function advance(s:State,step:State['step'],round=s.round):State {
  // 引导中用过的提示，在切到自由画图重新关注这一项时也要保留。
  const work=s.step===3 && !s.free && s.phase==='passed' ? rounds.map((_,i)=>({
    mode:s.completed[i] ?? s.work[i]?.mode ?? 'independent',
    hints:i===s.round ? s.hints : s.work[i]?.hints ?? 0,
    passed:!!s.completed[i] || !!s.work[i]?.passed
  })) : s.work
  const item=work[round]
  return {...initial(),step,round,completed:s.completed,token:s.token,...answerHistory(s),work,
    mode:item?.mode ?? s.completed[round] ?? 'independent',hints:item?.hints ?? 0}
}
export function checked(s:State,report:Report):State {
  const n=report.issues.length
  return {...advance(s,n?6:8,7),report,seen:[...new Set([...s.seen,...reportRules(report)])],
    message:n && s.step===6 ? '还剩 '+n+' 处' : ''}
}
export function drawing(s:State) {
  return s.step===3 && (s.phase==='draw' || s.phase==='help')
}
type Results = Record<typeof rounds[number]['goal'],Result>

export function refreshFree(s:State,results:Results,check=false,quiet=false):State {
  const work:State['work']=rounds.map(({goal},i)=>({
    mode:(!s.free && s.completed[i]) || (i===s.round ? s.mode : s.work[i]?.mode) || 'independent',
    hints:i===s.round ? s.hints : s.work[i]?.hints ?? 0,
    passed:results[goal].status==='pass'
  }))
  const current=work[s.round]!
  const r=results[rounds[s.round]!.goal]
  const problem=r.status==='problem'?r.id:''
  const count=(!problem || problem!==s.problem ? 0 : s.count)+Number(check && !!problem)
  if (count>=3 && current.mode==='independent') current.mode='hinted'
  const completed=work.filter(v=>v.passed).map(v=>v.mode)
  const all=completed.length===8
  const other=Object.values(results).find(v=>v.status==='problem')
  const message=all ? '八项都画对了，咱们再一起看看整张图吧。' :
    r.status!=='pass' ? r.message : '这一项画对了。'+(other?.message ?? '看看清单，接下来想画哪一项？')
  return {...s,free:true,work,completed,mode:current.mode,problem,count,message,
    phase:all?'passed':count>=3?'help':'draw',quiet:quiet && !all}
}

function finishCheck(s:State,r:Result|null,quiet:boolean):State {
  if (!r) return {...s,phase:s.count>=3?'help':'draw',quiet:false,message:'这次没读到图，稍后再试'}
  if (r.status==='pass') return {...s,phase:'passed',problem:'',count:0,completed:[...s.completed,s.mode],
    message:s.round ? '元件和接线都对了！' : '型号也对！',quiet:false}
  const problem = r.status==='problem' ? r.id : ''
  const count = !problem ? 0 : s.problem===problem ? s.count+1 : 1
  return {...s,problem,count,quiet,message:r.message,phase:count>=3?'help':'draw',
    mode:count>=3 && s.mode==='independent'?'hinted':s.mode}
}
export function ahead(s:State):State {
  return {...finishCheck(s,{status:'pass'},false),message:'这一步你已经提前画好了'}
}
// 切回引导、撤销示范后可能再次遇到同一题，首次答对也要记住。
function record(s:State,id:string,chosen:number):State {
  const q=quizzes.get(id)
  if (!q || chosen>=q.options.length || s.firstCorrect.includes(id) || s.mistakes.some(m=>m.id===id)) return s
  return chosen===q.answer
    ? {...s,firstCorrect:[...s.firstCorrect,id]}
    : {...s,mistakes:[...s.mistakes,{id,chosen}]}
}
export function reduce(s:State,event:unknown,results?:Results):State {
  const e = eventSchema.safeParse(event).data
  if (!e) return s
  if (e.type==='answer') return record(s,e.id,e.value)
  if (e.type==='free' && (s.step===3 || s.step===6) && !s.free && results && s.phase!=='check')
    return refreshFree({...s,step:3,report:null},results)
  if (s.step!==3) return s
  switch (e.type) {
    case 'focus': if (s.free && results && s.phase!=='check' && e.index!==s.round) {
      const item=s.work[e.index]!
      return refreshFree({...s,round:e.index,mode:item.mode,hints:item.hints,count:0},results)
    }
      break
    case 'guided': if (s.free && s.phase!=='check') {
      if (results) s=refreshFree(s,results)
      const first=s.work.findIndex(v=>!v.passed)
      if (first<0) return {...advance(s,3,7),phase:'passed',message:s.message}
      return {...advance(s,3,first),completed:s.work.slice(0,first).map(v=>v.mode)}
    }
      break
    case 'hint': if (drawing(s) && s.hints<3 && !(s.free && s.work[s.round]?.passed)) {
      const next:State={...s,hints:s.hints+1,mode:s.mode==='demo'?'demo':'hinted'}
      if (s.free) next.work=s.work.with(s.round,{mode:next.mode,hints:next.hints,passed:false})
      return next
    }
      break
    case 'demoed': if (drawing(s) && e.round===s.round) {
      if (s.free) return results ? refreshFree({...s,mode:'demo'},results) : s
      return {...s,phase:'passed',problem:'',count:0,mode:'demo',completed:[...s.completed,'demo'],quiet:false,message:'示范完成，元件和接线都对了！'}
    }
      break
    case 'check': if (drawing(s) && e.round===s.round && e.token>s.token) return {...s,phase:'check',token:e.token}
      break
    case 'result': if (s.phase==='check' && e.round===s.round && e.token===s.token) {
      if (s.free && e.result) return results ? refreshFree(s,results,true,e.quiet) : s
      return finishCheck(s,e.result,e.quiet)
    }
      break
    case 'next': if (s.phase==='passed') return s.free || s.round===7 ? advance(s,4,7) : advance(s,3,s.round+1)
  }
  return s
}

function explanation(id:z.infer<typeof rule>) {
  const {title,why,steps:list,source} = steps.questions[id]
  if (!source) return {title,why,steps:list,source:undefined}
  const {doc,name} = lesson.manuals[source.manual]!
  return {title,why,steps:list,source:{...source,doc,name}}
}
function archive(s:State) {
  const items=rounds.map(({id,title},i)=>({
    id,title,number:i+1,mode:s.free ? (s.work[i]?.passed ? s.work[i].mode : undefined) : s.completed[i]
  }))
  const completed=items.flatMap(({title,number,mode})=>mode ? [{title,number,mode}] : [])
  const topics=lesson.topics.map(({rounds:ids,...topic})=>{
    const members=ids.map(id=>items.find(r=>r.id===id)!)
    const modes=members.map(r=>r.mode)
    const status=!modes.some(Boolean) ? 'new' : modes.includes(undefined) ? 'learning' : 'mastered'
    const method=status!=='mastered' ? undefined :
      modes.includes('demo') ? 'demo' : modes.includes('hinted') ? 'hinted' : 'independent'
    return {...topic,rounds:members,status,method} as const
  })
  const mastered=topics.filter(t=>t.status==='mastered').length
  const status=mastered===topics.length ? 'mastered' : completed.length ? 'learning' : 'new'
  const mistakes=s.mistakes.map(({id,chosen})=>{
    const {where,text,options,answer,why}=quizzes.get(id)!
    return {id,where,text,chosen:options[chosen]!,correct:options[answer]!,why}
  })
  return {completed,archive:{topics,mastered,status,message:lesson.archive[status],mistakes} as const}
}
export type Explanation = ReturnType<typeof explanation>
const modules = ['power','mcu','reset','swd','led']
export function view(s:State) {
  function quiz(id:string):Quiz {
    const {where,text,options,answer,right,wrong}=quizzes.get(id)!
    const correct=s.firstCorrect.includes(id)
    const chosen=correct ? answer : s.mistakes.find(m=>m.id===id)?.chosen
    return {id,where,text,options,answered:chosen===undefined ? null :
      {chosen,answer,correct,feedback:correct?right:wrong}}
  }
  const summary=archive(s)
  const done=summary.completed.map(({number})=>rounds[number-1]!)
  const past=[
    ...done.map(r=>roundId(r.id)),
    ...modules.flatMap((goal,i)=>done.some(r=>r.goal===goal)?['module:'+(i+1)]:[]),
    ...(done.some(r=>r.goal==='resistor')?['explain']:[]),
    ...s.seen.map(id=>'card:'+id)
  ].map(quiz)
  const fixes=s.step===6 ? reportRules(s.report).map(rule=>({
    rule,title:steps.questions[rule].title,info:explanation(rule),quiz:quiz('card:'+rule),
    issues:s.report!.issues.flatMap((issue,i)=>issue.rule===rule?[i]:[])
  })) : []
  const r=rounds[s.round]!
  const focusPassed=s.free && !!s.work[s.round]?.passed
  return {
    free:s.free,step:s.step,finished:s.step===8,message:s.message,report:s.report,...summary,fixes,
    later:past.filter(q=>!q.answered),
    // 答完的题也要能继续看反馈，所以单独给出全部可回顾的题。
    quizzes:[...past,...(s.step===3 ? [quiz(roundId(r.id))] : []),...fixes.map(f=>f.quiz)],
    round:s.step===3 ? {
      id:r.id,number:s.round+1,goal:r.goal,title:r.title,task:r.task,watch:r.watch,phase:s.phase,
      quiz:quiz(roundId(r.id)),card:r.card ? explanation(r.card) : undefined,
      hints:r.hints.slice(0,s.hints),help:s.phase==='help'?r.hints[0]:undefined,
      focusPassed,canDemo:drawing(s) && !focusPassed,drawing:drawing(s),problem:s.problem,
      message:s.phase==='check'?'正在看你画…':s.message,quiet:s.quiet && drawing(s),
      praise:s.phase==='passed' && !s.free?r.praise:undefined
    } : null
  }
}
