import {setImmediate as breathe} from 'node:timers/promises'
import {rotate,type Move,type Point,type RawBoard,type RawPart} from '../pcb/board.ts'
import type {Design} from './model.ts'
import {supplies,want} from './review.ts'

type Box=[number,number,number,number]
type Spot={x:number;y:number;rot:number}
type Pad=Point & {net:string}
type Item={
  part:RawPart; block:number; edge:boolean
  // 四个方向的外框和焊盘，都以元件原点为准，提前算好。
  boxes:Box[]; pads:Pad[][]; face:Point[]; plug:boolean; clock:boolean; regulator:boolean
  // 左右上下各要离板边多远。插口朝外的那边贴齐板边，插头才插得到底。
  rims:Box[]
}
export type Layout={width:number;height:number;holes:(Point & {d:number})[];groups:{block:string;moves:Move[]}[]}
const gap=28,rim=30,corner=250,letter=44
// 摆完要满足的用途要求，单位 mil：接口离板边、该靠近的、该离远的。
// 离远按板子对角线的两成算，最多 15 mm：发热和干扰看的是实际距离，板子大了不用跟着越离越远。
export const limits={edge:4/0.0254,near:8/0.0254,apart:(diagonal:number)=>Math.min(diagonal*0.2,15/0.0254)}

// 同一份设计每次都得到同样的摆法，讲解、撤销和复查才对得上。
function random(seed:number) {
  return ()=>{
    seed=(seed+0x6d2b79f5)|0
    let t=Math.imul(seed^seed>>>15,1|seed)
    t=t+Math.imul(t^t>>>7,61|t)^t
    return ((t^t>>>14)>>>0)/4294967296
  }
}
const at=([l,b,r,t]:Box,s:Spot):Box=>[l+s.x,b+s.y,r+s.x,t+s.y]
const apart=(a:Box,b:Box)=>Math.max(a[0]-b[2],b[0]-a[2],a[1]-b[3],b[1]-a[3])
const center=([l,b,r,t]:Box)=>({x:(l+r)/2,y:(b+t)/2})
const area=([l,b,r,t]:Box)=>(r-l)*(t-b)

function item(d:Design,part:RawPart):Item {
  const boxes:Box[]=[],pads:Pad[][]=[],face:Point[]=[]
  for (const rot of [0,90,180,270]) {
    const turn=(x:number,y:number)=>rotate(x-part.x,y-part.y,rot-part.rot)
    const [l,b,r,t]=part.box
    const points=[turn(l,b),turn(l,t),turn(r,b),turn(r,t)]
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y)
    const box:Box=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)]
    const list=part.pads.map(p=>({...turn(p.x,p.y),net:p.net??''}))
    // 接口的外壳往哪边多伸出一截，插口通常就朝哪边。
    const body=center(box),mid={x:list.reduce((s,p)=>s+p.x,0)/list.length,y:list.reduce((s,p)=>s+p.y,0)/list.length}
    boxes.push(box); pads.push(list); face.push({x:body.x-mid.x,y:body.y-mid.y})
  }
  const own=d.parts.find(p=>p.ref===part.ref)
  const rims=face.map(({x,y}):Box=>[[-x,y],[x,y],[y,x],[-y,x]].map(([out,side])=>
    own?.kind==='connector' && out!>25 && out!>Math.abs(side!)*2?0:rim) as Box)
  return {part,boxes,pads,face,rims,block:d.blocks.findIndex(b=>b.refs.includes(part.ref)),
    plug:own?.kind==='connector',clock:own?.kind==='crystal',regulator:own?.kind==='regulator',edge:own?.kind==='connector' || d.layout.edge.some(e=>e.ref===part.ref)}
}

const snap=(v:number)=>Math.round(v/10)*10
const empty=()=>({base:0,clash:0,bad:0,wrong:0,dry:0})
type Score=ReturnType<typeof empty>
const cost=(s:Score,penalty:number)=>s.base+s.clash*penalty
const compare=(a:Score,b:Score)=>a.bad-b.bad || a.wrong-b.wrong || a.dry-b.dry || cost(a,30)-cost(b,30)

