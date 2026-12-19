import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { userInfo } from 'node:os'
import { EdaAdapter } from '../src/eda/adapter.ts'
import { EdaError } from '../src/eda/cli.ts'
import { closeSession, doctor, findStudentSession, invoke, openProject } from '../src/eda/session.ts'
import { openCopyPage } from '../src/eda/scripts.ts'

const root = resolve(import.meta.dirname,'..')
type Result = {pass:boolean; details:unknown}

export async function writeEvidence(id:string, result:Result & {startedAt:string; clientVersion?:string}):Promise<void> {
  if (!/^[\w.-]+$/.test(id)) throw Error('证据编号无效')
  const dir = join(root,'evidence','m0')
  await mkdir(dir,{recursive:true})
  const username = userInfo().username
  const json = JSON.stringify({id,...result,clientVersion:result.clientVersion ?? 'unknown'},(_,value)=>{
    if (typeof value !== 'string') return value
    if (/[a-z]:[\\/]|\\\\|(?:^|\s)\/[^/]/i.test(value)) return '[路径已隐藏]'
    return value.replaceAll(username,'[用户]')
  },2)
  await writeFile(join(dir,id+'.json'),json+'\n','utf8')
}

export function option(name:string) {
  const i = process.argv.indexOf('--'+name)
  if (i < 0) return
  const value = process.argv[i+1]
  if (!value || value.startsWith('--')) throw new EdaError('INVALID_ARGUMENT','参数缺少值')
  return value
}

export async function probe(id:string, title:string, run:()=>Promise<Result>) {
  const startedAt = new Date().toISOString()
  let clientVersion
  let result:Result
  let reason = ''
  try {
    clientVersion = (await doctor()).bridgeVersion
    result = await run()
  } catch (error) {
    reason = error instanceof EdaError ? error.code : 'PROBE_ERROR'
    result = {pass:false,details:{reason,message:error instanceof Error ? error.message : '探针异常'}}
  }
  try {
    await writeEvidence(id,{startedAt,clientVersion,...result})
  } catch {
    console.error(id,title,'证据写入失败')
    process.exitCode = 1
    return
  }
  console.log(id,title,result.pass ? '通过' : '失败 '+reason)
  if (!result.pass) process.exitCode = 1
}

export async function student() {
  const session = await findStudentSession(option('project'))
  return new EdaAdapter(session.sessionId)
}

export async function copyProject() {
  const name = '芯动回路M0点灯板'
  const work = join(root,'.work')
  await mkdir(work,{recursive:true})
  const dir = await mkdtemp(join(work,'copy-'))
  await cp(join(root,'..','test_projects',name),dir,{recursive:true})
  return join(dir,name+'.eprj3')
}

export async function withCopy<T>(run:(adapter:EdaAdapter,id:string,path:string)=>Promise<T>, path?:string) {
  const file = path ?? await copyProject()
  const {sessionId} = await openProject(file)
  try {
    if (!await invoke<string>(sessionId,openCopyPage,{pcb:false})) throw Error('未打开原理图')
    return await run(new EdaAdapter(sessionId),sessionId,file)
  } finally {
    await closeSession(sessionId,true)
  }
}
