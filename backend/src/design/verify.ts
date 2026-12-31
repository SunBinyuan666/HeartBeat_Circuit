import type {Design,Device,Problem} from './model.ts'

type Part=Design['parts'][number]
type Net=Design['nets'][number]
const owner=(id:string)=>id.split('.')[0]!
export const power=/^(VCC|VDD|VIN)(?:_?\d+)?$/i
export const ground=/^(GND|VSS)(?:_?\d+)?$/i
export const chip=(p:Part)=>['ic','mcu','regulator','module','sensor'].includes(p.kind)
export const isLight=(p:Part)=>p.kind==='sensor'&&/光敏|光照|LDR/i.test(p.role+p.spec+p.ref)
// 这只电容是不是一头接这路电源、一头接地。
export const across=(d:Pick<Design,'nets'>,ref:string,rail:string)=>[(n:Net)=>n.name===rail,(n:Net)=>n.kind==='ground']
  .every(is=>d.nets.some(n=>is(n)&&n.pins.some(id=>owner(id)===ref)))
const polar=(p:Part)=>p.kind==='led'||p.kind==='diode'||p.kind==='capacitor' &&
  /电解|钽|有极性|electroly|tantalum|^[-+]$/im.test([p.spec,p.role,p.device.description,p.device.props.Type,p.device.props.classification,
    ...p.device.pins.map(q=>q.name)].join('\n'))

function voltages(s?:string) {
  return [...(s??'').matchAll(/(\d+(?:\.\d+)?)\s*(m?)V\b/gi)].map(m=>Number(m[1])/(m[2]?1000:1))
}

function resistance(d:Device) {
  const s=d.props.Resistance||d.props.Value||d.description.match(/阻值[:：]\s*([^;；]+)/)?.[1]
  const m=s?.trim().match(/^(\d+(?:\.\d+)?)\s*([kKMRrm]?)(\d*)\s*(?:Ω|[Oo]hms?)?$/)
  if(!m) return NaN
  return Number(m[1]+(m[3]?'.'+m[3]:''))*(m[2]==='M'?1e6:m[2]==='m'?0.001:/k/i.test(m[2]!)?1000:1)
}

export function polarity(p:Pick<Part,'device'>) {
  const named=(re:RegExp)=>p.device.pins.find(q=>re.test(q.name.trim()))?.number
  return {plus:named(/^(A|ANODE|POS|\+|正极|阳极)$/i),minus:named(/^(C|K|CATHODE|NEG|-|负极|阴极)$/i)}
}

// 器件自身的毛病，改连线救不回来，只能换料。
export function misfit(p:Part):Problem[] {
  const out:Problem[]=[],{props,pins}=p.device
  const issue=(code:string,message:string)=>out.push({code,message:p.device.name+' '+message,refs:[p.ref]})
  const numbers=pins.map(q=>q.number)
  const twice=numbers.find((n,i)=>numbers.indexOf(n)!==i)
  if(twice!=null) issue('duplicate_pin','符号脚号重复 '+p.ref+'.'+twice)
  if(props.padNumbers){
    let pads:unknown
    try{pads=JSON.parse(props.padNumbers)}catch{}
    if(!Array.isArray(pads)||numbers.some(n=>!pads.includes(n))||pads.some(n=>!numbers.includes(n)))
      issue('pads','符号脚号与封装焊盘编号不一致')
  }
  const {plus,minus}=polarity(p)
  if(polar(p)&&plus&&props.positivePad&&props.positivePad!==plus) issue('silk','封装丝印正极与符号不一致')
  if(polar(p)&&(!plus||!minus)) issue('polarity_unknown','看不出哪只脚是正极，换一个脚名写明正负的，或改用无极性电容')
  return out
}

