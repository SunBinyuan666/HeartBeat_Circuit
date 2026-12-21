import type { Circuit, Part } from './circuit.ts'
import { anode, cap, checks, model, ref, type Result, unknownChip } from './lesson/goals.ts'

export const rules = ['R01','R02','R03','R04','R05','R06','R07','R08'] as const
type Rule = typeof rules[number]
export type Issue = {rule:Rule|'DRC'; id:string; title:string; message:string; primitiveIds:string[]}
const titles = {R01:'检查灯的限流支路',R02:'拉低启动脚',R03:'检查去耦电容',R04:'补齐晶振负载电容',
  R05:'调整 PC13 驱动方向',R06:'检查下载口',R07:'检查主控电源',R08:'检查复位电路'}

function run(rule:Rule,c:Circuit):Issue[] {
  const t = checks(c)
  const issues:Issue[] = []
  function add(p:Part|undefined,id:string,message:string,primitiveIds=p?[p.primitiveId]:[]) {
    issues.push({rule,id:[rule,p?ref(p):'主控',id].join(':'),title:titles[rule],message,primitiveIds})
  }
  function report(r:Result,p=t.chip) {
    if (r.status==='problem') {
      const target = rule==='R01' ? p : c.select(part=>r.primitiveIds.includes(part.primitiveId))[0] ?? p
      add(target,r.id,r.message,r.primitiveIds)
    }
    if (r.status==='incomplete') add(p,'missing',r.message)
  }
  if (!t.chip && !['R01','R03'].includes(rule)) {
    // 没有主控时只报一次，免得每条规则都重复。
    if (rule==='R07') add(undefined,'missing',unknownChip)
    return issues
  }
  switch (rule) {
    case 'R01': {
      const lamps = t.lamps()
      if (!lamps.length) add(undefined,'missing','还没找到 LED，请补上 D1 和限流电阻。')
      for (const d of lamps) report(t.led(d,'global'),d)
      break
    }
    case 'R02': report(t.boot0()); break
    case 'R03': report(t.decoupling()); break
    case 'R04': {
      const [input,output] = ['OSC_IN','OSC_OUT'].map(name=>c.net(t.io.find(q=>q.name.toUpperCase().split(/[^A-Z0-9_]+/).includes(name))))
      if (!input || !output || input===output) break
      for (const x of c.select(p=>/^[XY]/i.test(ref(p)) || /MHz|crystal|晶振/i.test(model(p)))) {
        const functional = x.pins.filter(q=>!/^(GND|NC|CASE)$/i.test(q.name))
        if (functional.length!==2 || !t.touches(x,input) || !t.touches(x,output)) continue
        const caps = c.select(cap)
        const missing = [input,output].flatMap((n,i)=>caps.some(p=>t.touches(p,n) && t.reaches(p,t.low)) ? [] : [i?'OSC_OUT':'OSC_IN'])
        if (missing.length) add(x,'load',ref(x)+' 的 '+missing.join('、')+' 一侧各需要一颗接到 GND 的电容。')
      }
      break
    }
    case 'R05': {
      const n = t.signal('PC13')
      if (!n || !t.chip || !/STM32F103/i.test(model(t.chip)) || t.low(n)) break
      for (const d of t.lamps()) {
        const a = c.net(anode(d))
        if (!a || a===n) continue
        const rs = t.across(n,x=>x===a)
        if (rs.length) add(d,'source',t.u+' 的 PC13 经 '+rs.map(ref).join('、')+' 给 '+ref(d)+' 正极供电，请改用 PA5。',[t.chip.primitiveId,d.primitiveId,...rs.map(p=>p.primitiveId)])
      }
      break
    }
    case 'R06': report(t.swd()); break
    case 'R07': report(t.power()); break
    case 'R08': report(t.reset()); break
  }
  return issues
}

type Query = (c:Circuit)=>boolean
export type Cache = Map<Rule,{queries:Query[]; issues:Issue[]}>
function record(c:Circuit,queries:Query[]):Circuit {
  function read<T>(query:(c:Circuit)=>T) {
    const value = query(c)
    const snapshot = JSON.stringify(value)
    queries.push(next=>JSON.stringify(query(next))===snapshot)
    return value
  }
  return {
    pageOf:c.pageOf,
    get parts(){return read(b=>b.parts)},
    named:name=>read(b=>b.named(name)),
    select:test=>read(b=>b.select(test)),
    net:p=>read(b=>b.net(p)),
    names:n=>read(b=>b.names(n)),
    pins:n=>read(b=>b.pins(n)),
    path:(a,b)=>read(next=>next.path(a,b))
  }
}

export function runRules(c:Circuit,previous?:Cache) {
  const cache:Cache = new Map()
  const rerun:Rule[] = []
  const issues = rules.flatMap(rule=>{
    let entry = previous?.get(rule)
    if (!entry || !entry.queries.every(query=>query(c))) {
      const queries:Query[] = []
      entry = {queries,issues:run(rule,record(c,queries))}
      rerun.push(rule)
    }
    cache.set(rule,entry)
    return entry.issues
  })
  return {issues,rerun,cache}
}
