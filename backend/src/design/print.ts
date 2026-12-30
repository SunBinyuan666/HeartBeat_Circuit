import {bounds,mm,type Point,type RawBoard} from '../pcb/board.ts'
import type {PrintMark} from '../pcb/files.ts'

// 用户自己的丝印：名字、版本号、图标、图片。坐标单位 mil，和嘉立创一致。
export type Side='front'|'back'
// 单色图，每个字符一格，1 是要印的。
export type Picture={w:number;h:number;rows:string[]}
export type Wish={text:string;side:Side;picture:Picture|null}
export type Text=Point & {text:string;size:number;width:number;layer:3|4;box:Box}
// x、y 是从正面看的左上角。
export type Stamp=Point & {w:number;h:number;layer:3|4;rows:string[]}
export type Print={texts:Text[];stamps:Stamp[]}
export type PrintView={side:Side;texts:(Point & {text:string;size:number})[];stamps:{x:number;y:number;w:number;h:number;rows:string[]}[]}
type Box=[number,number,number,number]

// 嘉立创丝印线条最细 0.15 mm，图片按这个格子重画，太细的线和缝会自己并掉或消失。
const cell=6
const wide=/[\u2e80-\u9fff\uac00-\ud7ff\uf900-\ufaff\uff00-\uff60]/
export const limit={text:24,picture:120}
const sizes=[100,80,70,60,50,40],pictures=[600,500,420,350,300,250,200]

export function badText(text:string) {
  if ([...text].length>limit.text) return `最多 ${limit.text} 个字，再短一点。`
  // 表情和生僻符号在嘉立创的字体里会变成一个大圆点。
  return /^[\p{L}\p{M}\p{N}\p{P}\p{Sm}\p{Sc}°℃℉ ]*$/u.test(text) && !/[\u{10000}-\u{10ffff}]/u.test(text)
    ?null:'只能印文字、数字和常用标点，表情印不出来，可以改用下面的图标或图片。'
}
// 中日韩字占一个字宽，其余按最宽的情况留。
const widthOf=(line:string,size:number)=>[...line].reduce((n,c)=>n+(wide.test(c)?1.02:c===' '?0.5:0.6),0)*size+6
// 一行放不下时按空格拆成两行，取两行最接近的拆法。
function splits(text:string) {
  const words=text.split(/\s+/)
  const two=words.slice(1).map((_,i)=>[words.slice(0,i+1).join(' '),words.slice(i+1).join(' ')])
    .sort((a,b)=>Math.max(...a.map(l=>widthOf(l,1)))-Math.max(...b.map(l=>widthOf(l,1))))[0]
  return two?[[words.join(' ')],two]:[[text]]
}

export function raster({w,h,rows}:Picture,width:number) {
  const across=Math.max(1,Math.round(width/cell)),down=Math.max(1,Math.round(across*h/w)),n=4
  const grid=Array.from({length:down},(_,j)=>Array.from({length:across},(_,i)=>{
    let ink=0
    for (let a=0;a<n;a++) for (let b=0;b<n;b++)
      if (rows[Math.floor((j+(a+0.5)/n)/down*h)]?.[Math.floor((i+(b+0.5)/n)/across*w)]==='1') ink++
    return ink*2>=n*n?'1':'0'
  }).join(''))
  // 去掉四周的空白，嘉立创会把图案拉满给定的宽高，留着空白就会变形。
  while (grid.length && !grid[0]!.includes('1')) grid.shift()
  while (grid.length && !grid.at(-1)!.includes('1')) grid.pop()
  if (!grid.length) return []
  const left=Math.min(...grid.filter(r=>r.includes('1')).map(r=>r.indexOf('1')))
  const right=Math.max(...grid.map(r=>r.lastIndexOf('1')))+1
  return grid.map(r=>r.slice(left,right))
}
// 上下相同的格子并成一个长方形。每个都是实心的，不靠「挖洞」，哪家工厂读都一样。
export function polygons(rows:string[]) {
  const out:(number|string)[][]=[],h=rows.length
  let open=new Map<string,number>()
  for (let j=0;j<=h;j++) {
    const now=new Map<string,number>()
    for (const m of (rows[j]??'').matchAll(/1+/g)) {
      const key=m.index+','+(m.index+m[0].length)
      now.set(key,open.get(key)??j)
    }
    for (const [key,from] of open) if (!now.has(key)) {
      const [l,r]=key.split(',').map(Number) as [number,number]
      out.push([l,h-from,'L',r,h-from,r,h-j,l,h-j,l,h-from])
    }
    open=now
  }
  return out
}

const grow=([l,b,r,t]:Box,by:number):Box=>[l-by,b-by,r+by,t+by]
const around=(p:Point,w:number,h:number):Box=>[p.x-w/2,p.y-h/2,p.x+w/2,p.y+h/2]
const hit=(a:Box,b:Box)=>a[0]<b[2] && b[0]<a[2] && a[1]<b[3] && b[1]<a[3]
type Lettering=Point & {size:number;rot:number}
const lettering=(s:Lettering,text:string)=>{
  const [w,h]=[widthOf(text,s.size),s.size*1.15]
  return s.rot%180===0?around(s,w,h):around(s,h,w)
}

