import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { classifyDrc } from '../../backend/src/eda/adapter.ts'
import { EdaError } from '../../backend/src/eda/cli.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { initial } from '../../backend/src/lesson/engine.ts'
import type { PinLayouts, PlanPart } from '../../backend/src/lesson/plan.ts'
import { type Saved, saved } from '../../backend/src/lesson/protocol.ts'
import { board as sampleBoard } from '../../backend/tests/board.ts'
import { fakeEda } from '../src/main/fake-eda'
import { controller } from '../src/main/lesson'
import { conversation } from '../src/main/xiaoxin'
import type { DemoAction, Way } from '../src/shared/types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})
afterEach(() => {
  vi.useRealTimers()
})
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
function setup(start: 'home' | 'first' | 'resume' = 'first') {
  const env: NodeJS.ProcessEnv = {}
  const board = fakeEda(env)
  const state = initial()
  const save = vi.fn((data: Saved) => {
    saved.parse(data)
  })
  const read = vi.fn(board.readCircuit)
  const drc = vi.fn(async () => classifyDrc([]))
  const editor = { draw: vi.fn(board.draw), undo: vi.fn(board.undo), practice: vi.fn(board.practice) }
  const c = controller(
    {
      load: () =>
        start === 'resume' ? { version: 3, projectId: 'fake', projectName: '点灯板', state } : null,
      save,
    },
    read,
    vi.fn(),
    Date.now,
    drc,
    editor,
    board.locate,
  )
  const snap = () => c.snapshot().lesson
  const send = (type: string) => c.dispatch({ revision: snap().revision, action: { type } })
  const demo = (action: DemoAction) => c.demo(action, { revision: snap().revision })
  c.connect(board.status())
  const begin = (way: Way, target: 'current' | 'practice' = 'current') =>
    c.begin({ way, target, revision: snap().revision })
  const way = (way: Way) => c.way({ way, revision: snap().revision })
  const answer = (id: string, value: number) =>
    c.dispatch({ revision: snap().revision, action: { type: 'answer', id, value } })
  if (start === 'first') begin('together')
  if (start === 'resume') send('resume')
  return { begin, way, answer, c, snap, send, demo, board, env, editor, read, save, drc }
}

test('不必求助就能示范，写图时不检查，成功后撤销，重新计时', async () => {
  const { c, snap, send, demo, way, board, editor, read, save } = setup()
  expect(snap().current?.round?.canDemo).toBe(true)
  const before = await board.readCircuit()
  expect(send('demo')).toBeUndefined()
  expect(snap().busy).toMatchObject({ kind: 'demo', since: 0 })
  send('demo')
  send('manual')
  send('hint')
  way('auto')
  c.save()
  c.setInterval('30')
  expect(c.material()).toBeNull()
  expect(c.snapshot().nextCheckAt).toBeNull()
  await wait(150)
  expect(read).toHaveBeenCalledTimes(2)
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(snap().completed[0].mode).toBe('demo')
  expect(snap().current?.round?.message).toContain('示范完成')
  expect(snap().undo).toEqual({ title: lesson.rounds[0].title, count: 1 })
  expect(JSON.stringify(save.mock.lastCall)).not.toContain('primitiveId')
  demo('undoAll')
  c.save()
  await wait(150)
  expect(await board.readCircuit()).toEqual(before)
  expect(snap().current?.round?.phase).toBe('draw')
  expect(snap().undo).toBeNull()
  expect(c.snapshot().nextCheckAt).toBe(30300)
})

test('进入下一回合后还能撤销示范，保留学生改过的图元', async () => {
  const { c, send, demo, board, env, snap } = setup()
  send('demo')
  await wait(150)
  send('next')
  c.dispatch({ revision: snap().revision, action: { type: 'answer', id: 'round:power', value: 0 } })
  expect(snap().undo?.count).toBe(1)
  const raw = await board.readCircuit()
  raw.pages[0].parts[0].designator = 'U5'
  env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
  demo('undoAll')
  await wait(150)
  expect(await board.readCircuit()).toEqual(raw)
  expect(snap().notice).toContain('有 1 处你后来改过，已保留')
  expect(snap().current?.round).toMatchObject({ number: 1, phase: 'draw' })
  expect(snap().archive.mistakes).toMatchObject([{ id: 'round:power', chosen: '12 V' }])
})

