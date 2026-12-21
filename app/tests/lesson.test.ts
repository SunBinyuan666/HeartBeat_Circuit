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
      expect(snap().revision, type).toBe(revision + 1)
    }
    send('start')
    for (const n of [3, 5]) {
      for (let index = 0; index < n; index++) {
        if (n === 5) send('open', { index })
        send('choose', { index, value: 0 })
      }
      send('next')
    }
    for (const r of lesson.rounds) {
      send('intent', { text: r.intents[r.match] })
      expect(snap().current?.round?.card).toBeUndefined()
      send('answer', { value: r.question.answer })
      const round = snap().current?.round
      expect(round?.calculator).toBe(r.goal === 'resistor')
      if (r.card) {
        expect(round?.card?.why).toBe(lesson.steps.questions[r.card].why)
        expect(round?.card?.source).not.toHaveProperty('url')
      }
      send('draw')
      if (r.goal === 'mcu') {
        for (let i = 0; i < 3; i++) {
          send('manual')
          await Promise.resolve()
        }
        expect(snap().current?.round?.phase).toBe('help')
        expect(snap().current?.round?.canDemo).toBe(true)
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
    const scan = async (type: string) => {
      send(type)
      expect(snap().checking).toBe(true)
      await Promise.resolve()
      await Promise.resolve()
      expect(snap().checking).toBe(false)
    }
    drc.mockRejectedValueOnce(Object.assign(Error(), { code: 'NEED_SCHEMATIC' }))
    await scan('scan')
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
    for (const index of [0, 1, 2]) send('open', { index })
    send('next')
    for (const index of [0, 1, 2]) {
      expect(snap().current?.cards[index].why).toBeUndefined()
      send('choose', { index, value: 1 })
      expect(snap().current?.cards[index].why).toBeTruthy()
      expect(snap().current?.cards[index].calculator).toBe(index === 0)
    }
    send('next')
    send('fix')
    page.parts = good.pages[0].parts
    page.wires.pop()
    await scan('review')
    expect(snap().current?.message).toBe('还剩 2 处')
    board = good
    send('fix')
    await scan('review')
    expect(drc).toHaveBeenCalledTimes(4)
    expect(snap().current?.explain).toBeTruthy()
    send('answer', { value: 0 })
    expect(snap().current?.finished).toBe(true)
    expect(
      boot()
        .snapshot()
        .lesson.completed.map((item) => item.mode),
    ).toEqual(['hinted', ...Array(7).fill('independent')])
  } finally {
    rmSync(dir, { recursive: true })
  }
})
function progress(): Saved {
  return {
    version: 2,
    projectId: 'a',
    projectName: '板',
    state: { ...initial(), step: 3, choices: [], phase: 'draw', intent: '主控', answer: 0 },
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
    writeFileSync(
      join(dir, 'lesson.json'),
      JSON.stringify({ ...data, version: 1, state: { ...data.state, report: undefined } }),
    )
    expect(db.load()).toEqual(data)
    db.save(data)
    expect(db.load()).toEqual(data)
    const boot = () => {
      const c = controller(db, async () => blank, vi.fn())
      c.connect(connected)
      return c
    }
    const a = boot()
    expect(a.snapshot().lesson.current).toBeNull()
    a.dispatch({ revision: 1, action: { type: 'resume' } })
    expect(a.snapshot().lesson.current?.round?.phase).toBe('draw')
    const b = boot()
    b.dispatch({ revision: 1, action: { type: 'confirm' } })
    b.dispatch({ revision: 1, action: { type: 'restart' } })
    expect(db.load()?.state.step).toBe(3)
    b.dispatch({ revision: 2, action: { type: 'confirm' } })
    expect(db.load()?.state.step).toBe(1)
    for (const raw of ['{', JSON.stringify({ ...data, version: 3 })]) {
      writeFileSync(join(dir, 'lesson.json'), raw)
      expect(db.load()).toBeNull()
      expect(readFileSync(join(dir, 'lesson.bad.json'), 'utf8')).toBe(raw)
    }
  } finally {
    rmSync(dir, { recursive: true })
  }
})
test('过期和伪造事件不会改变进度', () => {
  const { c, snap, save } = setup()
  const revision = snap().revision
  for (const action of [
    { type: 'intent', text: 'x'.repeat(201) },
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
    projectId,
    projectName: title,
    pageName: null,
    documentType: 3,
    unsavedTabs,
    unsaved: !!unsavedTabs.length,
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
  data.state = { ...initial(), step: 4, round: 7, choices: [], completed: Array(8).fill('independent') }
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
  send('scan')
  send('scan')
  expect(read).toHaveBeenCalledTimes(1)
  time = 15000
  c.tick()
  expect(snap().error).toContain('超时')
  send('scan')
  await Promise.resolve()
  await Promise.resolve()
  expect(snap().report?.warnings).toBe(1)
  expect(snap().current?.step).toBe(blocked ? 4 : 7)
  expect(snap().report?.issues.length).toBe(Number(blocked))
  const before = snap()
  late.resolve(blank)
  await late.promise
  expect(snap()).toEqual(before)
  expect(drc).toHaveBeenCalledTimes(1)
})
