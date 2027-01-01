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

const step=5
// 铺完铜还有脚连不上时，沿 5 mil 的格子走，可以打孔换面，不动别的线。
// 嘉立创的布线器也能补，但有时两分钟都不收工。找不到路就返回 undefined。shy 是晶振下面这类不许走线的地方。
export function mend(raw:RawBoard,rats:RawBoard['rats'],net:string,size:{width:number;height:number},shy:Zone[]=[]):Ground|undefined {
  // 先按平时的线宽和间距找，实在挤不过去再细一档，仍比板厂的最小值 4 mil 宽。
  return trace(raw,rats,net,size,shy,10,8) ?? (fine(raw)?trace(raw,rats,net,size,shy,8,6.5):undefined)
}
type Zone=readonly [number,number,number,number]
function trace(raw:RawBoard,rats:RawBoard['rats'],net:string,size:{width:number;height:number},shy:Zone[],width:number,room:number):Ground|undefined {
  const W=Math.ceil(size.width/step)+1,H=Math.ceil(size.height/step)+1,vias:Point[]=[],stubs:Stub[]=[]
  // 三张图：正面走线、背面走线、打孔，1 表示不行。
  const shut=[new Uint8Array(W*H),new Uint8Array(W*H),new Uint8Array(W*H)]
  const paint=(map:Uint8Array,[l,b,r,t]:readonly number[],far:(p:Point)=>number,keep:number)=>{
    for (let i=Math.max(0,Math.floor((l!-keep)/step));i<=Math.min(W-1,Math.ceil((r!+keep)/step));i++)
      for (let j=Math.max(0,Math.floor((-t!-keep)/step));j<=Math.min(H-1,Math.ceil((-b!+keep)/step));j++)
        if (far({x:i*step,y:-j*step})<keep) map[j*W+i]=1
  }
  for (const [k,inset] of [rim+width/2,rim+width/2,rim+via.d/2].entries()) for (let j=0;j<H;j++) for (let i=0;i<W;i++)
    if (i*step<inset || j*step<inset || size.width-i*step<inset || size.height-j*step<inset) shut[k]![j*W+i]=1
  const disc=(map:Uint8Array,p:Point,keep:number)=>paint(map,[p.x,p.y,p.x,p.y],q=>Math.hypot(q.x-p.x,q.y-p.y),keep)
  const half=width/2+room
  for (const p of raw.parts) for (const q of p.pads) {
    const box=[q.x-q.w/2,q.y-q.h/2,q.x+q.w/2,q.y+q.h/2] as const
    const far=(a:Point)=>Math.hypot(Math.max(0,Math.abs(a.x-q.x)-q.w/2),Math.max(0,Math.abs(a.y-q.y)-q.h/2))
    if (q.net!==net) for (const k of [0,1]) if (q.hole!=null || p.layer===k+1) paint(shut[k]!,box,far,half)
    paint(shut[2]!,box,far,via.d/2+(q.net===net?5:room+1))
  }
  for (const t of raw.tracks) if (t.net!==net) {
    const box=[Math.min(t.x1,t.x2),Math.min(t.y1,t.y2),Math.max(t.x1,t.x2),Math.max(t.y1,t.y2)] as const
    if (t.layer===1 || t.layer===2) paint(shut[t.layer-1]!,box,a=>toLine(a,t),t.width/2+half)
    paint(shut[2]!,box,a=>toLine(a,t),t.width/2+via.d/2+room+1)
  }
  for (const v of raw.vias) {
    const r=(v.d ?? via.d)/2
    if (v.net!==net) for (const k of [0,1]) disc(shut[k]!,v,r+half)
    disc(shut[2]!,v,r+via.d/2+holeGap)
  }
  for (const z of shy) for (const k of [0,1,2]) paint(shut[k]!,z,p=>Math.hypot(Math.max(0,z[0]-p.x,p.x-z[2]),Math.max(0,z[1]-p.y,p.y-z[3])),k<2?width/2+1:via.d/2+1)
  for (const h of raw.holes) for (const k of [0,1,2]) disc(shut[k]!,h,h.d/2+holeGap+(k<2?width/2:via.d/2))
  // 通孔和过孔贯穿整个叠层，但补线只能从外层进出，不能切开内层平面。
  const sides=(p:Point)=>{
    const on=new Set<number>()
    if (raw.vias.some(v=>v.net===net && Math.hypot(v.x-p.x,v.y-p.y)<(v.d ?? via.d)/2)) return [0,1]
    for (const a of raw.parts) for (const q of a.pads) if (q.net===net && toPad(p,q)<1) {
      if (q.hole!=null) return [0,1]
      on.add(a.layer)
    }
    for (const t of raw.tracks) if (t.net===net && toLine(p,t)<=t.width/2+1) on.add(t.layer)
    return [1,2].filter(layer=>on.has(layer)).map(layer=>layer-1)
  }
  const cell=(p:Point)=>Math.round(-p.y/step)*W+Math.round(p.x/step),point=(c:number)=>({x:c%W*step,y:-Math.floor(c/W)*step})
  for (const r of rats) {
    const a={x:r.x1,y:r.y1},b={x:r.x2,y:r.y2},from=sides(a),to=new Set(sides(b)),goal=cell(b),n=W*H
    if (!from.length || !to.size) return
    // 按走过的长度分桶，每次取最短的。打一个孔算 60 mil。
    const cost=new Int32Array(n*2).fill(1e9),back=new Int32Array(n*2).fill(-1),queue:number[][]=[]
    const push=(s:number,c:number,prev:number)=>{if (c<cost[s]!) {cost[s]=c;back[s]=prev;(queue[c]??=[]).push(s)}}
    for (const k of from) push(k*n+cell(a),0,-1)
    let end=-1
    for (let c=0;c<queue.length && end<0;c++) for (const s of queue[c] ?? []) {
      if (cost[s]!==c) continue
      const k=s>=n?1:0,i=s-k*n
      if (i===goal && to.has(k)) {end=s;break}
      for (const [dx,dy,w] of [[1,0,5],[-1,0,5],[0,1,5],[0,-1,5],[1,1,7],[1,-1,7],[-1,1,7],[-1,-1,7]] as const) {
        const x=i%W+dx,y=Math.floor(i/W)+dy
        if (x>=0 && y>=0 && x<W && y<H && (!shut[k]![y*W+x] || y*W+x===goal)) push(k*n+y*W+x,c+w,s)
      }
      if (!shut[2]![i] && !shut[1-k]![i]) push((1-k)*n+i,c+60,s)
    }
    if (end<0) return
    const path:{k:number;p:Point}[]=[]
    for (let s=end;s>=0;s=back[s]!) path.unshift({k:s>=n?1:0,p:point(s%n)})
    // 两头落在真正的脚上，同一方向的格子并成一段。
    const first=path[0]!,last=path.at(-1)!
    for (const [e,p] of [[first,a],[last,b]] as const) if (e.p.x!==p.x || e.p.y!==p.y) stubs.push({layer:e.k+1,x1:p.x,y1:p.y,x2:e.p.x,y2:e.p.y,width})
    let start=first
    for (let i=1;i<path.length;i++) {
      const was=path[i-1]!,now=path[i]!,then=path[i+1]
      if (was.k!==now.k) {vias.push(now.p);disc(shut[2]!,now.p,via.d+holeGap);start=now;continue}
      if (then && then.k===now.k && then.p.x-now.p.x===now.p.x-was.p.x && then.p.y-now.p.y===now.p.y-was.p.y) continue
      stubs.push({layer:now.k+1,x1:start.p.x,y1:start.p.y,x2:now.p.x,y2:now.p.y,width}); start=now
    }
  }
  return {vias,stubs}
}
const toPad=(p:Point,q:{x:number;y:number;w:number;h:number})=>
  Math.hypot(Math.max(0,Math.abs(p.x-q.x)-q.w/2),Math.max(0,Math.abs(p.y-q.y)-q.h/2))

// 平面网络的贴片脚要在布线前打过孔，免得被别的线围住；
// 为 stitch 时在布完线后的空地方补孔，把两面的地缝在一起。
export function groundVias(raw:RawBoard,net:string,size:{width:number;height:number},step:'pins'|'stitch',shy:Zone[]=[]):Ground {
  const vias:Point[]=[],stubs:Stub[]=[]
  const pads=raw.parts.flatMap(p=>p.pads.map(q=>({...q,layer:q.hole==null?p.layer:0})))
  const toBox=toPad
  // layer 为 0 表示穿过所有层。
  function free(p:Point,r:number,layer:number,room=clear) {
    if (p.x-r<rim || p.y+r>-rim || size.width-p.x-r<rim || size.height+p.y-r<rim) return false
    // 晶振下面不许走线，也不打这个网络的孔。地铜照铺，不受影响。
    if (shy.some(([l,b,R,t])=>Math.hypot(Math.max(0,l-p.x,p.x-R),Math.max(0,b-p.y,p.y-t))<r+1)) return false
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
    // 旁边已经有同网过孔就共用，不重复打。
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
