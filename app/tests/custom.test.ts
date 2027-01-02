import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { type customBoard as Board, customBoard, customStorage } from '../src/main/custom'
import { fakeCustom } from '../src/main/fake-custom'

const env = { XINDONG_FAKE_DESIGN_MS: '1', XINDONG_FAKE_PCB_MS: '1', XINDONG_FAKE_PAUSE_MS: '1' }
let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})
function setup(extra: NodeJS.ProcessEnv = {}, patch: { ports?: object; engine?: object } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-custom-'))
  dirs.push(dir)
  const store = customStorage(dir, '9.9.9')
  const fake = fakeCustom({ ...env, ...extra })
  const ports: typeof fake.ports = { ...fake.ports, ...patch.ports }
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
  // 画完顺便体检，只是建议，不改变检查通过的结论。
  expect(s.review.length).toBeGreaterThan(3)
  expect(s.review.every((r) => r.title && r.message)).toBe(true)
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

test('说清楚就地改：还在原来的工程里，先留备份，能换回上一版', async () => {
  const change = '改成 12V 供电'
  const { board, store, until, fake } = setup({ XINDONG_FAKE_CHANGE: change })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const old = store.load()?.projectId
  board.act({ type: 'say', text: change })
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  expect(store.load()?.projectId).toBe(old)
  expect(fake.names).toHaveLength(1)
  expect(fake.kept).toHaveLength(1)
  expect(board.snapshot().chat[0]).toMatchObject({ said: change, status: 'done' })
  expect(board.snapshot().changes).toBeTruthy()
  expect(board.snapshot().back).toBe(true)
  expect(board.snapshot().plan?.assumptions).toContain(change)
}, 30000)

test('开工前的选择交给引擎，成本跟着算；换谁来焊立刻重算，重开还在', async () => {
  const given: unknown[] = []
  const base = fakeCustom(env).engine.designBoard
  const { board, until, store } = setup(
    {},
    {
      engine: {
        designBoard: ((t, o) => {
          given.push(o.prefs)
          return base(t, o)
        }) as typeof base,
      },
    },
  )
  expect(board.snapshot().prefs).toEqual({ make: 'hand', size: '0805', max: 60 })
  board.act({ type: 'start', text, prefs: { make: 'factory', size: '0603', max: 100 } })
  await until((s) => s.cost !== null)
  expect(board.snapshot().cost?.assembly).toBeNull()
  await until((s) => s.status !== 'running')
  expect(given).toEqual([{ make: 'factory', size: '0603', max: 100 }])
  board.act({ type: 'make', make: 'hand' })
  expect(board.snapshot().cost).toMatchObject({ make: 'hand', assembly: 0 })
  expect(store.load()?.prefs).toEqual({ make: 'hand', size: '0603', max: 100 })
  board.act({ type: 'make', make: '乱写' as 'hand' })
  expect(board.snapshot().prefs.make).toBe('hand')
}, 20000)

test('换元件只换点到的那个，不另建工程；表外的型号不收', async () => {
  const { board, store, until } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const old = store.load()?.projectId
  const part = board.snapshot().plan?.parts.find((p) => p.ref === 'J1')
  const to = part?.options[0]?.lcsc ?? ''
  expect(to).toMatch(/^C\d+$/)
  board.act({ type: 'swap', ref: 'J1', lcsc: 'C1' })
  expect(board.busy()).toBe(false)
  board.act({ type: 'swap', ref: 'J1', lcsc: to })
  expect(board.busy()).toBe(true)
  await until((s) => s.status === 'done')
  const s = board.snapshot()
  expect(s.plan?.parts.find((p) => p.ref === 'J1')?.lcsc).toBe(to)
  expect(s.changes).toMatch(/^换料 J1（[^、]*）$/)
  expect(s.checked).toBe(true)
  expect(store.load()?.projectId).toBe(old)
}, 30000)

test('脚位对不上时请 AI 重新接线', async () => {
  const asked: string[] = []
  const base = fakeCustom(env).engine
  const { board, until } = setup(
    {},
    {
      engine: {
        exchange: async () => undefined,
        revise: ((d, t) => {
          asked.push(t)
          return base.designBoard(d.request, { onEvent: undefined } as never)
        }) as typeof base.revise,
      },
    },
  )
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const part = board.snapshot().plan?.parts.find((p) => p.ref === 'J1')
  board.act({ type: 'swap', ref: 'J1', lcsc: part?.options[0]?.lcsc ?? '' })
  await until((s) => s.status !== 'running')
  expect(asked[0]).toMatch(/^把 J1 换成 C\d+.*其余都不变$/)
}, 30000)

test('点了才打开立创商城，没登录时说清楚怎么办', async () => {
  const opened: string[] = []
  const { board, until } = setup({}, { ports: { open: async (u: string) => void opened.push(u) } })
  board.act({ type: 'shop' })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  expect(opened).toEqual([])
  board.act({ type: 'shop' })
  await until((s) => s.message.includes('下单页'))
  expect(opened[0]).toContain('szlcsc.com')
}, 20000)

const picture = { w: 4, h: 4, rows: ['1111', '1001', '1001', '1111'] }
const wish = { text: '小明 V1.0', side: 'front' as const, picture }

test('先预览再印：预览不动板子，印完检查通过，能改能擦，重开还在', async () => {
  const { board, until, store, ports, engine } = setup()
  board.act({ type: 'print', step: 'put', wish })
  expect(board.busy()).toBe(false)
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'export' })
  await until((s) => !!s.files)
  board.act({ type: 'print', step: 'preview', wish })
  expect(board.busy()).toBe(false)
  expect(board.snapshot()).toMatchObject({ printed: false, print: { draft: true, problem: null } })
  expect(board.snapshot().print?.view?.stamps).toHaveLength(1)
  expect(board.snapshot().files).not.toBeNull()
  board.act({ type: 'print', step: 'cancel' })
  expect(board.snapshot().print).toBeNull()

  board.act({ type: 'print', step: 'put', wish })
  await until((s) => s.status === 'done' && s.printed)
  // 板子变了，之前导出的文件不能再拿去下单。
  expect(board.snapshot()).toMatchObject({ checked: true, files: null, print: { draft: false } })
  const ids = store.load()?.print?.ids
  board.act({ type: 'print', step: 'put', wish: { ...wish, text: '小红', side: 'back' } })
  await until((s) => s.status === 'done' && s.print?.view?.side === 'back')
  expect(store.load()?.print?.ids).not.toEqual(ids)
  expect(customBoard(store, ports, () => {}, engine).snapshot().printed).toBe(false)
  board.act({ type: 'print', step: 'wipe' })
  await until((s) => s.status === 'done' && !s.printed)
  expect(store.load()?.print).toBeUndefined()
}, 20000)

