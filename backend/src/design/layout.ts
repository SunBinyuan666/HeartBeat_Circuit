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

async function solve(d:Design,items:Item[],width:number,height:number,holes:Layout['holes'],seed:number,rounds:number) {
  const next=random(seed),index=new Map(items.map((q,i)=>[q.part.ref,i]))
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
  // 接口直接贴到某一边的走法：插口朝外、一排脚顺着板边。接口多时光靠随机挪，总有几个留在板子中间。
  const docks=items.map(q=>!q.plug?[]:[0,1,2,3].flatMap(rot=>[[-1,0],[1,0],[0,1],[0,-1]].flatMap(([x,y],side)=>{
    const f=q.face[rot]!,size=Math.hypot(f.x,f.y),pads=q.pads[rot]!
    const span=(key:'x'|'y')=>Math.max(...pads.map(p=>p[key]))-Math.min(...pads.map(p=>p[key]))
    const along=span('x')-span('y')
    return (size<=12 || f.x*x!+f.y*y!>size*0.7) && (x?along:-along)<=1?[{rot,side}]:[]
  })))
  const plugs=docks.flatMap((k,i)=>k.length?[i]:[]),banks=rows.filter(r=>r.every(i=>docks[i]!.length))
  const diagonal=Math.hypot(width,height)
  // 地靠铺铜连，不必拉近；带负载的线要短而粗。
  const nets=d.nets.filter(n=>n.kind!=='ground').map(n=>{
    const on=items.flatMap((q,i)=>q.pads[0]!.flatMap((p,j)=>p.net===n.name?[{i,j}]:[]))
    // 晶振的两根线最怕长（PLC-023）。
    return {on,weight:on.some(({i})=>items[i]!.clock)?8:n.kind==='load'?1.6:n.kind==='power'?0.6:1}
  }).filter(n=>n.on.length>1)
  const blocked=holes.map((h):Box=>[h.x-h.d/2-40,h.y-h.d/2-40,h.x+h.d/2+40,h.y+h.d/2+40])
  const spots:Spot[]=items.map(()=>({x:width*(0.2+0.6*next()),y:-height*(0.2+0.6*next()),rot:Math.floor(next()*4)}))
  const boxOf=(i:number)=>at(items[i]!.boxes[spots[i]!.rot]!,spots[i]!)
  const padOf=(i:number,j:number)=>{const p=items[i]!.pads[spots[i]!.rot]![j]!;return {x:p.x+spots[i]!.x,y:p.y+spots[i]!.y,net:p.net}}
  // 接口旁边要伸得进烙铁和手指（PLC-009），接口和接口之间不用。
  const tight=(boxes:Box[])=>{
    let sum=0,count=0
    for (const [i,a] of boxes.entries()) if (items[i]!.plug) for (const [j,b] of boxes.entries()) if (!items[j]!.plug) {
      const short=want.plug+8-apart(a,b)
      if (short>0) {sum+=short;count++}
    }
    return {sum,count}
  }
  const reach=(a:{i:number;j:number}[],b:{i:number;j:number}[])=>{
    let best=Infinity
    for (const p of a) for (const q of b) {
      const u=padOf(p.i,p.j),v=padOf(q.i,q.j)
      best=Math.min(best,Math.hypot(u.x-v.x,u.y-v.y))
    }
    return best
  }
  // 资料的建议还有几条没做到：电源脚旁没有电容，接口旁边太挤。
  const thirsty=()=>tight(items.map((_,i)=>boxOf(i))).count+feeds.filter(f=>Math.min(...f.caps.map(c=>reach(f.pins,c.pads)))>want.near-3).length
  // 坐标按 10 mil 取整，挤在一起时会差一两 mil。打分用足间距，验收时放宽到 slack，元件之间仍有 0.5 mm。
  const slack=8
  function clash(slack=0) {
    let bad=0
    const over=(v:number)=>Math.max(0,v-slack),boxes=items.map((_,i)=>boxOf(i))
    for (const [i,a] of boxes.entries()) {
      const [l,r,t,b]=items[i]!.rims[spots[i]!.rot]!
      bad+=over(l-a[0])+over(a[2]-width+r)+over(a[3]+t)+over(b-height-a[1])
      for (const b of blocked) bad+=over(-apart(a,b))
      for (let j=0;j<i;j++) bad+=over(gap-apart(a,boxes[j]!))
    }
    return bad
  }
  // 用途要求有几条没做到。留 5 mil 余量，读回来的外框会有一点误差。
  function missed() {
    const boxes=items.map((_,i)=>boxOf(i))
    return items.filter((q,i)=>{const [l,b,r,t]=boxes[i]!;return q.plug && Math.min(l,width-r,-t,height+b)>limits.edge-5}).length
      +near.filter(([i,j])=>apart(boxes[i]!,boxes[j]!)>limits.near-15).length
      +away.filter(([i,j])=>apart(boxes[i]!,boxes[j]!)<limits.apart(diagonal)+5).length
  }
  function cost(penalty:number) {
    let sum=clash()*penalty
    for (const {on,weight} of nets) {
      let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity
      for (const {i,j} of on) {const p=padOf(i,j);l=Math.min(l,p.x);r=Math.max(r,p.x);b=Math.min(b,p.y);t=Math.max(t,p.y)}
      sum+=(r-l+t-b)*weight
    }
    for (const f of feeds) {
      const all=f.caps.map(c=>({value:c.value,far:reach(f.pins,c.pads)})),close=Math.min(...all.map(c=>c.far))
      sum+=close*2+Math.max(0,close-want.near+12)*20
      if (!f.regulator) continue
      const small=Math.min(...all.filter(c=>c.value).map(c=>c.value))
      const best=Math.min(...all.filter(c=>c.value===small).map(c=>c.far))
      if (best<Infinity) sum+=Math.max(0,best-close)*12
    }
    const boxes=items.map((_,i)=>boxOf(i))
    sum+=tight(boxes).sum*6
    for (const i of clocks) {
      const [l,b,r,t]=boxes[i]!
      sum+=Math.max(0,want.clockEdge-Math.min(l,width-r,-t,height+b))*0.5
    }
    // 上百个脚的芯片四面都要出线，放在板子中间，不要挤到一边。
    for (const [i,q] of items.entries()) if (q.part.pads.length>60) {
      const c=center(boxes[i]!)
      sum+=Math.hypot(c.x-width/2,c.y+height/2)*12
    }
    for (const [k,[i,j]] of near.entries()) sum+=close(k)*3+Math.max(0,apart(boxes[i]!,boxes[j]!)-limits.near+20)*8
    for (const [i,j] of away) {
      const far=Math.max(0,apart(boxes[i]!,boxes[j]!))
      sum+=Math.max(0,diagonal*0.45-far)*4+Math.max(0,limits.apart(diagonal)+20-far)*10
    }
    for (const [i,q] of items.entries()) if (q.edge) {
      const [l,b,r,t]=boxes[i]!
      const sides=[[l,-1,0],[width-r,1,0],[-t,0,1],[height+b,0,-1]] as const
      const f=q.face[spots[i]!.rot]!,size=Math.hypot(f.x,f.y),pads=q.pads[spots[i]!.rot]!
      const span=(key:'x'|'y')=>Math.max(...pads.map(p=>p[key]))-Math.min(...pads.map(p=>p[key]))
      const along=span('x')-span('y')
      // 插口朝板外，一排脚顺着板边，线才插得进去。摆错方向比离边远一点更糟。
      const rims=q.rims[spots[i]!.rot]!
      if (q.plug) {
        const off=Math.min(...sides.map(s=>s[0]))-limits.edge+20
        // 没到板边就先记一大笔，免得有的接口躲在另一排后面不出来。
        if (off>0) sum+=off*10+4000
      }
      sum+=Math.min(...sides.map(([gap,x,y],k)=>Math.max(0,gap-rims[k]!)*5+
        (q.plug && size>12?(1-(f.x*x+f.y*y)/size)*250:0)+(q.plug && (x?along:-along)>1?900:0)))
    }
    // 排成一排：同一条线上、间隔相等、朝向一致，横着竖着都行。
    for (const row of rows) {
      // 间隔至少放得下位号，靠板边那侧也给位号留一行字的地方。
      const word=Math.max(...row.map(i=>items[i]!.part.ref.length))*letter+20
      const spread=(main:'x'|'y',cross:'x'|'y')=>{
        const c=row.map(i=>center(boxes[i]!)),line=c.map(p=>p[cross]).sort((a,b)=>a-b)[c.length>>1]!
        const step=(c.at(-1)![main]-c[0]![main])/(c.length-1)
        return c.reduce((s,p,k)=>s+Math.abs(p[cross]-line)*12+(k?Math.abs(p[main]-c[k-1]![main]-step)*4:0),0)
          +Math.max(0,word-Math.abs(step))*c.length*2
      }
      sum+=Math.min(spread('x','y'),spread('y','x'))+row.filter(i=>spots[i]!.rot!==spots[row[0]!]!.rot).length*600
      for (const i of row) if (!items[i]!.edge) {
        const [l,b,r,t]=boxes[i]!
        sum+=Math.max(0,90-Math.min(l,width-r,-t,height+b))*3
      }
    }
    // 同一功能的元件聚在一起，讲解时能一眼看清是哪一块。
    for (const [b] of d.blocks.entries()) {
      const mine=items.flatMap((q,i)=>q.block===b?[center(boxes[i]!)]:[])
      if (mine.length<2) continue
      const x=mine.reduce((s,p)=>s+p.x,0)/mine.length,y=mine.reduce((s,p)=>s+p.y,0)/mine.length
      for (const p of mine) sum+=(Math.abs(p.x-x)+Math.abs(p.y-y))*0.25
    }
    return sum
  }
  function close(k:number) {
    const [i,j]=near[k]!
    let best=Infinity
    for (const [m,n] of links[k]!) {
      const u=padOf(i,m),v=padOf(j,n)
      best=Math.min(best,Math.hypot(u.x-v.x,u.y-v.y))
    }
    return best<Infinity?best:Math.max(0,apart(boxOf(i),boxOf(j)))
  }
  const snap=(v:number)=>Math.round(v/10)*10
  let now=cost(1),best=Infinity,wrong=Infinity,dry=Infinity,kept:Spot[]=[]
  for (let k=0;k<rounds;k++) {
    // 大板要算好几秒，隔一会儿让面板喘口气，不然界面会卡住。
    if (k%500===499) await breathe()
    const heat=1-k/rounds,temperature=600*heat**2+0.5,// 收尾时把重叠罚得更重：大芯片四周的电容都想贴上来，常常只差零点一毫米就压住芯片。
      penalty=1+80*(1-heat)+Math.max(0,0.3-heat)*1500
    if (k%400===0) now=cost(penalty)
    const i=Math.floor(next()*items.length)
    const reach=20+heat*width*0.5,dx=(next()*2-1)*reach,dy=(next()*2-1)*reach
    const pick=next(),before=new Map<number,Spot>()
    const move=(n:number,to:Partial<Spot>)=>{
      if (!before.has(n)) before.set(n,{...spots[n]!})
      Object.assign(spots[n]!,to)
    }
    if (hooks.length && next()<0.06) {
      const h=hooks[Math.floor(next()*hooks.length)]!,pin=h.to[Math.floor(next()*h.to.length)]!,own=h.own[0]!
      const rot=Math.floor(next()*4),a=Math.floor(next()*8)*Math.PI/4,long=h.far*(1+next()*0.8)
      const p=padOf(pin.i,pin.j),q=items[own.i]!.pads[rot]![own.j]!
      move(own.i,{x:snap(p.x+Math.cos(a)*long-q.x),y:snap(p.y+Math.sin(a)*long-q.y),rot})
    } else if (plugs.length && next()<0.08) {
      const bank=banks.length && next()<0.5?banks[Math.floor(next()*banks.length)]!:undefined
      const group=bank ?? [plugs[Math.floor(next()*plugs.length)]!]
      const first=docks[group[0]!]!,{rot,side}=first[Math.floor(next()*first.length)]!
      const turns=group.map(n=>(docks[n]!.find(k=>k.side===side && k.rot===rot) ?? docks[n]!.find(k=>k.side===side))?.rot ?? rot)
      const upright=side<2,sizes=group.map((n,k)=>{const [l,b,r,t]=items[n]!.boxes[turns[k]!]!;return upright?t-b:r-l})
      const step=(Math.max(...sizes)+gap+10+next()*200*heat)*(next()<0.5?-1:1),long=upright?height:width
      const room=long-Math.abs(step)*(group.length-1),start=room*next()+(step<0?long-room:0)
      for (const [k,n] of group.entries()) {
        const [l,b,r,t]=items[n]!.boxes[turns[k]!]!,rims=items[n]!.rims[turns[k]!]!,mid=start+k*step
        // 往板里取整，免得伸出板边。
        const x=side===0?Math.ceil((rims[0]-l)/10)*10:side===1?Math.floor((width-rims[1]-r)/10)*10:snap(mid-(l+r)/2)
        const y=side===2?Math.floor((-rims[2]-t)/10)*10:side===3?Math.ceil((rims[3]-height-b)/10)*10:snap(-mid-(b+t)/2)
        move(n,{x,y,rot:turns[k]!})
      }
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
    } else if (pick<0.2) {
      const block=items[i]!.block
      for (const [n,q] of items.entries()) if (q.block===block) move(n,{x:snap(spots[n]!.x+dx),y:snap(spots[n]!.y+dy)})
    } else if (pick<0.35 && items.length>1) {
      const j=(i+1+Math.floor(next()*(items.length-1)))%items.length,{x,y}=spots[i]!
      move(i,{x:spots[j]!.x,y:spots[j]!.y}); move(j,{x,y})
    } else if (pick<0.55) move(i,{rot:Math.floor(next()*4)})
    else move(i,{x:snap(spots[i]!.x+dx),y:snap(spots[i]!.y+dy)})
    const then=cost(penalty)
    if (then<=now || next()<Math.exp((now-then)/temperature)) now=then
    else for (const [n,old] of before) Object.assign(spots[n]!,old)
    if (heat<0.4 && (now<best || wrong || dry) && clash(slack)===0) {
      const miss=missed(),thirst=thirsty()
      if (miss<wrong || miss===wrong && (thirst<dry || thirst===dry && now<best)) {best=now;wrong=miss;dry=thirst;kept=spots.map(s=>({...s}))}
    }
  }
  // 随机挪到最后常差零点几毫米：把没到位的小件，在目标旁边逐格试一遍，只收更好的。
  for (let pass=0;kept.length && pass<2;pass++) {
    for (const [i,s] of kept.entries()) Object.assign(spots[i]!,s)
    const loose=new Map<number,Point>(),thirst:[number,Point][]=[],boxes=items.map((_,i)=>boxOf(i))
    for (const f of feeds) if (Math.min(...f.caps.map(c=>reach(f.pins,c.pads)))>want.near-3) {
      const pin=f.pins[0]!
      // 每个缺电容的脚都要轮到，各试最近的几颗；几个脚共用一批电容时，不能全往第一个脚旁边挤。
      for (const c of f.caps.map(c=>({i:c.pads[0]!.i,far:reach([pin],c.pads)})).sort((a,b)=>a.far-b.far).slice(0,4)) thirst.push([c.i,padOf(pin.i,pin.j)])
    }
    for (const [i,j] of near) if (apart(boxes[i]!,boxes[j]!)>limits.near-15) loose.set(i,center(boxes[j]!))
    for (const [i,a] of boxes.entries()) for (const [j,b] of boxes.entries())
      if (items[i]!.plug && !items[j]!.plug && apart(a,b)<want.plug && !loose.has(j)) loose.set(j,center(b))
    if (!loose.size && !thirst.length) break
    const rank=()=>[missed(),thirsty(),cost(30)] as const
    for (const [i,to] of [...loose,...thirst]) {
      let top=rank(),spot={...spots[i]!}
      const size=items[i]!.boxes[0]!,span=Math.min(400,160+Math.max(size[2]-size[0],size[3]-size[1]))
      for (let rot=0;rot<4;rot++) for (let dx=-span;dx<=span;dx+=20) for (let dy=-span;dy<=span;dy+=20) {
        Object.assign(spots[i]!,{x:snap(to.x+dx),y:snap(to.y+dy),rot})
        const box=boxOf(i)
        if (box[0]<0 || box[2]>width || box[3]>0 || box[1]<-height || items.some((_,j)=>j!==i && apart(box,boxOf(j))<gap-slack) || clash(slack)) continue
        const r=rank()
        if ((r[0]-top[0] || r[1]-top[1] || r[2]-top[2])<0) {top=r;spot={...spots[i]!}}
      }
      Object.assign(spots[i]!,spot)
      await breathe()
    }
    [wrong,dry,best]=rank()
    kept=spots.map(s=>({...s}))
  }
  // 坐标取整后插口可能还差几 mil，或者伸出去一点，最后推到正好贴齐。
  for (const [i,s] of kept.entries()) {
    const q=items[i]!,[l,b,r,t]=at(q.boxes[s.rot]!,s),gaps=[l,width-r,-t,height+b]
    const k=q.rims[s.rot]!.indexOf(0)
    if (k<0 || Math.abs(gaps[k]!)>40) continue
    if (k<2) s.x+=k?gaps[k]!:-gaps[k]!
    else s.y+=k===2?gaps[k]!:-gaps[k]!
  }
  return kept.length?{spots:kept,cost:best,wrong,dry}:undefined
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
    const open=options.filter(p=>inside(boxOf(p)) && taken.every(o=>apart(o,boxOf(p))>4))
    // 位号离自己的元件要比离别的元件近，不然会认错。
    const free=open.find(p=>items.every((_,j)=>j===i || apart(taken[j]!,boxOf(p))>=apart(taken[i]!,boxOf(p)))) ?? open[0]
    // 实在没空位就印在元件身下，焊好后会被挡住，但不压焊盘，也不压别的字。
    const label=free ?? [{x,y},...options].find(p=>inside(boxOf(p)) &&
      [...pads,...taken.slice(items.length)].every(o=>apart(o,boxOf(p))>4)) ?? {x,y}
    taken.push(boxOf(label))
    return label
  })
}

