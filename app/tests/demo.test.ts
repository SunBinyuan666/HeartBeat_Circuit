import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { classifyDrc } from '../../backend/src/eda/adapter.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { initial } from '../../backend/src/lesson/engine.ts'
import { type Saved, saved } from '../../backend/src/lesson/protocol.ts'
import { fakeEda } from '../src/main/fake-eda'
import { controller } from '../src/main/lesson'
import { conversation } from '../src/main/xiaoxin'
import type { DemoAction } from '../src/shared/types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})
afterEach(() => {
  vi.useRealTimers()
})
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
function setup(start: 'draw' | 'home' | 'first' = 'draw') {
  const env: NodeJS.ProcessEnv = {}
  const board = fakeEda(env)
  const state: Saved['state'] = {
    ...initial(),
    step: 3,
    phase: 'draw',
    intent: '先放主控',
    answer: 0,
    choices: [],
  }
  const save = vi.fn((data: Saved) => {
    saved.parse(data)
  })
  const read = vi.fn(board.readCircuit)
  const drc = vi.fn(async () => classifyDrc([]))
  const editor = { draw: vi.fn(board.draw), undo: vi.fn(board.undo), practice: vi.fn(board.practice) }
  const c = controller(
    {
      load: () =>
        start === 'draw' ? { version: 2, projectId: 'fake', projectName: '点灯板', state } : null,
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
  if (start !== 'home') send(start === 'draw' ? 'resume' : 'start')
  return { c, snap, send, demo, board, env, editor, read, save, drc }
}

test('不必求助就能示范，写图时不检查，成功后撤销，重新计时', async () => {
  const { c, snap, send, demo, board, editor, read, save } = setup()
  expect(snap().current?.round?.canDemo).toBe(true)
  const before = await board.readCircuit()
  expect(send('demo')).toBeUndefined()
  expect(snap().busy).toMatchObject({ kind: 'demo', since: 0 })
  send('demo')
  send('manual')
  send('hint')
  demo('auto')
  c.save()
  c.setInterval('30')
  expect(c.material()).toBeNull()
  expect(c.snapshot().nextCheckAt).toBeNull()
  await wait(150)
  // 恢复进度时静默读一次，示范前再读最新画布。
  expect(read).toHaveBeenCalledTimes(2)
  expect(editor.draw).toHaveBeenCalledOnce()
  expect(snap().completed[0].mode).toBe('demo')
  expect(snap().current?.round?.message).toContain('示范完成')
  expect(snap().undo).toBe('撤销这次示范')
  expect(JSON.stringify(save.mock.lastCall)).not.toContain('primitiveId')
  demo('undoDemo')
  c.save()
  await wait(150)
  expect(await board.readCircuit()).toEqual(before)
  expect(snap().current?.round?.phase).toBe('draw')
  expect(snap().undo).toBe('')
  expect(c.snapshot().nextCheckAt).toBe(30300)
})

test('进入下一回合后还能撤销示范，保留学生改过的图元', async () => {
  const { c, send, demo, board, env, snap } = setup()
  send('demo')
  await wait(150)
  send('next')
  c.dispatch({ revision: snap().revision, action: { type: 'intent', text: '接电源' } })
  c.dispatch({ revision: snap().revision, action: { type: 'answer', value: 0 } })
  expect(snap().undo).toBe('撤销自动画的内容')
  const raw = await board.readCircuit()
  raw.pages[0].parts[0].designator = 'U5'
  env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
  demo('undoDemo')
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
  expect(snap().undo).toBe('')
  delete env.XINDONG_FAKE_DRAW_ERROR
  send('demo')
  await wait(150)
  expect(snap().error).toBe('')
  expect(snap().completed).toHaveLength(1)
})

test.each([false, true])('回读未通过自动撤销，撤销失败 %s', async (fail) => {
  const { board, editor, send, snap } = setup()
  const before = await board.readCircuit()
  editor.draw.mockImplementationOnce(async (...args) => ({
    ...(await board.draw(...args)),
    raw: before,
  }))
  if (fail) editor.undo.mockRejectedValueOnce(Error())
  send('demo')
  await wait(300)
  expect(editor.undo).toHaveBeenCalledOnce()
  expect(snap().error).toContain('还没找到主控')
  expect(snap().error).toContain(fail ? '没能确认完整恢复' : '已撤销')
  expect(snap().completed).toEqual([])
  if (!fail) expect(await board.readCircuit()).toEqual(before)
})

test.each([true, false])('换工程或断开中止，忽略旧回调，写入中 %s', async (writing) => {
  const { c, board, demo, snap, env, editor } = setup()
  if (!writing) env.XINDONG_SLOW_READ = '1'
  demo('auto')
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
  expect(snap().undo).toBe('')
  expect(snap().completed).toEqual([])
})

test('新建后只在同一工程自动走课，八回合复用回读，不发 AI，整图含 DRC，撤销整批', async () => {
  const { c, board, demo, snap, read, drc, editor, send, save } = setup('home')
  const create = vi.fn()
  const talk = conversation(c.material, vi.fn(), create)
  talk.configure('codex')
  demo('practiceAuto')
  await wait(0)
  expect(snap().busy?.kind).toBe('opening')
  expect(read).not.toHaveBeenCalled()
  const blank = await board.readCircuit()
  c.connect(board.status())
  for (const [i, r] of lesson.rounds.entries()) {
    expect(snap().current?.round).toMatchObject({ phase: 'draw', number: i + 1, title: r.title })
    expect(save.mock.lastCall?.[0].state).toMatchObject({
      intent: r.intents[r.match],
      answer: r.question.answer,
    })
    expect(c.snapshot().nextCheckAt).toBeNull()
    c.save()
    c.tick()
    send('manual')
    expect(send('hint')).toBeUndefined()
    await talk.ask('chat', '自动画到哪了？')
    await wait(150)
    expect(snap().current?.round?.phase).toBe('passed')
    expect(read).toHaveBeenCalledOnce()
    await wait(600)
  }
  expect(snap().current?.finished, snap().error).toBe(true)
  expect(snap().current?.explain?.feedback).toBe(lesson.steps.explain.right)
  expect(snap().completed.map((v) => v.mode)).toEqual(Array(8).fill('demo'))
  expect(snap().archive.topics.map((t) => t.method)).toEqual(Array(4).fill('demo'))
  expect(save.mock.lastCall?.[0].state).toMatchObject({ firstCorrect: [], mistakes: [] })
  expect(snap().notice).toContain('图还没保存，满意就按 Ctrl+S')
  expect(read).toHaveBeenCalledTimes(2)
  expect(drc).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  expect(save.mock.results.every((v) => v.type === 'return')).toBe(true)
  demo('undoDemo')
  await wait(150)
  expect(editor.undo.mock.calls[0][0]).toHaveLength(8)
  expect(await board.readCircuit()).toEqual(blank)
  expect(snap().current?.step).toBe(1)
})

test('写到一半停止，停在通过的当前回合，继续后可分批撤销', async () => {
  const { demo, snap, editor, board } = setup('first')
  demo('auto')
  await wait(800)
  demo('stopAuto')
  expect(snap().busy?.stopping).toBe(true)
  await wait(800)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
  expect(snap().notice).toContain('已停止')
  expect(editor.draw).toHaveBeenCalledTimes(2)
  const stopped = await board.readCircuit()
  demo('auto')
  await wait(5000)
  expect(snap().current?.finished).toBe(true)
  demo('undoDemo')
  await wait(150)
  expect(await board.readCircuit()).toEqual(stopped)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
  demo('undoDemo')
  await wait(150)
  expect(snap().current?.step).toBe(1)
})

test('自动中途写入失败，可自己画或继续，暂停时立即停止', async () => {
  const { demo, snap, env, editor, c } = setup()
  demo('auto')
  await wait(200)
  env.XINDONG_FAKE_DRAW_ERROR = '1'
  await wait(700)
  expect(snap().current?.round).toMatchObject({ phase: 'draw', number: 2 })
  expect(snap().error).toContain('没画成')
  expect(c.snapshot().nextCheckAt).toBe(60900)
  delete env.XINDONG_FAKE_DRAW_ERROR
  demo('auto')
  await wait(200)
  demo('stopAuto')
  expect(snap().busy).toBeUndefined()
  await wait(1000)
  expect(editor.draw).toHaveBeenCalledTimes(3)
  expect(snap().current?.round).toMatchObject({ phase: 'passed', number: 2 })
})

test('DRC 阻断时停在问题清单', async () => {
  const { demo, drc, snap } = setup()
  drc.mockResolvedValueOnce(classifyDrc([{ type: 'error', rule: 'OVERLAPPIN', primitives: [] }]))
  demo('auto')
  await wait(6000)
  expect(snap().current).toMatchObject({ step: 4, scanned: true })
  expect(snap().report?.issues[0].rule).toBe('DRC')
  expect(snap().notice).toContain('发现问题')
  expect(snap().busy).toBeUndefined()
})

test('自由画图乱序示范、切回引导、自动补齐缺项，撤销恢复关注项和已画好的内容', async () => {
  const { c, snap, send, demo, editor, save, board } = setup()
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
  expect(snap().current?.round).toMatchObject({ number: 2, phase: 'intent' })
  expect(snap().completed.map((v) => v.number)).toEqual([1])
  send('free')
  await wait(0)
  focus(6)
  demo('auto')
  await wait(6000)
  expect(snap().current?.finished, snap().error).toBe(true)
  expect(editor.draw).toHaveBeenCalledTimes(8)
  demo('undoDemo')
  await wait(150)
  expect(await board.readCircuit()).toEqual(before)
  expect(snap().current).toMatchObject({ free: true, round: { number: 7, phase: 'draw' } })
  expect(snap().completed.map((v) => v.number)).toEqual([1, 3])
  demo('undoDemo')
  await wait(150)
  expect(snap().current?.round).toMatchObject({ number: 3, hints: [lesson.rounds[2].hints[0]] })
  expect(snap().completed.map((v) => v.number)).toEqual([1])
  expect(save.mock.results.every((v) => v.type === 'return')).toBe(true)
})

test('新建等待上限 75 秒，过期和伪造请求无效，可重试只新建', async () => {
  const { demo, editor, c, board, snap, read } = setup('home')
  const { revision } = snap()
  c.demo('practiceAuto', { revision: revision - 1 })
  c.demo('practiceAuto', { revision, extra: true })
  expect(editor.practice).not.toHaveBeenCalled()
  demo('practiceAuto')
  await wait(75000)
  c.tick()
  expect(snap().error).toContain('超时')
  c.connect(board.status())
  expect(snap().current).toBeNull()
  demo('practice')
  c.connect(board.status())
  await wait(0)
  expect(snap().current?.step).toBe(1)
  expect(snap().busy).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
})

test('示范与自动演示时禁用定位，结束后按图元定位，删除后提示刷新', async () => {
  const { c, send, demo, env, snap } = setup()
  send('demo')
  await wait(150)
  await c.locate('U1')
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '')).toEqual({
    pageId: 'P1',
    primitiveIds: snap().sketch.parts.U1.ids,
  })
  delete env.XINDONG_FAKE_LOCATE
  send('next')
  const dispatch = (action: object) => c.dispatch({ revision: snap().revision, action })
  dispatch({ type: 'intent', text: '接电源' })
  dispatch({ type: 'answer', value: 0 })
  send('draw')
  await wait(0)
  send('demo')
  await c.locate('U1')
  expect(env.XINDONG_FAKE_LOCATE).toBeUndefined()
  await wait(150)
  demo('auto')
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