test('改板子后原来的字自动重新印上', async () => {
  const { board, until } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'print', step: 'put', wish })
  await until((s) => s.printed && !board.busy())
  const lcsc = board.snapshot().plan?.parts.find((p) => p.ref === 'J1')?.options[0].lcsc ?? ''
  board.act({ type: 'swap', ref: 'J1', lcsc })
  // 字还没重新印上之前，不能先报完成。
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  expect(board.snapshot()).toMatchObject({ printed: true, checked: true })
  expect(board.snapshot().message).toMatch(/丝印也重新印上/)
}, 20000)

test('印上去后规则没过就擦掉，板子回到原样', async () => {
  const { board, until, store, ports } = setup()
  const { create } = ports
  let strings = 0
  ports.create = async (name, signal) => {
    const made = await create(name, signal)
    return {
      ...made,
      async pcb(...args) {
        const result = await made.pcb(...args)
        strings = result.raw.strings.length
        return args[1].kind === 'drc' && strings
          ? { ...result, violations: [{ ruleName: '丝印压焊盘' }] }
          : result
      },
    }
  }
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'print', step: 'put', wish })
  await until((s) => s.status === 'failed')
  expect(board.snapshot()).toMatchObject({ printed: false, checked: false })
  expect(board.snapshot().message).toMatch(/已经擦掉/)
  expect(strings).toBe(0)
  expect(store.load()?.print).toBeUndefined()
  board.act({ type: 'check' })
  await until((s) => s.checked)
}, 20000)

test('改板子后重新印字半路出错，不能说检查通过', async () => {
  const { board, until, ports } = setup()
  const { create, reopen } = ports
  let broken = false
  ports.create = async (name, signal) => watch(await create(name, signal))
  ports.reopen = async (home, signal) => watch((await reopen(home, signal)) as Made)
  type Made = Awaited<ReturnType<typeof create>>
  function watch(made: Made): Made {
    return {
      ...made,
      async pcb(...args) {
        const result = await made.pcb(...args)
        // 字已经写进板子，规则检查却没做成。
        if (broken && args[1].kind === 'drc' && result.raw.strings.length)
          throw Error('嘉立创没有回应。')
        return result
      },
    }
  }
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'print', step: 'put', wish })
  await until((s) => s.printed && !board.busy())
  broken = true
  const lcsc = board.snapshot().plan?.parts.find((p) => p.ref === 'J1')?.options[0].lcsc ?? ''
  board.act({ type: 'swap', ref: 'J1', lcsc })
  await until((s) => s.status === 'failed')
  expect(board.snapshot()).toMatchObject({ checked: false })
  expect(board.snapshot().message).toMatch(/没有回应.*重新检查/)
}, 20000)

