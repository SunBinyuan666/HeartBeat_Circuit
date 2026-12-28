import type { Part, RawCircuit } from '../../../backend/src/circuit.ts'
import { region } from '../../../backend/src/eda/scripts.ts'
import type { Plan } from '../../../backend/src/lesson/plan.ts'
import fixture from '../../../backend/tests/fixtures/blink-circuit.json'
import type { EdaStatus } from '../shared/types'
import type { UndoIds } from './demo'
import { fakePcb } from './fake-pcb'

type Page = RawCircuit['pages'][number]
type Changes = Pick<Page, 'parts' | 'wires'>
type FakeUndo = UndoIds & { projectId: string; pageId?: string; inserted: Changes; removed: Changes }
const devices: Record<string, string> = {
  C8734: 'U1',
  C14663: 'C1',
  C72044: 'D1',
  C23228: 'R1',
  C25804: 'R2',
  C318884: 'SW1',
  C124378: 'J2',
}
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const blank = () => ({ pages: [{ id: 'P1', parts: [], wires: [], ports: [] }] })

export function fakeEda(env = process.env) {
  let projectId = 'fake',
    serial = 0
  const id = () => `fake-${++serial}`
  function read(): RawCircuit {
    const input = env.XINDONG_FAKE_CIRCUIT
    return { ...(input ? JSON.parse(input) : blank()), projectId }
  }
  function status(): EdaStatus {
    const s = env.XINDONG_FAKE_STATUS
    return s === 'red'
      ? { kind: 'disconnected', reason: 'not_running' }
      : {
          kind: 'connected',
          version: '4.1.128',
          project: projectId === 'fake' ? '点灯板' : '芯动回路练习',
          projectId,
          page: 'P1',
          unsaved: s === 'orange',
        }
  }
  async function practice() {
    pcb.reset()
    projectId = id()
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(blank())
    env.XINDONG_FAKE_STATUS = 'green'
    return { projectId }
  }
  async function readCircuit() {
    if (env.XINDONG_SLOW_READ === '1') await delay(800)
    return read()
  }
  function zoom({ parts, wires }: Pick<Plan, 'wires' | 'parts'> | Changes) {
    const area = region([
      ...parts.flatMap((p) => p.pins.map((q) => [q.x, q.y])),
      ...wires.flatMap((w) => w.points),
    ])
    if (area) env.XINDONG_FAKE_VIEW = JSON.stringify(area)
    return !!area
  }
  async function draw(expected: string, plan: Plan) {
    if (expected !== projectId) throw Error('工程已切换')
    zoom(plan)
    await delay(Number(env.XINDONG_FAKE_DRAW_MS ?? 150))
    if (env.XINDONG_FAKE_DRAW_ERROR) throw Error('写入失败')
    const raw = read()
    const page = raw.pages.find((p) => p.id === plan.pageId)
    if (expected !== projectId || !page) throw Error('工程或页面已切换')
    const removed = {
      parts: page.parts.filter((p) => plan.removeParts.includes(p.primitiveId)),
      wires: page.wires.filter((w) => plan.removeWires.includes(w.primitiveId)),
    }
    // 型号、数值取自参考板，脚名和坐标使用本次计划的符号版本。
    const parts = plan.parts.map(({ lcsc, designator, pins }): Part => {
      const model = fixture.raw.pages[0].parts.find((p) => p.designator === devices[lcsc])
      if (!model) throw Error('找不到器件')
      const primitiveId = id()
      return {
        ...model,
        designator,
        primitiveId,
        pins: pins.map((q) => ({
          ...q,
          id: `${primitiveId}.${q.number}`,
        })),
      }
    })
    const wires = plan.wires.map((w) => ({ ...w, primitiveId: id() }))
    page.parts = page.parts.filter((p) => !removed.parts.includes(p)).concat(parts)
    page.wires = page.wires.filter((w) => !removed.wires.includes(w)).concat(wires)
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
    return {
      raw,
      undo: {
        projectId,
        pageId: page.id,
        inserted: { parts, wires },
        added: parts.map((p) => ({ id: p.primitiveId })),
        after: wires.map((w) => ({ id: w.primitiveId })),
        removed,
      },
    }
  }
  async function undo(items: FakeUndo[]) {
    await delay(150)
    const raw = read()
    let kept = 0
    for (const item of items.toReversed()) {
      const page = raw.pages.find((p) => p.id === item.pageId)
      if (!page || item.projectId !== projectId) throw Error('工程或页面已切换')
      for (const key of ['parts', 'wires'] as const) {
        for (const added of item.inserted[key]) {
          const i = page[key].findIndex((p) => p.primitiveId === added.primitiveId)
          if (i < 0) continue
          if (JSON.stringify(page[key][i]) === JSON.stringify(added)) page[key].splice(i, 1)
          else kept++
        }
      }
      for (const p of item.removed.parts)
        if (
          !page.parts.some(
            (a) =>
              a.designator === p.designator ||
              a.pins.some((q) => p.pins.some((v) => q.x === v.x && q.y === v.y)),
          )
        )
          page.parts.push(p)
      for (const w of item.removed.wires)
        if (
          !page.wires.some((a) =>
            a.points.some(([x, y]) => w.points.some(([u, v]) => x === u && y === v)),
          )
        )
          page.wires.push(w)
    }
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
    return { raw, kept }
  }
  async function locate(primitiveIds: string[], pageId?: string, all = false) {
    const page = read().pages.find((p) => !pageId || p.id === pageId)
    if (all) {
      delete env.XINDONG_FAKE_LOCATE
      return { located: !!page && zoom(page) }
    }
    env.XINDONG_FAKE_LOCATE = JSON.stringify({ primitiveIds, pageId })
    if (page)
      zoom({
        parts: page.parts.filter((p) => primitiveIds.includes(p.primitiveId)),
        wires: page.wires.filter((w) => primitiveIds.includes(w.primitiveId)),
      })
    const live = page && [...page.parts, ...page.wires, ...page.ports]
    const missing = !primitiveIds.every((id) => live?.some((p) => p.primitiveId === id))
    return { located: !missing && !env.XINDONG_FAKE_LOCATE_ERROR, missing }
  }
  const pcb = fakePcb(env, read)
  return { status, practice, readCircuit, draw, undo, locate, pcb }
}