test('规划失败原样提示，写入失败区分是否恢复，允许重试', async () => {
  const { send, snap, env, editor, c } = setup()
  env.XINDONG_FAKE_CIRCUIT = '{"pages":[]}'
  send('demo')
  await wait(0)
  expect(snap().error).toBe('没有找到原理图页，请先打开练习工程。')
  expect(editor.draw).not.toHaveBeenCalled()
  delete env.XINDONG_FAKE_CIRCUIT
  env.XINDONG_FAKE_DRAW_ERROR = '1'
  send('demo')
  await wait(150)
  expect(snap().error).toBe('没画成，图已恢复原样')
  expect(c.snapshot().nextCheckAt).toBe(60150)
  editor.draw.mockRejectedValueOnce(Error('写入失败，恢复不完整'))
  send('demo')
  await wait(0)
  expect(snap().error).toContain('恢复不完整')
  expect(snap().undo).toBeNull()
  delete env.XINDONG_FAKE_DRAW_ERROR
  send('demo')
  await wait(150)
  expect(snap().error).toBe('')
  expect(snap().completed).toHaveLength(1)
})

const mismatch = (layouts: PinLayouts) =>
  Object.assign(new EdaError('PIN_LAYOUT', '引脚与计划不一致'), { layouts })
const shiftedChip = ({ pins, x, y }: PlanPart) =>
  mismatch({
    C8734: pins.map((q) => ({ number: q.number, name: q.name, dx: q.x - x, dy: q.y - y + 5 })),
  })
const shifted = [
  { number: '1', name: '', dx: -20, dy: -5 },
  { number: '2', name: '', dx: 20, dy: -5 },
]

test('一起画遇到符号变化只重读重画一次，第二次仍不一致就说明已恢复', async () => {
  const { send, snap, read, editor } = setup()
  await wait(0)
  read.mockClear()
  editor.draw.mockImplementation(async (_, plan) => {
    throw shiftedChip(plan.parts[0])
  })
  send('demo')
  await wait(0)
  expect(read).toHaveBeenCalledTimes(2)
  expect(editor.draw.mock.calls.map(([, p]) => p.parts[0].pins[0].y)).toEqual([535, 540])
  expect(snap().error).toContain('暂时画不了这一步，图已恢复原样')
  expect(snap().completed).toEqual([])
  expect(snap().undo).toBeNull()
  expect(editor.undo).not.toHaveBeenCalled()
})

test.each(['stop', 'pause'] as const)('自动画收到 %s 后不因布局变化而重试', async (action) => {
  const { begin, snap, demo, read, editor, way } = setup('home')
  const pending = Promise.withResolvers<never>()
  editor.draw.mockReturnValueOnce(pending.promise)
  begin('auto')
  await wait(0)
  demo(action)
  pending.reject(shiftedChip(editor.draw.mock.calls[0][1].parts[0]))
  await wait(1000)
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(snap().busy).toBeUndefined()
  expect(snap().paused).toBe(action === 'pause')
  expect(snap().notice).toContain(action === 'pause' ? '已暂停' : '已停止')
  expect(snap().error).toBe('')
  expect(snap().undo).toBeNull()
  way('auto')
  await wait(150)
  expect(editor.draw.mock.calls.map(([, p]) => p.parts[0].pins[0].y)).toEqual([535, 540])
  expect(snap().completed).toHaveLength(1)
})

test('恢复不完整时即便错误携带布局，也不再读图或重新写入', async () => {
  const { begin, snap, read, editor } = setup('home')
  editor.draw.mockImplementationOnce(async (_, plan) => {
    const error = shiftedChip(plan.parts[0])
    error.message = '引脚与计划不一致，恢复不完整'
    throw error
  })
  begin('auto')
  await wait(1000)
  expect(snap().error).toBe('引脚与计划不一致，恢复不完整')
  expect(read).toHaveBeenCalledOnce()
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(snap().undo).toBeNull()
})

