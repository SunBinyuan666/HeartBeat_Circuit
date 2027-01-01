import test from 'node:test'
import assert from 'node:assert/strict'
import { createCli, EdaError } from '../src/eda/cli.ts'
import { doctor, findStudentSession, invoke, openProject } from '../src/eda/session.ts'

const visible = {status:'alive', headless:false, origin:'cli', sessionId:'1', path:'C:\\开发\\板.eprj3'}
const home = {...visible, origin:'user', path:null, sessionId:'2'}
const project = {uuid:'new', friendlyName:'板'}
function fake(...values:unknown[]) {
  const calls:string[][] = []
  const cli = createCli({command:'fake', run: async (_,args,code) => {
    calls.push([...args,code])
    const value = values.shift()
    if (value instanceof EdaError) return {stdout:JSON.stringify({ok:false,error:{code:value.code,message:value.message}}),exitCode:1}
    return {stdout:JSON.stringify({ok:true,value}),exitCode:0}
  }})
  return {cli,calls}
}
test('发给嘉立创的脚本不含汉字，读出来仍是原来的内容', async () => {
  const text = '输出类型：固定 Ω ±5% 😀 "引号" \\ 反斜杠'
  const { cli, calls } = fake('好')
  await invoke('1', 'return ' + JSON.stringify(text), {}, 1000, cli)
  const code = calls[0]!.at(-1)!
  assert.match(code, /^[\x00-\x7f]*$/)
  const run = Object.getPrototypeOf(async () => {}).constructor(code)
  assert.equal(JSON.parse((await run()).ascii), text)
})
test('没有可见窗口与窗口空闲分别报错', async () => {
  await assert.rejects(findStudentSession(undefined,fake([{...visible,headless:true},{...home,status:'closed'}]).cli),{code:'NO_WINDOW'})
  await assert.rejects(findStudentSession(undefined,fake([home],null).cli),{code:'NO_PROJECT'})
  await assert.rejects(doctor(fake({connected:false}).cli),{code:'DISCONNECTED'})
})
test('按工程选择双击打开的窗口，只查询工程', async () => {
  const {cli,calls} = fake([home,visible],null,project)
  assert.equal((await findStudentSession(undefined,cli)).sessionId,'1')
  assert.deepEqual(calls.slice(1).map(c=>c[2]),['2','1'])
  for (const call of calls.slice(1)) assert.match(call.at(-1)!, /getCurrentProjectInfo/)
})
test('多窗口列出工程名并允许指定', async () => {
  const setup = () => fake([home,visible],{...project,friendlyName:'其他'},project).cli
  await assert.rejects(findStudentSession(undefined,setup()),{code:'MULTIPLE_WINDOWS',message:/其他、板/})
  assert.equal((await findStudentSession('板',setup())).sessionId,'1')
  await assert.rejects(findStudentSession('未知',setup()),{code:'NO_PROJECT'})
})
test('打开后等待 uuid 和名称，超时只清理新会话', async () => {
  const {cli,calls} = fake({sessionId:'a'},undefined,project)
  assert.deepEqual((await openProject(visible.path,{cli})).project, project)
  assert.deepEqual(calls[0]?.slice(0,5),['open','--path',visible.path,'--headless','true'])
  // 第一次查询没有回音，再问一次就有。
  const deaf = fake({sessionId:'c'},new EdaError('REQUEST_TIMEOUT','gave up waiting'),project)
  assert.deepEqual((await openProject('y',{cli:deaf.cli,timeoutMs:60000})).project, project)
  assert.deepEqual(deaf.calls.slice(1).map(c=>c[0]),['invoke','invoke'])
  assert.ok(Number(deaf.calls[1]![deaf.calls[1]!.indexOf('--timeout')+1])<=8000)
  const broken = fake({sessionId:'d'},new EdaError('BRIDGE','坏了'),true)
  await assert.rejects(openProject('z',{cli:broken.cli}),{code:'BRIDGE'})
  const timeout = fake({sessionId:'b'},true)
  await assert.rejects(openProject('x',{cli:timeout.cli,timeoutMs:0}),{code:'PROJECT_TIMEOUT'})
  assert.deepEqual(timeout.calls[1]?.slice(0,5),['session','close','--session','b','--destroy'])
})
