import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { classifyDrc } from '../../backend/src/eda/adapter.ts'
import { type Saved, saved } from '../../backend/src/lesson/protocol.ts'
import preset from '../../backend/tests/fixtures/pcb-circuit.json'
import { context } from '../src/main/context'
import { monitor } from '../src/main/eda-monitor'
import { fakeEda } from '../src/main/fake-eda'
import { controller } from '../src/main/lesson'
import type { DemoAction, PcbAction, Way } from '../src/shared/types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
})
afterEach(() => vi.useRealTimers())
const wait = (ms = 20000) => vi.advanceTimersByTimeAsync(ms)

function setup(
  env: NodeJS.ProcessEnv = {},
  mode: Way = 'auto',
  { agree = true, target = 'current' }: { agree?: boolean; target?: 'current' | 'practice' } = {},
) {
  const eda = fakeEda(env)
  let data: Saved | null = null
  const groups = new Set<string>()
  const build = () =>
    controller(
      {
        load: () => data,
        save: (value) => {
          data = saved.parse(value)
        },
      },
      eda.readCircuit,
      () => {
        const work = c.snapshot().lesson.pcb?.working
        if (work?.group) groups.add(work.group)
        if (agree && c.snapshot().lesson.asking?.kind === 'store') queueMicrotask(() => demo('allow'))
      },
      Date.now,
      async () => classifyDrc([]),
      eda,
      eda.locate,
    )
  let c = build()
  const snap = () => c.snapshot().lesson
  const state = () => {
    const p = snap().pcb
    if (!p) throw Error(JSON.stringify(snap().error || snap().notice || snap().current))
    return p
  }
  const rev = () => ({ revision: snap().revision })
  const demo = (action: DemoAction) => c.demo(action, rev())
  const way = (way: Way) => c.way({ way, ...rev() })
  async function pcb(action: PcbAction) {
    c.pcb({ action, ...rev() })
    await wait()
    return state()
  }
  async function reopen(legacy = false) {
    if (legacy && data) delete data.pcb
    c = build()
    c.connect(eda.status())
    c.dispatch({ ...rev(), action: { type: 'resume' } })
    await wait()
  }
  c.connect(eda.status())
  c.begin({ way: mode, target, ...rev() })
  return { c, eda, env, groups, state, pcb, rev, snap, demo, way, reopen, data: () => data }
}
test('自动画到检查，分六组发布，明确点击才导出、下单', async () => {
  const { c, eda, env, groups, state, pcb, rev } = setup()
  await wait()
  expect(state().step, JSON.stringify([state().message, state().issues])).toBe('order')
  expect([...groups]).toEqual(['mcu', 'decoupling', 'swd', 'reset', 'led', 'boot0'])
  expect(state().steps.map((s) => s.done)).toEqual([true, true, true, true, true, false])
  expect(state().board?.holes).toHaveLength(4)
  expect(state().measures).toMatchObject({ rats: 0, power: 0.508, signal: 0.254, vias: 7, tracks: 132 })
  expect(context(c.material(), 'chat', '电源线多宽')?.circuit).toContain('0.508 mm')
  const style = { layer: 3, size: 60, width: 6, align: 5, rot: 0 }
  for (const p of eda.pcb.raw.parts) expect(p.label).toMatchObject({ ...style, visible: true })
  expect(eda.pcb.raw.parts.find((p) => p.ref === 'J2')).toMatchObject({ x: 710, y: -75, rot: 180 })
  expect(eda.pcb.raw.parts.find((p) => p.ref === 'C2')).toMatchObject({ x: 522, y: -205, rot: 0 })
  expect(eda.pcb.raw.strings).toMatchObject([
    { ...style, text: 'GND', x: 438, y: -75 },
    { ...style, text: 'CLK', x: 643, y: -161 },
    { ...style, text: 'DIO', x: 777, y: -161 },
    { ...style, text: '3V3', x: 979, y: -75 },
  ])
  await c.locate('pcb:D1')
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '{}').refs).toEqual(['D1'])
  await c.locate('pcb:all')
  expect(JSON.parse(env.XINDONG_FAKE_LOCATE ?? '{}').refs).toEqual([])
  c.pcb({ action: 'export', revision: rev().revision - 1 })
  c.pcb({ action: 'orderCn', ...rev(), bad: true })
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
  expect(env.XINDONG_FAKE_EXTERNAL).toBeUndefined()
  expect((await pcb('export')).files?.names).toEqual(['Gerber.zip', 'BOM.csv', '坐标.csv'])
  expect(env.XINDONG_FAKE_ORDER_CN).toBeUndefined()
  expect((await pcb('orderGlobal')).ordered).toBe('global')
  expect(env.XINDONG_FAKE_EXTERNAL).toBe('https://cart.jlcpcb.com/quote')
  expect(env.XINDONG_FAKE_FOLDER).toMatch(/Gerber.zip$/)
  expect(env.XINDONG_FAKE_ORDER_CN).toBeUndefined()
  env.XINDONG_FAKE_ORDER_UNDEFINED = '1'
  expect((await pcb('orderCn')).message).toContain('手工上传')
  env.XINDONG_FAKE_ORDER_UNDEFINED = ''
  expect((await pcb('orderCn')).ordered).toBe('cn')
  expect(env.XINDONG_FAKE_EXTERNAL).toBe('https://www.jlc.com/order')
})
test.each(['together', 'self'] as const)('%s 旧存档能逐步做，检查和下一步不代写', async (mode) => {
  const { reopen, eda, env, way, pcb, state } = setup()
  await wait()
  eda.pcb.reset()
  await reopen(true)
  way(mode)
  for (const step of ['board', 'place', 'route', 'pour', 'check']) {
    expect(state().step).toBe(step)
    const before = structuredClone(eda.pcb.raw)
    if (step !== 'check') {
      await pcb('check')
      await pcb('next')
      expect(eda.pcb.raw).toEqual(before)
      expect(state().step).toBe(step)
    }
    await pcb(step === 'check' ? 'check' : 'run')
    expect(state().issues).toEqual([])
    await pcb('next')
  }
  expect(state().step).toBe('order')
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
  await pcb('export')
  expect((await pcb('orderGlobal')).ordered).toBe('global')
})
test('重开核对板子，无焊盘不能通过，改动后阻止导出', async () => {
  const { state, reopen, eda, pcb, env } = setup()
  await wait()
  eda.pcb.raw.tracks[0].width = 15
  expect((await pcb('export')).step).toBe('check')
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
  eda.pcb.raw.parts[0].pads = []
  await reopen()
  expect(state().step).toBe('board')
  expect(state().issues.some((i) => i.message.includes('焊盘'))).toBe(true)
})
test('撤销按步骤，改过的保留', async () => {
  const { eda, pcb, state } = setup()
  await wait()
  for (const step of ['pour', 'route', 'place']) {
    expect(state().undo?.step).toBe(step)
    expect((await pcb('undo')).step).toBe(step)
  }
  expect(eda.pcb.raw.tracks).toHaveLength(0)
  expect(eda.pcb.raw.strings).toHaveLength(0)
  eda.pcb.raw.parts[0].x++
  expect((await pcb('undo')).message).toContain('保留')
  expect(eda.pcb.raw.parts.length).toBe(10)
})
test('引脚小字随摆放撤销和重画，手工改过的字阻止撤销和导出', async () => {
  const { eda, pcb, way, env } = setup()
  await wait()
  for (const step of ['pour', 'route', 'place']) expect((await pcb('undo')).step).toBe(step)
  expect(eda.pcb.raw.strings).toHaveLength(0)
  way('auto')
  await wait()
  expect(eda.pcb.raw.strings).toHaveLength(4)
  eda.pcb.raw.strings[0].text = '手工'
  expect((await pcb('export')).step).toBe('check')
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
  expect((await pcb('undo')).message).toContain('保留')
  expect(eda.pcb.raw.strings[0].text).toBe('手工')
})
test('DRC 即使通过，扇出缩线也会阻止导出并定位到 C2', async () => {
  const { eda, pcb, env } = setup()
  await wait()
  eda.pcb.raw.tracks.push({
    id: 'fan',
    net: 'GND',
    layer: 1,
    x1: 549.6,
    y1: -205,
    x2: 549.6,
    y2: -180,
    width: 5,
  })
  const result = await pcb('export')
  expect(result.step).toBe('route')
  expect(result.issues[0].refs).toEqual(['C2'])
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
})
test('非空板先问，拒绝不写，同意后保留原板框', async () => {
  const { eda, snap, demo, way, state } = setup({ XINDONG_FAKE_PCB_NONEMPTY: '1' })
  await wait()
  expect(snap().asking?.kind).toBe('pcb')
  demo('deny')
  expect(eda.pcb.raw.parts).toHaveLength(0)
  way('auto')
  await wait()
  demo('allow')
  await wait()
  expect(state().step).toBe('order')
  expect(eda.pcb.raw.outlines).toHaveLength(1)
})
test('只有用户文字的板子也算非空，撤销自动摆放时保留原文', async () => {
  const { eda, snap, demo, pcb } = setup()
  const note = { id: 'note', text: 'GND', x: 25, y: -50, layer: 3, size: 60, width: 6, align: 5, rot: 0 }
  eda.pcb.raw.strings.push(note)
  await wait()
  expect(snap().asking?.kind).toBe('pcb')
  expect(eda.pcb.raw.parts).toHaveLength(0)
  demo('allow')
  await wait()
  expect(eda.pcb.raw.strings).toHaveLength(5)
  for (const step of ['pour', 'route', 'place', 'board']) expect((await pcb('undo')).step).toBe(step)
  expect(eda.pcb.raw.strings).toEqual([note])
})
test('布线失败和 DRC 违规阻止下一步', async () => {
  const { state, env, way } = setup({ XINDONG_FAKE_PCB_ROUTE_FAIL: '1' })
  await wait()
  expect(state().step).toBe('route')
  expect(state().message).toContain('布线未完成')
  env.XINDONG_FAKE_PCB_ROUTE_FAIL = ''
  env.XINDONG_FAKE_PCB_DRC = '1'
  way('auto')
  await wait()
  expect(state().step).toBe('check')
  expect(state().issues[0].refs).toContain('U1')
  expect(env.XINDONG_FAKE_EXPORT).toBeUndefined()
})
test('嘉立创会存盘的步骤先问，拒绝不存，同意一次后重开也不再问', async () => {
  const { eda, env, snap, demo, way, state, pcb, reopen } = setup({}, 'auto', { agree: false })
  await wait()
  expect(snap().asking).toEqual({ kind: 'store' })
  demo('deny')
  await wait()
  expect(state().message).toContain('没有存盘')
  expect(eda.pcb.raw.parts).toHaveLength(0)
  expect(env.XINDONG_FAKE_STORED).toBeUndefined()
  way('auto')
  await wait()
  demo('allow')
  await wait()
  expect(state().step).toBe('order')
  expect(state().message).toContain('已经存过盘')
  expect(env.XINDONG_FAKE_STORED).toBe('sch pcb ')
  await reopen()
  expect(snap().asking).toBeNull()
  expect(state().step).toBe('order')
  expect((await pcb('export')).files).not.toBeNull()
})
test('没同意过存盘，切回电路板不会自动检查', async () => {
  const { env, snap, state, pcb, reopen, data } = setup()
  await wait()
  const progress = data()?.pcb
  if (!progress) throw Error()
  delete progress.stores
  env.XINDONG_FAKE_STORED = ''
  await reopen()
  expect(env.XINDONG_FAKE_STORED).toBe('')
  expect(state().step).toBe('check')
  expect(state().steps.map((s) => s.done)).toEqual([true, true, true, true, false, false])
  expect((await pcb('check')).message).toContain('已经存过盘')
  expect(env.XINDONG_FAKE_STORED).toBe('pcb ')
  expect(snap().asking).toBeNull()
})
test('面板新建的练习工程不再问存盘', async () => {
  const { c, eda, snap, state } = setup({}, 'auto', { agree: false, target: 'practice' })
  await wait(0)
  c.connect(eda.status())
  await wait()
  expect(snap().asking).toBeNull()
  expect(state().step).toBe('order')
})
test('暂停继续、停止、断线和切工程均不继续写', async () => {
  const { c, eda, snap, demo, way } = setup({ XINDONG_FAKE_PCB_MS: '800' })
  await wait(8500)
  expect(snap().busy?.kind).toBe('pcb')
  demo('pause')
  await wait()
  expect(snap().paused).toBe(true)
  way('auto')
  await wait(450)
  demo('stop')
  await wait()
  expect(snap().paused).toBe(false)
  expect(eda.pcb.raw.tracks).toHaveLength(0)
  way('auto')
  await wait(200)
  c.connect({ kind: 'disconnected', reason: 'not_running' })
  await wait()
  expect(eda.pcb.raw.tracks).toHaveLength(0)
  c.connect(eda.status())
  await wait()
  way('auto')
  const status = eda.status()
  if (status.kind === 'connected') c.connect({ ...status, projectId: 'other' })
  await wait()
  expect(snap().mismatch).toBe(true)
  expect(snap().pcb).toBeNull()
  expect(eda.pcb.raw.tracks).toHaveLength(0)
})
test('原理图网络改名后重导保留已摆好的位置', async () => {
  const { c, eda, env, pcb, state } = setup()
  await wait()
  const status = eda.status()
  if (status.kind !== 'connected') throw Error()
  c.connect({ ...status, documentType: 1 })
  const before = eda.pcb.raw.parts.map((p) => [p.x, p.y, p.rot])
  env.XINDONG_FAKE_CIRCUIT = env.XINDONG_FAKE_CIRCUIT?.replaceAll('LED_A', 'LED_NEW')
  c.connect({ ...status, documentType: 3, page: 'PCB1' })
  await wait()
  expect(state().step).toBe('board')
  expect(state().issues[0].message).toContain('重新导入')
  expect((await pcb('run')).issues).toEqual([])
  expect(eda.pcb.raw.parts.map((p) => [p.x, p.y, p.rot])).toEqual(before)
  expect(eda.pcb.raw.parts.flatMap((p) => p.pads).some((q) => q.net === 'LED_NEW')).toBe(true)
})