test('自动画去耦时重试，复位直接沿用同一立创编号的电容布局，撤销只记录成功写入', async () => {
  const { begin, editor, snap, read } = setup('home')
  begin('auto')
  await wait(1400)
  editor.draw.mockRejectedValueOnce(mismatch({ C14663: shifted }))
  await wait(100)
  expect(snap().error).toBe('')
  expect(snap().busy?.drawing?.goal).toBe('decoupling')
  await wait(5000)
  expect(snap().current?.finished, snap().error).toBe(true)
  expect(editor.draw).toHaveBeenCalledTimes(9)
  expect(read).toHaveBeenCalledTimes(10)
  expect(snap().undo?.count).toBe(8)
  const caps = editor.draw.mock.calls.flatMap(([, p]) =>
    p.parts.filter((part) => part.lcsc === 'C14663').map((part) => [part.designator, part.pins[0].y]),
  )
  expect(caps).toEqual([
    ['C1', 150],
    ['C2', 150],
    ['C3', 150],
    ['C1', 145],
    ['C2', 145],
    ['C3', 145],
    ['C6', 615],
  ])
})

test('自由画重读后要换学生的线，先问再动，确认不重置重试次数', async () => {
  const { begin, editor, snap, env, c, send, demo } = setup('home')
  const b = sampleBoard()
  b.remove('R1')
  env.XINDONG_FAKE_CIRCUIT = JSON.stringify(b.raw)
  begin('self')
  await wait(0)
  c.dispatch({ revision: snap().revision, action: { type: 'focus', index: 4 } })
  editor.draw.mockImplementationOnce(async () => {
    b.join('U1.PA5', 'D1.A')
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(b.raw)
    throw mismatch({ C23228: shifted })
  })
  send('demo')
  await wait(0)
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(snap().asking).toMatchObject({ kind: 'replace', wires: 1, refs: [] })
  expect(snap().error).toBe('')
  editor.draw.mockRejectedValueOnce(mismatch({ C23228: shifted }))
  demo('allow')
  await wait(0)
  expect(editor.draw).toHaveBeenCalledTimes(2)
  expect(editor.draw.mock.calls[1][1].removeWires).toEqual(['bridge'])
  expect(snap().asking).toBeNull()
  expect(snap().error).toContain('图已恢复原样')
})

const timeout = (code: string) =>
  new EdaError(code, 'gave up waiting; the code may still be running in the render')

test.each(['REQUEST_TIMEOUT', 'TIMEOUT'])('%s 不确认画图结果，重试按新画布规划', async (code) => {
  const { send, snap, editor, read, board, env } = setup()
  editor.draw.mockRejectedValueOnce(timeout(code))
  send('demo')
  await wait(0)
  expect(snap().error).toBe('嘉立创反应太慢，没能确认画图结果，请看看图再继续。')
  expect(snap().completed).toEqual([])
  expect(snap().undo).toBeNull()
  expect(snap().current).toMatchObject({ finished: false, round: { phase: 'draw' } })
  expect(editor.undo).not.toHaveBeenCalled()

  const raw = await board.readCircuit()
  raw.pages[0].id = 'P2'
  env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
  read.mockClear()
  send('demo')
  await wait(150)
  expect(read).toHaveBeenCalledOnce()
  expect(editor.draw.mock.calls.map(([, plan]) => plan.pageId)).toEqual(['P1', 'P2'])
  expect(snap().completed).toHaveLength(1)
})

test.each(['manual', 'demo'])(
  '最后一步超时后迟到的写入已达标，%s 直接通过，不重复画',
  async (action) => {
    const { way, send, snap, editor, board, drc, read } = setup()
    way('auto')
    await wait(5000)
    editor.draw.mockRejectedValueOnce(timeout('REQUEST_TIMEOUT'))
    await wait(500)
    expect(snap().busy).toBeUndefined()
    expect(snap().current).toMatchObject({ finished: false, round: { number: 8, phase: 'draw' } })
    expect(snap().completed).toHaveLength(7)
    expect(drc).not.toHaveBeenCalled()
    const late = board.draw(...editor.draw.mock.calls[7])
    await wait(150)
    await late
    read.mockClear()
    send(action)
    await wait(0)
    expect(read).toHaveBeenCalledOnce()
    expect(snap().current?.round?.phase).toBe('passed')
    expect(snap().error).toBe('')
    expect(snap().completed).toHaveLength(8)
    expect(editor.draw).toHaveBeenCalledTimes(8)
    expect(snap().undo?.count).toBe(7)
  },
)

