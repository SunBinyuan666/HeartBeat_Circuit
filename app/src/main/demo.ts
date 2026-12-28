import { isDeepStrictEqual } from 'node:util'
import { buildCircuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { checkGoal } from '../../../backend/src/lesson/goals.ts'
import type { PinLayouts, Plan } from '../../../backend/src/lesson/plan.ts'
import type { PcbEditor } from './pcb'

export type DemoEditor<T> = {
  pcb?: PcbEditor
  practice: (signal: AbortSignal) => Promise<{ projectId: string }>
  draw: (projectId: string, plan: Plan) => Promise<{ raw: RawCircuit; undo: T }>
  undo: (items: T[]) => Promise<{ raw: RawCircuit; kept: number }>
}

type Page = RawCircuit['pages'][number]
type Item = Page['parts'][number] | Page['wires'][number]

function pageOf(raw: RawCircuit, plan: Plan) {
  const page = raw.pages.find((p) => p.id === plan.pageId)
  if (!page) throw Error('工程或页面已切换')
  return page
}

export function drawingInfo(raw: RawCircuit, plan: Plan, round: number) {
  const { goal, title } = lesson.rounds[round]
  const page = pageOf(raw, plan)
  const added = plan.parts.map((p) => ({
    primitiveId: p.designator,
    designator: p.designator,
    name: null,
    value: null,
    led: false,
    pins: p.pins.map((q) => ({ ...q, id: `${p.designator}.${q.number}` })),
  }))
  const graph = buildCircuit({
    projectId: raw.projectId,
    pages: [
      {
        ...page,
        parts: added,
        wires: [
          ...page.wires.filter((w) => !plan.removeWires.includes(w.primitiveId)),
          ...plan.wires.map((w, i) => ({ ...w, primitiveId: String(i) })),
        ],
      },
    ],
  })
  const parts = added.map((p) => ({
    ref: p.designator,
    nets: p.pins.flatMap((q) => graph.names(graph.net(q))),
  }))
  return { goal, title, parts, nets: [...new Set(plan.wires.map((w) => w.net))] }
}

export type UndoIds = { added: { id: string }[]; after: { id: string }[] }
export function additions(raw: RawCircuit, plan: Plan, undo: UndoIds) {
  const page = pageOf(raw, plan)
  const parts = page.parts.filter((p) => undo.added.some((a) => a.id === p.primitiveId))
  const wires = page.wires.filter((w) => undo.after.some((a) => a.id === w.primitiveId))
  return { pageId: page.id, items: structuredClone([...parts, ...wires]) }
}

export function replacement(
  raw: RawCircuit,
  plan: Plan,
  round: number,
  history: ReturnType<typeof additions>[],
) {
  const page = pageOf(raw, plan)
  // 只认撤销记录里仍保持原样的图元，学生改过的也需要确认。
  const owned = (item: Item) =>
    history.some(
      (entry) =>
        entry.pageId === page.id &&
        entry.items.some((a) => a.primitiveId === item.primitiveId && isDeepStrictEqual(a, item)),
    )
  const parts = page.parts.filter((p) => plan.removeParts.includes(p.primitiveId) && !owned(p))
  const wires = page.wires.filter((w) => plan.removeWires.includes(w.primitiveId) && !owned(w))
  if (!parts.length && !wires.length) return
  return {
    key: JSON.stringify([page.id, round, plan.removeParts, plan.removeWires, parts, wires]),
    refs: parts.map((p) => p.designator || p.name || p.primitiveId),
    wires: wires.length,
  }
}

export const keptText = (kept: number) => (kept ? `有 ${kept} 处你后来改过，已保留。` : '')
const drawStartTimeoutMessage = '嘉立创反应太慢，还没开始画，图没有变'

export function isEdaTimeout(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'REQUEST_TIMEOUT' || code === 'TIMEOUT'
}

export async function drawRound<T>(
  editor: DemoEditor<T>,
  raw: RawCircuit,
  round: number,
  plan: Plan,
  signal: AbortSignal,
) {
  const goal = lesson.rounds[round].goal
  let drawn: { raw: RawCircuit; undo: T }
  try {
    drawn = await editor.draw(raw.projectId, plan)
  } catch (e) {
    if (isEdaTimeout(e)) throw Error('嘉立创反应太慢，没能确认画图结果，请看看图再继续。')
    const reason = e instanceof Error ? e.message : ''
    if (reason.includes(drawStartTimeoutMessage)) throw Error(drawStartTimeoutMessage)
    if (/未能恢复|恢复不完整|未完全恢复|回滚失败|无法恢复/.test(reason)) throw Error(reason)
    if (/已切换|切回原理图/.test(reason)) throw Error(reason)
    const mismatch = e as { code?: string; layouts?: PinLayouts }
    if (mismatch?.code === 'PIN_LAYOUT' && mismatch.layouts) return { layouts: mismatch.layouts }
    if (
      ['INVALID_JSON', 'INVALID_ENVELOPE', 'PROCESS_ERROR', 'DISCONNECTED'].includes(
        (e as NodeJS.ErrnoException)?.code ?? '',
      )
    )
      throw Error('没能确认画图结果，请检查原图后再试。')
    throw Error('没画成，图已恢复原样')
  }
  if (drawn.raw.projectId !== raw.projectId) throw Error('工程已切换，示范已中止，请检查原工程。')
  let reason = '没能核对画好的图。'
  try {
    const graph = buildCircuit(drawn.raw)
    const check = checkGoal(goal, graph)
    if (check.status === 'pass') return { ...drawn, graph }
    reason = check.message
  } catch {
    // 返回的图不完整也要撤销。
  }
  signal.throwIfAborted()
  let restored: { raw: RawCircuit; kept: number }
  try {
    restored = await editor.undo([drawn.undo])
    if (restored.raw.projectId !== raw.projectId) throw Error()
  } catch {
    throw Error(`${reason} 没能确认完整恢复，请检查原图。`)
  }
  throw Error(`${reason} 已撤销这次示范。${keptText(restored.kept)}`)
}
