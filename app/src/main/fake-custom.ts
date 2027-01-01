import { setTimeout as delay } from 'node:timers/promises'
import type { designBoard } from '../../../backend/src/design/agent.ts'
import { makeBoard } from '../../../backend/src/design/board.ts'
import { known } from '../../../backend/src/design/library.ts'
import { type Design, designSchema } from '../../../backend/src/design/model.ts'
import { answer } from '../../../backend/src/design/talk.ts'
import { type RawBoard, rotate, silk } from '../../../backend/src/pcb/board.ts'
import type { Execute } from '../../../backend/src/pcb/scripts.ts'
import light from '../../../backend/tests/fixtures/street-light.json'
import type { customBoard } from './custom'

type Ports = Parameters<typeof customBoard>[1]
type Engine = NonNullable<Parameters<typeof customBoard>[3]>

// 器件、封装和连线来自真实试跑，文字是为演示写的。
const blocks = [
  ['sense', '感光', '光敏电阻随光线变化阻值，变成高低不同的电压。', ['LDR1', 'R1', 'RV1', 'C1']],
  ['timer', '判断', '芯片比较这个电压，天黑就输出开灯信号。', ['U1', 'C2', 'C3']],
  ['drive', '开灯', 'MOS 管当开关，接通灯的电流。', ['Q1', 'R2', 'R3', 'J2', 'LED1', 'R4']],
  ['power', '供电', '接入 5V，绿灯亮表示有电。', ['J1', 'C4', 'LED2', 'R5']],
] as const
const kinds: Record<string, Design['parts'][number]['kind']> = {
  LDR: 'sensor',
  RV: 'potentiometer',
  R: 'resistor',
  C: 'capacitor',
  U: 'ic',
  Q: 'mosfet',
  J: 'connector',
  LED: 'led',
}
function sample(request: string, change = ''): Design {
  return designSchema.parse({
    request,
    title: '光敏自动路灯',
    summary: '天黑自动开灯，天亮自动关灯，亮灯的门槛可以拧旋钮调。',
    assumptions: ['5V 供电', '灯板另接，电流不超过 1A', change].filter(Boolean),
    questions: [],
    doubts: [],
    nc: light.nc,
    blocks: blocks.map(([id, name, purpose, refs]) => ({ id, name, purpose, refs })),
    parts: Object.entries(light.devices).map(([ref, d]) => ({
      ref,
      kind: kinds[ref.replace(/\d+$/, '')] ?? 'other',
      role: d.name,
      why: '常用、好买、容易焊。',
      spec: d.name,
      device: { ...d, uuid: ref, libraryUuid: 'lib', description: '', props: {} },
    })),
    nets: light.nets.map((n) => ({
      ...n,
      voltage: n.name === 'GND' ? 0 : n.name === 'VCC' ? 5 : null,
      kind:
        n.name === 'GND'
          ? 'ground'
          : n.name === 'VCC'
            ? 'power'
            : n.name === 'LAMP_NEG'
              ? 'load'
              : 'signal',
    })),
    layout: {
      edge: [
        { ref: 'LDR1', why: '要见光' },
        { ref: 'RV1', why: '要拧' },
      ],
      near: [{ ref: 'C3', to: 'U1', why: '去耦电容要贴着芯片' }],
      apart: [{ ref: 'LDR1', from: 'LED1', why: '避免被自己的灯照到' }],
    },
  })
}

