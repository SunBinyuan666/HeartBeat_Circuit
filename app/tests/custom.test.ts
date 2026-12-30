import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { type customBoard as Board, customBoard, customStorage } from '../src/main/custom'
import { fakeCustom } from '../src/main/fake-custom'

const env = { XINDONG_FAKE_DESIGN_MS: '1', XINDONG_FAKE_PCB_MS: '1' }
let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})
function setup(extra: NodeJS.ProcessEnv = {}, patch: { ports?: object; engine?: object } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-custom-'))
  dirs.push(dir)
  const store = customStorage(dir)
  const fake = fakeCustom({ ...env, ...extra })
  const ports = { ...fake.ports, ...patch.ports }
  const engine = {
    ...fake.engine,
    makeBoard: ((d, id, run, o) => fake.engine.makeBoard(d, id, run, o)) as typeof fake.engine.makeBoard,
    ...patch.engine,
  }
  const seen: { stage: string | null; message: string }[] = []
  let board: ReturnType<typeof Board>
  const publish = () => seen.push({ stage: board.snapshot().stage, message: board.snapshot().message })
  board = customBoard(store, ports, publish, engine)
  const until = (check: (s: ReturnType<typeof board.snapshot>) => boolean) =>
    vi.waitFor(() => expect(check(board.snapshot())).toBe(true), { timeout: 15000, interval: 10 })
  return { board, store, ports, engine, seen, until, fake }
}
const text = '光敏电阻自动路灯'

test('一句话做到检查通过，各阶段依次出现，讲解和方案都在', async () => {
  const { board, until, seen, store } = setup()
  board.act({ type: 'start', text })
  expect(board.busy()).toBe(true)
  await until((s) => s.status === 'done')
  const s = board.snapshot()
  expect(s.checked).toBe(true)
  expect(s.issues).toEqual([])
  expect(s.plan?.parts.every((p) => p.name)).toBe(true)
  expect(Object.keys(s.story)).toEqual(s.plan?.blocks.map((b) => b.id))
  expect([...new Set(seen.map((x) => x.stage).filter(Boolean))]).toEqual([
    'plan',
    'parts',
    'wire',
    'draw',
    'place',
    'route',
    'check',
  ])
  expect(seen.some((x) => /网表|轮|检索/.test(x.message))).toBe(false)
  expect(board.owns(store.load()?.projectId ?? '')).toBe(true)
}, 20000)

test('设计用设计那一路，讲解和插话用聊天那一路', async () => {
  const used: string[] = []
  const provider = (use: string) => {
    used.push(use)
    return async () => ({ ok: false as const, reason: 'api' as const })
  }
  const { board, until } = setup({}, { ports: { provider } })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'say', text: '这是什么' })
  expect(used).toEqual(['design', 'chat', 'chat'])
}, 20000)

test('重开后回到上次的板，没打开工程时不能检查', async () => {
  const { board, store, ports, engine, until } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const again = customBoard(store, ports, () => {}, engine)
  expect(again.snapshot()).toMatchObject({ status: 'stopped', request: text, checked: false })
  expect(again.snapshot().plan?.title).toBe('光敏自动路灯')
  again.act({ type: 'check' })
  await vi.waitFor(() => expect(again.snapshot().status).toBe('failed'))
  expect(again.snapshot().message).toContain('打开这块板的工程')
}, 20000)

test('说清楚就地改：另建工程，旧板原样留着', async () => {
  const change = '改成 12V 供电'
  const { board, store, until } = setup({ XINDONG_FAKE_CHANGE: change })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const old = store.load()?.projectId
  board.act({ type: 'say', text: change })
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  expect(store.load()?.projectId).not.toBe(old)
  expect(board.snapshot().chat[0]).toMatchObject({ said: change, status: 'done' })
  expect(board.snapshot().changes).toBeTruthy()
}, 30000)

test('市电给出低压建议，没选 AI 和停下都说清楚', async () => {
  const mains = setup()
  mains.board.act({ type: 'start', text: '220V 台灯' })
  await mains.until((s) => s.status === 'failed')
  expect(mains.board.snapshot().message).toContain('5V')

  const none = setup({}, { ports: { provider: () => null } })
  none.board.act({ type: 'start', text })
  await none.until((s) => s.status === 'failed')
  expect(none.board.snapshot().message).toContain('设置')

  const stop = setup({ XINDONG_FAKE_DESIGN_MS: '50' })
  stop.board.act({ type: 'start', text })
  await stop.until((s) => s.stage === 'parts')
  stop.board.act({ type: 'say', text: '这是什么' })
  expect(stop.board.snapshot().chat[0].status).toBe('error')
  stop.board.act({ type: 'stop' })
  await stop.until((s) => s.status === 'stopped')
  expect(stop.board.busy()).toBe(false)
}, 20000)

test.each([
  ['balance', 'AI 请求失败 balance', [], '余额不足'],
  ['selection', '5 轮仍未选到 R3、D1', [], '没找到合适的 R3、D1'],
  [
    'verification',
    '修正 3 轮仍未通过',
    [{ code: 'led_limit', message: 'LED 缺少串联电阻', refs: ['LED1'] }],
    'LED1 LED 缺少串联电阻。我没有画',
  ],
  [
    'verification',
    '修正 3 轮仍未通过',
    [{ code: 'schema', message: '格式不对 nets.3.pins.0 "U1" Invalid string', refs: [] }],
    '接线表格式不对，改了三遍还是不行。我没有画，请重试',
  ],
  ['invalid_output', 'AI 输出格式错误', [], '不完整'],
])('AI 出错换成用户听得懂的话 %s', async (reason, message, problems, said) => {
  const designBoard = async () => ({
    ok: false as const,
    reason,
    message,
    problems,
    doubts: [],
    design: undefined,
  })
  const { board, until } = setup({}, { engine: { designBoard } })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'failed')
  expect(board.snapshot().message).toContain(said)
})

test('在嘉立创里拖动元件后，画面跟着动，检查作废，再查一遍才能导出', async () => {
  const drag = JSON.stringify({ ref: 'R1', dx: 5, dy: 0 })
  const { board, until, fake } = setup({ XINDONG_FAKE_BOARD_DRAG: drag })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const before = board.snapshot().board?.parts.find((p) => p.ref === 'R1')
  const raw = fake.moved()
  if (!raw) throw Error('没有拖动')
  expect(board.observe(raw)).toBe(true)
  expect(board.snapshot()).toMatchObject({ checked: false, status: 'failed' })
  expect(board.snapshot().board?.parts.find((p) => p.ref === 'R1')).not.toEqual(before)
  board.act({ type: 'export' })
  await until((s) => s.status === 'failed' && s.message.includes('先通过检查'))
}, 20000)

test('坏参数和太长的需求不理会', () => {
  const { board } = setup()
  for (const x of [
    null,
    1,
    {},
    { type: 'start' },
    { type: 'start', text: ' ' },
    { type: 'start', text: 'a'.repeat(301) },
  ])
    board.act(x)
  expect(board.busy()).toBe(false)
  expect(board.snapshot().status).toBe('idle')
})
