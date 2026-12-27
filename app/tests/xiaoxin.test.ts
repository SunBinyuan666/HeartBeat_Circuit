import { afterEach, expect, test, vi } from 'vitest'
import type { Provider } from '../../backend/src/ai/provider.ts'
import type { askXiaoxin, testXiaoxin } from '../../backend/src/ai/xiaoxin.ts'
import { buildCircuit } from '../../backend/src/circuit.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { initial } from '../../backend/src/lesson/engine.ts'
import type { Saved } from '../../backend/src/lesson/protocol.ts'
import fixture from '../../backend/tests/fixtures/blink-circuit.json'
import { context, type Material } from '../src/main/context'
import { fakeAI } from '../src/main/fake-ai'
import { controller } from '../src/main/lesson'
import { conversation } from '../src/main/xiaoxin'

const reply = { reply: '先看看型号吧！', emotion: 'happy', action: 'give_hint' } as const
const success = { ok: true, value: reply } as const
function sample(): NonNullable<Material> {
  return {
    projectId: '板',
    state: { ...initial(), step: 3, choices: [], phase: 'draw', intent: '先放主控', answer: 0 },
    circuit: undefined,
    conclusion: '',
    checking: false,
  }
}
function setup() {
  const data = sample()
  const publish = vi.fn()
  const ask = vi.fn<typeof askXiaoxin>().mockResolvedValue(success)
  const check = vi.fn<typeof testXiaoxin>()
  const dispose = vi.fn()
  const create = vi.fn(() => Object.assign(vi.fn<Provider>(), { dispose }))
  const talk = conversation(() => data, publish, create, ask, check)
  talk.configure('codex')
  return { data, talk, publish, ask, check, create, dispose }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test('保留一条排队消息，再发替换，停止后自动回答，忽略迟到的流', async () => {
  const { talk, ask } = setup()
  const old = Promise.withResolvers<typeof success>()
  ask.mockReturnValueOnce(old.promise)
  const first = talk.ask('chat', '原问题')
  const options = ask.mock.calls[0][1]
  await talk.ask('chat', '先排队')
  await talk.ask('chat', ' 第二个问题 ')
  expect(options.signal?.aborted).toBe(false)
  expect(ask).toHaveBeenCalledOnce()
  expect(talk.snapshot().map((m) => m.status)).toEqual(['thinking', 'queued'])
  await talk.stop()
  expect(ask.mock.calls[1][0].history).toEqual([])
  expect(options.signal?.aborted).toBe(true)
  options.onReply?.('迟到了')
  old.resolve(success)
  await first
  expect(talk.snapshot()).toMatchObject([
    { said: '原问题', status: 'stopped', text: '' },
    { said: '第二个问题', status: 'done', text: reply.reply, action: 'give_hint', emotion: 'happy' },
  ])
})

test('回复和排队期间用完提示，动作和下一条请求都按当前状态处理', async () => {
  const { data, talk, ask } = setup()
  const gate = Promise.withResolvers<typeof success>()
  ask.mockReturnValueOnce(gate.promise)
  const first = talk.ask('chat', '第一步？')
  await talk.ask('chat', '再讲讲')
  data.state.hints = 3
  gate.resolve(success)
  await first
  expect(ask.mock.calls.map(([input]) => input.canHint)).toEqual([true, false])
  expect(talk.snapshot().map((m) => m.action)).toEqual(['none', 'none'])
})

test('流式合并到 50 毫秒，重试清空文字，停止保留已推送的部分，结束立即推送', async () => {
  vi.useFakeTimers()
  const { talk, ask, publish } = setup()
  const done = Promise.withResolvers<typeof success>()
  ask.mockReturnValue(done.promise)
  const first = talk.ask('chat', '怎么看？')
  const stream = ask.mock.calls[0][1].onReply
  for (let i = 0; i < 49; i++) {
    vi.advanceTimersByTime(1)
    stream?.(String(i))
  }
  expect(publish).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1)
  expect(publish).toHaveBeenCalledTimes(2)
  expect(talk.snapshot()[0]).toMatchObject({ status: 'typing', text: '48' })
  stream?.('')
  vi.advanceTimersByTime(50)
  expect(talk.snapshot()[0]).toMatchObject({ status: 'thinking', text: '' })
  stream?.('新')
  vi.advanceTimersByTime(50)
  stream?.('新文字')
  talk.stop()
  stream?.('迟到')
  vi.advanceTimersByTime(100)
  expect(talk.snapshot()[0]).toMatchObject({ status: 'stopped', text: '新' })
  const second = talk.ask('chat', '再试试')
  ask.mock.calls[1][1].onReply?.('快了')
  publish.mockClear()
  done.resolve(success)
  await Promise.all([first, second])
  expect(publish).toHaveBeenCalledOnce()
  expect(talk.snapshot()[1].text).toBe(reply.reply)
  vi.advanceTimersByTime(100)
  expect(publish).toHaveBeenCalledOnce()
})

