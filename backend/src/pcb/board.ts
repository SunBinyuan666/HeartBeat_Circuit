import type {Circuit,Part} from '../circuit.ts'
import {anode,cap,checks,pinName,ref,small,supply} from '../lesson/goals.ts'
import {devices} from '../lesson/plan.ts'
import type {BoardView} from './types.ts'

export type Point = {x:number;y:number}
type Component = BoardView['parts'][number]
type Role = Component['role']
type Item = {id:string}
export const silk={layer:3,size:60,width:6,align:5,rot:0}
type Silk = Item & Point & typeof silk & {mirror?:boolean}
export type RawPart = Omit<Component,'role'> & Item & {
  layer:number; supplier?:string; model?:string; value?:string; locked?:boolean
  label?:Silk & {visible:boolean}
}
export type RawBoard = {
  uuid:string
  parts:RawPart[]
  strings:(Silk & {text:string})[]
  outlines:(Item & {points:Point[]})[]
  holes:(Item & BoardView['holes'][number])[]
  tracks:(Item & BoardView['tracks'][number])[]
  vias:(Item & BoardView['vias'][number])[]
  pours:(Item & BoardView['pours'][number])[]
  rats:BoardView['rats']
  extra:Item[]
}
type PinText = Point & {text:string;net:string}
export type Move = Point & Item & {ref:string;rotation:number;label:Point;strings?:PinText[]}
export const W=1240,H=980
export const holes=[100,W-100].flatMap(x=>[-100,100-H].map(y=>({x,y,d:87})))
// 嘉立创来回挪动后坐标会有极小的浮点误差，比较时只看到 0.001 mil。飞线会自动重算，不参与比较。
export const same=(raw:RawBoard)=>JSON.stringify({...raw,rats:undefined},(_,v)=>typeof v==='number'?Math.round(v*1000)/1000+0:v)
export const mm=(mil:number)=>Math.round(mil*254)/10000
export const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)
export function rotate(x:number,y:number,rot:number) {
  const a=rot*Math.PI/180
  return {x:x*Math.cos(a)-y*Math.sin(a),y:x*Math.sin(a)+y*Math.cos(a)}
}

export function roles(c:Circuit) {
  const t=checks(c),led=t.lamps()[0], reset=t.signal('NRST')
  const limit=t.across(c.net(led && anode(led)),t.on(t.signal('PA5')))
  const boot=t.across(t.signal('BOOT0'),t.low),keys=t.keys(),port=t.connector()?.part
  function role(p:Part):Role {
    if (p===t.chip) return 'mcu'
    if (p===led) return 'led'
    if (limit.includes(p)) return 'res'
    if (boot.includes(p)) return 'boot'
    if (p===port) return 'swd'
    if (keys.includes(p) && t.touches(p,reset)) return 'key'
    if (cap(p) && t.touches(p,reset)) return 'keycap'
    if (small(p) && t.reaches(p,t.high) && t.reaches(p,t.low)) return 'cap'
    return 'other'
  }
  return new Map(c.parts.map(p=>[ref(p),role(p)]))
}

export const isPower=(net:string)=>supply.includes(net.toUpperCase()) || net.toUpperCase()==='GND'
export function bounds(raw:RawBoard) {
  const points=raw.outlines.flatMap(o=>o.points)
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y)
  const left=points.length?Math.min(...xs):0,top=points.length?Math.max(...ys):0
  const width=points.length?Math.max(...xs)-left:W,height=points.length?top-Math.min(...ys):H
  return {left,top,width,height}
}
export function boardView(raw:RawBoard,c:Circuit):BoardView {
  const {left,top,width,height}=bounds(raw)
  const x=(v:number)=>mm(v-left),y=(v:number)=>mm(top-v)
  const at=(p:Point)=>({x:x(p.x),y:y(p.y)})
  const segment=(p:BoardView['rats'][number])=>({net:p.net,x1:x(p.x1),y1:y(p.y1),x2:x(p.x2),y2:y(p.y2)})
  const role=roles(c)
  return {
    outline:raw.outlines.length>0 && width>0 && height>0,width:mm(width),height:mm(height),
    parts:raw.parts.map(p=>{
      const [l,b,r,t]=p.box
      return {ref:p.ref,role:role.get(p.ref)??'other',...at(p),rot:p.rot,box:[x(l),y(t),x(r),y(b)],
        pads:p.pads.map(q=>({number:q.number,net:q.net,...at(q),w:mm(q.w),h:mm(q.h),hole:q.hole?mm(q.hole):null}))}
    }),
    tracks:raw.tracks.map(p=>({...segment(p),layer:p.layer,width:mm(p.width)})),
    vias:raw.vias.map(p=>({...at(p),net:p.net})),rats:raw.rats.map(segment),
    holes:raw.holes.map(p=>({...at(p),d:mm(p.d)})),pours:raw.pours.map(({net,layer})=>({net,layer}))
  }
}