test('自己画的原理图通过后仍由学生做板，多放元件时保留手动检查', async () => {
  const input = structuredClone(preset.raw)
  const extra = structuredClone(input.pages[0].parts[1])
  extra.designator = 'C40'
  extra.primitiveId = 'extra'
  for (const pin of extra.pins) pin.id = `extra${pin.number}`
  input.pages[0].parts.push(extra)
  const { c, snap, rev, state, pcb, eda } = setup(
    { XINDONG_FAKE_CIRCUIT: JSON.stringify(input) },
    'self',
  )
  await wait()
  c.dispatch({ ...rev(), action: { type: 'next' } })
  await wait()
  expect(snap().way).toBe('self')
  expect(state().step).toBe('board')
  expect(eda.pcb.raw.parts).toHaveLength(0)
  await pcb('run')
  await pcb('next')
  expect((await pcb('run')).message).toContain('暂不支持')
  expect(state().canRun).toBe(false)
  expect((await pcb('check')).issues.some((i) => i.id.startsWith('outside'))).toBe(true)
})
test('按键被锁定时说清原因，解锁后能接着自动做', async () => {
  const { state, pcb, eda, snap, demo } = setup()
  await wait()
  for (let i = 0; i < 3; i++) await pcb('undo')
  expect(state().step).toBe('place')
  const key = eda.pcb.raw.parts.find((p) => p.ref === 'SW1')
  if (!key) throw Error('没有按键')
  key.locked = true
  // 板子和小芯留下的不一样了，先问过再写。
  const run = async () => {
    await pcb('run')
    if (snap().asking?.kind === 'pcb') demo('allow')
    await wait()
    return state()
  }
  expect((await run()).message).toContain('SW1 在嘉立创里被锁定了')
  expect(state().canRun).toBe(true)
  key.locked = false
  expect((await run()).issues).toEqual([])
  expect(state().steps[1].done).toBe(true)
})