test('错误可重试，沿用原提示级别，采用最新检查结论，错误详情不进状态', async () => {
  const { talk, ask, data } = setup()
  data.state.hints = 1
  ask.mockRejectedValueOnce(Error('内部异常详情'))
  await talk.ask('hint', '')
  const first = talk.snapshot()[0]
  expect(first).toMatchObject({ status: 'error', reason: 'api' })
  expect(JSON.stringify(first)).not.toContain('内部异常详情')
  data.state.hints = 2
  data.conclusion = '型号不同'
  await talk.ask('hint', '')
  await talk.retry(first.id)
  expect(ask.mock.calls[2][0]).toMatchObject({
    conclusion: '型号不同',
    hint: { level: 1, text: lesson.rounds[0].hints[0] },
    said: '',
  })
  expect(talk.snapshot().map((m) => m.status)).toEqual(['done', 'done'])
  await talk.retry(first.id)
  expect(ask).toHaveBeenCalledTimes(3)
  ask.mockResolvedValueOnce({ ok: false, reason: 'network' })
  await talk.ask('chat', '问题')
  expect(talk.snapshot().at(-1)?.reason).toBe('network')
  await talk.retry()
  expect(talk.snapshot().at(-1)).toMatchObject({ said: '问题', status: 'done' })
})

test('排队追问到发送时才取历史，打算、提示和已完成的对话跨回合与步骤保留', async () => {
  const { talk, data, ask } = setup()
  data.state.hints = 1
  await talk.ask('intent', '先放芯片')
  await talk.ask('hint', '')
  ask.mockResolvedValueOnce({ ok: false, reason: 'network' })
  await talk.ask('chat', '没发出去')
  const gate = Promise.withResolvers<typeof success>()
  ask.mockReturnValueOnce(gate.promise)
  const first = talk.ask('chat', '限流电阻做什么？')
  data.state.round++
  await talk.ask('chat', '那换大一点呢？')
  data.state.step++
  gate.resolve(success)
  await first
  expect(ask.mock.calls.at(-1)?.[0].history).toEqual(
    ['先放芯片', '给个提示', '限流电阻做什么？'].map((said) => ({ said, reply: reply.reply })),
  )
  expect(talk.snapshot()).toHaveLength(5)
  expect(talk.snapshot().at(-1)).toMatchObject({ status: 'done', round: 1, step: 3 })
})

test('历史按整轮从旧的丢，最多八轮、三千字', async () => {
  const { talk, ask } = setup()
  for (let i = 0; i < 10; i++) await talk.ask('chat', String(i))
  expect(ask.mock.calls.at(-1)?.[0].history?.map((m) => m.said)).toEqual(Array.from('12345678'))
  ask.mockResolvedValue({ ok: true, value: { ...reply, reply: '长'.repeat(599) } })
  for (const ch of 'abcdef') await talk.ask('chat', ch)
  expect(ask.mock.calls.at(-1)?.[0].history?.map((m) => m.said)).toEqual(Array.from('abcde'))
})

test.each(['工程', '重新开始'])('换%s会清空对话，中止尚未返回的请求', async (change) => {
  const { talk, data, ask } = setup()
  const pending = talk.ask('chat', '在吗')
  if (change === '工程') data.projectId = '另一个'
  if (change === '重新开始') talk.clear()
  expect(talk.snapshot()).toEqual([])
  expect(ask.mock.calls[0][1].signal?.aborted).toBe(true)
  await pending
  expect(talk.snapshot()).toEqual([])
})