test('首次写入前过期，面板原样显示脚本提示', async () => {
  const { editor, send, snap } = setup()
  const message = '嘉立创反应太慢，还没开始画，图没有变'
  editor.draw.mockRejectedValueOnce(new EdaError('SCRIPT_ERROR', `Error: ${message}`))
  send('demo')
  await wait(0)
  expect(snap().error).toBe(message)
  expect(snap().completed).toEqual([])
  expect(editor.undo).not.toHaveBeenCalled()
})

test.each(['INVALID_JSON', 'INVALID_ENVELOPE', 'PROCESS_ERROR', 'DISCONNECTED'])(
  '%s 保留无法确认画图结果的提示',
  async (code) => {
    const { editor, send, snap } = setup()
    editor.draw.mockRejectedValueOnce(new EdaError(code, '调用失败'))
    send('demo')
    await wait(0)
    expect(snap().error).toBe('没能确认画图结果，请检查原图后再试。')
  },
)

test.each(['REQUEST_TIMEOUT', 'TIMEOUT'])('手动撤销 %s 保留记录，不报成功', async (code) => {
  const { editor, send, demo, snap } = setup()
  send('demo')
  await wait(150)
  editor.undo.mockRejectedValueOnce(timeout(code))
  demo('undoLast')
  await wait(0)
  expect(snap().error).toBe('嘉立创反应太慢，没能确认撤销结果，请看看图再继续。')
  expect(snap().notice).toBe('')
  expect(snap().undo?.count).toBe(1)
})

test.each(['', 'REQUEST_TIMEOUT', 'TIMEOUT', 'FAILED'])(
  '回读未通过自动撤销，撤销错误 %s',
  async (fail) => {
    const { board, editor, send, snap } = setup()
    const before = await board.readCircuit()
    editor.draw.mockImplementationOnce(async (...args) => ({
      ...(await board.draw(...args)),
      raw: before,
    }))
    if (fail) editor.undo.mockRejectedValueOnce(fail === 'FAILED' ? Error() : timeout(fail))
    send('demo')
    await wait(300)
    expect(editor.undo).toHaveBeenCalledOnce()
    expect(snap().error).toContain('还没找到主控')
    expect(snap().error).toContain(fail ? '没能确认完整恢复' : '已撤销')
    if (fail) expect(snap().error).not.toMatch(/已撤销|已恢复/)
    expect(snap().completed).toEqual([])
    if (!fail) expect(await board.readCircuit()).toEqual(before)
  },
)

test.each([true, false])('换工程或断开中止，忽略旧回调，写入中 %s', async (writing) => {
  const { c, board, way, snap, env, editor } = setup()
  if (!writing) env.XINDONG_SLOW_READ = '1'
  way('auto')
  await wait(20)
  c.connect({ kind: 'connecting' })
  await board.practice()
  c.connect(board.status())
  expect(snap().busy).toBeUndefined()
  expect(snap().mismatch).toBe(true)
  const paused = snap()
  await wait(1000)
  expect(snap()).toEqual(paused)
  expect(editor.draw).toHaveBeenCalledTimes(Number(writing))
  expect(snap().undo).toBeNull()
  expect(snap().completed).toEqual([])
})

