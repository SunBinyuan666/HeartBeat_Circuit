import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { RawCircuit } from '../../backend/src/circuit.ts'
import { classifyDrc } from '../../backend/src/eda/adapter.ts'
import { lesson } from '../../backend/src/lesson/content.ts'
import { initial } from '../../backend/src/lesson/engine.ts'
import type { Saved } from '../../backend/src/lesson/protocol.ts'
import fixture from '../../backend/tests/fixtures/blink-circuit.json'
import { monitor } from '../src/main/eda-monitor'
import { controller, storage } from '../src/main/lesson'

const connected = {
  kind: 'connected',
  projectId: 'a',
  project: '板',
  page: 'P1',
  version: '4.1',
  unsaved: false,
} as const
const blank: RawCircuit = { projectId: 'a', pages: [] }
test('首页走到完成，错误三次提示，重启续学，档案保留', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'course-'))
  try {
    const good = { ...fixture.raw, projectId: 'a' }
    let board: RawCircuit = structuredClone(good)
    const part = (name: string) => board.pages[0].parts.find((p) => p.designator === name)
    const chip = part('U1')
    if (chip) chip.name = 'STM32F407'
    const drc = vi.fn(async () => ({ items: [], blocking: [] }))
    const boot = () => {
      const course = controller(storage(dir), async () => board, vi.fn(), Date.now, drc)
      course.connect(connected)
      return course
    }
    let c = boot()
    const snap = () => c.snapshot().lesson
    const send = (type: string, args: object = {}) => {
      const { revision } = snap()
      c.dispatch({ revision, action: { type, ...args } })
    }
    c.begin({ way: 'together', target: 'current', revision: snap().revision })
    drc.mockRejectedValueOnce(Object.assign(Error(), { code: 'NEED_SCHEMATIC' }))
    for (const r of lesson.rounds) {
      expect(snap().current?.round).toMatchObject({ phase: 'draw', goal: r.goal, canDemo: true })
      if (r.card) expect(snap().current?.round?.card?.why).toBe(lesson.steps.questions[r.card].why)
      if (r.goal === 'mcu') {
        for (let i = 0; i < 3; i++) {
          send('manual')
          await Promise.resolve()
        }
        expect(snap().current?.round?.phase).toBe('help')
        board = good
      }
      send('manual')
      await Promise.resolve()
      if (r.goal === 'mcu') {
        c = boot()
        expect(snap().current).toBeNull()
        send('resume')
      }
      expect(snap().current?.round?.phase).toBe('passed')
      send('next')
    }
    expect(snap().checking).toBe(true)
    await new Promise((resolve) => setImmediate(resolve))
    expect(snap().current?.step).toBe(4)
    const scan = async (type: string) => {
      send(type)
      expect(snap().checking).toBe(true)
      await Promise.resolve()
      await Promise.resolve()
      expect(snap().checking).toBe(false)
    }
    expect(snap().error).toContain('先切回原理图页')
    board = structuredClone(good)
    const page = board.pages[0]
    page.parts = page.parts.filter((p) => p.designator !== 'R1')
    page.wires.push({
      primitiveId: 'direct',
      net: null,
      points: [
        [465, 395],
        [980, 592],
      ],
    })
    page.wires = page.wires.filter((w) => ![245, 450].includes(w.points[0][1]))
    await scan('scan')
    expect(snap().report?.issues.map((i) => i.rule)).toEqual(['R01', 'R02', 'R06'])
    c = boot()
    expect(snap().report?.issues.length).toBe(3)
    send('resume')
    expect(snap().current?.fixes.map((f) => f.issues)).toEqual([[0], [1], [2]])
    page.parts = good.pages[0].parts
    page.wires.pop()
    c.save()
    await new Promise((resolve) => setImmediate(resolve))
    expect(snap().current?.step).toBe(6)
    expect(snap().resolved).toEqual([snap().report?.issues[0].id])
    expect(snap().report?.issues).toHaveLength(3)
    expect(snap().sketch.links.bypass).toBeUndefined()
    await scan('review')
    expect(snap().current?.message).toBe('还剩 2 处')
    board = good
    await scan('review')
    expect(drc).toHaveBeenCalledTimes(4)
    expect(snap().current?.later).toHaveLength(17)
    expect(snap().current?.finished).toBe(true)
    const restored = boot().snapshot().lesson
    expect(restored.completed.map((item) => item.mode)).toEqual([
      'hinted',
      ...Array(7).fill('independent'),
    ])
    expect(restored.archive.mastered).toBe(4)
    expect(restored.archive.mistakes).toEqual([])
    c.connect({ ...connected, projectId: 'b' })
    send('bind')
    expect(snap().current?.step).toBe(4)
    expect(snap().archive).toEqual(restored.archive)
  } finally {
    rmSync(dir, { recursive: true })
  }
})
function progress(): Saved {
  return {
    version: 3,
    projectId: 'a',
    projectName: '板',
    state: initial(),
  }
}
function setup() {
  let time = 0
  const read = vi.fn(async () => blank)
  const save = vi.fn()
  const c = controller({ load: progress, save }, read, vi.fn(), () => time)
  const snap = () => c.snapshot().lesson
  const send = (type: string) => c.dispatch({ revision: snap().revision, action: { type } })
  const advance = (ms: number) => {
    time += ms
    c.tick()
  }
  c.connect(connected)
  send('resume')
  return { c, read, save, send, advance, snap }
}
test('到点轻标，保存和手动给完整反馈，修改间隔即时生效', async () => {
  const { c, read, send, advance, snap } = setup()
  expect(c.snapshot().nextCheckAt).toBe(60000)
  advance(5000)
  send('hint')
  expect(c.snapshot().nextCheckAt).toBe(60000)
  c.setInterval('30')
  advance(29999)
  expect(read).not.toHaveBeenCalled()
  advance(1)
  await Promise.resolve()
  expect(snap().current?.round?.quiet).toBe(true)
  expect(c.snapshot().nextCheckAt).toBe(65000)
  c.setInterval('save')
  expect(c.snapshot().nextCheckAt).toBeNull()
  advance(120000)
  c.save()
  await Promise.resolve()
  expect(snap().current?.round?.quiet).toBe(false)
  send('manual')
  expect(read).toHaveBeenCalledTimes(3)
})
test('断开和工程不符暂停，重新计满，改用当前工程', async () => {
  const { c, read, send, advance, snap, save } = setup()
  advance(10000)
  c.connect({ kind: 'connecting' })
  expect(c.snapshot().nextCheckAt).toBeNull()
  advance(70000)
  c.connect(connected)
  expect(c.snapshot().nextCheckAt).toBe(140000)
  c.connect({ ...connected, projectId: 'b' })
  expect(snap().mismatch).toBe(true)
  c.save()
  send('manual')
  advance(70000)
  expect(read).not.toHaveBeenCalled()
  send('bind')
  expect(save.mock.lastCall?.[0].projectId).toBe('b')
  send('manual')
  await Promise.resolve()
  expect(snap().current?.round?.message).toContain('没读到图')
})
test('并发合并为一次后续，超时和切换使旧结果作废', async () => {
  const { c, read, advance, send, snap } = setup()
  const first = Promise.withResolvers<RawCircuit>()
  const second = Promise.withResolvers<RawCircuit>()
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  send('manual')
  c.save()
  c.save()
  send('manual')
  expect(read).toHaveBeenCalledTimes(1)
  first.resolve(blank)
  await first.promise
  expect(read).toHaveBeenCalledTimes(2)
  advance(15000)
  expect(snap().current?.round?.message).toBe('这次没读到图，稍后再试')
  const old = snap()
  second.resolve(blank)
  await second.promise
  expect(snap()).toEqual(old)
  send('manual')
  c.connect({ kind: 'connecting' })
  const paused = snap()
  await Promise.resolve()
  expect(snap()).toEqual(paused)
})
test('进度原子存取，重启首页，检查恢复为画，重新开始需确认，坏文件保留', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lesson-'))
  try {
    const db = storage(dir)
    expect(db.load()).toBeNull()
    const data = progress()
    data.state.phase = 'check'
    data.state.mistakes = [{ id: 'module:2', chosen: 1 }]
    const file = join(dir, 'lesson.json')
    const backup = join(dir, 'lesson.v2.json')
    const state = {
      step: 3,
      round: 0,
      phase: 'check',
      choices: [],
      opened: [],
      scanned: false,
      intent: '主控',
      answer: 0,
      hints: 0,
      demo: false,
      token: 0,
      count: 0,
      problem: '',
      message: '',
      quiet: false,
      mode: 'independent',
      completed: [],
      mistakes: [{ id: 'module:2', chosen: 1 }],
      firstCorrect: [],
      free: false,
      work: [],
    }
    const old = JSON.stringify({ version: 1, projectId: 'a', projectName: '板', state }, null, 2)
    writeFileSync(file, old)
    expect(db.load()).toEqual(data)
    expect(() => readFileSync(backup)).toThrow()
    db.save(data)
    expect(readFileSync(backup, 'utf8')).toBe(old)
    writeFileSync(
      file,
      JSON.stringify({
        version: 2,
        projectId: 'a',
        projectName: '板',
        state: { ...state, report: null },
      }),
    )
    expect(db.load()).toEqual(data)
    db.save(data)
    expect(readFileSync(backup, 'utf8')).toBe(old)
    expect(db.load()).toEqual(data)
    const boot = () => {
      const c = controller(db, async () => blank, vi.fn())
      c.connect(connected)
      return c
    }
    const a = boot()
    expect(a.snapshot().lesson.current).toBeNull()
    expect(a.snapshot().lesson.archive.mistakes[0].chosen).toBe('导线')
    a.dispatch({ revision: 1, action: { type: 'resume' } })
    expect(a.snapshot().lesson.current?.round?.phase).toBe('draw')
    const b = boot()
    b.begin({ way: 'auto', target: 'current', revision: 1 })
    b.dispatch({ revision: 1, action: { type: 'restart' } })
    expect(db.load()?.state.step).toBe(3)
    b.begin({ way: 'together', target: 'current', revision: 2 })
    expect(db.load()?.state.step).toBe(3)
    expect(db.load()?.state.mistakes).toEqual([])
    expect(b.snapshot().lesson.archive.mistakes).toEqual([])
    for (const raw of ['{', JSON.stringify({ ...data, version: 4 })]) {
      writeFileSync(join(dir, 'lesson.json'), raw)
      expect(db.load()).toBeNull()
      expect(readFileSync(join(dir, 'lesson.bad.json'), 'utf8')).toBe(raw)
    }
  } finally {
    rmSync(dir, { recursive: true })
  }
})
test('自由画图按真实接线刷新八项，保存、定时、手动共用提醒，档案按项保存', async () => {
  const { c, read, send, snap, advance, save } = setup()
  const good = { ...fixture.raw, projectId: 'a' }
  const bad = structuredClone(good)
  const u = bad.pages[0].parts.find((p) => p.designator === 'U1')
  if (!u) throw Error()
  u.name = 'STM32F407'
  read.mockResolvedValue(bad)
  send('free')
  await Promise.resolve()
  expect(snap().checklist).toHaveLength(8)
  expect(snap().checklist[0].status).toBe('problem')
  expect(snap().completed.map((i) => i.number)).toEqual([2, 3, 4, 5, 6, 7, 8])
  expect(snap().lost).toEqual([])
  const focus = (index: number) =>
    c.dispatch({ revision: snap().revision, action: { type: 'focus', index } })
  focus(4)
  expect(snap().current?.round).toMatchObject({
    canDemo: false,
    quiz: { id: 'pick:resistor' },
    watch: lesson.rounds[4].watch,
  })
  expect(snap().current?.round?.message).toContain('型号不同')
  focus(0)
  send('manual')
  await Promise.resolve()
  c.save()
  await Promise.resolve()
  expect(snap().current?.round?.help).toBeUndefined()
  advance(60000)
  await Promise.resolve()
  expect(snap().current?.round?.help).toBe(lesson.rounds[0].hints[0])
  send('hint')
  read.mockResolvedValue(good)
  c.save()
  await Promise.resolve()
  expect(snap().current?.round?.phase).toBe('passed')
  expect(snap().completed.map((v) => v.mode)).toEqual(['hinted', ...Array(7).fill('independent')])
  read.mockResolvedValue(bad)
  c.save()
  await new Promise((resolve) => setImmediate(resolve))
  expect(snap().current?.round?.phase).toBe('draw')
  expect(snap().lost).toEqual([])
  read.mockResolvedValue(good)
  send('manual')
  await Promise.resolve()
  send('next')
  expect(snap().current).toMatchObject({ step: 4, free: false })
  expect(save.mock.lastCall?.[0].state.completed).toHaveLength(8)
})