export function prepare(d:Design,raw:RawBoard) {
  const items=raw.parts.map(p=>item(d,p))
  if (items.length!==d.parts.length || items.some(q=>q.block<0)) throw Error('电路板上的元件和设计不一致，请重新导入。')
  // 先放大的，结果更稳。
  // 一样大的按位号排：嘉立创每次给的先后不同，不定死的话同一份设计会摆出不同的样子，有时还要多算几分钟。
  items.sort((a,b)=>area(b.boxes[0]!)-area(a.boxes[0]!) || (a.part.ref<b.part.ref?-1:1))
  const index=new Map(items.map((q,i)=>[q.part.ref,i]))
  const blocks=d.blocks.map((_,b)=>items.flatMap((q,i)=>q.block===b?[i]:[]))
  const pair=(a:string,b:string)=>[index.get(a),index.get(b)] as const
  const near=d.layout.near.map(n=>pair(n.ref,n.to)).filter((p):p is readonly [number,number]=>p.every(i=>i!==undefined))
  // 该靠近的两件之间哪些脚连在一起，先算好：上百个脚的芯片每挪一步都重找一遍会很慢。除非只有地相连，否则不算地。
  const ground=new Set(d.nets.filter(n=>n.kind==='ground').map(n=>n.name))
  const links=near.map(([i,j])=>{
    const all=items[i]!.pads[0]!.flatMap((p,m)=>items[j]!.pads[0]!.flatMap((q,n)=>p.net && p.net===q.net?[{net:p.net,pair:[m,n] as const}]:[]))
    const signal=all.filter(l=>!ground.has(l.net))
    return (signal.length?signal:all).map(l=>l.pair)
  })
  const away=d.layout.apart.map(n=>pair(n.ref,n.from)).filter((p):p is readonly [number,number]=>p.every(i=>i!==undefined))
  const rows=d.layout.rows.map(r=>r.refs.map(ref=>index.get(ref)).filter(i=>i!==undefined)).filter(r=>r.length>1)
  // 每个电源脚要有一颗电容守着（PLC-014），稳压芯片旁小电容比大电容更近（PLC-013）。
  const padsAt=(ref:string,pins:string[])=>{
    const i=index.get(ref)
    return i===undefined?[]:items[i]!.part.pads.flatMap((p,j)=>pins.includes(p.number)?[{i,j}]:[])
  }
  const feeds=supplies(d).map(s=>({pins:padsAt(s.ref,s.pins),regulator:items[index.get(s.ref)!]?.regulator,
    caps:s.caps.map(c=>({value:c.value,pads:padsAt(c.ref,[c.pin])})).filter(c=>c.pads.length)})).filter(s=>s.pins.length && s.caps.length)
  const clocks=items.flatMap((q,i)=>q.clock?[i]:[])
  // 直接挪到目标引脚旁边的走法：电容去电源脚，晶振去时钟脚。光靠随机挪，大板上很难碰对。
  const hooks=[...feeds.flatMap(f=>f.caps.map(c=>({to:f.pins,own:c.pads,far:70}))),...clocks.flatMap(i=>items[i]!.part.pads.flatMap((p,j)=>{
    const to=p.net?items.flatMap((q,n)=>q.regulator || q.part.pads.length<6?[]:q.part.pads.flatMap((o,m)=>o.net===p.net?[{i:n,j:m}]:[])):[]
    return to.length && d.nets.find(n=>n.name===p.net)?.kind!=='ground'?[{to,own:[{i,j}],far:130}]:[]
  }))]
  // 每个方向的插口朝向、排针是否顺着板边，移动时都不会变。
  const sides=[[-1,0],[1,0],[0,1],[0,-1]] as const
  const facing=items.map(q=>q.face.map((f,rot)=>{
    const size=Math.hypot(f.x,f.y),pads=q.pads[rot]!
    const span=(key:'x'|'y')=>Math.max(...pads.map(p=>p[key]))-Math.min(...pads.map(p=>p[key]))
    const along=span('x')-span('y')
    return sides.map(([x,y])=>{
      const dot=size>12?(f.x*x+f.y*y)/size:1,across=(x?along:-along)>1
      return {ok:dot>0.7 && !across,price:q.plug?(1-dot)*250+(across?900:0):0}
    })
  }))
  const docks=items.map((q,i)=>!q.plug?[]:facing[i]!.flatMap((a,rot)=>a.flatMap(({ok},side)=>ok?[{rot,side}]:[])))
  const plugs=docks.flatMap((k,i)=>k.length?[i]:[]),banks=rows.filter(r=>r.every(i=>docks[i]!.length))
  const pins=new Map<string,{i:number;j:number}[]>()
  for (const [i,q] of items.entries()) for (const [j,p] of q.pads[0]!.entries()) {
    if (!pins.has(p.net)) pins.set(p.net,[])
    pins.get(p.net)!.push({i,j})
  }
  // 地靠铺铜连，不必拉近；带负载的线要短而粗。
  const nets=d.nets.filter(n=>n.kind!=='ground').map(n=>{
    const on=pins.get(n.name) ?? []
    // 晶振的两根线最怕长（PLC-023）。
    return {on,weight:on.some(({i})=>items[i]!.clock)?8:n.kind==='load'?1.6:n.kind==='power'?0.6:1}
  }).filter(n=>n.on.length>1)
  // 四角有安装孔，剩余周长还得装得下所有接口及其间距。
  const front=plugs.reduce((sum,i)=>sum+gap+Math.min(...docks[i]!.map(({rot,side})=>{
    const [l,b,r,t]=items[i]!.boxes[rot]!
    return side<2?t-b:r-l
  })),0)
  return {items,start,front}

  function start(width:number,height:number,holes:Layout['holes'],seed:number) {
    const next=random(seed),diagonal=Math.hypot(width,height)
    const blocked=holes.map((h):Box=>[h.x-h.d/2-40,h.y-h.d/2-40,h.x+h.d/2+40,h.y+h.d/2+40])
    const spots:Spot[]=items.map(()=>({x:width*(0.2+0.6*next()),y:-height*(0.2+0.6*next()),rot:Math.floor(next()*4)}))
    const edge=(a:Box,k:number)=>k===0?a[0]:k===1?width-a[2]:k===2?-a[3]:height+a[1]
    const nearest=(a:Box)=>Math.min(a[0],width-a[2],-a[3],height+a[1])
    // 接口始终沿板边搜索，板边放不下就换大一档。外壳有明确朝向时与板边齐平。
    function dock(i:number,s:Spot,side?:number) {
      const q=items[i]!,a=at(q.boxes[s.rot]!,s)
      if (side===undefined) {
        side=0
        for (let k=1;k<4;k++) if (edge(a,k)<edge(a,side)) side=k
      }
      if (!facing[i]![s.rot]![side]!.ok) {
        const other=docks[i]!.find(d=>d.side===side)
        if (other) s.rot=other.rot
      }
      const shift=q.rims[s.rot]![side]!-edge(at(q.boxes[s.rot]!,s),side)
      if (side<2) s.x+=side?-shift:shift
      else s.y+=side===2?-shift:shift
    }
    for (const [i,q] of items.entries()) if (q.plug) dock(i,spots[i]!)
    const boxes=items.map((q,i)=>at(q.boxes[spots[i]!.rot]!,spots[i]!))
    const padOf=(i:number,j:number)=>{
      const s=spots[i]!,p=items[i]!.pads[s.rot]![j]!
      return {x:p.x+s.x,y:p.y+s.y}
    }
    const squared=(i:number,m:number,j:number,n:number)=>{
      const a=spots[i]!,b=spots[j]!,p=items[i]!.pads[a.rot]![m]!,q=items[j]!.pads[b.rot]![n]!
      const dx=p.x+a.x-(q.x+b.x),dy=p.y+a.y-(q.y+b.y)
      return dx*dx+dy*dy
    }
    const reach=(a:{i:number;j:number}[],b:{i:number;j:number}[])=>{
      let best=Infinity
      for (const p of a) for (const q of b) best=Math.min(best,squared(p.i,p.j,q.i,q.j))
      return Math.sqrt(best)
    }

    // 退火时重叠的权重一直在变，单独存未加权的量。验收用整数计数，避免浮点残差挡住可行解。
    const slack=8
    function overlap(s:Score,v:number) {
      if (v>0) s.clash+=v
      if (v>slack) s.bad++
    }
    function pairScore(s:Score,a:Box,b:Box,mixed:boolean) {
      const far=apart(a,b)
      if (far<gap) overlap(s,gap-far)
      if (mixed && far<want.plug+8) {
        s.base+=(want.plug+8-far)*6
        s.dry++
      }
    }
    type Term={read:(s:Score)=>void;last:Score;trial:Score;stamp:number}
    const terms:Term[]=[],affected=items.map(()=>[] as Term[])
    function add(members:number[],read:Term['read']) {
      const t={read,last:empty(),trial:empty(),stamp:0}
      terms.push(t)
      for (const i of new Set(members)) affected[i]!.push(t)
    }
    for (const [i,q] of items.entries()) add([i],s=>{
      const a=boxes[i]!,rot=spots[i]!.rot,rims=q.rims[rot]!,dist=nearest(a)
      for (let k=0;k<4;k++) overlap(s,rims[k]!-edge(a,k))
      for (const b of blocked) overlap(s,-apart(a,b))
      if (q.clock) s.base+=Math.max(0,want.clockEdge-dist)*0.5
      if (q.part.pads.length>60) {
        const c=center(a)
        s.base+=Math.hypot(c.x-width/2,c.y+height/2)*12
      }
      if (!q.edge) return
      if (q.plug) {
        if (dist>limits.edge-5) s.wrong++
        const off=dist-limits.edge+20
        if (off>0) s.base+=off*10+4000
      }
      let best=Infinity
      for (let k=0;k<4;k++) best=Math.min(best,Math.max(0,edge(a,k)-rims[k]!)*5+facing[i]![rot]![k]!.price)
      s.base+=best
    })
    for (const {on,weight} of nets) add(on.map(p=>p.i),s=>{
      let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity
      for (const {i,j} of on) {
        const a=spots[i]!,p=items[i]!.pads[a.rot]![j]!,x=p.x+a.x,y=p.y+a.y
        l=Math.min(l,x);r=Math.max(r,x);b=Math.min(b,y);t=Math.max(t,y)
      }
      s.base+=(r-l+t-b)*weight
    })
    for (const f of feeds) {
      const small=f.regulator?Math.min(...f.caps.filter(c=>c.value).map(c=>c.value)):Infinity
      add([f.pins[0]!.i,...f.caps.map(c=>c.pads[0]!.i)],s=>{
        let close=Infinity,best=Infinity
        for (const c of f.caps) {
          const far=reach(f.pins,c.pads)
          close=Math.min(close,far)
          if (c.value===small) best=Math.min(best,far)
        }
        if (close>want.near-3) s.dry++
        s.base+=close*2+Math.max(0,close-want.near+12)*20
        if (best<Infinity) s.base+=Math.max(0,best-close)*12
      })
    }
    for (const [k,[i,j]] of near.entries()) add([i,j],s=>{
      const far=apart(boxes[i]!,boxes[j]!)
      let best=Infinity
      for (const [m,n] of links[k]!) best=Math.min(best,squared(i,m,j,n))
      const close=best<Infinity?Math.sqrt(best):Math.max(0,far)
      s.base+=close*3+Math.max(0,far-limits.near+20)*8
      if (far>limits.near-15) s.wrong++
    })
    for (const [i,j] of away) add([i,j],s=>{
      const far=Math.max(0,apart(boxes[i]!,boxes[j]!))
      s.base+=Math.max(0,diagonal*0.45-far)*4+Math.max(0,limits.apart(diagonal)+20-far)*10
      if (far<limits.apart(diagonal)+5) s.wrong++
    })
    for (const row of rows) {
      const word=Math.max(...row.map(i=>items[i]!.part.ref.length))*letter+20
      add(row,s=>{
        const c=row.map(i=>center(boxes[i]!))
        const spread=(main:'x'|'y',cross:'x'|'y')=>{
          const line=c.map(p=>p[cross]).sort((a,b)=>a-b)[c.length>>1]!
          const step=(c.at(-1)![main]-c[0]![main])/(c.length-1)
          return c.reduce((v,p,k)=>v+Math.abs(p[cross]-line)*12+(k?Math.abs(p[main]-c[k-1]![main]-step)*4:0),0)
            +Math.max(0,word-Math.abs(step))*c.length*2
        }
        s.base+=Math.min(spread('x','y'),spread('y','x'))
        for (const i of row) {
          if (spots[i]!.rot!==spots[row[0]!]!.rot) s.base+=600
          if (!items[i]!.edge) s.base+=Math.max(0,90-nearest(boxes[i]!))*3
        }
      })
    }
    for (const group of blocks) if (group.length>1) add(group,s=>{
      let x=0,y=0
      for (const i of group) {
        const a=boxes[i]!
        x+=(a[0]+a[2])/2
        y+=(a[1]+a[3])/2
      }
      x/=group.length
      y/=group.length
      for (const i of group) {
        const a=boxes[i]!
        s.base+=(Math.abs((a[0]+a[2])/2-x)+Math.abs((a[1]+a[3])/2-y))*0.25
      }
    })

    function accumulate(s:Score,a:Score,sign:number) {
      s.base+=a.base*sign
      s.clash+=a.clash*sign
      s.bad+=a.bad*sign
      s.wrong+=a.wrong*sign
      s.dry+=a.dry*sign
    }
    function full(init=false) {
      const s=empty()
      for (let i=0;i<items.length;i++) for (let j=0;j<i;j++)
        pairScore(s,boxes[i]!,boxes[j]!,items[i]!.plug!==items[j]!.plug)
      for (const t of terms) {
        if (init) {
          t.read(t.last)
          accumulate(s,t.last,1)
        } else t.read(s)
      }
      return s
    }
    const total=full(true)
    const moved:number[]=[],old=spots.slice(),prior=boxes.slice(),dirty:Term[]=[]
    let stamp=0
    function move(i:number,to:Partial<Spot>,side?:number|null) {
      if (spots[i]===old[i]) moved.push(i)
      const s={...spots[i]!,...to}
      if (items[i]!.plug && side!==null) dock(i,s,side)
      spots[i]=s
      boxes[i]=at(items[i]!.boxes[s.rot]!,s)
    }
    // 多件一起动时，共用的网络、供电组和元件对只能算一次。试走期间保留上一步的缓存。
    function preview() {
      const minus=empty(),plus=empty()
      stamp++
      for (const i of moved) {
        for (const t of affected[i]!) if (t.stamp!==stamp) {
          t.stamp=stamp
          dirty.push(t)
          const v=t.trial
          v.base=v.clash=v.bad=v.wrong=v.dry=0
          t.read(v)
          accumulate(minus,t.last,1)
          accumulate(plus,v,1)
        }
        const a=prior[i]!,b=boxes[i]!,plug=items[i]!.plug
        for (let j=0;j<items.length;j++) {
          if (j>=i && boxes[j]!==prior[j]) continue
          const mixed=plug!==items[j]!.plug
          pairScore(minus,a,prior[j]!,mixed)
          pairScore(plus,b,boxes[j]!,mixed)
        }
      }
      accumulate(plus,minus,-1)
      accumulate(plus,total,1)
      return plus
    }
    function finish(accepted?:Score) {
      if (accepted) {
        Object.assign(total,accepted)
        for (const t of dirty) {
          const prev=t.last
          t.last=t.trial
          t.trial=prev
        }
        for (const i of moved) {old[i]=spots[i]!;prior[i]=boxes[i]!}
      } else {
        for (const i of moved) {spots[i]=old[i]!;boxes[i]=prior[i]!}
      }
      moved.length=dirty.length=0
    }
    function propose(heat:number) {
      const i=Math.floor(next()*items.length)
      const reach=20+heat*width*0.5,dx=(next()*2-1)*reach,dy=(next()*2-1)*reach
      const pick=next(),block=blocks[items[i]!.block]!
      if (hooks.length && next()<0.06) {
        const h=hooks[Math.floor(next()*hooks.length)]!,pin=h.to[Math.floor(next()*h.to.length)]!,own=h.own[0]!
        const rot=Math.floor(next()*4),a=Math.floor(next()*8)*Math.PI/4,long=h.far*(1+next()*0.8)
        const p=padOf(pin.i,pin.j),q=items[own.i]!.pads[rot]![own.j]!
        move(own.i,{x:snap(p.x+Math.cos(a)*long-q.x),y:snap(p.y+Math.sin(a)*long-q.y),rot})
        return 'hook'
      } else if (plugs.length && next()<0.08) {
        const bank=banks.length && next()<0.5?banks[Math.floor(next()*banks.length)]!:undefined
        const group=bank ?? [plugs[Math.floor(next()*plugs.length)]!]
        const first=docks[group[0]!]!,{rot,side}=first[Math.floor(next()*first.length)]!
        const turns=group.map(n=>(docks[n]!.find(k=>k.side===side && k.rot===rot) ?? docks[n]!.find(k=>k.side===side))?.rot ?? rot)
        const upright=side<2,sizes=group.map((n,k)=>{const [l,b,r,t]=items[n]!.boxes[turns[k]!]!;return upright?t-b:r-l})
        const step=(Math.max(...sizes)+gap+10+next()*200*heat)*(next()<0.5?-1:1),long=upright?height:width
        const room=long-Math.abs(step)*(group.length-1),start=room*next()+(step<0?long-room:0)
        for (const [k,n] of group.entries()) {
          const [l,b,r,t]=items[n]!.boxes[turns[k]!]!,mid=start+k*step
          move(n,{x:snap(mid-(l+r)/2),y:snap(-mid-(b+t)/2),rot:turns[k]!},side)
        }
        return 'dock'
      } else if (rows.length && pick<0.12) {
        // 一排灯或按键要一起动，单个挪永远走不出去。
        const row=rows[Math.floor(next()*rows.length)]!
        if (next()<0.6) for (const n of row) move(n,{x:snap(spots[n]!.x+dx),y:snap(spots[n]!.y+dy)})
        else {
          const rot=Math.floor(next()*4),upright=next()<0.5,back=next()<0.5?-1:1
          const size=Math.max(...row.map(n=>{const [l,b,r,t]=items[n]!.boxes[rot]!;return upright?t-b:r-l}))
          const step=snap(size+gap+10+next()*250*heat)*back,from=spots[row[0]!]!,{x,y}=from
          for (const [k,n] of row.entries()) move(n,{x:snap(x+dx+(upright?0:k*step)),y:snap(y+dy+(upright?k*step:0)),rot})
        }
        return 'row'
      } else if (pick<0.2 && (block.length<=20 || next()*block.length<20)) {
        for (const n of block) move(n,{x:snap(spots[n]!.x+dx),y:snap(spots[n]!.y+dy)})
        return 'block'
      } else if (pick<0.35 && items.length>1) {
        const j=(i+1+Math.floor(next()*(items.length-1)))%items.length,{x,y}=spots[i]!
        move(i,{x:spots[j]!.x,y:spots[j]!.y}); move(j,{x,y})
        return 'swap'
      } else if (pick<0.55) {
        move(i,{rot:Math.floor(next()*4)})
        return 'turn'
      }
      move(i,{x:snap(spots[i]!.x+dx),y:snap(spots[i]!.y+dy)})
      return 'single'
    }

    async function solve(rounds:number,signal?:AbortSignal) {
      let kept:Spot[]|undefined,best:Score|undefined
      let until=performance.now()+15
      async function pause() {
        await breathe()
        signal?.throwIfAborted()
        until=performance.now()+15
      }
      for (let k=0;k<rounds;k++) {
        if (performance.now()>=until) await pause()
        const heat=1-k/rounds,temperature=600*heat**2+0.5
        const penalty=1+80*(1-heat)+Math.max(0,0.3-heat)*1500
        propose(heat)
        const trial=preview(),delta=cost(trial,penalty)-cost(total,penalty)
        finish(delta<=0 || next()<Math.exp(-delta/temperature)?trial:undefined)
        if (heat<0.4 && (!best || compare(total,best)<0)) {
          best={...total}
          kept=spots.slice()
        }
      }
      if (!kept) return
      for (const [i,s] of kept.entries()) move(i,s,null)
      finish(preview())
      // 先把只差一两格的重叠解开，避免为一处小偏差放大整板。
      const improve=()=>{
        const trial=preview()
        finish(compare(trial,total)<0?trial:undefined)
      }
      async function polish() {
        for (const step of [80,40,20,10]) for (const [i,s] of spots.entries()) {
          if (performance.now()>=until) await pause()
          for (let rot=0;rot<4;rot++) for (const dx of [0,-step,step]) for (const dy of [0,-step,step]) {
            move(i,{x:s.x+dx,y:s.y+dy,rot})
            improve()
          }
        }
      }
      if (total.bad) await polish()
      // 一排插座可能把另一排堵住，沿四边找空位比重跑整块板便宜。
      for (const i of plugs) {
        if (!total.bad) break
        if (!boxes.some((a,j)=>j!==i && apart(a,boxes[i]!)<gap-slack)) continue
        for (const {rot,side} of docks[i]!) for (let v=corner;v<(side<2?height:width)-corner;v+=20) {
          if (performance.now()>=until) await pause()
          move(i,{x:v,y:-v,rot},side)
          improve()
        }
      }
      if (total.bad) return
      // 随机挪到最后常差零点几毫米，在目标附近逐格试一遍，只收更好的。
      for (let pass=0;pass<2;pass++) {
        const loose=new Map<number,Point>(),thirst:[number,Point][]=[]
        for (const f of feeds) if (Math.min(...f.caps.map(c=>reach(f.pins,c.pads)))>want.near-3) {
          const pin=f.pins[0]!
          // 每个缺电容的脚都要轮到，各试最近的几颗；几个脚共用一批电容时，不能全往第一个脚旁边挤。
          for (const c of f.caps.map(c=>({i:c.pads[0]!.i,far:reach([pin],c.pads)})).sort((a,b)=>a.far-b.far).slice(0,4)) thirst.push([c.i,padOf(pin.i,pin.j)])
        }
        for (const [i,j] of near) if (apart(boxes[i]!,boxes[j]!)>limits.near-15) loose.set(i,center(boxes[j]!))
        for (const [i,a] of boxes.entries()) for (const [j,b] of boxes.entries())
          if (items[i]!.plug && !items[j]!.plug && apart(a,b)<want.plug+8 && !loose.has(j)) loose.set(j,center(b))
        if (!loose.size && !thirst.length) break
        for (const [i,to] of [...loose,...thirst]) {
          const size=items[i]!.boxes[0]!,span=Math.min(400,160+Math.max(size[2]-size[0],size[3]-size[1]))
          for (let rot=0;rot<4;rot++) for (let dx=-span;dx<=span;dx+=20) for (let dy=-span;dy<=span;dy+=20) {
            if (performance.now()>=until) await pause()
            move(i,{x:snap(to.x+dx),y:snap(to.y+dy),rot})
            const a=boxes[i]!
            if (nearest(a)<0 || boxes.some((b,j)=>j!==i && apart(a,b)<gap-slack)) {finish();continue}
            improve()
          }
        }
      }
      // 封装相近的元件挤在同一侧时，单独挪都没有空间，互换可缩短飞线、理顺排的顺序。
      for (let pass=0;pass<2;pass++) {
        for (let i=0;i<items.length;i++) for (let j=0;j<i;j++) {
          if (items[i]!.plug!==items[j]!.plug) continue
          if (performance.now()>=until) await pause()
          const a=spots[i]!
          move(i,spots[j]!)
          move(j,a)
          improve()
        }
        await polish()
      }
      return {spots,score:total}
    }
    return {solve,propose,preview,finish,total,full,spots}
  }
}