test('新建后只在同一工程自动走课，八回合不答题，不发 AI，整图含 DRC，撤销整批', async () => {
  const { c, board, demo, begin, snap, read, drc, editor, send, save } = setup('home')
  const create = vi.fn()
  const talk = conversation(c.material, vi.fn(), create)
  talk.configure('codex')
  begin('auto', 'practice')
  await wait(0)
  expect(snap().busy?.kind).toBe('opening')
  expect(read).not.toHaveBeenCalled()
  const blank = await board.readCircuit()
  c.connect(board.status())
  for (const [i, r] of lesson.rounds.entries()) {
    expect(snap().current?.round).toMatchObject({ phase: 'draw', number: i + 1, title: r.title })
    expect(snap().current?.round?.quiz.answered).toBeNull()
    expect(snap().asking).toBeNull()
    await wait(0)
    expect(snap().busy?.drawing?.goal).toBe(r.goal)
    if (r.goal === 'decoupling')
      expect(snap().busy?.drawing?.parts).toEqual(
        ['C1', 'C2', 'C3'].map((ref) => ({ ref, nets: ['3V3', 'GND'] })),
      )
    expect(c.snapshot().nextCheckAt).toBeNull()
    c.save()
    c.tick()
    send('manual')
    expect(send('hint')).toBeUndefined()
    await talk.ask('chat', '自动画到哪了？')
    await wait(150)
    expect(snap().current?.round?.phase).toBe('passed')
    expect(read).toHaveBeenCalledTimes(i + 1)
    await wait(600)
  }
  expect(snap().current?.finished, snap().error).toBe(true)
  expect(snap().current?.later).toHaveLength(14)
  expect(snap().completed.map((v) => v.mode)).toEqual(Array(8).fill('demo'))
  expect(snap().archive.topics.map((t) => t.method)).toEqual(Array(4).fill('demo'))
  expect(save.mock.lastCall?.[0].state).toMatchObject({ firstCorrect: [], mistakes: [] })
  expect(snap().notice).toContain('图还没保存，满意就按 Ctrl+S')
  expect(read).toHaveBeenCalledTimes(9)
  expect(drc).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  expect(save.mock.results.every((v) => v.type === 'return')).toBe(true)
  demo('undoAll')
  await wait(150)
  expect(editor.undo.mock.calls[0][0]).toHaveLength(8)
  expect(await board.readCircuit()).toEqual(blank)
  expect(snap().current?.step).toBe(3)
})

test('写到一半停止，停在通过的当前回合，继续后可分批撤销', async () => {
  const { demo, way, snap, editor, board } = setup('first')
  way('auto')
  await wait(800)
  demo('stop')
  expect(snap().busy?.stopping).toBe('stop')
  await wait(800)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
  expect(snap().notice).toContain('已停止')
  expect(editor.draw).toHaveBeenCalledTimes(2)
  const stopped = await board.readCircuit()
  way('auto')
  await wait(5000)
  expect(snap().current?.finished).toBe(true)
  demo('undoAll')
  await wait(150)
  expect(await board.readCircuit()).toEqual(stopped)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
  demo('undoAll')
  await wait(150)
  expect(snap().current?.step).toBe(3)
})

test('自动中途写入失败，可自己画或继续，暂停时立即停止', async () => {
  const { demo, way, snap, env, editor, c } = setup()
  way('auto')
  await wait(200)
  env.XINDONG_FAKE_DRAW_ERROR = '1'
  await wait(700)
  expect(snap().current?.round).toMatchObject({ phase: 'draw', number: 2 })
  expect(snap().error).toContain('没画成')
  expect(c.snapshot().nextCheckAt).toBe(60900)
  delete env.XINDONG_FAKE_DRAW_ERROR
  way('auto')
  await wait(200)
  demo('stop')
  expect(snap().busy).toBeUndefined()
  await wait(1000)
  expect(editor.draw).toHaveBeenCalledTimes(3)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
})

test('DRC 阻断时停在问题清单', async () => {
  const { way, drc, snap } = setup()
  drc.mockResolvedValueOnce(classifyDrc([{ type: 'error', rule: 'OVERLAPPIN', primitives: [] }]))
  way('auto')
  await wait(6000)
  expect(snap().current).toMatchObject({ step: 6 })
  expect(snap().report?.issues[0].rule).toBe('DRC')
  expect(snap().notice).toContain('发现问题')
  expect(snap().busy).toBeUndefined()
})

