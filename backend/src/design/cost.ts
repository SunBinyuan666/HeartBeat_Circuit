import prices from '../../content/prices.json' with {type:'json'}
import {plain,plateCost,type Plate} from '../pcb/plate.ts'
import type {BoardView} from '../pcb/types.ts'
import type {Design,sizes} from './model.ts'
import {known} from './library.ts'

export type Prefs={make:'hand'|'factory';size:'0805'|'0603';max?:typeof sizes[number]}
type Price={from:string;pack:number;tiers:number[][];basic:boolean;model:string;footprint:string}
export type Cost={
  at:string;boards:number;make:Prefs['make']
  rows:{lcsc:string;name:string;package:string;refs:string[];buy:number;cost:number|null}[]
  // 按立创国际站价格算的有几种，通常比国内贵。
  global:number
  // 没有价格的不算进总数，写明是哪几个。
  parts:number;unknown:string[]
  board:number|null;assembly:number|null;total:number
}
const list=prices.parts as Record<string,Price>
// 打板和贴片是嘉立创国际站公开的价格（美元，2026-12-30 查），汇率取同一天商城页面上的。运费和税不算。
const rate=6.66
const smt={setup:8.18,stencil:1.53,feeder:3.07,joint:0.0016,hand:3.58,handJoint:0.0164}
const cents=(v:number)=>Math.round(v*100)/100

// 自己买要按包买，工厂贴片按实际用量算。
function buy(p:Price,count:number,make:Prefs['make']) {
  const amount=make==='hand'?Math.ceil(count/p.pack)*p.pack:count
  const [,unit]=p.tiers.findLast(([from])=>from!<=amount) ?? p.tiers[0]!
  return {amount,cost:amount*unit!}
}
export function priceOf(lcsc:string,count:number,make:Prefs['make']='hand') {
  const p=list[lcsc]
  return p?cents(buy(p,count,make).cost):null
}

export function estimate(d:Design,make:Prefs['make'],board?:BoardView|null,plate:Plate=plain):Cost {
  const boards=plate.count
  const groups=Map.groupBy(d.parts,p=>p.device.lcsc)
  const rows=[...groups].map(([lcsc,parts])=>{
    const p=list[lcsc],count=parts.length*boards,own=known.get(lcsc)
    const {amount,cost}=p?buy(p,count,make):{amount:count,cost:null}
    return {lcsc,name:own?.name ?? parts[0]!.device.name,package:p?.footprint ?? parts[0]!.device.footprint,
      refs:parts.map(p=>p.ref),buy:amount,cost:cost===null?null:cents(cost)}
  })
  let assembly:number|null=make==='hand'?0:null
  if (make==='factory' && board) {
    const pads=board.parts.flatMap(p=>p.pads),through=pads.filter(q=>q.hole!=null).length
    // 插件元件手工焊，不占贴片机的料站。
    const placed=new Set(board.parts.filter(p=>p.pads.some(q=>q.hole==null)).map(p=>p.ref))
    const special=rows.filter(r=>!list[r.lcsc]?.basic && r.refs.some(ref=>placed.has(ref))).length
    assembly=cents(rate*(smt.setup+smt.stencil+special*smt.feeder+(pads.length-through)*boards*smt.joint
      +(through?smt.hand+through*boards*smt.handJoint:0)))
  }
  const parts=cents(rows.reduce((s,r)=>s+(r.cost??0),0)),made=board?plateCost(plate,board.width,board.height,board.layers):null,fab=made===null?null:cents(made*rate)
  return {at:prices.at,boards,make,rows,parts,global:rows.filter(r=>list[r.lcsc]?.from==='global').length,unknown:rows.filter(r=>r.cost===null).flatMap(r=>r.refs),
    board:fab,assembly,total:cents(parts+(fab??0)+(assembly??0))}
}
