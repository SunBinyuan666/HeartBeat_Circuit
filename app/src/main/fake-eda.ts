import type { Part, RawCircuit } from '../../../backend/src/circuit.ts'
import type { Plan } from '../../../backend/src/lesson/plan.ts'
import fixture from '../../../backend/tests/fixtures/blink-circuit.json'
import type { EdaStatus } from '../shared/types'

type Page = RawCircuit['pages'][number]
type Changes = Pick<Page, 'parts' | 'wires'>
type FakeUndo = { projectId: string; pageId?: string; added: Changes; removed: Changes }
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
    projectId = id()
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(blank())
    env.XINDONG_FAKE_STATUS = 'green'
    return { projectId }
  }
  async function readCircuit() {
    if (env.XINDONG_SLOW_READ === '1') await delay(800)
    return read()
  }
  async function draw(expected: string, plan: Plan) {
    await delay(150)
    if (env.XINDONG_FAKE_DRAW_ERROR) throw Error('写入失败')
    const raw = read()
    const page = raw.pages.find((p) => p.id === plan.pageId)
    if (expected !== projectId || !page) throw Error('工程或页面已切换')
    const removed = {
      parts: page.parts.filter((p) => plan.removeParts.includes(p.primitiveId)),
      wires: page.wires.filter((w) => plan.removeWires.includes(w.primitiveId)),
    }
    // 型号、数值和脚名取自参考板，位号和坐标按这次的计划放置。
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
          name: model.pins.find((p) => p.number === q.number)?.name ?? q.number,
        })),
      }
    })
    const wires = plan.wires.map((w) => ({ ...w, primitiveId: id() }))
    page.parts = page.parts.filter((p) => !removed.parts.includes(p)).concat(parts)
    page.wires = page.wires.filter((w) => !removed.wires.includes(w)).concat(wires)
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
    return { raw, undo: { projectId, pageId: page.id, added: { parts, wires }, removed } }
  }
  async function undo(items: FakeUndo[]) {
    await delay(150)
    const raw = read()
    let kept = 0
    for (const item of items.toReversed()) {
      const page = raw.pages.find((p) => p.id === item.pageId)
      if (!page || item.projectId !== projectId) throw Error('工程或页面已切换')
      for (const key of ['parts', 'wires'] as const) {
        for (const added of item.added[key]) {
          const i = page[key].findIndex((p) => p.primitiveId === added.primitiveId)
          if (i < 0) continue
          if (JSON.stringify(page[key][i]) === JSON.stringify(added)) page[key].splice(i, 1)
          else kept++
        }
      }
      page.parts.push(...item.removed.parts)
      page.wires.push(...item.removed.wires)
    }
    env.XINDONG_FAKE_CIRCUIT = JSON.stringify(raw)
    return { raw, kept }
  }
  async function locate(primitiveIds: string[], pageId?: string) {
    env.XINDONG_FAKE_LOCATE = JSON.stringify({ primitiveIds, pageId })
    const page = read().pages.find((p) => p.id === pageId)
    const live = page && [...page.parts, ...page.wires, ...page.ports]
    const missing = !primitiveIds.every((id) => live?.some((p) => p.primitiveId === id))
    return { located: !missing && !env.XINDONG_FAKE_LOCATE_ERROR, missing }
  }
  return { status, practice, readCircuit, draw, undo, locate }
}
