import type {Point,RawBoard} from '../pcb/board.ts'
import {toLine} from './review.ts'

export type Stub={layer:number;x1:number;y1:number;x2:number;y2:number;width:number}
export type Ground={vias:Point[];stubs:Stub[]}
export const via={d:24,hole:12}
// 单位 mil：和别的铜、别的孔、板边留的距离，补孔的网格大小。
const clear=9,holeGap=12,rim=30,pitch=250,fence=180

// 板上有没有几十个脚、脚距 0.5 mm 左右的芯片：焊盘很窄，引脚之间几乎没有空隙。
export const fine=(raw:RawBoard)=>raw.parts.some(p=>p.pads.length>32 && p.pads.some(narrow))
const narrow=(q:{w:number;h:number})=>Math.min(q.w,q.h)<14

// 地不走长线，靠两面铺铜连。step 为 pins 时在每个贴片地脚旁打一个过孔，要在布线前做，免得被别的线围住；
// 为 stitch 时在布完线后的空地方补孔，把两面的地缝在一起。
export function groundVias(raw:RawBoard,net:string,size:{width:number;height:number},step:'pins'|'stitch'):Ground {
  const vias:Point[]=[],stubs:Stub[]=[]
  const pads=raw.parts.flatMap(p=>p.pads.map(q=>({...q,layer:q.hole==null?p.layer:0})))
  const toBox=(p:Point,q:{x:number;y:number;w:number;h:number})=>
    Math.hypot(Math.max(0,Math.abs(p.x-q.x)-q.w/2),Math.max(0,Math.abs(p.y-q.y)-q.h/2))
  // 一小片圆形铜放在这里行不行。layer 为 0 表示穿过两面。
  function free(p:Point,r:number,layer:number,room=clear) {
    if (p.x-r<rim || p.y+r>-rim || size.width-p.x-r<rim || size.height+p.y-r<rim) return false
    return pads.every(q=>q.net===net || layer && q.layer && q.layer!==layer || toBox(p,q)>=r+room)
      && raw.tracks.every(t=>t.net===net || layer && t.layer!==layer || toLine(p,t)>=r+t.width/2+room)
      && raw.vias.every(v=>v.net===net || Math.hypot(p.x-v.x,p.y-v.y)>=r+(v.d ?? via.d)/2+room)
      && raw.holes.every(h=>Math.hypot(p.x-h.x,p.y-h.y)>=r+h.d/2+holeGap)
  }
  const drilled=(p:Point)=>free(p,via.d/2,0)
    // 孔不打在焊盘上，免得焊锡流走；孔和孔也不能挨着。
    && pads.every(q=>toBox(p,q)>=via.d/2+5)
    && [...raw.vias.map(v=>({...v,r:(v.d ?? via.d)/2})),...vias.map(v=>({...v,r:via.d/2}))].every(v=>Math.hypot(p.x-v.x,p.y-v.y)>=via.d/2+v.r+holeGap)
  const reach=(from:Point,to:Point,width:number,layer:number,room:number)=>{
    const steps=Math.ceil(Math.hypot(to.x-from.x,to.y-from.y)/4)
    return Array.from({length:steps+1},(_,i)=>({x:from.x+(to.x-from.x)*i/steps,y:from.y+(to.y-from.y)*i/steps}))
      .every(p=>free(p,width/2,layer,room))
  }
  if (step==='pins') for (const q of pads) {
    if (q.net!==net || !q.layer) continue
    // 0.5 mm 脚距的芯片，引脚之间只够走一根 0.25 mm 的线，间距和布线时一样按 8 mil 留，不然一个地孔都打不上。
    const close=narrow(q),width=close?10:Math.max(10,Math.min(20,q.w,q.h)),room=close?8:clear,options:Point[]=[]
    for (const far of [6,14,24,36,50,70]) for (let k=0;k<16;k++) {
      const a=k*Math.PI/8,c=Math.cos(a),s=Math.sin(a)
      const edge=Math.min(c?q.w/2/Math.abs(c):Infinity,s?q.h/2/Math.abs(s):Infinity)
      options.push({x:Math.round(q.x+c*(edge+via.d/2+far)),y:Math.round(q.y+s*(edge+via.d/2+far))})
    }
    // 旁边已经有地孔就共用，不重复打。
    const shared=vias.filter(v=>toBox(v,q)<60).find(v=>reach(q,v,width,q.layer,room))
    const spot=shared ?? options.find(p=>drilled(p) && reach(q,p,width,q.layer,room))
    if (!spot) continue
    if (!shared) vias.push(spot)
    stubs.push({layer:q.layer,x1:q.x,y1:q.y,x2:spot.x,y2:spot.y,width})
  }
  // 先沿板边打一圈（RTE-039），原位被接口或走线挡住就左右让一让，再往里让一点。
  if (step==='stitch') {
    const {width:w,height:h}=size,inset=rim+via.d/2+4
    const old=raw.vias.filter(v=>v.net===net)
    for (const [from,to] of [[{x:inset,y:-inset},{x:w-inset,y:-inset}],[{x:w-inset,y:-inset},{x:w-inset,y:inset-h}],
      [{x:w-inset,y:inset-h},{x:inset,y:inset-h}],[{x:inset,y:inset-h},{x:inset,y:-inset}]] as const) {
      const long=Math.hypot(to.x-from.x,to.y-from.y),n=Math.ceil(long/fence),ux=(to.x-from.x)/long,uy=(to.y-from.y)/long
      for (let i=0;i<n;i++) {
        const spots=[0,25,50].flatMap(inward=>[0,20,-20,40,-40,60,-60].map(slide=>{
          const s=Math.max(0,Math.min(long,i*long/n+slide))
          return {x:Math.round(from.x+ux*s+uy*inward),y:Math.round(from.y+uy*s-ux*inward)}
        }))
        const spot=spots.find(p=>[...vias,...old].every(v=>Math.hypot(p.x-v.x,p.y-v.y)>=60) && drilled(p))
        if (spot) vias.push(spot)
      }
    }
  }
  if (step==='stitch') for (let x=rim+via.d;x<size.width-rim-via.d;x+=pitch/2) for (let y=-rim-via.d;y>rim+via.d-size.height;y-=pitch/2) {
    const p={x:Math.round(x),y:Math.round(y)}
    if ([...vias,...raw.vias.filter(v=>v.net===net)].every(v=>Math.hypot(p.x-v.x,p.y-v.y)>=pitch*0.8) && drilled(p)) vias.push(p)
  }
  return {vias,stubs}
}
