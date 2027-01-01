// 把 knowledge/pcb_layout 的规则整理成程序能查的数据。改了知识库后跑一次：node scripts/pcb-rules.ts
import {readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

const from=new URL('../../knowledge/pcb_layout/',import.meta.url)
export const target=new URL('../content/pcb-rules.json',import.meta.url)
export function collect() {
  return readdirSync(from).filter(f=>/^0[2-4].*\.md$/.test(f)).sort().flatMap(f=>{
    const text=readFileSync(new URL(encodeURIComponent(f),from),'utf8').replaceAll('\r\n','\n')
    return text.split(/^### /m).slice(1).flatMap(part=>{
      const head=part.match(/^([A-Z]{3}-\d{3})\s+(.+)/)
      if (!head) return []
      const body=part.split(/^#{1,2} /m)[0]!
      const field=(name:string)=>body.match(new RegExp('\\*\\*'+name+'\\*\\*：(.*)'))?.[1]!.trim() ?? ''
      return [{id:head[1]!,title:head[2]!.trim(),rule:field('规则'),when:field('适用与例外'),params:field('参数'),
        plain:field('给初学者'),mistake:field('常见错误'),source:field('出处')}]
    })
  })
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const rules=collect()
  writeFileSync(target,'[\n'+rules.map(r=>'  '+JSON.stringify(r)).join(',\n')+'\n]\n')
  console.log(rules.length+' 条规则')
}