test('最多保留 40 条，切换来源或密钥释放旧实例，关闭 AI 和无效输入都不发请求', async () => {
  const { talk, ask, create, dispose, data, check } = setup()
  for (const input of [2, null, {}, '  ', '问'.repeat(201)]) await talk.ask('chat', input)
  expect(create).not.toHaveBeenCalled()
  data.state.phase = 'intent'
  await talk.ask('chat', '还没说打算')
  expect(create).toHaveBeenCalledOnce()
  data.state.phase = 'ask'
  for (let i = 0; i < 42; i++) await talk.ask('chat', String(i))
  expect(talk.snapshot()).toHaveLength(40)
  expect(talk.snapshot()[0].said).toBe('2')
  expect(create).toHaveBeenCalledOnce()
  talk.configure('claude')
  await talk.ask('intent', '主控')
  talk.configure('claude')
  expect(dispose).toHaveBeenCalledTimes(2)
  await talk.ask('chat', '问题')
  talk.configure('off')
  expect(dispose).toHaveBeenCalledTimes(3)
  ask.mockClear()
  create.mockClear()
  for (const kind of ['chat', 'intent', 'hint'] as const) await talk.ask(kind, '问题')
  await talk.test()
  expect([ask, check, create].every((fn) => fn.mock.calls.length === 0)).toBe(true)
  expect(talk.snapshot()).toEqual([])
})

test('连接测试可停，切换来源中止，30 秒超时，过期结果不返回', async () => {
  vi.useFakeTimers()
  const { talk, check, dispose } = setup()
  const late = Promise.withResolvers<{ ok: true; passed: number; total: number; failed: string[] }>()
  check.mockReturnValue(late.promise)
  const first = talk.test()
  talk.stopTest()
  expect(check.mock.calls[0][1]?.aborted).toBe(true)
  expect(await first).toBeNull()
  const second = talk.test()
  talk.configure('deepseek')
  expect(await second).toBeNull()
  const third = talk.test()
  vi.advanceTimersByTime(30000)
  expect(await third).toEqual({ ok: false, reason: 'timeout' })
  expect(check.mock.calls[2][1]?.aborted).toBe(true)
  late.resolve({ ok: true, passed: 3, total: 4, failed: [] })
  expect(await talk.test()).toEqual({ ok: true, passed: 3, total: 4, failed: [] })
  talk.dispose()
  talk.dispose()
  expect(dispose).toHaveBeenCalledTimes(2)
})

