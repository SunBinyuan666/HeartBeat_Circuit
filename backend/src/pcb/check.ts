import type {Circuit} from '../circuit.ts'
import {checks,ref} from '../lesson/goals.ts'
import {boardView,distance,isPower,roles,type Point,type RawBoard} from './board.ts'
import {pcbSteps,type PcbIssue,type PcbStep} from './types.ts'

export type Violation={ruleName:string;errorType?:string;obj1?:string;obj2?:string;position?:Point}
const translations:[RegExp,string][]=[
  [/clearance|spacing|间距/i,'铜线或焊盘靠得太近，请拉开距离'],
  [/short|短路/i,'不同网络短接了，请分开铜线'],
  [/unrouted|unconnected|未连接/i,'还有焊盘没有连通'],
  [/width|线宽/i,'线宽不符合规则，请调整线宽'],
  [/overlap|重叠/i,'图形重叠了，请挪开'],
  [/drill|hole|孔径/i,'钻孔尺寸或间距不符合规则']
]
export function drcIssues(raw:RawBoard,rows:Violation[]):PcbIssue[] {
  return rows.map(({ruleName,errorType,obj1,obj2,position},i)=>{
    const name=[ruleName,errorType].filter(Boolean).join(' ') || 'DRC 未通过'
    const refs=raw.parts.filter(p=>[obj1,obj2].some(id=>id && (id===p.id || id===p.ref ||
      p.pads.some(q=>'id' in q && id===q.id) || id.startsWith(p.ref+'.'))) ||
      position && position.x>=p.box[0] && position.x<=p.box[2] && position.y>=p.box[1] && position.y<=p.box[3]).map(p=>p.ref)
    const title=translations.find(([test])=>test.test(name))?.[1] ?? name
    return {id:'drc:'+i,title,refs,message:(refs.join('、')||'电路板')+'：'+(title===name?'':'嘉立创规则 ')+name}
  })
}