test('自由画图乱序示范、切回引导、自动补齐缺项，撤销恢复关注项和已画好的内容', async () => {
  const { c, snap, send, demo, way, editor, save, board } = setup()
  const focus = (index: number) =>
    c.dispatch({ revision: snap().revision, action: { type: 'focus', index } })
  send('free')
  await wait(0)
  expect(snap().current?.free).toBe(true)
  focus(2)
  send('hint')
  focus(0)
  expect(snap().current?.round?.hints).toEqual([])
  send('demo')
  await wait(150)
  expect(snap().completed.map((v) => v.mode)).toEqual(['demo'])
  focus(2)
  expect(snap().current?.round?.hints).toEqual([lesson.rounds[2].hints[0]])
  send('demo')
  await wait(150)
  expect(snap().completed.map((v) => v.number)).toEqual([1, 3])
  const before = await board.readCircuit()
  send('guided')
  await wait(0)
  expect(snap().current?.round).toMatchObject({ number: 2, phase: 'draw' })
  expect(snap().completed.map((v) => v.number)).toEqual([1])
  send('free')
  await wait(0)
  focus(6)
  way('auto')
  await wait(6000)
  expect(snap().current?.finished, snap().error).toBe(true)
  expect(editor.draw).toHaveBeenCalledTimes(8)
  demo('undoAll')
  await wait(150)
  expect(await board.readCircuit()).toEqual(before)
  expect(snap().current).toMatchObject({ free: true, round: { number: 7, phase: 'draw' } })
  expect(snap().completed.map((v) => v.number)).toEqual([1, 3])
  demo('undoAll')
  await wait(150)
  expect(snap().current?.round).toMatchObject({ number: 3, hints: [lesson.rounds[2].hints[0]] })
  expect(snap().completed.map((v) => v.number)).toEqual([1])
  expect(save.mock.results.every((v) => v.type === 'return')).toBe(true)
})

test('新建等待上限 75 秒，过期和伪造请求无效，可重试只新建', async () => {
  const { begin, editor, c, board, snap, read } = setup('home')
  const { revision } = snap()
  c.begin({ way: 'auto', target: 'practice', revision: revision - 1 })
  c.begin({ way: 'auto', target: 'practice', revision, extra: true })
  expect(editor.practice).not.toHaveBeenCalled()
  begin('auto', 'practice')
  await wait(75000)
  c.tick()
  expect(snap().error).toContain('超时')
  c.connect(board.status())
  expect(snap().current).toBeNull()
  begin('together', 'practice')
  c.connect(board.status())
  await wait(0)
  expect(snap().current?.step).toBe(3)
  expect(snap().busy).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
})

test('示范与自动演示时禁用定位，结束后按图元定位，删除后提示刷新', async () => {
  const { c, send, way, env, snap } = setup()
  send('demo')
  await wait(150)
  await c.locate('U1')
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '')).toEqual({
    pageId: 'P1',
    primitiveIds: snap().sketch.parts.U1.ids,
  })
  delete env.XINDONG_FAKE_LOCATE
  send('next')
  send('demo')
  await c.locate('U1')
  expect(env.XINDONG_FAKE_LOCATE).toBeUndefined()
  await wait(150)
  way('auto')
  await c.locate('U1')
  expect(env.XINDONG_FAKE_LOCATE).toBeUndefined()
  await wait(6000)
  env.XINDONG_FAKE_LOCATE_ERROR = '1'
  await c.locate('D1')
  expect(snap().location?.ref).toBe('D1')
  delete env.XINDONG_FAKE_CIRCUIT
  await c.locate('D1')
  expect(snap().location?.message).toContain('图上已经没有它了')
})

test('暂停画完当前回合，暂停和写入时都可答题，续画算同一批，逐步撤销保留首次记录', async () => {
  const { begin, board, env, demo, way, snap, answer, editor } = setup('home')
  const blank = await board.readCircuit()
  env.XINDONG_FAKE_DRAW_MS = '400'
  begin('auto')
  await wait(1)
  expect(snap().busy?.drawing?.parts).toEqual([{ ref: 'U1', nets: [] }])
  const view = JSON.parse(env.XINDONG_FAKE_VIEW ?? '')
  expect(view.right - view.left).toBeGreaterThanOrEqual(360)
  expect(view.top - view.bottom).toBeGreaterThanOrEqual(216)
  expect(await board.readCircuit()).toEqual(blank)
  answer('module:2', 1)
  demo('pause')
  expect(snap().busy?.stopping).toBe('pause')
  await wait(399)
  expect(snap()).toMatchObject({ way: 'auto', paused: true, completed: [{ number: 1 }] })
  answer('pick:resistor', 1)
  expect(snap().paused).toBe(true)
  way('auto')
  await wait(7000)
  expect(snap().current?.finished).toBe(true)
  expect(snap().undo).toEqual({ title: lesson.rounds[7].title, count: 8 })
  demo('undoLast')
  await wait(150)
  expect(snap().completed).toHaveLength(7)
  expect(snap().undo?.count).toBe(7)
  expect(snap().sketch.parts.J2.present).toBe(false)
  expect(editor.undo.mock.calls[0][0]).toHaveLength(1)
  demo('undoAll')
  await wait(150)
  expect(editor.undo.mock.calls[1][0]).toHaveLength(7)
  expect(snap().undo).toBeNull()
  expect(await board.readCircuit()).toEqual(blank)
  expect(snap().archive.mistakes.map((m) => m.id)).toEqual(['module:2'])
  expect(snap().current?.later).toEqual([])
  answer('pick:resistor', 0)
  expect(snap().archive.mistakes).toHaveLength(1)
})

