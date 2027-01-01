import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {join,dirname,basename,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import {registerHooks} from 'node:module'
import template from '../content/practice.json' with {type:'json'}
import {backup,createPractice,projectName} from '../src/eda/practice.ts'

test('工程名清除非法字符、空白和句点，避开设备名，截断时保留完整字符',()=>{
  assert.equal(projectName(' ..光敏\\/:*?"<>|\x00\x1f\x7f   自动　 路灯. .'), '光敏 自动 路灯')
  assert.equal(projectName(' ..? . '),'未命名电路')
  for(const s of ['CON','Nul','prn.txt','AUX','COM1','lpt9.a','LPT²','CONIN$']) assert.equal(projectName(s),'_'+s)
  assert.equal(projectName('COM10'),'COM10')
  assert.equal(projectName('灯'.repeat(39)+'💡🌙'),'灯'.repeat(39)+'💡')
  assert.equal(projectName('灯'.repeat(39)+'.板'),'灯'.repeat(39))
})

test('按主题命名，并发创建不覆盖，原理图和 PCB 保留模板内容',async t=>{
  const root=await mkdtemp(join(tmpdir(),'practice-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  assert.equal(await createPractice(root),join(root,'未命名电路','未命名电路.eprj3'))
  const paths=await Promise.all(Array.from({length:3},()=>createPractice(root,' 光敏:自动路灯? ',new Date(2026,0,3,8,9,5))))
  assert.deepEqual(paths.map(path=>basename(dirname(path))).sort(),['','-2','-3'].map(s=>'光敏自动路灯'+s))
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

test('整目录备份只清理本工程的旧副本，保留同名前缀工程、杂文件和无效时间',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'practice-')),root=join(parent,'旧版本')
  t.after(()=>rm(parent,{recursive:true,force:true}))
  await mkdir(root)
  for(const name of ['路灯','路灯[1].+(A)']){
    const path=await createPractice(parent,name)
    await mkdir(join(dirname(path),'资料'))
    const other=[name+' 2 2025-01-03 08.09.05',name+' 2025-01-03 08.09.05 副本',name+' 2025-01-03 28.09.05',
      name+' 2025-02-29 08.09.05',name+' 临时']
    for(const s of other) await mkdir(join(root,s))
    const file=name+' 2025-01-03 08.09.05'
    await writeFile(join(root,file),'保留')
    for(let i=1;i<=6;i++){
      await writeFile(join(dirname(path),'资料','说明'),String(i))
      const copy=await backup(path,new Date(2026,0,i,8,9,5))
      assert.equal(copy,join(root,name+' 2026-01-0'+i+' 08.09.05'))
      assert.equal(await readFile(join(copy,basename(path)),'utf8'),await readFile(path,'utf8'))
    }
    const versions=()=>readdir(root).then(all=>all.filter(s=>s.startsWith(name+' 2026-')).sort())
    assert.equal((await versions()).length,5)
    assert.equal(await readFile(join(root,(await versions())[0]!,'资料','说明'),'utf8'),'2')
    await backup(path,new Date(2026,0,7,8,9,5),2)
    assert.deepEqual(await versions(),[6,7].map(i=>name+' 2026-01-0'+i+' 08.09.05'))
    const left=await readdir(root)
    assert.ok(other.every(s=>left.includes(s)))
    assert.equal(await readFile(join(root,file),'utf8'),'保留')
    const latest=await backup(path,new Date(2026,0,1),1)
    assert.deepEqual(await versions(),[basename(latest)])
  }
})

test('复制中途出错，清掉临时目录，不发布半份，也不清理旧版',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'practice-'))
  t.after(()=>rm(parent,{recursive:true,force:true}))
  const path=await createPractice(parent,'路灯'),first=await backup(path,new Date(2026,0,1))
  const stub='data:text/javascript,'+encodeURIComponent(`
    export * from 'node:fs/promises'
    import {writeFile} from 'node:fs/promises'
    import {join} from 'node:path'
    export async function cp(dir,temp){
      await writeFile(join(temp,'部分'),'x')
      throw Error('复制中断')
    }
  `)
  const hook=registerHooks({resolve(specifier,ctx,next){
    return specifier==='node:fs/promises'&&ctx.parentURL?.endsWith('practice.ts?copy')
      ? {url:stub,shortCircuit:true} : next(specifier,ctx)
  }})
  t.after(()=>hook.deregister())
  const mod=await import(new URL('../src/eda/practice.ts?copy',import.meta.url).href)
  await assert.rejects(mod.backup(path,new Date(2026,0,2),1),/复制中断/)
  assert.deepEqual(await readdir(dirname(first)),[basename(first)])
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
    export async function listSessions(){return []}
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

test('再次打开旧工程：窗口还开着就接着用，卡住就重新打开，文件不在返回空',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'practice-'))
  t.after(()=>rm(parent,{recursive:true,force:true}))
  const path=await createPractice(parent,'路灯')
  const stub='data:text/javascript,'+encodeURIComponent(`
    export const windows=[],opened=[],stuck=new Set()
    export async function listSessions(){return windows}
    export async function openProject(path,options){opened.push([path,options]);return {project:{uuid:'u'},sessionId:'新'}}
    export async function invoke(id,code){
      if(stuck.has(id)) throw Error('没有回音')
      return code.includes('openDocument')?'p':{uuid:'u'}
    }
    export async function closeSession(){}
  `)
  const hook=registerHooks({resolve(specifier,ctx,next){
    return specifier==='./session.ts' && ctx.parentURL?.endsWith('practice.ts?reopen')
      ? {url:stub,shortCircuit:true} : next(specifier,ctx)
  }})
  t.after(()=>hook.deregister())
  const {reopenPractice}=await import(new URL('../src/eda/practice.ts?reopen',import.meta.url).href)
  const {windows,opened,stuck}=await import(stub)
  const session={sessionId:'旧',status:'alive',headless:false,path:path.toUpperCase()}
  windows.push({...session,sessionId:'关了',status:'closed'},{...session,sessionId:'后台',headless:true},
    {...session,sessionId:'别的',path:join(parent,'别的.eprj3')},{...session,sessionId:'没工程',path:null},session)
  assert.deepEqual(await reopenPractice(path),{projectId:'u',pageId:'p',sessionId:'旧'})
  assert.equal(opened.length,0)
  stuck.add('旧')
  assert.equal((await reopenPractice(path)).sessionId,'新')
  assert.deepEqual(opened,[[path,{headless:false,timeoutMs:60000}]])
  assert.equal(await reopenPractice(join(parent,'没有.eprj3')),null)
  assert.equal(opened.length,1)
})
