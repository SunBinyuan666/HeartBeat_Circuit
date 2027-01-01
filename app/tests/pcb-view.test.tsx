import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import content from '../../backend/content/lesson1-pcb.json'
import { initial, view } from '../../backend/src/lesson/engine.ts'
import { plain } from '../../backend/src/pcb/plate.ts'
import fixture from '../../backend/tests/fixtures/blink-circuit.json'
import { controller } from '../src/main/lesson'
import { Lesson } from '../src/renderer/lesson'
import {
  Confirm,
  frame,
  inOrder,
  labels,
  markIssues,
  Order,
  PcbBoard,
  pcbTexts,
  pinNames,
  Routes,
  trackAmps,
} from '../src/renderer/pcb'
import { type BoardView, type PcbState, pcbSteps, type State } from '../src/shared/types'

const part = (ref: string, x: number, y: number): BoardView['parts'][number] => ({
  ref,
  role: 'cap',
  x,
  y,
  rot: 0,
  box: [x - 1, y - 1, x + 1, y + 1],
  pads: [{ number: '1', net: '3V3', x: x - 0.5, y, w: 0.4, h: 0.6, hole: null }],
})
const board: BoardView = {
  width: 30,
  height: 20,
  outline: true,
  layers: 2,
  parts: [part('C1', 10, 10), part('C2', 50, 40)],
  tracks: [
    { net: '3V3', layer: 1, x1: 0, y1: 0, x2: 5, y2: 0, width: 0.5 },
    { net: 'GND', layer: 2, x1: 0, y1: 5, x2: 5, y2: 5, width: 0.25 },
  ],
  vias: [],
  pours: [{ net: 'GND', layer: 2 }],
  holes: [],
  rats: [{ net: '3V3', x1: 10, y1: 10, x2: 50, y2: 40 }],
}

test('每一步都有讲解，摆元件的六组也有', () => {
  for (const step of pcbSteps) {
    expect(pcbTexts[step].speech).not.toBe('')
    expect(pcbTexts[step].why).not.toBe('')
  }
  expect(Object.keys(content.groups)).toEqual(['mcu', 'decoupling', 'swd', 'reset', 'led', 'boot0'])
})

test('镜头能装下板框外的元件，也能推近一组', () => {
  const inside = ({ x, y, scale }: ReturnType<typeof frame>, px: number, py: number) => {
    const [a, b] = [x + px * scale, y + py * scale]
    return a >= 0 && a <= 340 && b >= 0 && b <= 266
  }
  const all = frame(board)
  expect(inside(all, 0, 0) && inside(all, 51, 41)).toBe(true)
  const near = frame(board, ['C1'])
  expect(near.scale).toBeGreaterThan(all.scale)
  expect(inside(near, 10, 10)).toBe(true)
  expect(frame(board, ['没有这个']).scale).toBe(all.scale)
})

test('可以分开看正面和背面', () => {
  const html = (layer: 'top' | 'bottom') =>
    renderToStaticMarkup(<PcbBoard board={board} layer={layer} />)
  expect(html('top')).toContain('copper l1')
  expect(html('top')).not.toContain('l2')
  expect(html('bottom')).toContain('pour l2')
  expect(html('bottom')).not.toContain('copper l1')
})

test('线宽越大载流越大，0.5 mm 约 1.4 A', () => {
  expect(trackAmps(0.5)).toBeCloseTo(1.44, 1)
  expect(trackAmps(1)).toBeGreaterThan(trackAmps(0.5))
})

const ready: PcbState = {
  step: 'order',
  steps: pcbSteps.map((id) => ({ id, done: id !== 'order' })),
  board,
  working: null,
  issues: [],
  message: '',
  failed: false,
  measures: null,
  canRun: false,
  undo: null,
  files: { dir: 'X', names: ['Gerber.zip', 'BOM.csv', '坐标.csv'], missing: ['D1'] },
  ordered: null,
}