test('选板子做成什么样，成本跟着算，文件不用重做，重开还在', async () => {
  const { board, until, store, ports, engine } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'export' })
  await until((s) => !!s.files)
  const { plate, cost } = board.snapshot()
  expect(plate).toEqual({ color: 'green', finish: 'hasl', via: 'tent', thickness: '1.6', count: 5 })
  board.act({ type: 'plate', plate: { ...plate, color: 'blue', finish: 'gold', count: 20 } })
  const now = board.snapshot()
  expect(now).toMatchObject({ checked: true, plate: { color: 'blue', count: 20 }, cost: { boards: 20 } })
  expect(now.files).not.toBeNull()
  expect(now.cost?.board).toBeGreaterThan((cost?.board ?? 0) * 3)
  expect(now.cost?.parts).toBeGreaterThan(cost?.parts ?? 0)
  board.act({ type: 'plate', plate: { ...plate, count: 7 } as never })
  board.act({ type: 'plate', plate: null as never })
  expect(board.snapshot().plate.count).toBe(20)
  expect(customBoard(store, ports, () => {}, engine).snapshot().plate).toMatchObject({ finish: 'gold' })
}, 20000)

test('坏图片和印不了的字不动板子', async () => {
  const { board, until } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  for (const p of [
    { ...picture, rows: ['1'] },
    { ...picture, w: 5000 },
    { ...picture, rows: ['1111', '1x01', '1001', '1111'] },
  ])
    board.act({ type: 'print', step: 'put', wish: { ...wish, picture: p } })
  expect(board.busy()).toBe(false)
  board.act({ type: 'print', step: 'preview', wish: { ...wish, text: '😀' } })
  expect(board.snapshot().print).toMatchObject({ view: null, problem: expect.stringMatching(/表情/) })
}, 20000)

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
  ['selection', '没有选到 R3', [], '还是没有合适的 R3（限流）。其他元件都选好了'],
  [
    'verification',
    '修正 3 轮仍未通过',
    [{ code: 'led_limit', message: 'LED 缺少串联电阻', refs: ['LED1'] }],
    'LED1 LED 缺少串联电阻。照这样做出来是坏板',
  ],
  [
    'verification',
    '修正 3 轮仍未通过',
    [{ code: 'schema', message: '格式不对 nets.3.pins.0 "U1" Invalid string', refs: [] }],
    '接线表格式一直不对，我还没有画',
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
    stuck: reason === 'selection' ? [{ ref: 'R3', role: '限流' }] : [],
    resume: undefined,
  })
  const { board, until } = setup({}, { engine: { designBoard } })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'failed')
  expect(board.snapshot().message).toContain(said)
})

const resume = {
  plan: {},
  picks: [],
  tried: [['U1', ['LM393X']]],
  problems: [],
  doubts: [],
  notes: [],
  answers: [],
}

test('缺元件时停下来问，选了做法从原处接着做，还用原来的工程，失败记在本机', async () => {
  const got: unknown[] = []
  const { board, until, ports, store, fake } = setup(
    { XINDONG_FAKE_STUCK: '1' },
    {
      engine: {
        proceed: (...a: Parameters<typeof fake.engine.proceed>) => {
          got.push(a)
          return fake.engine.proceed(...a)
        },
      },
    },
  )
  let made = 0
  const create = ports.create
  let project = ''
  ports.create = async (name, signal) => {
    made++
    const m = await create(name, signal)
    project = m.projectId
    return m
  }
  ports.current = () => ({ projectId: project, pcb: (async () => ({ raw: null })) as never })
  ports.about = () => 'codex 型号'
  board.act({ type: 'start', text })
  await until((s) => s.status === 'failed')
  const s = board.snapshot()
  expect(s.stuck).toEqual({ asks: [{ ref: 'U1', role: '比较光线强弱' }] })
  expect(s.plan?.parts.length).toBeGreaterThan(5)
  const [row] = JSON.parse(readFileSync(join(dirs[0], 'failures.json'), 'utf8'))
  expect(row).toMatchObject({
    version: '9.9.9',
    about: 'codex 型号',
    request: text,
    reason: 'selection',
    asks: [{ ref: 'U1' }],
    tried: [['U1', ['LM393X']]],
  })
  board.act({ type: 'choose', how: 'toString' as never })
  expect(board.busy()).toBe(false)
  board.act({ type: 'choose', how: 'other' })
  expect(board.snapshot().stuck).toBe(null)
  await until((x) => x.status === 'done')
  expect(got).toHaveLength(1)
  expect((got[0] as string[])[2]).toMatch(/^U1（比较光线强弱）：同意换个做法/)
  expect(made).toBe(1)
  expect(board.snapshot().notes[0]).toContain('U1 换成')
  expect(store.load()?.design.changes).toHaveLength(1)
}, 20000)