// 先把焊盘反转回封装的 0°，逐脚核对实测偏移，避免同名异封装被硬摆。
const pitch=[-108,-89,-69,-49,-30,-10,10,30,49,69,89,108]
const pads:Record<string,number[][]>={
  U1:[...pitch.map(x=>[x,-167]),...pitch.map(y=>[167,y]),...pitch.map(x=>[-x,167]),...pitch.map(y=>[-167,-y])],
  C1:[[-28,0],[28,0]],R1:[[-30,0],[30,0]],D1:[[33,0],[-34,0]],
  J2:[[-150,0],[-50,0],[50,0],[150,0]],SW1:[[-130,73],[130,73],[-130,-73],[130,-73]]
}
const groups:[string,[Role,keyof typeof devices,number,number,number,number,number][]][]=[
  ['mcu',[['mcu','U1',0,0,0,-165,160]]],
  ['decoupling',[['cap','C1',245,98,270,72,0],['cap','C1',-98,255,0,-104,0],['cap','C1',-245,-98,90,-77,0]]],
  ['swd',[['swd','J2',90,385,180,241,-75]]],
  ['reset',[['key','SW1',10,-398,0,-225,0],['keycap','C6',60,-246,0,104,0]]],
  ['led',[['led','D1',475,-69,180,0,67],['res','R1',305,-69,0,30,57]]],
  ['boot0',[['boot','R2',-302,18,180,-102,0]]]
]
function pinTexts(c:Circuit,raw:RawBoard,port:RawPart,m:Move):PinText[] {
  const offsets=[[-272,0],[-67,-86],[67,-86],[269,0]] as const
  const projected=(p:Point)=>rotate(p.x-port.x,p.y-port.y,m.rotation-port.rot).x
  const pads=port.pads.toSorted((a,b)=>projected(a)-projected(b))
  // 信号可能由 EDA 自动命名，此时按主控的实际焊盘网络识别。
  const chip=checks(c).chip
  const mcu=chip && raw.parts.find(p=>p.ref===ref(chip))
  const names=new Map([['GND','GND'],['SWCLK','CLK'],['SWDIO','DIO']])
  for (const net of supply) names.set(net,'3V3')
  for (const [pin,text] of [['PA13','DIO'],['PA14','CLK']] as const) {
    const number=chip?.pins.find(q=>pinName(q)===pin)?.number
    const net=mcu?.pads.find(p=>p.number===number)?.net?.toUpperCase()
    if (net && !names.has(net)) names.set(net,text)
  }
  const used=new Set<string>()
  return offsets.map(([dx,dy],i)=>{
    const net=pads[i]!.net,text=net && names.get(net.toUpperCase())
    if (!net || !text || used.has(text)) throw Error(port.ref+' 的引脚网络无法确认，已停止自动摆放。')
    used.add(text)
    return {x:m.x+dx,y:m.y+dy,text,net}
  })
}
export function placement(c:Circuit,raw:RawBoard) {
  const role=roles(c),parts=c.parts.toSorted((a,b)=>ref(a).localeCompare(ref(b),'en',{numeric:true}))
  const unsupported='这块板的元件、型号或板框超出了点灯板计划，暂不支持自动摆放。请自己摆好，再点检查。'
  const {width,height,left,top}=bounds(raw)
  if (parts.length!==10 || raw.parts.length!==10 || Math.abs(width-W)>1 || Math.abs(height-H)>1) throw Error(unsupported)
  return groups.map(([group,items])=>({group,moves:items.map(([kind,key,dx,dy,rotation,lx,ly])=>{
    const i=parts.findIndex(p=>role.get(ref(p))===kind)
    const p=parts[i]
    if (!p || (p.lcsc?p.lcsc!==devices[key][0]:p.name!==devices[key][3])) throw Error(unsupported)
    parts.splice(i,1)
    const q=raw.parts.find(b=>b.ref===ref(p))
    const offsets=pads[key==='R2'?'R1':key==='C6'?'C1':key]!
    if (!q || q.locked || q.layer!==1 || q.pads.length!==offsets.length ||
      offsets.some(([a,b],j)=>{
        const pad=q.pads.find(n=>n.number===String(j+1))
        return !pad || distance(rotate(pad.x-q.x,pad.y-q.y,-q.rot),{x:a!,y:b!})>2
      })) throw Error(ref(p)+' 的焊盘坐标或方向与封装不符，或元件被锁定，已停止自动摆放。请手工摆放后检查。')
    // 旧版 LED 符号的 2 脚是正极，仍要让正极朝向左侧的限流电阻。
    if (kind==='led' && anode(p)?.number==='2') rotation=0
    const x=left+620+dx,y=top-460+dy
    const move:Move={id:q.id,ref:q.ref,x,y,rotation,label:{x:x+lx,y:y+ly}}
    if (kind==='swd') move.strings=pinTexts(c,raw,q,move)
    return move
  })}))
}
// 同一检查也嵌入 EDA 脚本，提交命令组之前先核对回读。
export function placed(raw:RawBoard,m:Move,style=silk) {
  const near=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)<1
  const matches=(s:Silk)=>s.layer===style.layer && s.size===style.size && s.width===style.width &&
    s.align===style.align && s.rot%360===style.rot && !s.mirror
  const p=raw.parts.find(p=>p.id===m.id)
  if (!p || !near(p,m) || (p.rot-m.rotation)%360!==0 || !p.label?.visible ||
      !near(p.label,m.label) || !matches(p.label)) return false
  if (!m.strings) return true
  const pads=p.pads.slice().sort((a,b)=>a.x-b.x)
  return pads.length===m.strings.length && m.strings.every((s,i)=>{
    const here=raw.strings.filter(q=>q.layer===style.layer && near(q,s))
    return pads[i]?.net===s.net && here.length===1 && here[0]!.text===s.text && matches(here[0]!)
  })
}