export function fakeCustom(env: NodeJS.ProcessEnv): {
  ports: Ports
  engine: Engine
  moved: () => RawBoard | undefined
  names: string[]
  kept: string[]
} {
  let raw: RawBoard = empty()
  let design = sample('自动路灯')
  let serial = 0
  const wait = (signal?: AbortSignal) =>
    delay(Number(env.XINDONG_FAKE_DESIGN_MS ?? 400), undefined, { signal })
  function empty(): RawBoard {
    return {
      uuid: 'PCB1',
      parts: [],
      strings: [],
      outlines: [],
      holes: [],
      tracks: [],
      vias: [],
      pours: [],
      rats: [],
      extra: [],
    }
  }
  // 按网络把焊盘依次连起来，布线前是飞线，布线后变成走线。
  function links() {
    return design.nets.flatMap(({ name }) => {
      const pads = raw.parts.flatMap((p) => p.pads.filter((q) => q.net === name))
      return pads.slice(1).map((q, i) => ({ net: name, x1: pads[i].x, y1: pads[i].y, x2: q.x, y2: q.y }))
    })
  }
  const names: string[] = []
  const kept: string[] = []
  const pcb: Execute = async (_, op, _before, signal) => {
    await delay(Number(env.XINDONG_FAKE_PCB_MS ?? 150))
    signal?.throwIfAborted()
    raw = structuredClone(raw)
    if (op.kind === 'board') {
      if (op.importParts) {
        const nets = new Map(design.nets.flatMap((n) => n.pins.map((p) => [p, n.name] as const)))
        raw.parts = structuredClone(light.parts).map((p) => ({
          ...p,
          id: `id-${p.ref}`,
          rot: 0,
          layer: 1,
          box: p.box as [number, number, number, number],
          pads: p.pads.map((q) => ({ ...q, net: nets.get(`${p.ref}.${q.number}`) ?? null })),
        }))
        raw.rats = links()
      }
      const { width: w, height: h } = op.size ?? { width: 0, height: 0 }
      const corners = [
        [0, 0],
        [w, 0],
        [w, -h],
        [0, -h],
        [0, 0],
      ]
      if (op.frame) raw.outlines = [{ id: 'o', points: corners.map(([x, y]) => ({ x, y })) }]
      raw.holes = op.holes.map((h, i) => ({ ...h, id: String(i) }))
    }
    if (op.kind === 'place') for (const m of op.moves) place(m.id, m.x, m.y, m.rotation, m.label)
    if (op.kind === 'undo') raw = structuredClone(op.target)
    if (op.kind === 'clear') raw = empty()
    if (op.kind === 'layers' && op.count > 2) raw.layers = op.count
    if (op.kind === 'route') {
      if (env.XINDONG_FAKE_PCB_ROUTE_FAIL === '1') return { raw }
      raw.tracks = links().map((t, i) => ({ ...t, id: `t${i}`, layer: 1, width: 15 }))
      raw.rats = []
    }
    if (op.kind === 'pour')
      raw.pours = (raw.layers ? [1, 15, 16, 2] : [1, 2]).map((layer) => ({
        id: `p${layer}`,
        net: layer === 16 ? 'VCC' : 'GND',
        layer,
      }))
    if (op.kind === 'print') {
      const { texts, stamps } = op.print
      const made = [...texts, ...stamps].map(() => `s${++serial}`)
      raw.strings = [
        ...raw.strings.filter((s) => !op.remove.includes(s.id)),
        ...texts.map((t, i) => ({ ...silk, ...t, id: made[i] })),
      ]
      raw.images = [
        ...(raw.images ?? []).filter((s) => !op.remove.includes(s.id)),
        ...stamps.map(({ rows: _, ...s }, i) => ({
          ...s,
          x: s.layer === 3 ? s.x : s.x + s.w,
          id: made[texts.length + i],
        })),
      ]
      return { raw, made }
    }
    if (op.kind === 'drc') return { raw, violations: JSON.parse(env.XINDONG_FAKE_PCB_DRC || '[]') }
    if (op.kind === 'export') return { raw, files: ['a', 'b', 'c'], path: 'fake' }
    if (op.kind === 'orderCn') return { raw, url: 'https://www.jlc.com/order' }
    if (op.kind === 'shop') return { raw, url: 'https://www.szlcsc.com/order' }
    return { raw }
  }
  function place(id: string, x: number, y: number, rotation: number, label?: { x: number; y: number }) {
    const p = raw.parts.find((p) => p.id === id)
    if (!p) return
    const { x: px, y: py, rot } = p
    const turn = (qx: number, qy: number) => {
      const a = rotate(qx - px, qy - py, rotation - rot)
      return { x: a.x + x, y: a.y + y }
    }
    const [a, b] = [turn(p.box[0], p.box[1]), turn(p.box[2], p.box[3])]
    const odd = (rotation - rot) % 180 !== 0
    p.pads = p.pads.map((q) => ({
      ...q,
      ...turn(q.x, q.y),
      ...(odd && { w: q.h, h: q.w }),
    }))
    p.box = [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)]
    Object.assign(p, { x, y, rot: rotation })
    if (label) p.label = { id: 't', ...label, ...silk, visible: true }
    if (!raw.tracks.length) raw.rats = links()
  }
  // XINDONG_FAKE_STUCK 让选料停下来一次，XINDONG_FAKE_CONFIRM 留一处要用户看的地方。
  const make = async (
    text: string,
    { signal, onEvent, eda }: Parameters<typeof designBoard>[1],
    answer?: string,
  ): ReturnType<typeof designBoard> => {
    design = sample(text, env.XINDONG_FAKE_CHANGE)
    if (answer) design.changes = ['U1 换成同样引脚的 LM393，原来那只商城没有。']
    if (env.XINDONG_FAKE_CONFIRM === '1')
      design.confirm = [
        {
          ref: 'C4',
          message: '的资料没写哪只脚是正极。现在 1 脚接 VCC，2 脚接 GND，请对照数据手册看方向对不对',
        },
      ]
    if (/220|市电/.test(text)) {
      await wait(signal)
      const message = '220V 市电会有触电危险，这个我不画。建议改成 5V 直流供电的低压版本。'
      return {
        ok: false,
        reason: 'unsupported',
        message,
        problems: [],
        doubts: [],
        design: undefined,
        stuck: [],
        resume: undefined,
      }
    }
    const refs = design.parts.map((p) => p.ref)
    const { title, summary, assumptions, blocks, parts } = design
    const plan = {
      title,
      summary,
      assumptions,
      blocks,
      parts: parts.map(({ ref, kind, role, why }) => ({ ref, kind, role, why })),
    }
    onEvent?.({ stage: 'plan', message: '理解需求并拟定低压方案', refs: [] })
    await wait(signal)
    onEvent?.({ stage: 'search', message: '在嘉立创器件库里找元件', refs, plan })
    const notes: string[] = []
    const resume = {
      picks: [],
      tried: [['U1', ['LM393X']]],
      problems: [],
      doubts: [],
      notes,
      answers: notes,
    }
    const halted = {
      ok: false as const,
      problems: [],
      doubts: [],
      design: undefined,
      resume: resume as never,
    }
    try {
      if (typeof eda === 'function') await eda(title)
    } catch (e) {
      return {
        ...halted,
        reason: signal?.aborted ? 'aborted' : 'error',
        message: (e as Error).message,
        stuck: [],
      }
    }
    await wait(signal)
    if (env.XINDONG_FAKE_STUCK === '1' && !answer) {
      const stuck = [{ ref: 'U1', role: '比较光线强弱' }]
      return { ...halted, reason: 'selection', message: '没有选到 U1', stuck }
    }
    for (const { refs } of design.blocks) {
      onEvent?.({ stage: 'pins', message: '核对器件真实引脚', refs })
      await wait(signal)
    }
    onEvent?.({ stage: 'wire', message: '根据实际脚号编写网表', refs })
    await wait(signal)
    onEvent?.({ stage: 'review', message: '设计已通过检查', refs, design })
    for (const { refs } of design.blocks) {
      onEvent?.({ stage: 'draw', message: '分组放置并连接原理图', refs })
      await wait(signal)
    }
    return { ok: true, design, problems: [], doubts: [], diff: undefined, undo: [] }
  }
  function link(projectId: string) {
    const run = async () => {
      throw Error('模拟环境不执行脚本')
    }
    return { projectId, path: 'fake', pcb, eda: { projectId, pageId: 'P1', run } }
  }
  return {
    // 新建过的工程名，和留过备份的工程名。
    names,
    kept,
    ports: {
      provider: () => async () => ({
        ok: true,
        value: {
          reply: env.XINDONG_FAKE_SAY || 'R1 和光敏电阻分压，天越黑电压越高。',
          emotion: 'happy',
          refs: ['R1', 'LDR1'],
          change: env.XINDONG_FAKE_CHANGE || null,
          board: JSON.parse(env.XINDONG_FAKE_BOARD || 'null'),
        },
      }),
      create: async (name) => {
        if (env.XINDONG_FAKE_OPEN_FAIL === '1') {
          env.XINDONG_FAKE_OPEN_FAIL = ''
          throw Error('嘉立创一直没把新工程打开。')
        }
        raw = empty()
        names.push(name)
        return link(`custom-${++serial}`)
      },
      reopen: async ({ projectId }) => (env.XINDONG_FAKE_GONE === '1' ? null : link(projectId)),
      backup: async () => {
        kept.push(names.at(-1) ?? '')
      },
      current: () => null,
      async open(url) {
        env.XINDONG_FAKE_EXTERNAL = url
      },
      reveal(path) {
        env.XINDONG_FAKE_FOLDER = path
      },
      files: {
        produce: () => ({
          files: { dir: '自动路灯_生产文件', names: ['Gerber.zip', 'BOM.csv', '坐标.csv'], missing: [] },
          hashes: [],
        }),
        verify: () => true,
      },
    },
    engine: {
      designBoard: make,
      proceed: (_, text, answer, options) => make(text, options, answer),
      learn: () => [],
      revise: (from, text, options) => make(`${from.request}\n${text}`, options),
      async exchange(from, ref, lcsc, { signal }) {
        await wait(signal)
        design = structuredClone(from)
        const part = design.parts.find((p) => p.ref === ref)
        const to = known.get(lcsc)
        if (!part || !to) return
        Object.assign(part.device, { lcsc, name: `${to.name} ${to.use.slice(0, 4)}` })
        return {
          ok: true,
          design,
          problems: [],
          doubts: [],
          confirm: [],
          diff: { parts: [], nets: [] } as never,
          undo: [],
        }
      },
      draw: async () => [],
      erase: async () => {},
      front: async () => 'P1',
      keep: async () => {},
      makeBoard: (d, id, execute, options) =>
        makeBoard(d, id, execute, { ...options, pause: Number(env.XINDONG_FAKE_PAUSE_MS ?? 200) }),
      tell: async (d) =>
        Object.fromEntries(
          d.blocks.map((b) => [
            b.id,
            {
              say: `${b.refs[0]} 是这一块的主角。${b.purpose}`,
              flow: d.nets
                .filter(
                  (n) => n.kind !== 'ground' && n.pins.some((p) => b.refs.includes(p.split('.')[0])),
                )
                .map((n) => n.name)
                .slice(0, 3),
            },
          ]),
        ),
      answer,
    },
    moved() {
      const { ref, dx = 0, dy = 0 } = JSON.parse(env.XINDONG_FAKE_BOARD_DRAG || '{}')
      if (!ref) return
      env.XINDONG_FAKE_BOARD_DRAG = ''
      raw = structuredClone(raw)
      const p = raw.parts.find((p) => p.ref === ref)
      if (p) place(p.id, p.x + dx, p.y + dy, p.rot, p.label && { x: p.label.x + dx, y: p.label.y + dy })
      return raw
    },
  }
}