function labels(items:Item[],spots:Spot[],width:number,height:number,holes:Layout['holes']) {
  const taken:Box[]=[...items.map((q,i)=>at(q.boxes[spots[i]!.rot]!,spots[i]!)),
    ...holes.map((h):Box=>[h.x-h.d/2,h.y-h.d/2,h.x+h.d/2,h.y+h.d/2])]
  const pads=items.flatMap((q,i)=>{
    const s=spots[i]!,flat=(s.rot*90-q.part.rot)%180===0
    return q.part.pads.map(({w,h},j):Box=>{
      const p=q.pads[s.rot]![j]!,x=(flat?w:h)/2,y=(flat?h:w)/2
      return [p.x+s.x-x,p.y+s.y-y,p.x+s.x+x,p.y+s.y+y]
    })
  })
  return items.map((q,i)=>{
    const [l,b,r,t]=taken[i]!,w=q.part.ref.length*letter/2,h=30,x=(l+r)/2,y=(b+t)/2
    const options:Point[]=[]
    for (const far of [8,30,60]) for (const shift of [0,-0.35,0.35]) {
      const dx=shift*(r-l),dy=shift*(t-b)
      options.push({x:x+dx,y:t+h+far},{x:x+dx,y:b-h-far},{x:l-w-far,y:y+dy},{x:r+w+far,y:y+dy})
    }
    // 近处没空位就在四周一圈圈往外找，宁可离远一点也不压在焊盘上。
    for (let far=20;far<=200;far+=20) for (let k=0;k<24;k++) {
      const a=k*Math.PI/12
      options.push({x:x+Math.cos(a)*((r-l)/2+w+far),y:y+Math.sin(a)*((t-b)/2+h+far)})
    }
    const boxOf=(p:Point):Box=>[p.x-w,p.y-h,p.x+w,p.y+h]
    const inside=([l,b,r,t]:Box)=>l>10 && r<width-10 && t<-10 && b>10-height
    // 位号离自己的元件要比离别的元件近，不然会认错。
    let first:Point|undefined
    const free=options.find(p=>{
      const box=boxOf(p)
      if (!inside(box) || taken.some(o=>apart(o,box)<=4)) return false
      first??=p
      const own=apart(taken[i]!,box)
      return items.every((_,j)=>j===i || apart(taken[j]!,box)>=own)
    }) ?? first
    // 实在没空位就印在元件身下，焊好后会被挡住，但不压焊盘，也不压别的字。
    const label=free ?? [{x,y},...options].find(p=>{
      const box=boxOf(p)
      return inside(box) && pads.every(o=>apart(o,box)>4) && taken.every((o,j)=>j<items.length || apart(o,box)>4)
    }) ?? {x,y}
    taken.push(boxOf(label))
    return label
  })
}

