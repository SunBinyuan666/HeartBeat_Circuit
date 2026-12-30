import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { locateCodex } from '../../locate.ts'
import { tune, type Model, type Tuning } from '../models.ts'
import type { Provider, Reason } from '../provider.ts'

const args = [
  'app-server', '-c', 'model=gpt-6.3-astra', '-c', 'web_search=disabled', '-c', 'mcp_servers={}',
  ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent',
    'browser_use', 'computer_use', 'image_generation'].flatMap(tool => ['--disable', tool]),
]

type Child = Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'pid' | 'kill' | 'exitCode' | 'signalCode'> & {
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): void
  on(event: 'close', listener: (code: number | null) => void): void
}
type Result = Awaited<ReturnType<Provider>>
type Event = {
  threadId: string
  turnId?: string
  itemId?: string
  delta?: string
  item?: { id: string; type: string; phase?: string; text?: string }
  turn?: { id: string; status: string; error?: unknown }
  willRetry?: boolean
}
type Response = { thread?: { id: string }; turn?: { id: string }; data?: { id: string; displayName?: string; hidden?: boolean }[] }

export function windowsCodex(env = process.env) {
  const exe = locateCodex({ env })
  if (!exe) throw Object.assign(Error('找不到 Codex'), { code: 'ENOENT' })
  const options = { shell: false, windowsHide: true }
  if (exe.endsWith('.exe')) return { file: exe, argv: args, options }
  // 路径只在引号内展开一次，关闭延迟展开。参数全是常量，学生输入只走 stdin。
  return {
    file: join(process.env.SystemRoot!, 'System32', 'cmd.exe'),
    argv: ['/d', '/v:off', '/s', '/c', `""%XINDONG_CODEX%" ${args.join(' ')}"`],
    options: { ...options, windowsVerbatimArguments: true, env: { ...env, XINDONG_CODEX: exe } },
  }
}

function launch(argv: string[], cwd: string): Child {
  if (process.platform !== 'win32') return spawn('codex', argv, { cwd })
  const command = windowsCodex()
  return spawn(command.file, command.argv, { ...command.options, cwd })
}

function kill(child: Child) {
  if (child.exitCode != null || child.signalCode != null) return
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
      if (error) child.kill()
    })
  } else {
    child.kill('SIGKILL')
  }
}

function classify(message: string): Reason {
  if (/\b401\b|unauthorized|not (?:logged|signed) in|log\s*in required|codex login|please log in|未登录/i.test(message)) return 'auth'
  if (/\b429\b|usage[_ ]limit|rate[_ ]limit|too many requests/i.test(message)) return 'rate_limit'
  if (/model.{0,80}(?:not supported|not exist|not found|not available|requires a newer)|(?:unknown|unsupported|invalid) model/i.test(message)) return 'no_model'
  if (/network|disconnect|connection|error sending request|dns|ENOTFOUND|ECONN|ETIMEDOUT|offline|网络断开/i.test(message)) return 'network'
  return 'api'
}

function exitReason(code: number | null, raw: Buffer): Reason {
  let stderr = raw.toString()
  // 中文 Windows 的 cmd 可能用 GBK 报告命令不存在。
  if (stderr.includes('\uFFFD')) stderr = new TextDecoder('gbk').decode(raw)
  if ((code === 1 || code === 9009) && /not recognized|command not found|不是内部或外部命令|找不到指定的文件|不是內部或外部命令/i.test(stderr)) {
    return 'not_installed'
  }
  return classify(stderr)
}