test('自动画切到自由画，暂停期间切换、课程动作和断线取消暂停', async () => {
  const { begin, way, snap, demo, c, send, board } = setup('home')
  begin('auto')
  await wait(30)
  way('self')
  expect(snap().busy?.stopping).toBe('stop')
  await wait(180)
  expect(snap().way).toBe('self')
  expect(snap().completed).toHaveLength(1)
  way('together')
  await wait(0)
  expect(snap().current?.round?.number).toBe(2)
  for (const action of [
    () => way('together'),
    () => send('next'),
    () => c.connect({ kind: 'connecting' }),
  ]) {
    way('auto')
    await wait(30)
    demo('pause')
    await wait(150)
    expect(snap().paused).toBe(true)
    action()
    expect(snap().paused).toBe(false)
    expect(snap().way).toBe('together')
  }
  c.connect(board.status())
  await wait(0)
  expect(snap().completed).toHaveLength(4)
})

test('继续上次学习和改绑后都确认写入，拒绝不画，允许后继续原操作', async () => {
  const { snap, send, way, board, c, demo, editor, answer } = setup('resume')
  send('demo')
  expect(snap().asking).toEqual({ kind: 'write', project: '点灯板' })
  answer('module:1', 0)
  demo('deny')
  expect(snap().asking).toBeNull()
  expect(editor.draw).not.toHaveBeenCalled()
  send('demo')
  demo('allow')
  await wait(150)
  expect(snap().completed).toHaveLength(1)
  send('next')
  send('demo')
  expect(snap().asking).toBeNull()
  await wait(150)
  await board.practice()
  c.connect(board.status())
  send('bind')
  way('auto')
  expect(snap().asking).toEqual({ kind: 'write', project: '芯动回路练习' })
  demo('deny')
  expect((await board.readCircuit()).pages[0].parts).toEqual([])
  way('auto')
  demo('allow')
  await wait(6500)
  expect(snap().current?.finished, snap().error).toBe(true)
})

test.each(['part', 'wire'])(
  '替换 %s 先确认，拒绝不改图，同一数量但目标或属性已变要重问',
  async (kind) => {
    const { begin, snap, env, demo, editor, way } = setup('home')
    const b = sampleBoard()
    if (kind === 'part') b.part('U1').name = 'STM32F407'
    else b.join('C1.1', 'C1.2')
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(b.raw)
    begin('auto')
    await wait(0)
    expect(snap().asking).toMatchObject({
      kind: 'replace',
      refs: kind === 'part' ? ['U1'] : [],
      wires: kind === 'part' ? 0 : 1,
    })
    demo('deny')
    expect(snap().notice).toContain('没有画')
    expect(env.XINDONG_FAKE_CIRCUIT).toBe(JSON.stringify(b.raw))
    way('auto')
    await wait(0)
    if (kind === 'part') b.part('U1').name = 'STM32F411'
    else b.page.wires[b.page.wires.length - 1].primitiveId = 'another'
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(b.raw)
    demo('allow')
    await wait(0)
    expect(snap().asking?.kind).toBe('replace')
    expect(editor.draw).not.toHaveBeenCalled()
    expect(env.XINDONG_FAKE_CIRCUIT).toBe(JSON.stringify(b.raw))
    demo('allow')
    await wait(1000)
    expect(editor.draw).toHaveBeenCalledOnce()
    expect(snap().current?.finished, snap().error).toBe(true)
  },
)