// 按用途摆元件：接口靠边、去耦电容贴芯片、怕光怕热的离远。放不下就把板子放大一点再来。
export async function layout(d:Design,raw:RawBoard,signal?:AbortSignal,{grow=1}:{grow?:number}={}):Promise<Layout> {
  signal?.throwIfAborted()
  const {items,start,front}=prepare(d,raw)
  const need=items.reduce((s,q)=>{const [l,b,r,t]=q.boxes[0]!;return s+(r-l+gap+40)*(t-b+gap+40)},0)
  const longest=Math.max(...items.map(q=>{const [l,b,r,t]=q.boxes[0]!;return Math.max(r-l,t-b)}))
  const n=items.length,rounds=n<=30?4000+n*1200:n<=60?n*1800:n*1500
  let scale=(raw.parts.some(p=>p.pads.length>60)?2.6:1.9)*grow
  const aspect=1.3,reserve=4*corner*corner*0.4,minHeight=(front+8*corner)/(2*(1+aspect))
  scale=Math.max(scale,(aspect*minHeight**2-reserve)/need)
  let best:{width:number;height:number;holes:Layout['holes'];spots:Spot[];score:Score}|undefined
  for (let i=0;i<12;i++,scale*=i<3?1.2:1.6) {
    const h=Math.sqrt((need*scale+reserve)/aspect)
    const width=Math.ceil(Math.max(h*aspect,longest+2*corner,1000)/50)*50
    const height=Math.ceil(Math.max(h,800)/50)*50
    const holes=[130,width-130].flatMap(x=>[-130,130-height].map(y=>({x,y,d:126})))
    const seeds=n>60?4:6
    for (let seed=1;seed<=seeds;seed++) {
      await breathe()
      signal?.throwIfAborted()
      const result=await start(width,height,holes,seed).solve(rounds,signal)
      if (result && (!best || compare(result.score,best.score)<0)) best={width,height,holes,...result}
      if (seed>=3 && best && !best.score.wrong && (n>30 || !best.score.dry)) break
    }
    // 要求之间可能本来就冲突，已有可行解时最多再放大两档。
    if (best && (!best.score.wrong || i>=2)) break
  }
  if (!best) throw Error('元件太多，自动摆放没有找到放得下的位置，请手工摆放。')
  const {width,height,holes,spots}=best
  await breathe()
  signal?.throwIfAborted()
  const text=labels(items,spots,width,height,holes)
  const moves=items.map((q,n):Move=>{
    const {x,y,rot}=spots[n]!
    return {id:q.part.id,ref:q.part.ref,x,y,rotation:rot*90,label:text[n]!}
  })
  return {width,height,holes,groups:d.blocks.map(b=>({block:b.id,moves:moves.filter(m=>b.refs.includes(m.ref))}))}
}