test('过期和伪造事件不会改变进度', () => {
  const { c, snap, save } = setup()
  const revision = snap().revision
  for (const action of [
    { type: 'answer', value: 0 },
    { type: 'hint', extra: 1 },
    { type: 'check', round: 0, token: 1 },
  ]) {
    c.dispatch({ revision, action })
  }
  c.dispatch({ revision: revision - 1, action: { type: 'hint' } })
  expect(save).toHaveBeenCalledTimes(1)
})
test('原理图、PCB 未保存标题消失触发保存，换工程和重连不触发', async () => {
  const save = vi.fn()
  let title = 'A',
    projectId = 'a',
    unsavedTabs = ['图', 'PCB']
  const watchStatus = async () => ({
    state: {
      projectId,
      projectName: title,
      pageName: null,
      documentType: 3,
      unsavedTabs,
      unsaved: !!unsavedTabs.length,
    },
  })
  const tick = monitor(
    () => ({ id: 1, title }),
    vi.fn(),
    async () => ({ version: '4.1', adapter: { watchStatus } }),
    Date.now,
    save,
  )
  await tick()
  unsavedTabs = ['PCB']
  await tick()
  unsavedTabs = []
  await tick()
  expect(save).toHaveBeenCalledTimes(2)
  unsavedTabs = ['图']
  await tick()
  projectId = 'b'
  unsavedTabs = ['PCB']
  await tick()
  title = 'B'
  unsavedTabs = []
  await tick()
  expect(save).toHaveBeenCalledTimes(2)
})