export function connections(c:Circuit,raw:RawBoard) {
  const issues:PcbIssue[]=[]
  const fail=(ref:string,reason:string)=>issues.push({id:'net:'+ref,title:'与原理图不一致',refs:raw.parts.some(p=>p.ref===ref)?[ref]:[],
    message:ref+' '+reason+'，请重新导入原理图。'})
  const assigned=new Map<string,string>(),reverse=new Map<string,string>()
  if (!c.parts.length || !checks(c).chip) fail('主控','缺失')
  for (const p of c.parts) {
    const r=ref(p),parts=raw.parts.filter(b=>b.ref===r),b=parts[0]
    if (!b || parts.length!==1 || !p.designator || c.parts.filter(q=>q.designator===r).length!==1) {fail(r,'缺失或位号重复');continue}
    if ((p.lcsc && b.supplier ? p.lcsc!==b.supplier : p.name && b.model && p.name!==b.model) ||
        p.value && b.value && p.value!==b.value) {fail(r,'型号或数值不同');continue}
    if (!b.pads.length || !p.pins.length || b.pads.some(q=>!p.pins.some(pin=>pin.number===q.number))) {
      fail(r,'焊盘缺失或编号不对'); continue
    }
    for (const pin of p.pins) {
      const pads=b.pads.filter(q=>q.number===pin.number)
      const net=c.net(pin),names=c.names(net)
      const actual=pads[0]?.net?.toUpperCase() || null
      // 未命名网络允许嘉立创自行命名，但必须保持一一对应。
      if (!pads.length || pads.some(q=>q.net!==pads[0]!.net) ||
        (net ? !actual || names.length>1 || names.length && !names.includes(actual) ||
          assigned.has(net) && assigned.get(net)!==actual || reverse.has(actual) && reverse.get(actual)!==net : actual)) {
        fail(r,'的 '+pin.number+' 脚应接 '+(names.join('/') || (net?'原来的网络':'空脚'))+'，读到 '+(actual || '未连接'))
        break
      }
      if (net && actual) {assigned.set(net,actual);reverse.set(actual,net)}
    }
  }
  for (const p of raw.parts) if (!c.parts.some(q=>q.designator===p.ref)) fail(p.ref,'在原理图中找不到')
  return issues
}
function inside(p:Point,path:Point[]) {
  let hit=false
  for (const [i,a] of path.entries()) {
    const b=path.at(i-1)!
    if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) hit=!hit
  }
  return hit
}
export function inspect(c:Circuit,raw:RawBoard,step:PcbStep='check') {
  const board=boardView(raw,roles(c))
  const {parts,tracks,vias,rats,pours,width,height}=board
  const issues=connections(c,raw)
  const add=(id:string,title:string,message:string,...refs:string[])=>issues.push({id:[id,...refs].join(':'),title,message,refs})
  if (!board.outline || !raw.outlines.every(({points:p})=>p.length>=4 && distance(p[0]!,p.at(-1)!)<0.1))
    add('outline','板框没闭合','请画好闭合的板框。')
  if (board.outline && board.holes.length<4) add('holes','安装孔不足','请在板角留出四个非金属化安装孔。')
  const boardCount=issues.length
  const chip=parts.find(p=>p.role==='mcu')
  const decoupling:{ref:string;mm:number}[]=[]
  for (const [i,p] of parts.entries()) {
    const [l,t,r,b]=p.box
    const edge=Math.min(l,t,width-r,height-b)
    const path=raw.outlines[0]?.points, [x,y,u,v]=raw.parts[i]!.box
    if (!(edge>=0 && l<r && t<b) || path && [[x,y],[x,v],[u,y],[u,v]].some(([a,d])=>
      !inside({x:a!+(a===x?0.01:-0.01),y:d!+(d===y?0.01:-0.01)},path)))
      add('outside','元件超出板框',p.ref+' 要整个放在板框里。',p.ref)
    if ((p.role==='swd' || p.role==='key') && edge>3)
      add('edge','离板边太远',p.ref+' 离板边 '+edge.toFixed(2)+' mm，请移到 3 mm 以内。',p.ref)
    for (const q of parts.slice(0,i)) {
      const [a,d,e,f]=q.box
      if (l<e && r>a && t<f && b>d) add('overlap','元件重叠',p.ref+' 和 '+q.ref+' 要分开。',p.ref,q.ref)
    }
    if (p.role==='led') {
      const q=parts.find(n=>n.role==='res')
      if (q) {
        const [a,d,e,f]=q.box
        const gap=Math.hypot(Math.max(l-e,a-r,0),Math.max(t-f,d-b,0))
        if (gap>3) add('led','灯和限流电阻离得远',p.ref+' 和 '+q.ref+' 相隔 '+gap.toFixed(2)+' mm，请挪近。',p.ref,q.ref)
      }
    }
  }
  // 同一电源网有三个 VDD，引脚与电容按距离配对，每个脚只用一次。
  if (chip) {
    const pins=chip.pads.filter(q=>['24','36','48'].includes(q.number))
    const caps=parts.filter(p=>p.role==='cap')
    const pairs=caps.flatMap(p=>pins.map(q=>({p,q,d:Math.min(...p.pads.filter(a=>a.net && a.net===q.net).map(a=>distance(a,q)))})))
    const used=new Set<typeof pins[number]>()
    for (const {p,q,d} of pairs.sort((a,b)=>a.d-b.d)) {
      if (decoupling.some(a=>a.ref===p.ref) || used.has(q) || !Number.isFinite(d)) continue
      used.add(q)
      decoupling.push({ref:p.ref,mm:Number(d.toFixed(3))})
      if (d>3) add('decouple','去耦电容太远',p.ref+' 到 '+chip.ref+' 的 '+q.number+' 脚为 '+d.toFixed(2)+' mm，请移到 3 mm 以内。',p.ref,chip.ref)
    }
    if (decoupling.length<3) add('caps','没找到三组去耦焊盘','请核对三颗 100 nF 电容和对应的 VDD 脚。',chip.ref)
  }
  const placeCount=issues.length
  const pads=parts.flatMap(p=>p.pads)
  // 只豁免完全落在同一焊盘周围 1.6 mm 内的扇出段，跨过板子的长线仍算主干。
  const trunks=tracks.filter(t=>isPower(t.net) && !pads.some(q=>q.net===t.net &&
    distance(q,{x:t.x1,y:t.y1})<=1.6 && distance(q,{x:t.x2,y:t.y2})<=1.6))
  const min=(list:typeof tracks)=>list.length?Math.min(...list.map(t=>t.width)):null
  const power=min(trunks),signal=min(tracks.filter(t=>!isPower(t.net)))
  if (!tracks.length || power===null) add('tracks','还没布好线','没有读到电源主干，请检查布线。')
  if (power!==null && power<0.5) add('power','电源主干过细','最窄 '+power+' mm，请加宽到至少 0.5 mm。')
  // Line / Arc 是实际走线，Pour 的填充线不参与。扇出段也要检查布线器是否自动缩线。
  for (const [i,t] of raw.tracks.entries()) {
    if (t.width>=(0.25-0.005)/0.0254) continue
    const mid={x:(t.x1+t.x2)/2,y:(t.y1+t.y2)/2}
    const nearest=raw.parts.toSorted((a,b)=>distance(a,mid)-distance(b,mid))[0]
    const where=nearest?nearest.ref+' 附近的 ':''
    add('width:'+t.id,'走线过细',where+t.net+' 走线仅 '+tracks[i]!.width+
      ' mm，请调整布局或加宽到至少 0.25 mm。',...(nearest?[nearest.ref]:[]))
  }
  if (rats.length) {
    const nets=new Set(rats.map(r=>r.net))
    add('rats','还有飞线',rats.length+' 条飞线未连接：'+[...nets].join('、'),...parts.filter(p=>p.pads.some(q=>q.net && nets.has(q.net))).map(p=>p.ref))
  }
  const routeCount=issues.length
  for (const layer of [1,2]) if (!pours.some(p=>p.layer===layer && p.net==='GND'))
    add('pour'+layer,'缺少地铜',(layer===1?'正面':'背面')+' 还没有 GND 铺铜。')
  const counts=[boardCount,placeCount,routeCount,issues.length,issues.length,issues.length]
  const measures={decoupling,power,signal,tracks:tracks.length,vias:vias.length,rats:rats.length}
  return {board,measures,issues:issues.slice(0,counts[pcbSteps.indexOf(step)]),first:pcbSteps[counts.findIndex(n=>n>0)]}
}
