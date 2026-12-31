import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises'
import {join,dirname,basename,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import {registerHooks} from 'node:module'
import template from '../content/practice.json' with {type:'json'}
import {createPractice} from '../src/eda/practice.ts'

test('练习工程按本地时间命名，并发创建不覆盖，原理图和 PCB 保留模板内容',async t=>{
  const root=await mkdtemp(join(tmpdir(),'practice-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const paths=await Promise.all(Array.from({length:3},()=>createPractice(root,new Date(2026,0,3,8,9,5))))
  assert.deepEqual(paths.map(path=>basename(dirname(path))).sort(),['','-2','-3'].map(s=>'芯动回路练习 0103-0809'+s))
  for(const path of paths){
    const dir=dirname(path), name=basename(dir)
    assert.ok(isAbsolute(path))
    assert.equal(basename(path),name+'.eprj3')
    assert.ok(!(await readdir(dir)).includes('project.eprj3'))
    for(const [file,data] of Object.entries(template)){
      if(file==='project.eprj3') assert.deepEqual(JSON.parse(await readFile(path,'utf8')),
        {...JSON.parse(data),name,created_at:'2026-01-03 08:09:05',updated_at:'2026-01-03 08:09:05'})
      else assert.equal(await readFile(join(dir,file),'utf8'),data)
    }
  }
})

test('打开可见窗口并切到原理图，切页失败时只关新窗口',async t=>{
  const stub='data:text/javascript,'+encodeURIComponent(`
    export const calls=[]
    export const late=[]
    export async function openProject(...args){
      if(late.length) throw Object.assign(Error('x'),{code:late.shift()})
      calls.push(args);return {project:{uuid:'u'},sessionId:'s'}
    }
    export async function invoke(...args){calls.push(args);return calls.length===2?'p':null}
    export async function closeSession(...args){calls.push(args)}
  `)
  const hook=registerHooks({resolve(specifier,ctx,next){
    return specifier==='./session.ts' && ctx.parentURL?.endsWith('practice.ts?test')
      ? {url:stub,shortCircuit:true} : next(specifier,ctx)
  }})
  t.after(()=>hook.deregister())
  const {openPractice}=await import(new URL('../src/eda/practice.ts?test',import.meta.url).href)
  const {calls,late}=await import(stub)
  assert.deepEqual(await openPractice('file'),{projectId:'u',pageId:'p',sessionId:'s'})
  assert.deepEqual(calls[0],['file',{headless:false,timeoutMs:60000}])
  assert.equal(calls[1][0],'s')
  assert.match(calls[1][1],/openDocument/)
  assert.deepEqual(calls[1][2],{pcb:false})
  await assert.rejects(openPractice('other'),/未打开原理图/)
  assert.deepEqual(calls.at(-1),['s',true])
  calls.length=0
  late.push('PROJECT_TIMEOUT')
  assert.equal((await openPractice('慢')).pageId,'p')
  late.push('PROJECT_TIMEOUT','PROJECT_TIMEOUT')
  await assert.rejects(openPractice('打不开'),/弹窗挡着/)
  late.push('OPEN_FAILED')
  await assert.rejects(openPractice('坏的'),{code:'OPEN_FAILED'})
  assert.equal(late.length,0)
})