test.each([false, true])('整图超时后重试，迟到的结果无效，DRC 阻断 %s', async (blocked) => {
  const data = progress()
  data.state = { ...initial(), step: 4, round: 7, completed: Array(8).fill('independent') }
  const late = Promise.withResolvers<RawCircuit>()
  const read = vi
    .fn(async (): Promise<RawCircuit> => ({ ...fixture.raw, projectId: 'a' }))
    .mockReturnValueOnce(late.promise)
  const warning = { type: 'warn' as const, rule: 'FLOAT', primitives: [] }
  const error = {
    type: 'error' as const,
    rule: 'OVERLAPPIN',
    primitives: [{ designator: 'R1', name: '1', primitiveId: 'r', sheet: 's' }],
  }
  const drc = vi.fn(async () => classifyDrc(blocked ? [warning, error] : [warning]))
  let time = 0
  const c = controller({ load: () => data, save: vi.fn() }, read, vi.fn(), () => time, drc)
  const snap = () => c.snapshot().lesson
  const send = (type: string) => c.dispatch({ revision: snap().revision, action: { type } })
  c.connect(connected)
  send('resume')
  expect(snap().checking).toBe(true)
  send('scan')
  expect(read).toHaveBeenCalledTimes(1)
  time = 15000
  c.tick()
  expect(snap().error).toContain('超时')
  send('scan')
  expect(read).toHaveBeenCalledOnce()
  late.resolve(blank)
  await vi.waitFor(() => expect(snap().checking).toBe(false))
  expect(snap().report?.warnings).toBe(1)
  expect(snap().current?.step).toBe(blocked ? 6 : 8)
  expect(snap().report?.issues.length).toBe(Number(blocked))
  expect(read).toHaveBeenCalledTimes(2)
  expect(drc).toHaveBeenCalledTimes(1)
})