test('完整撤销回空板、关面板后不再执行下一组', async () => {
  const { c, eda, pcb, way } = setup()
  await wait()
  for (const step of ['pour', 'route', 'place', 'board']) expect((await pcb('undo')).step).toBe(step)
  expect(eda.pcb.raw.parts).toHaveLength(0)
  expect(eda.pcb.raw.holes).toHaveLength(0)
  way('auto')
  await wait(1050)
  c.dispose()
  const before = structuredClone(eda.pcb.raw)
  await wait()
  expect(eda.pcb.raw).toEqual(before)
})
test('超时不报告恢复，重连时不凭存档认定通过', async () => {
  const { c, eda, state, reopen } = setup({ XINDONG_FAKE_PCB_MS: '180000' })
  await wait(157000)
  c.tick()
  expect(state().message).toContain('超时')
  expect(state().message).not.toContain('已恢复')
  await wait(50000)
  expect(eda.pcb.raw.parts).toHaveLength(0)
  await reopen()
  expect(state().steps.every((s) => !s.done)).toBe(true)
})
test('同一窗口切换到 PCB 标签不发布断开或重连', async () => {
  let title = '原理图'
  const states: string[] = []
  const tick = monitor(
    () => ({ id: 7, title }),
    (s) => states.push(s.kind),
    async () => ({
      version: '4.1',
      adapter: {
        watchStatus: async () => ({
          state: {
            projectId: 'a',
            projectName: '板子',
            pageName: title,
            documentType: title === 'PCB1' ? 3 : 1,
            unsaved: true,
            unsavedTabs: ['P1'],
          },
        }),
      },
    }),
  )
  await tick()
  title = 'PCB1'
  await tick()
  expect(states).toEqual(['connecting', 'connected', 'connected'])
})