test('整图成功后自动缩放，定位回合选中全部目标，无元件回退到主控，整图不选中', async () => {
  const { begin, c, snap, env } = setup('home')
  begin('auto')
  await wait(6000)
  const all = env.XINDONG_FAKE_VIEW
  expect(all).toBeTruthy()
  expect(env.XINDONG_FAKE_LOCATE).toBeUndefined()
  await c.locate('goal:decoupling')
  const { C1, C2, C3, U1 } = snap().sketch.parts
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '').primitiveIds).toEqual([
    ...C1.ids,
    ...C2.ids,
    ...C3.ids,
  ])
  expect(env.XINDONG_FAKE_VIEW).not.toBe(all)
  await c.locate('goal:power')
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '').primitiveIds).toEqual(U1.ids)
  await c.locate('all')
  expect(env.XINDONG_FAKE_VIEW).toBe(all)
  expect(env.XINDONG_FAKE_LOCATE).toBeUndefined()
})

test('DRC 失败停在整图检查，保留进度并允许重试', async () => {
  const { begin, drc, snap, send } = setup('home')
  drc.mockRejectedValueOnce(Error('failed'))
  begin('auto')
  await wait(6000)
  expect(snap().current).toMatchObject({ step: 4, finished: false })
  expect(snap().busy).toBeUndefined()
  expect(snap().error).toContain('检查失败')
  send('scan')
  await wait(0)
  expect(snap().current?.finished).toBe(true)
})

test('发出写入或撤销后断线，重连核对实际画布和撤销记录，不自动继续', async () => {
  const { begin, c, board, snap, demo, editor } = setup('home')
  begin('auto')
  await wait(30)
  c.connect({ kind: 'connecting' })
  await wait(200)
  c.connect(board.status())
  await wait(1000)
  expect(snap().way).toBe('together')
  expect(snap().undo?.count).toBe(1)
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(snap().completed).toMatchObject([{ number: 1, mode: 'demo' }])
  demo('undoLast')
  await wait(20)
  c.connect({ kind: 'connecting' })
  c.connect(board.status())
  await wait(200)
  expect(snap().undo).toBeNull()
  expect(snap().sketch.parts.U1.present).toBe(false)
  expect(snap().completed).toHaveLength(0)
})

test('检查中切换方式，迟到的检查不能覆盖自动画，写入后停到一起画', async () => {
  const { send, way, env, snap } = setup()
  env.XINDONG_SLOW_READ = '1'
  send('manual')
  expect(snap().current?.round?.phase).toBe('check')
  delete env.XINDONG_SLOW_READ
  way('auto')
  await wait(810)
  expect(snap().busy?.drawing?.goal).toBe('mcu')
  way('together')
  await wait(200)
  expect(snap().way).toBe('together')
  expect(snap().completed).toHaveLength(1)
  expect(snap().current?.round?.phase).toBe('passed')
})

test('只允许本回合替换，下一回合删除其他元件必须重新确认', async () => {
  const { begin, snap, env, demo, editor } = setup('home')
  const b = sampleBoard()
  b.part('U1').name = 'STM32F407'
  b.part('R1').value = '4K7'
  env.XINDONG_FAKE_CIRCUIT = JSON.stringify(b.raw)
  begin('auto')
  await wait(0)
  expect(snap().asking).toMatchObject({ kind: 'replace', refs: ['U1'] })
  demo('allow')
  await wait(1000)
  expect(snap().asking).toMatchObject({ kind: 'replace', refs: ['R1'] })
  expect(editor.draw).toHaveBeenCalledOnce()
  demo('deny')
  expect(snap().completed).toHaveLength(4)
})

test('从自由画图启动自动画，读图期间停止也回到一起画', async () => {
  const { begin, way, snap, env, demo, editor } = setup('home')
  begin('self')
  await wait(0)
  env.XINDONG_SLOW_READ = '1'
  way('auto')
  demo('stop')
  await wait(900)
  expect(snap().way).toBe('together')
  expect(editor.draw).not.toHaveBeenCalled()
})