test('静默读只更新示意，不计次数，工程不符或失败时不显示旧图', async () => {
  const saved = progress()
  const before = structuredClone(saved.state)
  const read = vi.fn(async (): Promise<RawCircuit> => ({ ...fixture.raw, projectId: 'a' }))
  const save = vi.fn()
  const c = controller({ load: () => saved, save }, read, vi.fn())
  const snap = () => c.snapshot().lesson
  c.connect({ ...connected, projectId: 'b' })
  c.dispatch({ revision: snap().revision, action: { type: 'resume' } })
  await Promise.resolve()
  expect(read).not.toHaveBeenCalled()
  read.mockRejectedValueOnce(Error('失败'))
  c.connect(connected)
  await new Promise((resolve) => setImmediate(resolve))
  expect(read).toHaveBeenCalledOnce()
  expect(snap().error).toBe('')
  expect(snap().sketch.parts.U1.present).toBe(false)
  c.connect({ kind: 'connecting' })
  c.connect(connected)
  const revision = snap().revision
  await new Promise((resolve) => setImmediate(resolve))
  const { sketch } = snap()
  expect(sketch.parts.D1.present).toBe(true)
  expect(snap().sketch).toBe(sketch)
  expect(snap().revision).toBe(revision)
  expect(saved.state).toEqual(before)
  expect(save).toHaveBeenCalledOnce()
  c.connect({ kind: 'connecting' })
  expect(snap().sketch.parts.D1.present).toBe(false)
})