function server(start: typeof launch, { model, effort, timeoutMs }: Tuning) {
  const cwd = mkdtempSync(join(tmpdir(), 'xiaoxin-'))
  const cleanup = () => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  let child: Child
  try {
    child = start(args, cwd)
  } catch (error) {
    cleanup()
    throw error
  }

  let closed = false
  let ready = false
  let id = 0
  let stderr = Buffer.alloc(0)
  type Job = { begin: () => void; fail: (reason: Reason) => void }
  const pending = new Set<Job>()
  const calls = new Map<number, (result: Response, error?: Reason) => void>()
  const threads = new Map<string, (method: string, params: Event) => void>()

  function close(reason: Reason) {
    if (closed) return
    closed = true
    for (const job of pending) job.fail(reason)
    calls.clear()
    threads.clear()
  }

  function terminate(reason: Reason) {
    if (closed) return
    close(reason)
    kill(child)
  }

  function send(message: unknown) {
    if (!closed) child.stdin.write(JSON.stringify(message) + '\n')
  }

  function call(method: string, params: unknown, receive?: (result: Response, error?: Reason) => void) {
    id++
    if (receive) calls.set(id, receive)
    send({ id, method, params })
  }

  child.stderr.on('data', chunk => { stderr = Buffer.concat([stderr, chunk]).subarray(-8192) })
  // 命令提前退出时 stdin 可能先报 EPIPE，等 close 再按 stderr 分类。
  child.stdin.on('error', () => {})
  child.on('error', error => close(error.code === 'ENOENT' ? 'not_installed' : 'api'))
  child.on('close', code => {
    close(exitReason(code, stderr))
    cleanup()
  })
  const lines = createInterface({ input: child.stdout })
  lines.on('error', () => terminate('api'))
  child.stderr.on('error', () => terminate('api'))
  lines.on('line', line => {
    if (closed) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg?.id != null) {
      if (msg.method != null) {
        send({ id: msg.id, error: { code: -32601, message: '拒绝服务端请求' } })
        return
      }
      const receive = calls.get(msg.id)
      calls.delete(msg.id)
      receive?.(msg.result ?? {}, msg.error ? classify(JSON.stringify(msg.error)) : undefined)
    } else if (msg?.params?.threadId) {
      threads.get(msg.params.threadId)?.(msg.method, msg.params)
    }
  })

  const ask: Provider = ({ system, user, history, schema, signal, onText, timeoutMs: limit = timeoutMs }) => new Promise(resolve => {
    const { $schema, ...outputSchema } = z.toJSONSchema(schema)
    let threadId: string | undefined
    let turnId: string | undefined
    let text: string | undefined
    const deltas = new Map<string, string>()
    const commentary = new Set<string>()
    const job = { begin, fail }
    const timer = setTimeout(() => cancel('timeout'), limit)
    const abort = () => cancel('aborted')

    function finish(result: Result) {
      if (!pending.delete(job)) return
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (threadId) threads.delete(threadId)
      resolve(result)
    }

    function fail(reason: Reason) {
      finish({ ok: false, reason })
    }

    function cancel(reason: Reason) {
      fail(reason)
      if (turnId) call('turn/interrupt', { threadId, turnId })
      if (!ready && !pending.size) terminate(reason)
    }

    function notify(method: string, event: Event) {
      const { item, itemId, turn } = event
      const eventTurn = event.turnId ?? turn?.id
      if (turnId && eventTurn && eventTurn !== turnId) return
      if (method === 'error' && !event.willRetry) return fail(classify(JSON.stringify(event)))
      if (method === 'item/started' && item?.phase === 'commentary') commentary.add(item.id)
      if (method === 'item/agentMessage/delta' && itemId && !commentary.has(itemId) && typeof event.delta === 'string') {
        const raw = (deltas.get(itemId) ?? '') + event.delta
        deltas.set(itemId, raw)
        onText?.(raw)
      }
      if (method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary'
        && !commentary.has(item.id) && typeof item.text === 'string') {
        text = item.text
        if (text !== deltas.get(item.id)) onText?.(text)
      }
      if (method !== 'turn/completed' || !turn) return
      if (turn.status === 'interrupted') return fail('aborted')
      if (turn.status !== 'completed') return fail(classify(JSON.stringify(turn.error ?? '')))
      if (!text) return fail('invalid_output')
      try {
        finish({ ok: true, value: JSON.parse(text) })
      } catch {
        fail('invalid_output')
      }
    }

    function begin() {
      call('thread/start', {
        cwd, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: system,
      }, (result, error) => {
        if (!pending.has(job)) return
        threadId = result.thread?.id
        if (error || !threadId) return fail(error ?? 'api')
        threads.set(threadId, notify)
        const input = history?.length ? JSON.stringify({ history, user }) : user
        call('turn/start', {
          threadId, model, effort, input: [{ type: 'text', text: input, text_elements: [] }], outputSchema,
        }, (result, error) => {
          turnId = result.turn?.id
          if (error || !turnId) return fail(error ?? 'api')
          // 停止可能先于 turn/start 的回包，拿到编号后补发中断。
          if (!pending.has(job)) call('turn/interrupt', { threadId, turnId })
        })
      })
    }

    signal?.addEventListener('abort', abort, { once: true })
    enter(job)
  })

  function enter(job: Job) {
    pending.add(job)
    if (ready) job.begin()
    else if (!id) {
      call('initialize', { clientInfo: { name: 'xiaoxin', title: '芯动回路', version: '0.1.0' } }, (_, error) => {
        if (error) return terminate(error)
        send({ method: 'initialized' })
        ready = true
        for (const job of pending) job.begin()
      })
    }
  }

  // 这个账号能用哪些型号。查不到就返回空，照样能用自动。
  const models = () => new Promise<Model[]>(resolve => {
    const finish = (list: Model[]) => {
      clearTimeout(timer)
      pending.delete(job)
      resolve(list)
    }
    const timer = setTimeout(() => finish([]), 20_000)
    const job = {
      fail: () => finish([]),
      begin: () => call('model/list', {}, ({ data }) => finish((Array.isArray(data) ? data : [])
        .filter(m => !m.hidden && typeof m.id === 'string').map(m => ({ id: m.id, name: m.displayName || m.id })))),
    }
    enter(job)
  })

  return {
    ask,
    models,
    dispose: () => terminate('aborted'),
    get closed() { return closed || child.exitCode != null || child.signalCode != null },
  }
}

export async function codexModels(start = launch) {
  let current: ReturnType<typeof server> | undefined
  try {
    current = server(start, tune('codex'))
    return await current.models()
  } catch {
    return []
  } finally {
    current?.dispose()
  }
}

export function codexProvider(start = launch, tuning: Tuning = tune('codex')) {
  let current: ReturnType<typeof server> | undefined
  const provider: Provider = async request => {
    if (request.signal?.aborted) return { ok: false, reason: 'aborted' }
    try {
      if (!current || current.closed) current = server(start, tuning)
      return await current.ask(request)
    } catch (error) {
      return { ok: false, reason: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not_installed' : 'api' }
    }
  }
  return Object.assign(provider, { dispose: () => current?.dispose() })
}