test('等着拿主意时，直接说的话就是答复；只是中断的话照常聊天，也能接着做', async () => {
  const said: string[] = []
  let reason = 'selection'
  const fail = async () => ({
    ok: false as const,
    reason,
    message: '',
    problems: [],
    doubts: [],
    design: undefined,
    stuck: [{ ref: 'U1', role: '比较' }],
    resume,
  })
  const proceed = async (_: unknown, __: string, answer: string) => {
    said.push(answer)
    return fail()
  }
  const { board, until } = setup({}, { engine: { designBoard: fail, proceed } })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'failed')
  reason = 'timeout'
  board.act({ type: 'say', text: '用 LM358' })
  await until((s) => s.status === 'failed')
  expect(said).toEqual(['用 LM358'])
  expect(board.snapshot().stuck).toEqual({ asks: [] })
  expect(board.snapshot().message).toContain('想得太久')
  board.act({ type: 'say', text: '这是什么' })
  expect(said).toHaveLength(1)
  board.act({ type: 'choose', how: 'again' })
  await until((s) => s.status === 'failed')
  expect(said).toEqual(['用 LM358', ''])
  // 从头重做就不再留着旧进度。
  board.act({ type: 'reset' })
  board.act({ type: 'choose', how: 'again' })
  expect(board.busy()).toBe(false)
}, 20000)

test('程序认不准的地方确认过才能导出，重开还记得，反悔就要重新导出', async () => {
  const { board, until, store, ports, engine } = setup({ XINDONG_FAKE_CONFIRM: '1' })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  expect(board.snapshot().confirm).toMatchObject([{ ref: 'C4', ok: false }])
  for (const type of ['export', 'shop'] as const) {
    board.act({ type })
    await until((s) => !board.busy() && s.message.includes('还没确认'))
    expect(board.snapshot().checked).toBe(true)
  }
  board.act({ type: 'confirm', ref: 'X9', ok: true })
  board.act({ type: 'confirm', ref: 'C4', ok: true })
  expect(board.snapshot().confirm[0].ok).toBe(true)
  board.act({ type: 'export' })
  await until((s) => !!s.files)
  const again = customBoard(store, ports, () => {}, engine as never)
  expect(again.snapshot().confirm).toMatchObject([{ ref: 'C4', ok: true }])
  board.act({ type: 'confirm', ref: 'C4', ok: false })
  expect(board.snapshot().files).toBe(null)
}, 20000)

test('电路通过了但没画成，原样再画一次，不再问 AI', async () => {
  let broken = true
  let asked = 0
  const { designBoard, makeBoard } = setup().engine
  const shown: string[] = []
  const drawn: unknown[] = []
  const { board, until } = setup(
    {},
    {
      engine: {
        designBoard: (...a: Parameters<typeof designBoard>) => {
          asked++
          return designBoard(...a)
        },
        draw: async (d: unknown, _eda: unknown, _signal: unknown, onBatch: (refs: string[]) => void) => {
          drawn.push(d)
          for (const refs of [['R1', 'R2'], []]) {
            onBatch(refs)
            shown.push(board.snapshot().message)
          }
          return []
        },
        makeBoard: (...a: Parameters<typeof makeBoard>) => {
          if (broken) throw Error('嘉立创没有反应')
          return makeBoard(...a)
        },
      },
    },
  )
  board.act({ type: 'start', text })
  await until((s) => s.status === 'failed')
  expect(board.snapshot()).toMatchObject({ stuck: null, message: '嘉立创没有反应' })
  broken = false
  board.act({ type: 'redraw' })
  await until((s) => s.status === 'done')
  expect([asked, drawn.length]).toEqual([1, 1])
  // 重画时面板跟着写画到哪了，不停在「正在给上一版留备份」。
  expect(shown).toEqual(['正在画 R1、R2', '把画好的图读回来，再核对一遍'])
  expect(board.snapshot().changes).toBe(null)
}, 20000)

