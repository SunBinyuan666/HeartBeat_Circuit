import {buildCircuit,type Circuit,type Part} from '../circuit.ts'
import {anode,cathode,checkGoal,checks,goals,rail,ref,resistor,small,type Result} from './goals.ts'

export type Goal = typeof goals[number]

export function sketch(c:Circuit=buildCircuit({projectId:'',pages:[]}), t=checks(c)) {
  const results = {} as Record<Goal,Result>
  for (const goal of goals) results[goal]=checkGoal(goal,c,t)

  const used = new Set<string>()
  function slot(goal:Goal,example:string,part?:Part) {
    if (part && used.has(part.primitiveId)) part=undefined
    if (part) used.add(part.primitiveId)
    return {goal,ref:part?.designator || example,present:!!part,ids:part?[part.primitiveId]:[]}
  }
  const pa5=t.signal('PA5'), boot=t.signal('BOOT0'), reset=t.signal('NRST')
  const lamps=t.lamps(), keys=t.keys()
  const lamp=lamps.find(p=>t.touches(p,pa5) || t.across(c.net(anode(p)),t.on(pa5)).length) ?? lamps[0]
  const a=lamp ? c.net(anode(lamp)) : null
  const k=lamp ? c.net(cathode(lamp)) : null
  const rs=c.select(resistor)
  const open=(p:Part)=>p.pins.some(q=>!c.net(q))
  const limit=t.across(a,t.on(pa5))[0] ?? rs.find(p=>!t.low(pa5) && t.touches(p,pa5)) ??
    rs.find(p=>!t.low(a) && t.touches(p,a)) ?? rs.find(p=>open(p) && ref(p)==='R1' && !t.touches(p,boot))
  const direct=t.low(boot)
  const pulls=rs.filter(p=>p!==limit)
  const down=direct ? undefined : pulls.find(p=>t.touches(p,boot) && t.reaches(p,t.low)) ??
    pulls.find(p=>t.touches(p,boot ?? c.named('BOOT0'))) ??
    pulls.find(p=>open(p) && t.pullDown(p) && t.reaches(p,t.low))
  const key=keys.find(p=>t.touches(p,reset) && t.reaches(p,t.low)) ??
    keys.find(p=>t.touches(p,reset)) ?? keys[0]
  const jack=t.connector()
  // 复位与去耦用同一种电容，先按信号分开，再让两端都接好的排在前面。
  const caps=c.select(small)
  const nrst=reset ?? c.named('NRST')
  // NRST 短接电源或地时，不能把整条电源轨上的电容都归到复位支路。
  const resetCaps=caps.filter(p=>t.touches(p,nrst) && (!t.low(nrst) && !t.high(nrst) || !t.reaches(p,t.high)))
  const rc=resetCaps.find(p=>t.reaches(p,t.low)) ?? resetCaps[0] ??
    caps.find(p=>ref(p)==='C6' && open(p) && !t.reaches(p,t.high))
  const score=(p:Part)=>Number(t.reaches(p,t.high))+Number(t.reaches(p,t.low))
  const dec=caps.filter(p=>p!==rc && !resetCaps.includes(p) && p.pins.every(q=>{
    const n=c.net(q)
    return !n || t.high(n) || t.low(n)
  })).sort((a,b)=>score(b)-score(a) || ref(a).localeCompare(ref(b)))
  const parts={
    U1:slot('mcu','U1',t.chip ?? t.controllers()[0]),
    C1:slot('decoupling','C1',dec[0]),C2:slot('decoupling','C2',dec[1]),C3:slot('decoupling','C3',dec[2]),
    R1:slot('resistor','R1',limit),D1:slot('led','D1',lamp),
    R2:slot('boot0','R2',down),SW1:slot('reset','SW1',key),C6:slot('reset','C6',rc),
    J2:slot('swd','J2',jack?.part)
  }
  const link=(goal:Goal,on:boolean)=>({goal,on})
  const power=(ground:boolean)=>{
    const pins=t.io.filter(q=>rail(q) && t.ground(q)===ground)
    return link('power',!!pins.length && pins.every(q=>ground ? t.low(c.net(q)) : t.high(c.net(q))))
  }
  const capacitor=(i:number,ground:boolean)=>link('decoupling',!!dec[i] && t.reaches(dec[i],ground?t.low:t.high))
  const swd=(i:number)=>link('swd',!!jack?.connected[i])
  const links={
    supply:power(false),ground:power(true),
    c1High:capacitor(0,false),c1Low:capacitor(0,true),
    c2High:capacitor(1,false),c2Low:capacitor(1,true),
    c3High:capacitor(2,false),c3Low:capacitor(2,true),
    pa5:link('resistor',!!limit && t.touches(limit,pa5)),
    anode:link('resistor',!!limit && t.touches(limit,a)),cathode:link('led',t.low(k)),
    ...(t.on(pa5)(a) ? {bypass:{...link('resistor',true),problem:true}} : {}),
    boot:link('boot0',direct || !!down && t.touches(down,boot)),
    pull:link('boot0',direct || !!down && t.reaches(down,t.low)),
    button:link('reset',!!key && t.touches(key,reset)),buttonGround:link('reset',!!key && t.reaches(key,t.low)),
    reset:link('reset',!!rc && t.touches(rc,reset)),resetGround:link('reset',!!rc && t.reaches(rc,t.low)),
    jHigh:swd(0),jLow:swd(1),pa13:swd(2),pa14:swd(3)
  }
  return {parts,links,goals:results}
}