test('跨页问题仅选首个目标所在页，拒绝裸图元编号，失败提供实际位号，定位与读图互斥', async () => {
  const saved = progress()
  const raw: RawCircuit = { ...structuredClone(fixture.raw), projectId: 'a' }
  const page = raw.pages[0]
  page.id = 'first'
  const led = page.parts.find((p) => p.designator === 'D1')
  if (!led) throw Error()
  led.designator = 'LED12'
  const part = led.primitiveId
  const wire = page.wires[0].primitiveId
  raw.pages.push({
    id: 'second',
    parts: [],
    ports: [],
    wires: [{ primitiveId: 'far', net: null, points: [] }],
  })
  const issue = {
    id: 'DRC:short',
    rule: 'DRC' as const,
    title: '短接',
    message: '',
    primitiveIds: [wire, 'far', part],
  }
  saved.state = {
    ...initial(),
    step: 6,
    round: 7,
    seen: ['DRC'],
    completed: Array(8).fill('demo'),
    report: { issues: [issue], at: 0, warnings: 0 },
  }
  const focus = vi.fn(
    async (_ids: string[], _page?: string): Promise<{ located: boolean; missing?: boolean }> => ({
      located: true,
    }),
  )
  const read = vi.fn(async () => raw)
  const c = controller(
    { load: () => saved, save: vi.fn() },
    read,
    vi.fn(),
    Date.now,
    undefined,
    undefined,
    focus,
  )
  const snap = () => c.snapshot().lesson
  c.connect(connected)
  c.dispatch({ revision: snap().revision, action: { type: 'resume' } })
  await new Promise((resolve) => setImmediate(resolve))
  for (const key of [part, wire, 'constructor', '__proto__', 'unknown']) await c.locate(key)
  expect(focus).not.toHaveBeenCalled()
  await c.locate(issue.id)
  expect(focus).toHaveBeenCalledExactlyOnceWith([wire, part], 'first')
  focus.mockRejectedValueOnce(Error())
  await c.locate('D1')
  expect(focus).toHaveBeenLastCalledWith([part], 'first')
  expect(snap().location?.ref).toBe('LED12')
  focus.mockResolvedValueOnce({ located: false, missing: true })
  await c.locate('D1')
  expect(snap().location?.message).toContain('图上已经没有它了')
  const pending = Promise.withResolvers<{ located: boolean }>()
  focus.mockReturnValueOnce(pending.promise)
  const locate = c.locate('D1')
  c.save()
  await Promise.resolve()
  expect(read).toHaveBeenCalledOnce()
  pending.resolve({ located: true })
  await locate
  expect(read).toHaveBeenCalledTimes(2)
  expect(snap().location).toBeUndefined()
})

test('已过回合丢线仅提示，静默预览与手动检查排队，补好后清除', async () => {
  const saved = progress()
  Object.assign(saved.state, { round: 2, completed: ['demo', 'independent'] })
  const good = { ...fixture.raw, projectId: 'a' }
  const bad = structuredClone(good)
  bad.pages[0].wires = bad.pages[0].wires.filter((w) => w.points[0][1] !== 535)
  const pending = Promise.withResolvers<RawCircuit>()
  const read = vi
    .fn(async (): Promise<RawCircuit> => good)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(bad)
  const c = controller({ load: () => saved, save: vi.fn() }, read, vi.fn())
  const snap = () => c.snapshot().lesson
  const send = (type: string) => c.dispatch({ revision: snap().revision, action: { type } })
  c.connect(connected)
  send('resume')
  await Promise.resolve()
  send('manual')
  expect(read).toHaveBeenCalledOnce()
  pending.resolve(good)
  await new Promise((resolve) => setImmediate(resolve))
  expect(snap().lost).toEqual(['接电源'])
  expect(snap().lostTargets).toEqual(['U1'])
  expect(snap().current?.round?.goal).toBe('decoupling')
  expect(saved.state.completed).toEqual(['demo', 'independent', 'independent'])
  send('next')
  c.connect({ kind: 'connecting' })
  c.connect(connected)
  await new Promise((resolve) => setImmediate(resolve))
  expect(snap().lost).toEqual([])
})

test.each(['self', 'together'] as const)('%s 不答题直接完成，末回合立即整图检查和 DRC', async (way) => {
  const drc = vi.fn(async () => classifyDrc([]))
  const c = controller(
    { load: () => null, save: vi.fn() },
    async () => ({ ...fixture.raw, projectId: 'a' }),
    vi.fn(),
    Date.now,
    drc,
  )
  const snap = () => c.snapshot().lesson
  const send = (type: string) => c.dispatch({ revision: snap().revision, action: { type } })
  c.connect(connected)
  c.begin({ way, target: 'current', revision: snap().revision })
  expect(snap().way).toBe(way)
  for (let i = 0; i < (way === 'self' ? 1 : 8); i++) {
    send('manual')
    await new Promise((resolve) => setImmediate(resolve))
    expect(snap().current?.round?.phase).toBe('passed')
    send('next')
  }
  expect(snap().checking).toBe(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(snap().current?.step).toBe(8)
  expect(snap().current?.later).toHaveLength(14)
  expect(drc).toHaveBeenCalledOnce()
})
