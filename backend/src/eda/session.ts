import { setTimeout as delay } from 'node:timers/promises'
import { createCli, EdaError, type Cli } from './cli.ts'
import { projectInfo } from './scripts.ts'

export type Session = {
  sessionId: string; renderId: string | number; status: 'alive' | 'closed'
  headless: boolean; origin: 'user' | 'cli'; path: string | null; title: string
}
type Project = { uuid: string; friendlyName: string }
const defaultCli = createCli()

export async function sessionForTitle(title:string, cli = defaultCli) {
  const matches = (await listSessions(cli)).filter(s =>
    s.status === 'alive' && s.headless === false && s.title === title)
  if (!matches.length) throw new EdaError('NO_WINDOW','没有匹配的嘉立创窗口')
  if (matches.length > 1) {
    for (const session of matches) {
      const project = await invoke<Project|null>(session.sessionId,projectInfo,{},10000,cli)
      if (project?.uuid) return session
    }
  }
  return matches[0]!
}

export async function doctor(cli = defaultCli) {
  const info = await cli<{connected:boolean; versionMatch:boolean; bridgeVersion:string}>(['doctor'])
  if (!info?.connected) throw new EdaError('DISCONNECTED', '嘉立创客户端未连接')
  if (!info.versionMatch) throw new EdaError('VERSION_MISMATCH', '桥接版本不一致')
  return info
}

export async function listSessions(cli = defaultCli) {
  const rows = await cli<Session[]>(['session','list'])
  if (!Array.isArray(rows)) throw new EdaError('INVALID_SESSIONS', '未返回会话列表')
  return rows
}

// 嘉立创收发长内容时分段处理，刚好跨段的汉字会变成乱码：发过去的脚本会写错字，
// 收回来的快照会差一个字，下一步就误报「板子已变化」。两个方向都只传英文字符。
export const ascii = (code: string) =>
  code.replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

export const packed = (code: string) => `const value=await (async()=>{
${code}
})()
return value==null?value:{ascii:JSON.stringify(value).replace(/[^\\x00-\\x7f]/g,c=>'\\\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))}`

export async function invoke<T>(id: string, code: string, args: object = {}, timeoutMs = 30000, cli = defaultCli) {
  const value = await cli<any>(['invoke','--session',id,'--code-file','-','--args',JSON.stringify(args),
    '--timeout',String(timeoutMs)], ascii(packed(code)), timeoutMs + 5000)
  return (typeof value?.ascii === 'string' ? JSON.parse(value.ascii) : value) as T
}

export async function closeSession(id: string, destroy = false, cli = defaultCli) {
  const result = await cli(['session','close','--session',id,...(destroy ? ['--destroy'] : [])])
  if (result === false) throw new EdaError('CLOSE_FAILED', '会话关闭失败')
}

export async function openProject(path: string, {headless = true, timeoutMs = 30000, cli = defaultCli}:
  {headless?:boolean; timeoutMs?:number; cli?:Cli} = {}) {
  const opened = await cli<{sessionId:string}>(['open','--path',path,'--headless',String(headless)])
  const id = opened?.sessionId
  if (!id) throw new EdaError('OPEN_FAILED', '打开工程未返回会话')
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      try {
        // 窗口还没准备好时发出的查询会一直没有回音，短一点放弃，再问一次就有。
        const project = await invoke<Project | null>(id, projectInfo, {}, Math.max(1,Math.min(8000,deadline-Date.now())), cli)
        if (project?.uuid && project.friendlyName) return {sessionId:id, project}
      } catch (error) {
        if (!(error instanceof EdaError && ['REQUEST_TIMEOUT','TIMEOUT'].includes(error.code))) throw error
      }
      await delay(Math.max(0, Math.min(200, deadline-Date.now())))
    }
    throw new EdaError('PROJECT_TIMEOUT', '等待工程加载超时')
  } catch (error) {
    await closeSession(id, true, cli)
    throw error
  }
}

export async function findStudentSession(projectName?: string, cli = defaultCli) {
  const windows = (await listSessions(cli)).filter(s => s.status === 'alive' && s.headless === false)
  if (!windows.length) throw new EdaError('NO_WINDOW', '没有可见的嘉立创窗口')
  const matches = []
  for (const session of windows) {
    const project = await invoke<Project | null>(session.sessionId, projectInfo, {}, 10000, cli)
    if (project?.uuid && project.friendlyName && (!projectName || project.friendlyName === projectName)) {
      matches.push({...session, project})
    }
  }
  if (!matches.length) throw new EdaError('NO_PROJECT', projectName ? '没有打开指定工程的窗口' : '可见窗口尚未打开工程')
  if (matches.length > 1) throw new EdaError('MULTIPLE_WINDOWS',
    '多个窗口已打开工程，请用 --project 指定：' + matches.map(s => s.project.friendlyName).join('、'))
  return matches[0]!
}
