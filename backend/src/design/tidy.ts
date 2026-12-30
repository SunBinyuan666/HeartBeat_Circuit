import type {Design} from './model.ts'
import {across,chip,ground,isLight,power} from './verify.ts'

// AI 漏写的分组和位置关系不影响电路对错，程序照接线补上，不为它返工。
export function tidyLayout<T extends Pick<Design,'parts'|'nets'|'blocks'|'layout'>>(d:T):T {
  const parts=new Map(d.parts.map(p=>[p.ref,p])),seen=new Set<string>()
  const blocks=d.blocks.map((b,i)=>({...b,id:d.blocks.findIndex(x=>x.id===b.id)===i?b.id:b.id+'_'+i,
    refs:b.refs.filter(r=>parts.has(r)&&!seen.has(r)&&seen.add(r))})).filter(b=>b.refs.length)
  const rest=[...parts.keys()].filter(r=>!seen.has(r))
  if(rest.length) blocks.push({id:'rest_'+blocks.length,name:'其他',purpose:'配合前面几部分工作',refs:rest})

  const has=(...refs:string[])=>refs.every(r=>parts.has(r))&&new Set(refs).size===refs.length
  const edge=d.layout.edge.filter(x=>has(x.ref)),near=d.layout.near.filter(x=>has(x.ref,x.to)),apart=d.layout.apart.filter(x=>has(x.ref,x.from))
  const rows=d.layout.rows.map(r=>({...r,refs:[...new Set(r.refs)].filter(x=>parts.has(x))})).filter(r=>r.refs.length>1)
  const close=(a:string,b:string)=>near.some(x=>x.ref===a&&x.to===b||x.ref===b&&x.to===a)
  const on=(ref:string)=>d.nets.filter(n=>n.pins.some(id=>id.startsWith(ref+'.')))
  for(const p of d.parts){
    if(['connector','switch','potentiometer'].includes(p.kind)&&!edge.some(x=>x.ref===p.ref)) edge.push({ref:p.ref,why:'方便插线和操作'})
    if(isLight(p)) for(const {ref} of d.parts.filter(x=>x.kind==='led'))
      if(!apart.some(x=>x.ref===p.ref&&x.from===ref||x.ref===ref&&x.from===p.ref)) apart.push({ref:p.ref,from:ref,why:'避开自己的灯光'})
    if(p.kind==='led'){
      // 顺着没有分支的线找限流电阻。
      const queue=on(p.ref),passed=new Set([p.ref])
      for(const n of queue){
        if(n.kind==='power'||n.kind==='ground'||n.pins.length!==2) continue
        const next=n.pins.map(id=>id.split('.')[0]!).find(r=>!passed.has(r))
        if(!next||parts.get(next)?.kind!=='resistor') continue
        passed.add(next)
        if(!close(next,p.ref)) near.push({ref:next,to:p.ref,why:'限流电阻挨着灯'})
        queue.push(...on(next).filter(x=>!queue.includes(x)))
      }
    }
  }
  // 去耦电容已经接好、只是没说挨着谁的，配给还缺电容的芯片。没有多余的电容就留给检查去报。
  const caps=(rail:string)=>d.parts.filter(p=>p.kind==='capacitor'&&across(d,p.ref,rail))
  for(const p of d.parts.filter(chip)) for(const q of p.device.pins){
    if(!power.test(q.name)||ground.test(q.name)) continue
    const rail=d.nets.find(n=>n.kind==='power'&&n.pins.includes(p.ref+'.'+q.number))
    if(!rail||caps(rail.name).some(c=>close(c.ref,p.ref))) continue
    const block=blocks.find(b=>b.refs.includes(p.ref))
    const free=caps(rail.name).filter(c=>!near.some(x=>x.ref===c.ref||x.to===c.ref))
      .toSorted((a,b)=>Number(block?.refs.includes(b.ref))-Number(block?.refs.includes(a.ref)))[0]
    if(free) near.push({ref:free.ref,to:p.ref,why:'去耦电容挨着芯片供电脚'})
  }
  return {...d,blocks,layout:{edge,near,apart,rows}}
}
