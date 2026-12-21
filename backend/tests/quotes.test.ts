import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {checkQuotes} from '../probes/m5-quotes.ts'
import {lesson} from '../src/lesson/content.ts'

test('引文逐页核对，忽略空白差异，错页和缺页都报错',t=>{
  const dir=mkdtempSync(join(tmpdir(),'m5-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  for(const key of Object.keys(lesson.manuals)){
    const pages=Object.values(lesson.steps.questions).flatMap(({source})=>
      source?.manual===key ? ['=====PDF '+source.page+'=====','前文 '+source.quote.replaceAll(' ','\r\n  ')+' 后文'] : [])
    writeFileSync(join(dir,key+'.txt'),'\uFEFF'+pages.join('\r\n'))
  }
  const pass=checkQuotes(dir)
  assert.equal(pass.filter(r=>r.ok).length,8)
  writeFileSync(join(dir,'datasheet.txt'),'=====PDF 64=====\n正文\n=====PDF 65=====\n'+lesson.steps.questions.R01.source!.quote)
  const fail=checkQuotes(dir)
  assert.deepEqual(fail.filter(r=>!r.ok).map(r=>[r.id,r.status]),[['R01','引文不符'],['R05','缺页'],['R07','缺页']])
})
