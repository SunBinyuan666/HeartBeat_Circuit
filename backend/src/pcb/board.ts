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
  layers?:number
  parts:RawPart[]
  strings:(Silk & {text:string})[]
  outlines:(Item & {points:Point[]})[]
  holes:(Item & BoardView['holes'][number])[]
  tracks:(Item & BoardView['tracks'][number])[]
  vias:(Item & BoardView['vias'][number] & {d?:number})[]
  pours:(Item & BoardView['pours'][number])[]
  rats:BoardView['rats']
  extra:Item[]
  // 没有图片时不写这一项，旧版存下的快照才对得上。
  images?:(Item & Point & {w:number;h:number;layer:number;rot?:number;mirror?:boolean;pieces?:number})[]
}
type PinText = Point & {text:string;net:string}
export type Move = Point & Item & {ref:string;rotation:number;label:Point;strings?:PinText[]}
export const W=1240,H=980
export const holes=[100,W-100].flatMap(x=>[-100,100-H].map(y=>({x,y,d:87})))
// 嘉立创来回挪动后坐标会有极小的浮点误差，比较时只看到 0.001 mil。飞线会自动重算，不参与比较。
// 转过再转回来，180° 可能读成 -180°，是同一个方向。
export const same=(raw:RawBoard)=>JSON.stringify({...raw,rats:undefined},(k,v)=>typeof v!=='number'?v:
  k==='rot'?(Math.round(v*1000)/1000%360+360)%360:Math.round(v*1000)/1000+0)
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
export function boardView(raw:RawBoard,role:Map<string,Role>=new Map()):BoardView {
  const {left,top,width,height}=bounds(raw)
  const x=(v:number)=>mm(v-left),y=(v:number)=>mm(top-v)
  const at=(p:Point)=>({x:x(p.x),y:y(p.y)})
  const segment=(p:BoardView['rats'][number])=>({net:p.net,x1:x(p.x1),y1:y(p.y1),x2:x(p.x2),y2:y(p.y2)})
  return {
    outline:raw.outlines.length>0 && width>0 && height>0,width:mm(width),height:mm(height),layers:raw.layers ?? 2,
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

// 课程封装在 0° 时的焊盘偏移。先把读到的焊盘反转回 0° 再逐脚比对，避免同名异封装被硬摆。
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
type Box=[number,number,number,number]
const apart=(a:Box,b:Box)=>Math.max(a[0]-b[2],b[0]-a[2],a[1]-b[3],b[1]-a[3])
// 用户改一下就能接着做的问题，不要因此停用自动摆放。
export class Fixable extends Error {}
export function placement(c:Circuit,raw:RawBoard) {
  const role=roles(c),parts=c.parts.toSorted((a,b)=>ref(a).localeCompare(ref(b),'en',{numeric:true}))
  const unsupported='这块板的元件、型号或板框超出了点灯板计划，暂不支持自动摆放。请自己摆好，再点检查。'
  const {width,height,left,top}=bounds(raw)
  if (parts.length!==10 || raw.parts.length!==10 || Math.abs(width-W)>1 || Math.abs(height-H)>1) throw Error(unsupported)
  const picks=groups.map(([group,items])=>({group,items:items.map(([kind,key,dx,dy,rotation,lx,ly])=>{
    const i=parts.findIndex(p=>role.get(ref(p))===kind)
    const p=parts[i]
    if (!p || (p.lcsc?p.lcsc!==devices[key][0]:p.name!==devices[key][3])) throw Error(unsupported)
    parts.splice(i,1)
    const name=ref(p),q=raw.parts.find(b=>b.ref===name)
    const want=pads[key==='R2'?'R1':key==='C6'?'C1':key]!
    if (!q) throw new Fixable('PCB 上没有读到 '+name+'，请重新导入原理图。')
    if (q.locked) throw new Fixable(name+' 在嘉立创里被锁定了，小芯挪不动它。请选中它，解除锁定，再点「帮我做这步」。')
    if (q.layer!==1) throw new Fixable(name+' 现在在板子背面。请把它换到顶层，再点「帮我做这步」。')
    const local=q.pads.map(n=>({...n,...rotate(n.x-q.x,n.y-q.y,-q.rot)}))
    const off=want.map(([x,y],j)=>{
      const pad=local.find(n=>n.number===String(j+1))
      return pad?distance(pad,{x:x!,y:y!}):Infinity
    })
    // 旧版 LED 符号的 2 脚是正极，仍要让正极朝向左侧的限流电阻。
    if (kind==='led' && anode(p)?.number==='2') rotation=0
    const move:Move={id:q.id,ref:q.ref,x:left+620+dx,y:top-460+dy,rotation,label:{x:left+620+dx+lx,y:top-460+dy+ly}}
    return {kind,q,local,want,move,exact:q.pads.length===want.length && off.every(d=>d<=2),near:off.every(d=>d<=10)}
  })}))
  // 不同版本的器件库给出的同一颗料，封装可能略有不同。换算成摆好后的真实外框，放得下就照常摆。
  const all=picks.flatMap(g=>g.items)
  type Pick=typeof all[number]
  const box=({q}:Pick,m:Move):Box=>{
    const [l,b,r,t]=q.box,points=[[l,b],[l,t],[r,b],[r,t]].map(([x,y])=>rotate(x!-q.x,y!-q.y,m.rotation-q.rot))
    return [m.x+Math.min(...points.map(p=>p.x)),m.y+Math.min(...points.map(p=>p.y)),
      m.x+Math.max(...points.map(p=>p.x)),m.y+Math.max(...points.map(p=>p.y))]
  }
  for (const a of all.filter(a=>!a.exact)) {
    const {q,local,want,move}=a
    // 按网络而不是脚号认方向：同一侧仍要是同样的网络，转了 90° 的封装也能摆正。
    const nets=want.map((_,j)=>local.find(n=>n.number===String(j+1))?.net)
    const cost=(turn:number)=>want.reduce((sum,[x,y],j)=>sum+Math.min(...local.filter(n=>n.net===nets[j])
      .map(n=>distance(rotate(n.x,n.y,turn),{x:x!,y:y!}))),0)
    const turn=[0,90,180,270].reduce((best,t)=>cost(t)<cost(best)-1?t:best)
    const extent=(points:Point[])=>[2*Math.max(...points.map(p=>Math.abs(p.x))),2*Math.max(...points.map(p=>Math.abs(p.y)))]
    const size=(v:number[])=>v.map(n=>mm(n).toFixed(2)).join(' × ')
    const has=extent(local),plan=extent(want.map(([x,y])=>({x:x!,y:y!})))
    move.rotation=(move.rotation+turn)%360
    const mine=box(a,move)
    const hit=all.find(b=>b!==a && apart(mine,box(b,b.move))<8)
    // 下载口旁边印着引脚名，差多了字就对不上脚。
    const why=a.kind==='swd' && (!a.near || turn)?'引脚间距对不上旁边的文字'
      :!Number.isFinite(cost(turn))?'焊盘编号不同'
      :hit?'会碰到 '+hit.q.ref
      :mine[0]<left+10 || mine[2]>left+width-10 || mine[1]<top-height+10 || mine[3]>top-10?'会超出板框'
      :holes.some(h=>apart(mine,[left+h.x-h.d/2,top+h.y-h.d/2,left+h.x+h.d/2,top+h.y+h.d/2])<8)?'会碰到安装孔':''
    if (why) throw new Fixable(q.ref+' 的封装和课程用的不一样：课程的焊盘中心跨度是 '+size(plan)+' mm，共 '+want.length+
      ' 个；这里是 '+size(has)+' mm，共 '+local.length+' 个。照原位摆'+why+'，请把 '+q.ref+' 手工摆好，再点「帮我看看」。')
    const m=move.label,[l,b,r,t]=mine
    // 封装变大时，位号跟着往外让，不压在焊盘上。
    if (apart([m.x-65,m.y-30,m.x+65,m.y+30],mine)<=0) {
      if (Math.abs(m.x-move.x)>Math.abs(m.y-move.y)) m.x=m.x<move.x?l-70:r+70
      else m.y=m.y<move.y?b-35:t+35
    }
  }
  return picks.map(({group,items})=>({group,moves:items.map(({kind,q,move})=>{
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