function dragging({ c, eda, env, state }: ReturnType<typeof setup>) {
  return (move: object) => {
    env.XINDONG_FAKE_DRAG = JSON.stringify({ ref: 'D1', ...move })
    const raw = eda.pcb.moved()
    if (!raw) throw Error('没有移动')
    c.observe(raw)
    return { raw, part: state().board?.parts.find((p) => p.ref === 'D1') }
  }
}
test('用户在嘉立创里拖元件，面板跟着变，通过的检查作废，不存盘', async () => {
  const s = setup()
  const { c, env, state, snap, pcb } = s
  const drag = dragging(s)
  expect(c.watching()).toEqual({ wait: 1500 })
  await wait()
  expect((await pcb('export')).files).not.toBeNull()
  expect(c.watching()).toEqual({ board: true })
  const stored = env.XINDONG_FAKE_STORED
  const before = state().board?.parts.find((p) => p.ref === 'D1')
  const { raw, part } = drag({ dy: -20 })
  expect(part?.y).toBeCloseTo((before?.y ?? 0) + 0.508, 2)
  expect(state().step).toBe('check')
  expect(state().steps.find((s) => s.id === 'check')?.done).toBe(false)
  expect(state().message).toContain('请重新检查')
  expect(state().files).toBeNull()
  expect(env.XINDONG_FAKE_STORED).toBe(stored)
  // 同一份内容再来一次不重复刷新，换了工程就不再跟。
  const { revision } = snap()
  c.observe(raw)
  expect(snap().revision).toBe(revision)
  c.connect({ kind: 'disconnected', reason: 'not_running' })
  expect(c.watching()).toEqual({ board: false })
})
test('摆元件时拖动不急着挑错，列出的问题挪回去就消失', async () => {
  const s = setup()
  const { state, pcb } = s
  const drag = dragging(s)
  await wait()
  for (const _ of ['pour', 'route', 'place']) await pcb('undo')
  await pcb('run')
  const done = () => state().steps.find((v) => v.id === 'place')?.done
  expect([state().step, done()]).toEqual(['place', true])
  drag({ dy: -300 })
  expect([done(), state().issues, state().message]).toEqual([false, [], ''])
  expect((await pcb('check')).issues.length).toBeGreaterThan(0)
  drag({ dy: 300 })
  expect([done(), state().issues]).toEqual([true, []])
})