test('小元件的位号写在旁边，不盖住别的元件，也不出板框', () => {
  const crowded = { ...board, parts: [part('C1', 10, 10), part('C2', 12.6, 10), part('R1', 28.8, 10)] }
  const spots = labels(crowded)
  for (const p of crowded.parts) {
    const [x, y] = spots.get(p.ref) ?? [0, 0]
    expect(x > 0 && x < 30 && y > 0 && y < 20).toBe(true)
    for (const { box } of crowded.parts)
      expect(x > box[0] && x < box[2] && y > box[1] && y < box[3], p.ref).toBe(false)
  }
})

test('铜线一个网络走完再走下一个，每段都接着已经画出来的地方', () => {
  const line = (net: string, x1: number, x2: number) =>
    ({ net, layer: 1, x1, y1: 0, x2, y2: 0, width: 0.5 }) as const
  const drawn = inOrder([line('B', 4, 2), line('A', 0, 1), line('B', 0, 2), line('A', 1, 3)])
  expect(drawn.map((d) => [d.track.net, d.from[0]])).toEqual([
    ['A', 0],
    ['A', 1],
    ['B', 4],
    ['B', 2],
  ])
})

test('下载口标出四个脚，写法和板上的小字一样，挤在一起时不标', () => {
  const pads = ['GND', 'SWCLK', 'SWDIO', '3V3'].map((net, i) => ({
    number: String(4 - i),
    net,
    x: 11.2 + i * 2.54,
    y: 2,
    w: 1.7,
    h: 1.7,
    hole: 1.1,
  }))
  const port = { ...part('J2', 15, 2), role: 'swd' as const, box: [10, 0.6, 20.2, 3.4] as never, pads }
  const placed = { ...board, parts: [port] }
  expect(pinNames(placed).map((p) => p.text)).toEqual(['GND', 'CLK', 'DIO', '3V3'])
  expect(pinNames(placed).every((p) => p.at[1] > 3.4)).toBe(true)
  expect(pinNames({ ...placed, parts: [port, part('C9', 80, 60)] })).toEqual([])
})

test('问题按清单编号标到图上，同一个元件只标第一条', () => {
  const issue = (id: string, refs: string[]) => ({ id, title: id, message: '', refs })
  const marks = markIssues([issue('a', []), issue('b', ['C1']), issue('c', ['C1', 'C2'])])
  expect([...marks]).toEqual([
    ['C1', 2],
    ['C2', 3],
  ])
  const html = renderToStaticMarkup(<PcbBoard board={board} marks={marks} />)
  expect(html).toMatch(/data-ref="C1" class="chip cap fault".*?data-issue="2"/)
})

test('打开时已有的铜线直接显示，不播放动画', () => {
  expect(renderToStaticMarkup(<PcbBoard board={board} />)).not.toContain('fresh')
})

test('下单页写明尺寸、文件、缺编号的元件和要自己焊的下载口', () => {
  const order = (pcb: Partial<typeof ready>, plate = plain, smt = false) =>
    renderToStaticMarkup(
      <Order pcb={{ ...ready, ...pcb }} plate={plate} setPlate={() => {}} smt={smt} />,
    )
  const html = order({})
  expect(html).toContain('D1 没有立创编号')
  expect(html).toContain('绿色，1.6 mm，无铅喷锡，盖油，5 块')
  expect(html).not.toContain('照着点')
  expect(html).toContain('J2 是插件')
  for (const name of Object.keys(content.files)) expect(html).toContain(name)
  expect(order({ files: null })).not.toContain('板子做成什么样')
  // 打开哪个网页就用哪个网页的叫法。
  const cn = order({ ordered: 'cn' }, { ...plain, color: 'black' })
  for (const word of ['3.00 × 2.00 CM', '哑黑色', '过孔盖油', '无铅喷锡', '0/10'])
    expect(cn).toContain(word)
  const global = order({ ordered: 'global' }, { ...plain, finish: 'gold' }, true)
  for (const word of ['30.0 * 20.0 mm', 'Tented', 'ENIG', 'PCB Assembly', '打开'])
    expect(global).toContain(word)
})

