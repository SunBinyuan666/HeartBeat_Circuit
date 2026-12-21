import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lesson } from '../src/lesson/content.ts'

const normalize = (text:string)=>text.replace(/\s+/g,' ').trim()
export function checkQuotes(dir:string) {
  const pages = new Map<string,string>()
  for (const key of Object.keys(lesson.manuals)) {
    const file = join(dir,key+'.txt')
    const parts = readFileSync(file,'utf8').replace(/^\uFEFF/,'').split(/^=====PDF (\d+)=====$/m)
    for (let i=1;i<parts.length;i+=2) pages.set(key+':'+parts[i],normalize(parts[i+1]!))
  }
  const results = []
  for (const [id,{source}] of Object.entries(lesson.steps.questions)) {
    if (!source) continue
    const {manual,page,quote} = source
    const text = pages.get(manual+':'+page)
    const ok = text?.includes(normalize(quote)) ?? false
    results.push({id,manual,page,quote,ok,status:ok?'通过':text===undefined?'缺页':'引文不符'})
  }
  return results
}
if (import.meta.main) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('用法：npm run m5:quotes -- <手册文本目录>')
    process.exit(1)
  }
  for (const {id,manual,page,quote,ok,status} of checkQuotes(dir)) {
    console.log(id,manual,'第 '+page+' 页',status,quote)
    if (!ok) process.exitCode = 1
  }
}