// 找空位：焊盘、元件、孔和已有的字一律不压；过孔盖了绿油，能躲就躲，躲不开才印在上面。
export function arrange(raw:RawBoard,wish:Wish,skip:string[]=[]):{print:Print}|{problem:string} {
  const {side,picture}=wish,text=wish.text.trim(),bad=badText(text)
  if (bad) return {problem:bad}
  if (!text && !picture) return {problem:'写几个字，或者选一个图案。'}
  const front=side==='front',layer=front?3:4
  const {left,top,width,height}=bounds(raw)
  const taken:Box[]=[
    ...raw.parts.flatMap(p=>[
      ...((p.layer!==2)===front?[grow(p.box,6),...p.label?.visible?[grow(lettering(p.label,p.ref),6)]:[]]:[]),
      ...p.pads.filter(q=>front===(p.layer!==2) || q.hole).map(q=>grow(around(q,q.w,q.h),6))]),
    ...raw.holes.map(h=>grow(around(h,h.d,h.d),10)),
    ...raw.strings.filter(s=>s.layer===layer && !skip.includes(s.id)).map(s=>grow(lettering(s,s.text),6)),
    ...(raw.images??[]).filter(p=>p.layer===layer && !skip.includes(p.id)).map((p):Box=>
      grow(front?[p.x,p.y-p.h,p.x+p.w,p.y]:[p.x-p.w,p.y-p.h,p.x,p.y],6))]
  const vias=raw.vias.map(v=>around(v,(v.d??24)+4,(v.d??24)+4))
  const far=Math.hypot(width,height)
  function best(options:{w:number;h:number;worth:number}[]) {
    let found:{i:number;box:Box;score:number}|undefined
    for (const [i,{w,h,worth}] of options.entries()) {
      for (let x=left+20;x+w<=left+width-20;x+=15) for (let t=top-20;t-h>=top-height+20;t-=15) {
        const box:Box=[x,t-h,x+w,t]
        // 差不多大时靠下居中，看着像署名。
        const off=Math.hypot(x+w/2-left-width/2,t-h/2-(top-height))/far
        if (found && worth-off*0.25<=found.score || taken.some(o=>hit(o,box))) continue
        const score=worth-off*0.25-vias.filter(v=>hit(v,box)).length*0.12
        if (!found || score>found.score) found={i,box,score}
      }
    }
    return found
  }
  const print:Print={texts:[],stamps:[]}
  const where=front?'正面':'背面',other=front?'可以印到背面':'可以印到正面'
  if (text) {
    // 汉字笔画多，太小会糊成一团。
    const least=wide.test(text)?50:40
    const options=splits(text).flatMap((lines,k)=>sizes.filter(s=>s>=least).map(size=>({lines,size,
      w:Math.max(...lines.map(l=>widthOf(l,size))),h:size*(1.15+1.35*(lines.length-1)),worth:size/100-k*0.02})))
    const spot=best(options)
    if (!spot) return {problem:`${where}没有放得下这行字的空位，${other}，或者写短一点。`}
    const {lines,size,w}=options[spot.i]!,[l,,,t]=spot.box
    for (const [n,line] of lines.entries()) {
      const at={x:Math.round(l+w/2),y:Math.round(t-size*(0.575+1.35*n))}
      print.texts.push({...at,text:line,size,width:Math.max(cell,Math.round(size/10)),layer,box:around(at,widthOf(line,size),size*1.15)})
    }
    taken.push(grow(spot.box,10))
  }
  if (picture) {
    const long=Math.max(picture.w,picture.h)
    const options=pictures.map(size=>({rows:raster(picture,size*picture.w/long),worth:size/600}))
      .filter(o=>o.rows.length).map(o=>({...o,w:o.rows[0]!.length*cell,h:o.rows.length*cell}))
    if (!options.length) return {problem:'这张图缩小后什么都印不出来，换一张线条粗、对比明显的。'}
    const spot=best(options)
    if (!spot) return {problem:`${where}没有放得下图案的空位，${other}，或者只印字。`}
    const {rows,w,h}=options[spot.i]!
    print.stamps.push({x:spot.box[0],y:spot.box[3],w,h,layer,rows})
  }
  return {print}
}

// 已经印上去的，用户可能在嘉立创里挪过，位置以板上读到的为准；少了一个就当没印。
export function printed(raw:RawBoard,print:Print,ids:string[]):Print|null {
  const texts=print.texts.map((t,i)=>{
    const s=raw.strings.find(s=>s.id===ids[i])
    return s && {...t,x:s.x,y:s.y,box:around(s,t.box[2]-t.box[0],t.box[3]-t.box[1])}
  })
  const stamps=print.stamps.map((t,i)=>{
    const p=raw.images?.find(p=>p.id===ids[texts.length+i])
    return p && {...t,x:t.layer===3?p.x:p.x-p.w,y:p.y,w:p.w,h:p.h}
  })
  return [...texts,...stamps].every(Boolean)?{texts:texts as Text[],stamps:stamps as Stamp[]}:null
}
export function printView(raw:RawBoard,{texts,stamps}:Print):PrintView {
  const {left,top}=bounds(raw),x=(v:number)=>mm(v-left),y=(v:number)=>mm(top-v)
  return {side:[...texts,...stamps][0]?.layer===4?'back':'front',
    texts:texts.map(t=>({text:t.text,x:x(t.x),y:y(t.y),size:mm(t.size)})),
    stamps:stamps.map(s=>({x:x(s.x),y:y(s.y),w:mm(s.w),h:mm(s.h),rows:s.rows}))}
}
// 导出后拿这些位置去生产文件里核对。
export function printMarks(raw:RawBoard,{texts,stamps}:Print):PrintMark[] {
  const {left,top}=bounds(raw),box=([l,b,r,t]:Box):Box=>[mm(l-left),mm(top-t),mm(r-left),mm(top-b)]
  return [...texts.map(t=>({name:t.text,layer:t.layer,box:box(t.box)})),
    ...stamps.map(s=>({name:'图案',layer:s.layer,box:box([s.x,s.y-s.h,s.x+s.w,s.y])}))]
}