test('国内和海外两条路一样重，确认页说清谁上传、谁付款', () => {
  const routes = renderToStaticMarkup(<Routes choose={() => {}} disabled={false} />)
  expect(routes.match(/class="route"/g)).toHaveLength(2)
  expect(routes).not.toContain('primary')
  const cn = renderToStaticMarkup(<Confirm to="cn" />)
  expect(cn).toContain('传到嘉立创')
  expect(cn).toContain('不支持喷锡')
  const global = renderToStaticMarkup(<Confirm to="global" />)
  expect(global).toContain('不会上传任何东西')
  expect(global).toContain('Gerber.zip')
  expect(global).not.toContain('喷锡')
  for (const html of [cn, global]) expect(html).toContain('付款，都由你自己来')
})

// 拿真实的控制器快照垫底，只换电路板那一段。
function course() {
  const state = {
    ...controller(
      { load: () => null, save: () => {} },
      async () => fixture.raw,
      () => {},
    ).snapshot(),
    messages: [],
    hasKey: false,
    settings: { depth: 'beginner', theme: 'dark', ai: 'off', questions: 'normal', motion: 'off' },
    status: { kind: 'connected', version: '4.1', project: '练习', projectId: 'p', page: 'PCB1' },
    nextCheckAt: null,
  } as unknown as State
  const { lesson } = state
  lesson.current = view({ ...initial(), step: 8, report: { at: 1, warnings: 0, issues: [] } })
  const html = () => {
    const text = renderToStaticMarkup(
      <Lesson state={state} settings={() => {}} archive={() => {}} visible level="off" />,
    )
    expect(text.match(/class="primary"/g)?.length ?? 0).toBeLessThanOrEqual(1)
    return text
  }
  const at = (step: PcbState['step'], done = false, more: Partial<PcbState> = {}) => {
    const now = pcbSteps.indexOf(step)
    lesson.pcb = {
      ...ready,
      step,
      steps: pcbSteps.map((id, i) => ({ id, done: i < now || (i === now && done) })),
      canRun: true,
      files: null,
      ...more,
    }
    return html()
  }
  return { state, lesson, html, at }
}

test('每一步最多一个主按钮，自己画时只检查，断线、暂停和询问都有出路', () => {
  const { state, lesson, html, at } = course()
  expect(at('board')).toContain('接着做成电路板')
  for (const step of ['place', 'route', 'pour'] as const) {
    lesson.way = 'together'
    expect(at(step)).toContain('帮我做这步')
    expect(at(step, true)).toContain(pcbTexts[step].done)
    lesson.way = 'self'
    expect(at(step)).toContain(pcbTexts[step].self)
    expect(html()).toMatch(/class="primary"[^>]*>.*?帮我看看/)
  }
  lesson.way = 'together'
  const issues = [{ id: 'x', title: '元件重叠', message: 'C1 和 C2 要分开。', refs: ['C1', 'C2'] }]
  expect(at('check', false, { issues })).toMatch(/图上标了号.*元件重叠.*在嘉立创里看 C1/)
  expect(at('order')).toContain('生成生产文件')
  expect(at('order', false, { files: ready.files })).toMatch(/寄到国内.*寄到海外/)
  expect(html()).not.toContain('打开下单网页')
  expect(at('order', true, { files: ready.files, ordered: 'cn' })).toContain('这条路你走完了')

  at('place')
  lesson.busy = { kind: 'pcb', since: Date.now(), stopping: '', drawing: null }
  const working = { step: 'place', group: 'swd', refs: ['J2'], index: 3, total: 6 } as const
  expect(at('place', false, { working: { ...working, refs: ['J2'] } })).toMatch(/下载口.*第 3\/6 组/)
  expect(html()).toContain('停止')
  lesson.busy = null as never
  lesson.asking = { kind: 'pcb', items: '3 个元件' }
  expect(html()).toMatch(/已经有 3 个元件.*不会删掉.*可以，做吧/)
  lesson.asking = { kind: 'store' }
  if (!lesson.pcb?.board) throw Error()
  const full = lesson.pcb.board
  lesson.pcb.board = { ...full, parts: [], outline: false }
  expect(html()).toContain('STM32F103')
  lesson.pcb.board = full
  expect(html()).toMatch(/会自己把工程存盘.*先不做.*可以存盘/)
  lesson.asking = null
  lesson.paused = true
  expect(html()).toContain('继续画')
  lesson.paused = false
  state.status = { kind: 'disconnected', reason: 'not_running' }
  expect(html()).toContain('打开嘉立创')
})

