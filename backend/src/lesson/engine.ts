import { z } from 'zod'
import { lesson, rule } from './content.ts'
import type { Result } from './goals.ts'

const {steps,rounds} = lesson
const index = z.int().nonnegative()
const choice = index.max(1)
const round = index.max(7)
const intent = z.string().max(200).trim().min(1)
export const action = z.discriminatedUnion('type',[
  z.strictObject({type:z.enum(['next','scan','demo','hint','draw','fix','review','free','guided'])}),
  z.strictObject({type:z.literal('focus'),index:round}),
  z.strictObject({type:z.literal('open'),index}),
  z.strictObject({type:z.literal('choose'),index,value:choice}),
  z.strictObject({type:z.literal('intent'),text:intent}),
  z.strictObject({type:z.literal('answer'),value:index.max(2)})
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
function topics(r:Report|null) {
  return [...new Set(r?.issues.map(i=>i.rule))]
}
export const legacy = z.strictObject({
  step:z.int().min(1).max(8),round,phase:z.enum(['intent','ask','watch','draw','check','help','passed']),
  choices:z.array(choice.nullable()),opened:z.array(index),scanned:z.boolean(),
  intent:z.string().max(200),answer:index.max(2).nullable(),hints:index.max(3),demo:z.boolean(),
  token:index,count:index,problem:z.string(),message:z.string(),quiet:z.boolean(),
  mode,completed:z.array(mode).max(8),
  free:z.boolean().default(false),
  work:z.array(z.strictObject({mode,hints:index.max(3),passed:z.boolean()})).refine(items=>!items.length || items.length===8).default([])
})
export const progress = legacy.extend({report:report.nullable()}).refine(s=>{
  const count = s.report?.issues.length ?? 0
  const size = [0,3,5,0,count,topics(s.report).length,0,0,0][s.step]!
  if (s.step<4 && s.report || s.step>4 && !s.report) return false
  if (s.step===4 && s.scanned!==!!s.report || s.step>=4 && s.step<=6 && s.report && !count) return false
  if (s.step===8 && (count || s.answer===null) || s.step===7 && s.answer!==null) return false
  if (s.step!==3 && (s.phase!=='intent' || s.round!==(s.step<3?0:7))) return false
  if (s.scanned && s.step!==4 || s.opened.length && s.step!==2 && !s.scanned) return false
  if (s.step===2 && s.choices.some((v,i)=>v!==null && !s.opened.includes(i))) return false
  if (s.phase==='help' && s.count<3 || s.hints && s.mode==='independent') return false
  if (s.choices.length!==size || !s.opened.every(i=>i<size) || new Set(s.opened).size!==s.opened.length) return false
  if (s.free) {
    const item=s.work[s.round]
    const done=s.work.filter(v=>v.passed)
    return s.step===3 && !!item && !s.intent && s.answer===null && item.mode===s.mode && item.hints===s.hints &&
      ['draw','check','help','passed'].includes(s.phase) && (s.phase==='passed')===(done.length===8) &&
      s.completed.length===done.length && done.every((v,i)=>s.completed[i]===v.mode)
  }
  if (s.mode==='demo' && s.phase!=='passed' && s.work[s.round]?.mode!=='demo') return false
  if (s.completed.length!==(s.step<3 ? 0 : s.step>3 ? 8 : s.round+Number(s.phase==='passed'))) return false
  if (s.step!==3) return true
  if (s.phase==='passed' && s.mode!==s.completed[s.round]) return false
  if (s.phase==='passed' && !s.intent) return s.round===7 && s.answer===null && s.work.every(v=>v.passed) && s.work.length===8
  return (s.phase==='intent')===!s.intent && (s.answer===null)===['intent','ask'].includes(s.phase)
})
export type State = z.infer<typeof progress>
export function initial():State {
  return {free:false,work:[],report:null,step:1,round:0,phase:'intent',choices:[null,null,null],opened:[],scanned:false,
    intent:'',answer:null,hints:0,demo:false,token:0,count:0,problem:'',message:'',quiet:false,
    mode:'independent',completed:[]}
}
function advance(s:State,step:number,round=s.round):State {
  const size = step===2 ? 5 : step===5 ? topics(s.report).length : 0
  const work=step===3 ? s.work : []
  const item=work[round]
  return {...initial(),report:s.report,step,round,choices:Array(size).fill(null),completed:s.completed,token:s.token,
    work,mode:item?.mode ?? 'independent',hints:item?.hints ?? 0}
}
export function checked(s:State,report:Report):State {
  if (!report.issues.length) return {...advance(s,7),report}
  if (s.step===7) return {...advance(s,6),report,message:'还剩 '+report.issues.length+' 处'}
  return {...advance(s,4),report,scanned:true,choices:report.issues.map(()=>null)}
}
function ready(s:State) {
  return s.step===4 ? s.scanned && s.opened.length===s.choices.length :
    [1,2,5].includes(s.step) && !s.choices.includes(null)
}
export function drawing(s:State) {
  return s.step===3 && (s.phase==='draw' || s.phase==='help')
}
type Results = Record<typeof rounds[number]['goal'],Result>

// 自由画图按项记使用过的帮助。只有正式检查才累计同一问题的次数。
export function refreshFree(s:State,results:Results,check=false,quiet=false):State {
  const work:State['work']=rounds.map(({goal},i)=>({
    mode:i===s.round ? s.mode : (!s.free && s.completed[i]) || s.work[i]?.mode || 'independent',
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
  return {...s,free:true,intent:'',answer:null,work,completed,mode:current.mode,problem,count,message,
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
export function reduce(s:State,event:unknown,results?:Results):State {
  const e = eventSchema.safeParse(event).data
  if (!e) return s
  if (s.step!==3) {
    if (e.type==='next' && ready(s)) return advance(s,s.step+1)
    if (e.type==='fix' && s.step===6) return advance(s,7)
    if (e.type==='answer' && s.step===7 && s.report?.issues.length===0) return {...advance(s,8),answer:e.value}
    if (e.type==='open' && (s.step===2 || s.scanned) && e.index<s.choices.length && !s.opened.includes(e.index))
      return {...s,opened:[...s.opened,e.index]}
    if (e.type==='choose' && (s.step===1 || s.step===5 || s.step===2 && s.opened.includes(e.index))
      && e.index<s.choices.length && s.choices[e.index]!==e.value)
      return {...s,choices:s.choices.with(e.index,e.value)}
    return s
  }
  switch (e.type) {
    case 'free': if (!s.free && results && s.phase!=='check') return refreshFree(s,results)
      break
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
    case 'intent': if (s.phase==='intent') return {...s,intent:e.text,phase:'ask'}
      break
    case 'answer': if (s.phase==='ask') return {...s,answer:e.value,phase:'watch'}
      break
    case 'draw': if (s.phase==='watch') {
      const r=results?.[rounds[s.round]!.goal]
      if (r?.status==='pass') return ahead(s)
      return {...s,phase:'draw'}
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

const keywords = [/主控|STM32|U1/i,/电源|供电|3V3/i,/去耦|电容/,/灯|LED/i,/限流|电阻/,/启动|BOOT/i,/复位|NRST/i,/下载|SWD/i]
function explanation(id:z.infer<typeof rule>) {
  const {title,why,steps:list,source} = steps.questions[id]
  if (!source) return {title,why,steps:list,source:undefined}
  const {doc,name} = lesson.manuals[source.manual]!
  return {title,why,steps:list,source:{...source,doc,name}}
}
function summary(s:State) {
  if (s.step!==1 || !ready(s)) return
  const items = steps.needs.map(({options,lesson,note},i)=>{
    const selected = s.choices[i]!
    return {choice:options[selected]!,note:selected===lesson?undefined:note}
  })
  const plan = steps.needs.map(({options,lesson},i)=>options[lesson]+(i===0?'灯':''))
  return {items,message:'第一课先按'+plan.join('、')+' 来做。'}
}
function feedback(correct:boolean,answer:string,i:number) {
  return correct ? ['抓住重点了！','正是这样。','好眼力！'][i%3] :
    ['差一点，再看看「'+answer+'」。','换个角度想想，应该选「'+answer+'」。','这里容易混，选「'+answer+'」更合适。'][i%3]
}
export function view(s:State) {
  const r = rounds[s.round]!
  const q = r.question
  const correct = s.answer===q.answer
  const match = r.intents.includes(s.intent) ? s.intent===r.intents[r.match] : keywords[s.round]!.test(s.intent)
  const turn=s.round%3
  const learned=s.free || s.answer!==null
  const focusPassed=s.free && !!s.work[s.round]?.passed
  const rules = s.step===5 ? topics(s.report) : []
  const cards = s.step===2 ? steps.modules : rules.map(id=>steps.questions[id])
  const final = steps.explain
  const questions = s.step===1 ? steps.needs : cards
  const started = s.step===3
  const task = started && !['intent','ask','watch'].includes(s.phase)
  return {
    free:s.free,step:s.step,finished:s.step===8,ready:ready(s),scanned:s.scanned,lastOpened:s.opened.at(-1),
    message:s.message,report:s.report,summary:summary(s),
    explain:s.step>=7 && s.report?.issues.length===0 ? {
      text:final.text,options:final.options,feedback:s.answer===null ? undefined :
        s.answer===final.answer ? final.right : final.wrong
    } : null,
    opened:s.opened,
    cards:questions.map((c,i)=>{
      const card = cards[i]
      const answered = s.choices[i]!=null
      const id = rules[i]
      const info = answered && id ? explanation(id) : undefined
      const opened = s.opened.includes(i)
      const show = s.step===1 || s.step===5 || s.step===2 && opened
      return {rule:id,title:card?.title,detail:opened ? card?.detail : undefined,
        text:show?c.text:undefined,options:show?c.options:[],selected:s.choices[i],
        bom:answered && s.step===2 ? steps.modules[i]!.bom : undefined,
        why:info?.why,steps:info?.steps,source:info?.source,calculator:answered && id==='R01',
        correct:card && answered ? s.choices[i]===card.answer : undefined,
        feedback:!card || !answered ? undefined :
          feedback(s.choices[i]===card.answer,card.options[card.answer]!,i)+(s.step===5?card.detail:'')}
    }),
    completed:rounds.flatMap(({title},i)=>{
      const mode=s.free ? s.work[i]?.passed && s.work[i]!.mode : s.completed[i]
      return mode ? [{mode,title,number:i+1}] : []
    }),
    round:started ? {
      hello:r.hello,focusPassed,number:s.round+1,goal:r.goal,title:r.title,phase:s.phase,intents:s.phase==='intent'?r.intents:[],
      reply:!s.intent ? undefined : match ?
        ['咱俩想到一块儿了。来猜猜看？','就从这里入手。先来个小问题。','好主意，看看这题你怎么选？'][turn] :
        ['这个想法先记下，咱们从「'+r.title+'」入手。','有想法！先看看「'+r.title+'」这关。','留着这个点子，这回先试试「'+r.title+'」。'][turn],
      question:s.intent ? {text:q.text,options:q.options,selected:s.answer,
        correct:s.answer===null?undefined:correct,feedback:s.answer===null?undefined:correct?q.right:q.wrong}:undefined,
      watch:learned?r.watch:undefined,task:task?r.task:undefined,
      card:learned && r.card ? explanation(r.card) : undefined,
      calculator:learned && r.goal==='resistor',
      hints:task?r.hints.slice(0,s.hints):[],help:s.phase==='help'?r.hints[0]:undefined,
      demo:s.demo && s.phase!=='passed',canDemo:drawing(s) && !focusPassed,drawing:drawing(s),
      problem:s.problem,message:s.phase==='check'?'正在看你画…':s.message,quiet:s.quiet && drawing(s),
      praise:s.phase==='passed' && !s.free?r.praise:undefined
    } : null
  }
}