export function verify(d:Design) {
  const problems:Problem[]=[],doubts=new Set(d.doubts),confirm:Design['confirm']=[]
  function issue(code:string,message:string,...refs:string[]){
    problems.push({code,message,refs:[...new Set(refs)]})
  }
  // 认不准不等于有错：照样画，但要用户看过才能下单。
  function unsure(ref:string,message:string){
    confirm.push({ref,message})
  }
  const parts=new Map(d.parts.map(p=>[p.ref,p]))
  const all=new Set<string>(),used=new Set<string>(),nets=new Map<string,Net>()
  const grouped=d.blocks.flatMap(b=>b.refs)
  if(new Set(d.blocks.map(b=>b.id)).size!==d.blocks.length) issue('block','功能组编号重复')
  for(const p of d.parts){
    if(d.parts.filter(x=>x.ref===p.ref).length!==1) issue('duplicate_ref','位号重复',p.ref)
    if(grouped.filter(r=>r===p.ref).length!==1) issue('block','每个器件必须恰好属于一组',p.ref)
    problems.push(...misfit(p).filter(x=>x.code!=='polarity_unknown'))
    for(const q of p.device.pins) all.add(p.ref+'.'+q.number)
  }
  const {edge,near,apart}=d.layout
  for(const p of d.parts){
    if(['connector','switch','potentiometer'].includes(p.kind)&&!edge.some(e=>e.ref===p.ref))
      issue('edge','接口、按键、可调件需靠板边',p.ref)
    if(isLight(p)){
      for(const led of d.parts.filter(x=>x.kind==='led')){
        if(!apart.some(x=>x.ref===p.ref&&x.from===led.ref||x.ref===led.ref&&x.from===p.ref))
          issue('apart','光敏器件需避开 LED',p.ref,led.ref)
      }
    }
  }
  for(const ref of [...grouped,...edge.map(x=>x.ref),...near.flatMap(x=>[x.ref,x.to]),...apart.flatMap(x=>[x.ref,x.from]),...d.layout.rows.flatMap(r=>r.refs)])
    if(!parts.has(ref)) issue('unknown_ref','分组或布局引用了不存在的位号 '+ref,ref)
  for(const r of d.layout.rows) if(new Set(r.refs).size!==r.refs.length) issue('layout','同一排里位号重复',...r.refs)
  for(const x of [...near,...apart]) if(x.ref===('to'in x?x.to:x.from)) issue('layout','不能和自身建立布局关系',x.ref)
  function connect(id:string,n?:Net){
    if(!all.has(id)) issue('unknown_pin','不存在的引脚 '+id,owner(id))
    if(used.has(id)) issue('duplicate_pin','引脚重复 '+id,owner(id))
    used.add(id)
    if(n) nets.set(id,n)
  }
  const names=new Map<string,Net>()
  for(const n of d.nets){
    const refs=n.pins.map(owner)
    const prior=names.get(n.name)
    if(Math.abs(n.voltage??0)>24) issue('voltage',n.name+' 超过 24V',...refs)
    if(prior) issue('duplicate_net','网络重名 '+n.name,...refs)
    if(new Set(n.pins).size<2) issue('small_net',n.name+' 不足两个引脚',...refs)
    if(n.kind==='power' && (n.voltage==null||n.voltage<=0)) issue('voltage',n.name+' 缺少正电源电压',...refs)
    if(n.kind==='ground' && n.voltage!==0 && n.voltage!=null) issue('voltage',n.name+' 地电压应为 0',...refs)
    const kinds=new Set([n.kind,prior?.kind,...n.pins.map(id=>nets.get(id)?.kind)])
    if(power.test(n.name)) kinds.add('power')
    if(ground.test(n.name)) kinds.add('ground')
    for(const id of n.pins){
      const name=parts.get(owner(id))?.device.pins.find(q=>id===owner(id)+'.'+q.number)?.name??''
      if(power.test(name)) kinds.add('power')
      if(ground.test(name)) kinds.add('ground')
      connect(id,n)
    }
    if(kinds.has('power')&&kinds.has('ground')) issue('short',n.name+' 电源与地短接',...refs)
    names.set(n.name,n)
  }
  for(const id of d.nc) connect(id)
  for(const id of all) if(!used.has(id)) issue('missing_pin','漏接 '+id,owner(id))
  for(const kind of ['power','ground']) if(!d.nets.some(n=>n.kind===kind)) issue('rail','缺少 '+kind+' 网络')

  const net=(p:Part,num?:string)=>nets.get(p.ref+'.'+num)
  const byName=(p:Part,re:RegExp)=>net(p,p.device.pins.find(q=>re.test(q.name))?.number)
  const terminals=(p:Part)=>p.device.pins.map(q=>net(p,q.number))
  // 用排针外接的模块又被放到板上：两者接的是同样几根线，板子白白变大，还会多买一块模块。
  const wired=(p:Part)=>new Set(terminals(p).filter((n):n is Net=>!!n))
  for(const p of d.parts.filter(p=>p.kind==='module')){
    const a=wired(p),twin=a.size>1&&d.parts.find(c=>c.kind==='connector'&&wired(c).size===a.size&&[...wired(c)].every(n=>a.has(n)))
    if(twin) issue('module_twice',`${p.ref} 和排针 ${twin.ref} 接的是同样几根线：模块用 ${twin.ref} 外接就把 ${p.ref} 从元件里去掉，要焊在板上就去掉 ${twin.ref}`,p.ref,twin.ref)
  }
  const adjacent=(n?:Net)=>(n?.pins??[]).map(id=>parts.get(owner(id))).filter((p):p is Part=>!!p)
  const high=(n?:Net)=>n?.kind==='power'
  const low=(n?:Net)=>n?.kind==='ground'
  const value=(n?:Net)=>low(n)?0:n?.voltage
  const other=(p:Part,n:Net)=>terminals(p).find(x=>x!==n)
  const driven=(n?:Net)=>low(n)||high(n)||adjacent(n).some(p=>chip(p)&&byName(p,/^(OUT\d*|Q|PWM\d*|DRV\w*)$/i)===n)
  const flyback=new Set<Part>()
  for(const p of d.parts.filter(p=>p.kind==='relay'||p.kind==='motor')){
    const coil=p.device.pins.filter(q=>/coil|线圈|^([+-]|A[12])$/i.test(q.name))
    const [a,b]=(coil.length===2?coil:p.device.pins.length===2?p.device.pins:[]).map(q=>net(p,q.number))
    const diode=a&&b&&a!==b&&adjacent(a).find(x=>x.kind==='diode'&&terminals(x).includes(b))
    if(diode) flyback.add(diode)
    else if(!a||!b) unsure(p.ref,'的脚名没写哪两只是线圈，程序查不了续流二极管。请对照数据手册，看线圈两端有没有反着并一个二极管')
    else issue('flyback','负载线圈两端缺少续流二极管',p.ref)
  }

  function checkLed(p:Part,a:Net,b:Net){
    let ohms=0,limited=false,current:number|undefined
    // 只有中间节点没有其他分支时，电阻才与 LED 串联。
    function trace(n:Net,prev:Part):Net {
      const seen=new Set<Part>([prev])
      while(!high(n)&&!low(n)&&n.pins.length===2){
        const next=adjacent(n).find(x=>!seen.has(x))
        if(!next) break
        const {description,props}=next.device
        if(['ic','regulator','module','diode'].includes(next.kind)&&/恒流|constant current/i.test(description+' '+props.Type)){
          const m=props['Output Current']?.match(/^([\d.]+)\s*(m?)A$/)
          current=m?Number(m[1])*(m[2]?1:1000):NaN
          limited=true
          break
        }
        if(next.kind!=='resistor'||next.device.pins.length!==2) break
        const end=other(next,n)
        if(!end) break
        if(!near.some(x=>x.ref===next.ref&&x.to===p.ref||x.ref===p.ref&&x.to===next.ref))
          issue('near','限流电阻需贴近 LED',next.ref,p.ref)
        limited=true
        ohms+=resistance(next.device)
        seen.add(next)
        n=end
      }
      return n
    }
    const from=trace(a,p),to=trace(b,p)
    if(!limited) return issue('led_limit','LED 缺少串联电阻或恒流器件',p.ref)
    if(low(from)||high(to)||from===to) return issue('polarity','LED 方向错误或两端同网',p.ref)
    const {description,props}=p.device
    const vf=voltages(props['Voltage - Forward(Vf)']||props['Forward Voltage']||props.Vf||
      description.match(/正向压降(?:\(Vf\))?[:：]([^;；]+)/i)?.[1])
    const sink=adjacent(to).some(x=>x.kind==='mosfet'&&byName(x,/^(D|Drain)$/i)===to&&low(byName(x,/^(S|Source)$/i)))
    // 芯片直接点灯时，按输出最高、灌电流到 0V 的最坏情况算。
    const chipPin=(n:Net)=>n.kind==='signal'&&adjacent(n).some(chip)
    const rail=Math.max(...d.nets.filter(high).map(n=>n.voltage??0))
    const npn=adjacent(to).some(x=>x.kind==='transistor'&&byName(x,/^(C|Collector)$/i)===to&&low(byName(x,/^(E|Emitter)$/i)))
    const v=value(from)??(chipPin(from)?rail:null),g=sink||npn?0:value(to)??(chipPin(to)?0:null)
    const currents=current!=null?[current]:v!=null&&g!=null?vf.map(drop=>(v-g-drop)*1000/ohms):[]
    if(!currents.length||currents.some(Number.isNaN)) unsure(p.ref,'的电流算不出来，请核对供电电压、灯的压降和限流电阻，正常在 1 到 20 mA')
    else for(const ma of currents) if(ma<1||ma>20){
      issue('led_current','LED 电流 '+ma.toFixed(2)+' mA 超出 1–20 mA',p.ref)
      break
    }
  }

  for(const p of d.parts){
    const {ref,device}=p
    const ratings=voltages(device.props['Supply Voltage'])
    const max=ratings.length?Math.max(...ratings):undefined
    for(const q of device.pins){
      const n=net(p,q.number)
      if(power.test(q.name)&&!high(n)||ground.test(q.name)&&!low(n))
        issue('rail_pin',ref+'.'+q.number+' '+q.name+' 电源类型错误',ref)
      if(max!=null&&n?.voltage!=null&&Math.abs(n.voltage)>max)
        issue('rating',n.name+' 超过供电上限 '+max+' V',ref)
      if(chip(p)&&power.test(q.name)&&high(n)&&!near.some(x=>{
        const cap=parts.get(x.to===ref?x.ref:x.ref===ref?x.to:'')
        return cap?.kind==='capacitor'&&terminals(cap).includes(n)&&terminals(cap).some(low)
      })) issue('decoupling',q.name+' 缺少邻近且跨接电源和地的去耦电容',ref)
    }
    if(p.kind==='mosfet'){
      const gate=byName(p,/^(G|Gate)$/i)
      if(!gate||!driven(gate)&&!adjacent(gate).some(x=>x.kind==='resistor'&&driven(other(x,gate))))
        issue('gate','MOS 栅极缺少下拉或确定驱动',ref)
    }
    if(p.kind==='resistor'&&resistance(device)===0&&terminals(p).some(low)&&terminals(p).some(high))
      issue('short','零欧电阻短接电源和地',ref)
    if(!polar(p)) continue
    const {plus,minus}=polarity(p)
    const wires=()=>device.pins.map(q=>`${q.number} 脚接 ${net(p,q.number)?.name??'空'}`).join('，')
    if(!plus||!minus){unsure(ref,'的资料没写哪只脚是正极。现在 '+wires()+'，请对照数据手册看方向对不对');continue}
    const a=net(p,plus),b=net(p,minus)
    if(!a||!b){issue('polarity','极性器件未接全',ref);continue}
    // 并在线圈、蜂鸣器、风扇这类负载两端的二极管是续流用的，平时应该反着。看接法，不看 AI 怎么描述它。
    const across=p.kind==='diode'&&(flyback.has(p)||/续流|反接保护并联|flyback/i.test(p.role)||adjacent(a)
      .some(x=>x!==p&&['relay','motor','buzzer','inductor','connector'].includes(x.kind)&&terminals(x).includes(b)))
    const [pos,neg]=across?[b,a]:[a,b]
    const v=value(pos),g=value(neg)
    const lower=v!=null&&g!=null&&v<g
    // 其余的二极管可能是钳位，接地端或信号端朝哪边都有用处。只拦把电源正着短到地的，
    // 和串在两段电源之间却装反的（跨在稳压芯片进出口上的保护管本来就反着）。
    const guard=adjacent(a).some(x=>x.kind==='regulator'&&terminals(x).includes(b))
    const wrong=p.kind==='diode'&&!across?high(a)&&(low(b)||high(b)&&lower&&!guard):low(pos)||high(neg)&&!high(pos)||lower
    if(a===b||wrong)
      issue('polarity','极性接反或两端同网',ref)
    else if(p.kind==='led') checkLed(p,a,b)
    else if(!high(pos)&&!low(neg)&&(p.kind!=='diode'||!high(neg)&&!low(pos))&&(v==null||g==null)){
      // 夹在两个信号之间的二极管（如 555 的充放电回路）电位来回变，程序判断不了，提醒用户即可。
      if(p.kind==='diode') doubts.add(ref+' 夹在两个信号之间，方向由 AI 核对过，程序查不出，焊之前请再看一眼')
      else unsure(ref,'两端哪边电压高，程序判断不了。现在正极接 '+a.name+'，负极接 '+b.name+'，请看一眼方向对不对')
    }
  }
  return {problems,doubts:[...doubts],confirm}
}
