import rules from '../../content/pcb-rules.json' with {type:'json'}

export type Rule=typeof rules[number]
export const rulebook:ReadonlyMap<string,Rule>=new Map(rules.map(r=>[r.id,r]))
// 口语说法和资料用词对不上的，补上资料里的词。
const words:[RegExp,string][]=[[/滤波|小电容|104|100nF/i,'去耦电容'],[/地线|接地|GND/i,'地 铺铜 回流'],[/晶体|时钟/,'晶振'],
  [/插座|接口|端子|插头/,'连接器'],[/粗|细|多宽|电流/,'线宽 载流'],[/打孔|钻孔|通孔/,'过孔'],[/拐|直角|弯/,'拐角 直角 45°'],[/边上|边缘|板边/,'板边']]
const pairs=(text:string)=>{
  const out=new Set<string>()
  for (const run of text.toLowerCase().match(/[\u4e00-\u9fff]+|[a-z0-9.]+/g) ?? []) {
    if (/^[a-z0-9.]/.test(run)) {if (run.length>1) out.add(run);continue}
    for (let i=0;i+1<run.length;i++) out.add(run.slice(i,i+2))
  }
  return out
}
const index=rules.map(r=>({r,title:pairs(r.title),all:pairs([r.title,r.rule,r.mistake,r.when].join(' '))}))
const rare=new Map<string,number>()
for (const {all} of index) for (const w of all) rare.set(w,(rare.get(w) ?? 0)+1)
// 按用词重合找最相关的几条，越少见的词越算数；没有像样的就不给，免得小芯硬套。
export function consult(said:string,count=3):Rule[] {
  const ask=pairs(said+' '+words.filter(([w])=>w.test(said)).map(([,more])=>more).join(' '))
  const weigh=(w:string)=>Math.log(rules.length/(rare.get(w) ?? rules.length))
  return index.map(({r,title,all})=>({r,score:[...ask].reduce((n,w)=>n+(all.has(w)?weigh(w)*(title.has(w)?2:1):0),0)}))
    .filter(x=>x.score>5).sort((a,b)=>b.score-a.score).slice(0,count).map(x=>x.r)
}
