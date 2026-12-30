import type { createProvider, History, Vendor } from '../../../backend/src/ai/provider.ts'
import {
  askXiaoxin,
  type Context,
  type Kind,
  ping,
  testXiaoxin,
} from '../../../backend/src/ai/xiaoxin.ts'
import type { Message, Settings, TestResult } from '../shared/types'
import { canHint, context, type Material } from './context'

type Client = ReturnType<typeof createProvider>

export function conversation(
  material: () => Material,
  publish: () => void,
  create: (vendor: Vendor) => Client,
  askAI = askXiaoxin,
  testAI = testXiaoxin,
) {
  let source: Settings['ai'] = 'off'
  let client: Client | undefined
  let scope = ''
  const inputs = new WeakMap<Message, Context>()
  let queued: Message | undefined
  let messages: Message[] = []
  let id = 0
  let active: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let testing: AbortController | undefined

  function abort() {
    const previous = active
    active = undefined
    clearTimeout(timer)
    previous?.abort()
  }
  function stop() {
    if (!active) return
    abort()
    const current = messages.find((m) => m.status === 'thinking' || m.status === 'typing')
    if (current) current.status = 'stopped'
    return next()
  }
  function clear() {
    messages = []
    queued = undefined
    abort()
  }
  function snapshot() {
    const current = material()
    if (current && scope !== current.projectId) {
      scope = current.projectId
      clear()
    }
    return messages
  }
  function stopTest() {
    testing?.abort()
    testing = undefined
  }
  function configure(next: Settings['ai']) {
    if (next !== source) clear()
    else {
      if (queued) queued.status = 'stopped'
      queued = undefined
      stop()
    }
    stopTest()
    client?.dispose?.()
    client = undefined
    source = next
  }
  // design 是设计整块板用的那一路，型号或强度和聊天不同时才需要另外试。
  async function test(design?: Client): Promise<TestResult | null> {
    if (source === 'off') return null
    stopTest()
    const request = new AbortController()
    testing = request
    const { signal } = request
    const timeout = setTimeout(() => request.abort('timeout'), 120_000)
    try {
      client ??= create(source)
      const cancelled = new Promise<null>((resolve) => {
        signal.addEventListener('abort', () => resolve(null), { once: true })
      })
      const result = await Promise.race([testAI(client, signal), cancelled])
      if (result?.ok && design) {
        const reason = await Promise.race([ping(design, signal), cancelled])
        if (reason && !signal.aborted) return { ok: false, reason, design: true }
      }
      if (testing !== request) return null
      return signal.aborted ? { ok: false, reason: 'timeout' } : result
    } catch {
      if (testing !== request) return null
      return { ok: false, reason: signal.aborted ? 'timeout' : 'api' }
    } finally {
      clearTimeout(timeout)
      if (testing === request) testing = undefined
    }
  }

  function enqueue(input: Context, step: number, round: number) {
    stopTest()
    if (queued) messages = messages.filter((m) => m !== queued)
    queued = {
      id: ++id,
      kind: input.kind,
      said: input.said,
      step,
      round,
      text: '',
      emotion: 'think',
      action: 'none',
      status: 'queued',
    }
    inputs.set(queued, input)
    messages = [...messages.slice(-39), queued]
    if (!active) return next()
    publish()
  }
  async function next(): Promise<void> {
    if (!queued || source === 'off') return publish()
    const message = queued
    const original = inputs.get(message)
    if (!original) return
    queued = undefined
    const request = new AbortController()
    active = request
    message.status = 'thinking'
    // 等上一轮结束再取历史，排队期间的半句不发送。
    const history: History = []
    let left = 3000
    for (const m of messages.toReversed()) {
      if (m.status !== 'done') continue
      const said = m.kind === 'hint' ? '给个提示' : m.said
      left -= said.length + m.text.length
      if (left < 0) break
      history.unshift({ said, reply: m.text })
      if (history.length === 8) break
    }
    // 排队或重试时，学生可能已经用完提示或切换步骤。
    const input = { ...original, history, canHint: canHint(material()) }
    publish()

    // 每次只发布最新的累计文本。停止时舍弃还没显示的部分。
    let pending = ''
    let last = Date.now()
    function flush() {
      if (active !== request) return
      last = Date.now()
      message.text = pending
      message.status = pending ? 'typing' : 'thinking'
      publish()
    }
    function onReply(text: string) {
      if (active !== request) return
      pending = text
      clearTimeout(timer)
      const wait = 50 - (Date.now() - last)
      if (wait <= 0) flush()
      else timer = setTimeout(flush, wait)
    }
    try {
      client ??= create(source)
      const result = await askAI(input, { provider: client, signal: request.signal, onReply })
      if (active !== request) return
      if (result.ok) {
        const { reply, emotion } = result.value
        const action = canHint(material()) ? result.value.action : 'none'
        Object.assign(message, { text: reply, emotion, action, status: 'done' })
      } else {
        Object.assign(message, { status: 'error', emotion: 'sad', reason: result.reason })
      }
    } catch {
      if (active !== request) return
      Object.assign(message, { status: 'error', emotion: 'sad', reason: 'api' })
    }
    clearTimeout(timer)
    active = undefined
    return next()
  }
  function ask(kind: Kind, said: unknown) {
    if (source === 'off') return
    snapshot()
    const current = material()
    if (!current) return
    const input = context(current, kind, said)
    if (input) return enqueue(input, current.state.step, current.state.round)
  }
  function retry(messageId = messages.at(-1)?.id) {
    const failed = snapshot().find((m) => m.id === messageId && m.status === 'error')
    if (!failed || source === 'off') return
    const current = material()
    if (!current) return
    const original = inputs.get(failed)
    if (!original) return
    const same = current.state.step === failed.step && current.state.round === failed.round
    const input = same ? (context(current, failed.kind, failed.said) ?? original) : original
    messages = messages.filter((m) => m !== failed)
    return enqueue({ ...input, hint: original.hint }, failed.step, failed.round)
  }
  return {
    ask,
    stop,
    clear,
    retry,
    snapshot,
    configure,
    test,
    stopTest,
    dispose: () => configure('off'),
  }
}
