import { buildCircuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { region } from '../../../backend/src/eda/scripts.ts'
import {
  H,
  type Move,
  type RawBoard,
  type RawPart,
  roles,
  rotate,
  silk,
  W,
} from '../../../backend/src/pcb/board.ts'
import { names } from '../../../backend/src/pcb/files.ts'
import type { Execute } from '../../../backend/src/pcb/scripts.ts'
import fixture from '../../../backend/tests/fixtures/pcb.json'

const outline = {
  id: 'outline',
  points: [
    { x: 0, y: 0 },
    { x: W, y: 0 },
    { x: W, y: -H },
    { x: 0, y: -H },
    { x: 0, y: 0 },
  ],
}
const template = {
  mcu: 'U1',
  cap: 'C1',
  keycap: 'C6',
  led: 'D1',
  key: 'SW1',
  swd: 'J2',
  boot: 'R2',
  res: 'R1',
  other: 'C1',
}
function move(p: RawPart, m: Move) {
  const delta = m.rotation - p.rot
  function at(x: number, y: number) {
    const a = rotate(x - p.x, y - p.y, delta)
    return { x: m.x + a.x, y: m.y + a.y }
  }
  const [l, b, r, t] = p.box,
    a = at(l, b),
    z = at(r, t)
  p.box = [Math.min(a.x, z.x), Math.min(a.y, z.y), Math.max(a.x, z.x), Math.max(a.y, z.y)]
  for (const q of p.pads) {
    Object.assign(q, at(q.x, q.y))
    if (delta % 180) [q.w, q.h] = [q.h, q.w]
  }
  p.x = m.x
  p.y = m.y
  p.rot = m.rotation
  p.label = { id: `${p.id}-text`, ...m.label, ...silk, visible: true }
}

function imported(input: RawCircuit, raw: RawBoard) {
  const c = buildCircuit(input),
    map = roles(c)
  raw.parts = c.parts.map((p, i) => {
    const ref = p.designator ?? p.primitiveId
    const key = template[map.get(ref) ?? 'other']
    const sample =
      fixture.parts.find((a) => a.ref === ref && key === 'C1' && ['C1', 'C2', 'C3'].includes(ref)) ??
      fixture.parts.find((a) => a.ref === key)
    if (!sample) throw Error('没有参考封装')
    const { x, y, box, rot } = sample
    const old = raw.parts.find((q) => q.ref === ref)
    const pads = p.pins.map(({ number }, i) => {
      const pad = sample.pads.find((a) => a.number === number)
      const n = c.net(p.pins[i])
      const net = c.names(n)[0] ?? (n ? `$${n}` : null)
      return { ...(pad ?? { x, y, w: 36, h: 36, hole: null }), number, net }
    })
    const part: RawPart = {
      ref,
      id: old?.id ?? `pcb-${i}`,
      model: p.name ?? undefined,
      value: p.value ?? undefined,
      layer: 1,
      x,
      y,
      rot,
      pads,
      box: [box[0], box[1], box[2], box[3]],
    }
    // 实测样本已经摆好。模拟首次导入时先把封装移到板框外，恢复为 0°。
    if (old) {
      move(part, { ...old, rotation: old.rot, label: old.label ?? old })
      part.label = old.label
    } else {
      move(part, { id: part.id, ref, x, y: y - H, rotation: 0, label: { x, y: y - H } })
    }
    return part
  })
}
function rats(raw: RawBoard) {
  const last = new Map<string, { x: number; y: number }>()
  raw.rats = []
  for (const p of raw.parts)
    for (const q of p.pads) {
      if (!q.net) continue
      const prev = last.get(q.net)
      if (prev) raw.rats.push({ net: q.net, x1: prev.x, y1: prev.y, x2: q.x, y2: q.y })
      last.set(q.net, q)
    }
}
export function fakePcb(env: NodeJS.ProcessEnv, read: () => RawCircuit) {
  function empty(): RawBoard {
    return {
      uuid: 'PCB1',
      parts: [],
      strings: [],
      outlines: env.XINDONG_FAKE_PCB_NONEMPTY === '1' ? [structuredClone(outline)] : [],
      holes: [],
      tracks: [],
      vias: [],
      pours: [],
      rats: [],
      extra: [],
    }
  }
  let raw = empty()
  const execute: Execute = async (id, op, before, signal) => {
    const edit = ['board', 'place', 'route', 'pour', 'undo'].includes(op.kind)
    if (edit) await new Promise((resolve) => setTimeout(resolve, Number(env.XINDONG_FAKE_PCB_MS ?? 150)))
    signal?.throwIfAborted()
    const input = read()
    if (id !== input.projectId || env.XINDONG_FAKE_STATUS === 'red') throw Error('工程已切换或断开。')
    if (before && JSON.stringify(before) !== JSON.stringify(raw)) throw Error('板子已变化，请重新检查。')
    const result = () => ({ raw: structuredClone(raw) })
    // 嘉立创在导入和 DRC 时会自己存盘。
    const stored = (what: string) => {
      env.XINDONG_FAKE_STORED = `${env.XINDONG_FAKE_STORED ?? ''}${what} `
    }
    function focus(refs: string[]) {
      const parts = raw.parts.filter((p) => refs.includes(p.ref))
      const points = parts.flatMap(({ box: [l, b, r, t] }) => [
        [l, b],
        [r, t],
      ])
      env.XINDONG_FAKE_VIEW = JSON.stringify(
        region(
          refs.length
            ? points
            : [
                [0, 0],
                [W, -H],
              ],
        ),
      )
      env.XINDONG_FAKE_LOCATE = JSON.stringify({
        pageId: 'PCB1',
        primitiveIds: parts.map((p) => p.id),
        refs,
      })
    }
    switch (op.kind) {
      case 'read':
        return result()
      case 'locate':
        focus(op.refs)
        return result()
      case 'undo': {
        raw = structuredClone(op.target)
        return result()
      }
      case 'board':
        if (op.importParts) {
          imported(input, raw)
          stored('sch')
        }
        if (op.frame) raw.outlines.push(structuredClone(outline))
        raw.holes.push(...op.holes.map((h) => ({ ...h, id: `hole-${h.x}-${h.y}` })))
        if (!raw.tracks.length) rats(raw)
        focus([])
        break
      case 'place':
        for (const m of op.moves) {
          const part = raw.parts.find((p) => p.id === m.id)
          if (!part) throw Error('元件已不存在')
          move(part, m)
          for (const s of m.strings ?? []) {
            if (raw.strings.some((q) => q.layer === silk.layer && Math.hypot(q.x - s.x, q.y - s.y) < 1))
              continue
            raw.strings.push({ id: `${part.id}-${s.text}`, x: s.x, y: s.y, text: s.text, ...silk })
          }
        }
        rats(raw)
        focus(op.moves.map((m) => m.ref))
        break
      case 'route':
        if (env.XINDONG_FAKE_PCB_ROUTE_FAIL === '1' || env.XINDONG_FAKE_ROUTE_FAIL === '1')
          throw Error('自动布线未完成，请检查飞线后再试。')
        raw.tracks = fixture.tracks.map((t) => ({ ...t, layer: t.layer as 1 | 2 }))
        raw.vias = structuredClone(fixture.vias)
        raw.rats = []
        break
      case 'pour':
        for (const layer of [1, 2] as const)
          if (!raw.pours.some((p) => p.net === 'GND' && p.layer === layer))
            raw.pours.push({ id: `pour${layer}`, net: 'GND', layer })
        break
      case 'drc': {
        const drc = env.XINDONG_FAKE_PCB_DRC
        stored('pcb')
        return {
          ...result(),
          violations:
            drc === '1' ? [{ ruleName: 'Clearance', obj1: raw.parts[0]?.ref }] : JSON.parse(drc || '[]'),
        }
      }
      case 'export':
        env.XINDONG_FAKE_EXPORT = JSON.stringify(names)
        return { ...result(), files: [], path: 'fake' }
      case 'orderCn':
        env.XINDONG_FAKE_ORDER_CN = '1'
        return {
          ...result(),
          url:
            env.XINDONG_FAKE_ORDER_UNDEFINED === '1' || env.XINDONG_FAKE_ORDER_URL === 'undefined'
              ? undefined
              : (env.XINDONG_FAKE_ORDER_URL ?? 'https://www.jlc.com/order'),
        }
    }
    return result()
  }
  return {
    execute,
    // 模拟用户在嘉立创里拖动或旋转一个元件，单位和嘉立创一样是 mil。
    moved() {
      const { ref, dx = 0, dy = 0, turn = 0 } = JSON.parse(env.XINDONG_FAKE_DRAG || '{}')
      env.XINDONG_FAKE_DRAG = ''
      const part = raw.parts.find((p) => p.ref === ref)
      if (!part) return
      const label = part.label ?? part
      move(part, {
        id: part.id,
        ref,
        x: part.x + dx,
        y: part.y + dy,
        rotation: part.rot + turn,
        label: { x: label.x + dx, y: label.y + dy },
      })
      if (!raw.tracks.length) rats(raw)
      return structuredClone(raw)
    },
    get raw() {
      return raw
    },
    reset() {
      raw = empty()
    },
    produce: () => ({ files: { dir: '点灯板_生产文件', names, missing: [] }, hashes: [] }),
    verify: () => true,
    async open(url: string) {
      env.XINDONG_FAKE_EXTERNAL = url
    },
    reveal(path: string) {
      env.XINDONG_FAKE_FOLDER = path
    },
  }
}