// 按用途摆元件：接口靠边、去耦电容贴芯片、怕光怕热的离远。放不下就把板子放大一点再来。
export async function layout(d:Design,raw:RawBoard,signal?:AbortSignal):Promise<Layout> {
  const items=raw.parts.map(p=>item(d,p))
  if (items.length!==d.parts.length || items.some(q=>q.block<0)) throw Error('电路板上的元件和设计不一致，请重新导入。')
  // 先放大的，结果更稳。
  // 一样大的按位号排：嘉立创每次给的先后不同，不定死的话同一份设计会摆出不同的样子，有时还要多算几分钟。
  items.sort((a,b)=>area(b.boxes[0]!)-area(a.boxes[0]!) || (a.part.ref<b.part.ref?-1:1))
  const need=items.reduce((s,q)=>{const [l,b,r,t]=q.boxes[0]!;return s+(r-l+gap+40)*(t-b+gap+40)},0)
  const longest=Math.max(...items.map(q=>{const [l,b,r,t]=q.boxes[0]!;return Math.max(r-l,t-b)}))
  const rounds=items.length>30?items.length*2000:4000+items.length*1200
  // 上百个脚的芯片四周要散出很多线，一开始就多留一点地方。
  let scale=raw.parts.some(p=>p.pads.length>60)?2.6:1.9,spare:{layout:Layout;wrong:number}|undefined
  for (let i=0;i<6;i++,scale*=1.2) {
    const h=Math.sqrt((need*scale+4*corner*corner*0.4)/1.3)
    const width=Math.ceil(Math.max(h*1.3,longest+2*corner,1000)/50)*50
    const height=Math.ceil(Math.max(h,800)/50)*50
    const holes=[130,width-130].flatMap(x=>[-130,130-height].map(y=>({x,y,d:126})))
    const attempt=async(seeds:number[])=>{
      const done=[]
      for (const seed of seeds) {
        signal?.throwIfAborted()
        done.push(await solve(d,items,width,height,holes,seed,rounds))
      }
      return done.filter(r=>r!==undefined)
    }
    let tries=await attempt([1,2,3])
    // 有要求没做到就多试几次，还不行再把板子放大。
    // 大板子算一次要好几秒，要求都做到了就不再为电容近零点几毫米多等。
    if (!tries.some(r=>!r.wrong && (!r.dry || items.length>30))) tries=[...tries,...await attempt([4,5,6])]
    const best=tries.sort((a,b)=>a.wrong-b.wrong || a.dry-b.dry || a.cost-b.cost)[0]
    if (!best || spare && best.wrong>=spare.wrong) continue
    const text=labels(items,best.spots,width,height,holes)
    const moves=items.map((q,n):Move=>{
      const {x,y,rot}=best.spots[n]!
      return {id:q.part.id,ref:q.part.ref,x,y,rotation:rot*90,label:text[n]!}
    })
    const layout={width,height,holes,groups:d.blocks.map(b=>({block:b.id,moves:moves.filter(m=>b.refs.includes(m.ref))}))}
    if (!best.wrong) return layout
    spare={layout,wrong:best.wrong}
    // 要求之间可能本来就冲突，放大两档还做不到就用最接近的，由检查说清楚差在哪。
    if (i>=2) break
  }
  if (spare) return spare.layout
  throw Error('元件太多，自动摆放没有找到放得下的位置，请手工摆放。')
}