test('记下的元件去重、最多 100 种，文件坏了当没有', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heartbeat-custom-'))
  dirs.push(dir)
  const store = customStorage(dir)
  const one = (i: number) => ({ lcsc: `C${i}`, kind: 'ic', name: `N${i}`, use: 'x' })
  store.learn(Array.from({ length: 101 }, (_, i) => one(i)))
  store.learn([{ ...one(100), name: '新名字' }])
  expect(store.learned()).toHaveLength(100)
  expect(store.learned().at(-1)?.name).toBe('新名字')
  for (const bad of ['{', '{}', '[null,{"lcsc":1}]']) {
    writeFileSync(join(dir, 'parts.json'), bad)
    expect(store.learned()).toEqual([])
  }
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

test('工程按板子主题取名，自己起的名字优先；从头重做还用那个工程', async () => {
  const { board, store, until, fake } = setup()
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  expect(fake.names).toEqual(['光敏自动路灯'])
  board.act({ type: 'retry' })
  await until((s) => s.status === 'done')
  expect(fake.names).toHaveLength(1)
  board.act({ type: 'start', text, name: '  校门口的灯 ' })
  await until((s) => s.status === 'done')
  expect(fake.names).toEqual(['光敏自动路灯', '校门口的灯'])
  expect(store.load()?.projectId).toBe('custom-2')
}, 30000)

// 备份要在清空之前，原理图要先切回那一页再擦，次序错了会丢掉上一版或擦到一半停下。
test('就地重画的次序：存盘、备份、清电路板、切回原理图、擦掉、再画', async () => {
  const steps: string[] = []
  const log =
    <T>(name: string, value: T) =>
    async () => {
      steps.push(name)
      return value
    }
  const { board, until } = setup(
    { XINDONG_FAKE_CHANGE: '加一盏灯' },
    {
      engine: {
        front: log('切回', 'P1'),
        keep: log('存盘', undefined),
        erase: log('擦掉', undefined),
        draw: log('画', []),
      },
      ports: { backup: log('备份', undefined) },
    },
  )
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  steps.length = 0
  board.act({ type: 'say', text: '加一盏灯' })
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  expect(steps).toEqual(['存盘', '备份', '切回', '擦掉', '画'])
}, 30000)

test('方案不支持时不留下空工程', async () => {
  const { board, until, fake } = setup()
  board.act({ type: 'start', text: '220V 市电台灯' })
  await until((s) => s.status === 'failed')
  expect(fake.names).toEqual([])
}, 20000)

test('原来的工程找不到了，改板子时才新建', async () => {
  const { board, until, fake } = setup({ XINDONG_FAKE_CHANGE: '加一盏灯', XINDONG_FAKE_GONE: '1' })
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  board.act({ type: 'say', text: '加一盏灯' })
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  expect(fake.names).toEqual(['光敏自动路灯', '光敏自动路灯'])
  expect(fake.kept).toEqual([])
}, 30000)

test('让小芯改板子：只重做电路板，不动原理图也不问设计 AI', async () => {
  let drawn = 0
  let revised = 0
  const { board, store, until, fake } = setup(
    { XINDONG_FAKE_BOARD: '{"layers":4,"size":"bigger"}' },
    {
      engine: {
        draw: async () => {
          drawn++
          return []
        },
        revise: async () => {
          revised++
          throw Error('不该走到这里')
        },
      },
    },
  )
  board.act({ type: 'start', text })
  await until((s) => s.status === 'done')
  const small = board.snapshot().board
  expect(small?.layers).toBe(2)
  board.act({ type: 'say', text: '板子放大一点，换成四层' })
  await until((s) => s.status === 'running')
  await until((s) => s.status === 'done')
  const s = board.snapshot()
  expect([drawn, revised]).toEqual([0, 0])
  expect(s.checked).toBe(true)
  expect(s.layers).toBe(4)
  expect(s.board?.layers).toBe(4)
  expect(s.board?.pours.map((p) => p.layer).sort((a, b) => a - b)).toEqual([1, 2, 15, 16])
  expect((s.board?.width ?? 0) * (s.board?.height ?? 0)).toBeGreaterThan(
    (small?.width ?? 0) * (small?.height ?? 0),
  )
  expect(fake.names).toHaveLength(1)
  expect(store.load()?.shape?.layers).toBe(4)
}, 30000)
