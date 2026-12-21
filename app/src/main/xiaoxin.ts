import type { createProvider, Vendor } from '../../../backend/src/ai/provider.ts'
import { askXiaoxin, type Context, type Kind, testXiaoxin } from '../../../backend/src/ai/xiaoxin.ts'
import type { Message, Settings, TestResult } from '../shared/types'
import { context, type Material } from './context'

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
  const hints = new WeakMap<Message, Context['hint']>()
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
    const last = messages.at(-1)
    if (last) last.status = 'stopped'
    publish()
  }
  function clear() {
    messages = []
    abort()
  }
  function snapshot() {
    const current = material()
    const next = current ? `${current.projectId}/${current.state.step}/${current.state.round}` : ''
    if (scope !== next) {
      scope = next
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
    else stop()
    stopTest()
    client?.dispose?.()
    client = undefined
    source = next
  }
  async function test(): Promise<TestResult | null> {
    if (source === 'off') return null
    stop()
    stopTest()
    const request = new AbortController()
    testing = request
    const { signal } = request
    const timeout = setTimeout(() => request.abort('timeout'), 30000)
    try {
      client ??= create(source)
      const cancelled = new Promise<null>((resolve) => {
        signal.addEventListener('abort', () => resolve(null), { once: true })
      })
      const result = await Promise.race([testAI(client, signal), cancelled])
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

  async function run(input: Context) {
    if (source === 'off') return
    stopTest()
    stop()
    const request = new AbortController()
    active = request
    const { kind, said } = input
    const message: Message = {
      id: ++id,
      kind,
      said,
      text: '',
      emotion: 'think',
      action: 'none',
      status: 'thinking',
    }
    messages = [...messages.slice(-19), message]
    if (input.hint) hints.set(message, input.hint)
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
        const { reply, emotion, action } = result.value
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
    publish()
  }
  function ask(kind: Kind, said: unknown) {
    if (source === 'off') return
    snapshot()
    const input = context(material(), kind, said)
    if (input) return run(input)
  }
  function retry(messageId = messages.at(-1)?.id) {
    const failed = snapshot().find((m) => m.id === messageId && m.status === 'error')
    if (!failed || source === 'off') return
    const input = context(material(), failed.kind, failed.said)
    if (!input) return
    if (failed.kind === 'hint') input.hint = hints.get(failed)
    messages = messages.filter((m) => m !== failed)
    return run(input)
  }
  return { ask, stop, retry, snapshot, configure, test, stopTest, dispose: () => configure('off') }
}