test('板子上有东西时只给撤电路板，不给撤原理图', () => {
  const { lesson, html, at } = course()
  lesson.undo = { title: '点亮 LED', count: 8 }
  const undo = { step: 'pour' } as const
  const files = ready.files
  const check = (text: string) => {
    expect(text).toContain('撤销「铺铜」')
    expect(text).not.toMatch(/撤销「点亮 LED」|撤销刚才自动画的/)
  }
  check(at('order', false, { undo }))
  check(at('order', false, { undo, files }))
  check(at('order', true, { undo, files, ordered: 'cn' }))
  lesson.paused = true
  check(at('check', false, { undo }))
  // 刚要转成电路板就暂停，板子还空着，也不能撤到原理图上去。
  const blank = { ...board, parts: [] }
  expect(at('board', false, { undo: null, board: blank })).not.toContain('撤销')
  lesson.paused = false
  // 还没开始做电路板的完成页，照常撤原理图。
  expect(at('board', false, { undo: null, board: blank })).toMatch(
    /看学习档案.*撤销「点亮 LED」.*撤销刚才自动画的全部 8 步/,
  )
  // 元件已经在板子上，完成页也只给撤电路板。
  check(at('board', false, { undo }))
  expect(html()).toContain('接着做成电路板')
})

test('空板只说一句先放元件，不列对不上的元件，也不提标号', () => {
  const { lesson, at } = course()
  const issues = ['U1', 'C1'].map((ref) => ({
    id: `net:${ref}`,
    title: '与原理图不一致',
    message: `${ref} 不在板子上。`,
    refs: [ref],
  }))
  for (const empty of [null, { ...board, parts: [] }])
    for (const way of ['together', 'self'] as const) {
      lesson.way = way
      const text = at('place', false, { issues, board: empty })
      expect(text).toContain('电路板还是空的，先把元件放过来。')
      expect(text).not.toMatch(/标了号|与原理图不一致|在嘉立创里看/)
    }
})

test('没做成时小芯不笑，撤销和停下不算没做成', () => {
  const { at } = course()
  const face = (text: string) => text.match(/class="face (\w+)"/)?.[1]
  expect(face(at('route', false, { failed: true, message: '自动布线未完成，请手工布线。' }))).toBe('sad')
  expect(
    face(at('route', false, { failed: true, message: '已有走线，已保留。请继续手工布线后检查。' })),
  ).toBe('sad')
  expect(face(at('route', false, { message: '已撤销这一步。' }))).toBe('wave')
  expect(face(at('route', false, { message: '已停止。图还没保存，满意就按 Ctrl+S' }))).toBe('wave')
  const files = ready.files
  expect(
    face(
      at('order', false, { files, failed: true, message: '没有拿到下单网页，请手工上传 Gerber.zip。' }),
    ),
  ).toBe('sad')
  expect(face(at('order', false, { files, message: '生产文件已生成，请核对后再选择下单方式。' }))).toBe(
    'happy',
  )
})