test.each([
  [' 我想先画板框 ', false],
  [' 试试 STM32 ', true],
] as const)('课程接受打算后才提问，%s 不写盘', async (text, matches) => {
  const saved: Saved = {
    version: 2,
    projectId: 'a',
    projectName: '板',
    state: { ...initial(), step: 3, choices: [] },
  }
  const save = vi.fn()
  let board = { projectId: 'a', pages: [] as typeof fixture.raw.pages }
  const course = controller({ load: () => saved, save }, async () => board, vi.fn())
  course.connect({
    kind: 'connected',
    projectId: 'a',
    project: '板',
    version: '4.1',
    page: '1',
    unsaved: false,
  })
  const send = (type: string, fields = {}) =>
    course.dispatch({ revision: course.snapshot().lesson.revision, action: { type, ...fields } })
  send('resume')
  const action = send('intent', { text })
  expect(action).toEqual({ type: 'intent', text: text.trim() })
  expect(send('intent', { text })).toBeUndefined()
  expect(course.snapshot().lesson.current?.round?.phase).toBe('ask')
  expect(JSON.stringify(save.mock.calls)).not.toContain(text.trim())
  const round = lesson.rounds[0]
  expect(context(course.material(), 'intent', text)).toEqual({
    goal: `${round.title} · ${round.task}`,
    kind: 'intent',
    facts: expect.stringMatching(/3\.3 V.*2\.0 V.*680 Ω.*1\.9 mA/),
    canHint: false,
    said: text.trim(),
    conclusion: '还没检查',
    matches,
    unanswered: round.question.text,
    passed: false,
    later: lesson.rounds.slice(1).map((r) => r.title),
  })
  send('answer', { value: 0 })
  send('draw')
  expect(course.material()?.checking).toBe(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(context(course.material(), 'chat', '怎么画？')?.canHint).toBe(true)
  for (const [i, hint] of round.hints.entries()) {
    expect(send('hint')).toEqual({ type: 'hint' })
    expect(context(course.material(), 'hint', '')).toMatchObject({
      hint: { level: i + 1, text: hint },
      facts: expect.stringContaining('680 Ω'),
      canHint: i < 2,
    })
  }
  expect(send('hint')).toBeUndefined()
  board = { ...fixture.raw, projectId: 'a' }
  send('manual')
  await Promise.resolve()
  const result = context(course.material(), 'chat', '哪颗？')
  expect(result).toMatchObject({ conclusion: '型号也对！', passed: true, canHint: false })
  expect(result?.circuit).toContain('U1 STM32F103C8T6')
  expect(result?.circuit).not.toContain('680Ω')
  send('next')
  expect(context(course.material(), 'chat', '下一步')?.unanswered).toBe(lesson.rounds[1].question.text)
  send('intent', { text: '供电' })
  expect(context(course.material(), 'chat', '哪颗？')).toMatchObject({
    conclusion: '还没检查',
    passed: false,
  })
  course.connect({ kind: 'connecting' })
  expect(course.material()).toBeNull()
})

test('只在画图或求助且按钮可点时建议提示，自由画图看当前项', () => {
  const data = sample()
  const ask = () => context(data, 'chat', '怎么接？')?.canHint
  for (const phase of ['intent', 'ask', 'watch', 'check', 'passed', 'draw', 'help'] as const) {
    data.state.phase = phase
    expect(ask(), phase).toBe(phase === 'draw' || phase === 'help')
  }
  data.checking = true
  expect(ask()).toBe(false)
  data.checking = false
  data.state.free = true
  data.state.work = [{ mode: 'independent', hints: 0, passed: true }]
  expect(ask()).toBe(false)
  data.state.work[0].passed = false
  expect(ask()).toBe(true)
  data.state.hints = 3
  expect(ask()).toBe(false)
})

test('供电题和同时打开的下载口题未答时隐藏供电和电流，答完恢复', () => {
  const data = sample()
  const ask = () => context(data, 'chat', '限流电阻怎么算？')
  const full = ask()?.facts
  expect(full).toMatch(/3\.3 V.*2\.0 V.*680 Ω.*1\.9 mA/)
  data.state = initial()
  data.state.step = 2
  const index = lesson.steps.modules.findIndex((m) => m.title === '下载口')
  data.state.choices = lesson.steps.modules.map(() => null)
  data.state.opened = [index, 0]
  expect(ask()?.unanswered).toContain(lesson.steps.modules[index].text)
  expect(ask()?.facts).not.toMatch(/3\.3|供电|1\.9/)
  data.state.choices[index] = 0
  expect(ask()?.facts).toBe(full)
  data.state.step = 3
  data.state.round = lesson.rounds.findIndex((r) => r.goal === 'power')
  data.circuit = buildCircuit(fixture.raw)
  expect(JSON.stringify(ask())).not.toMatch(/3\.3|3V3|1\.9/)
  data.state.phase = 'ask'
  expect(context(data, 'intent', '给主控供电')?.facts).not.toMatch(/3\.3|供电|1\.9/)
  data.state.answer = 1
  data.state.phase = 'watch'
  expect(ask()?.facts).toBe(full)
  expect(ask()?.goal).toContain('3V3')
})

test('只给相关电路和规则结论，整图按步骤取目标，电路限长', () => {
  const data = sample()
  const raw = structuredClone(fixture.raw)
  data.circuit = buildCircuit(raw)
  data.state.round = 4
  const chat = () => context(data, 'chat', '看看')
  const text = chat()?.circuit
  expect(text).toContain('R1 0603WAF6800T5E 680Ω')
  expect(text).toContain('D1')
  expect(text).toContain('PA5→')
  expect(text).not.toMatch(/PA0|10kΩ|SW1 TS|J2 B-|primitiveId/)
  data.state.step = 4
  expect(chat()?.conclusion).toBe('还没检查')
  data.state.report = {
    at: 1,
    warnings: 0,
    issues: [
      {
        rule: 'R02',
        title: '拉低启动脚',
        message: '请接地',
        primitiveIds: [],
        id: '问题',
      },
    ],
  }
  for (const goal of ['找问题', '弄懂原因', '动手修', '复检']) {
    expect(chat()).toMatchObject({ goal, passed: false, conclusion: '拉低启动脚：请接地', later: [] })
    expect(chat()?.canHint).toBe(false)
    expect(chat()?.circuit).toContain('10kΩ')
    expect(chat()?.circuit).not.toContain('680Ω')
    data.state.step++
  }
  expect(chat()?.goal).toContain('第一课完成')
  expect(chat()?.canHint).toBe(false)
  expect(chat()?.facts).toContain('1.9 mA')
  data.state.step = 7
  data.state.report.issues = []
  expect(chat()?.passed).toBe(true)
  expect(chat()?.circuit).toContain('680Ω')
  expect(chat()?.circuit).not.toContain('10kΩ')
  data.state.step = 3
  for (const p of raw.pages[0].parts) p.name = '长'.repeat(2000)
  expect(chat()?.circuit).toHaveLength(1500)
})

test('需求、方案和画图前都能聊天，未答题只传问题，切到自由画图没有后续标题', () => {
  const data = sample()
  const ask = () => context(data, 'chat', '它呢？')
  data.state = initial()
  expect(ask()?.goal).toContain('说需求')
  expect(ask()?.canHint).toBe(false)
  expect(ask()?.facts).toContain('3.3 V')
  data.state.step = 2
  data.state.opened = [0]
  expect(ask()?.canHint).toBe(false)
  expect(ask()?.unanswered).toEqual(lesson.steps.modules[0].text)
  data.state.step = 3
  for (const phase of ['intent', 'ask', 'watch'] as const) {
    data.state.phase = phase
    data.state.answer = phase === 'watch' ? 0 : null
    expect(ask()?.goal).toContain(lesson.rounds[0].title)
    expect(ask()?.unanswered).toBe(phase === 'watch' ? undefined : lesson.rounds[0].question.text)
  }
  data.state.free = true
  expect(ask()?.later).toEqual([])
})

test('假服务也走真实边界检查，不能代替规则判定', async () => {
  const data = sample()
  const talk = conversation(
    () => data,
    vi.fn(),
    () => fakeAI,
  )
  talk.configure('codex')
  vi.stubEnv('XINDONG_FAKE_AI', undefined)
  await talk.ask('chat', '你好')
  expect(talk.snapshot().at(-1)?.text).toBe('一起看看这一步吧！')
  vi.stubEnv('XINDONG_FAKE_AI', JSON.stringify({ ...reply, reply: '你通过了！' }))
  await talk.ask('chat', '通过了吗')
  expect(talk.snapshot().at(-1)?.text).not.toContain('你通过了')
  expect(data.state.phase).toBe('draw')
  vi.stubEnv('XINDONG_FAKE_AI', JSON.stringify(reply))
  await talk.ask('chat', '看看型号')
  expect(talk.snapshot().at(-1)?.text).toBe(reply.reply)
  expect(await talk.test()).toEqual({ ok: true, passed: 4, total: 4, failed: [] })
})

test('假服务累计 JSON 经真实小芯解析后逐字显示，停止后不再补全', async () => {
  const data = sample()
  const text = '找找型号末尾的字母。'.repeat(12)
  vi.stubEnv('XINDONG_FAKE_AI', JSON.stringify({ ...reply, reply: text, delay: 2 }))
  const talk = conversation(
    () => data,
    () => {
      if (talk.snapshot()[0]?.status === 'typing') talk.stop()
    },
    () => fakeAI,
  )
  talk.configure('codex')
  await talk.ask('chat', '看看型号')
  const first = talk.snapshot()[0]
  expect(first.status).toBe('stopped')
  expect(first.text.length).toBeGreaterThan(0)
  expect(first.text.length).toBeLessThan(text.length)
  expect(text.startsWith(first.text)).toBe(true)
})
