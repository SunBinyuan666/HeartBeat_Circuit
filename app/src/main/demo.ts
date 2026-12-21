import { buildCircuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { reduce, type State } from '../../../backend/src/lesson/engine.ts'
import { checkGoal } from '../../../backend/src/lesson/goals.ts'
import { type Plan, planGoal } from '../../../backend/src/lesson/plan.ts'

export type DemoEditor<T> = {
  practice: (signal: AbortSignal) => Promise<{ projectId: string }>
  draw: (projectId: string, plan: Plan) => Promise<{ raw: RawCircuit; undo: T }>
  undo: (items: T[]) => Promise<{ raw: RawCircuit; kept: number }>
}

// 自动走课只驱动课程引擎，不经过会提问的面板入口。
export function prepare(s: State) {
  if (s.free) s = reduce(s, { type: 'guided' })
  if (s.step === 1) {
    for (const [index, need] of lesson.steps.needs.entries())
      s = reduce(s, { type: 'choose', index, value: need.lesson })
    s = reduce(s, { type: 'next' })
  }
  if (s.step === 2) {
    for (const [index, card] of lesson.steps.modules.entries()) {
      s = reduce(s, { type: 'open', index })
      s = reduce(s, { type: 'choose', index, value: card.answer })
    }
    s = reduce(s, { type: 'next' })
  }
  if (s.phase === 'passed') s = reduce(s, { type: 'next' })
  if (s.step !== 3) return s
  const r = lesson.rounds[s.round]
  s = reduce(s, { type: 'intent', text: r.intents[r.match] })
  s = reduce(s, { type: 'answer', value: r.question.answer })
  return reduce(s, { type: 'draw' })
}

export const keptText = (kept: number) => (kept ? `有 ${kept} 处你后来改过，已保留。` : '')

export async function drawRound<T>(
  editor: DemoEditor<T>,
  raw: RawCircuit,
  round: number,
  signal: AbortSignal,
) {
  const goal = lesson.rounds[round].goal
  const result = planGoal(goal, raw)
  if (!result.ok) throw Error(result.message)
  let drawn: { raw: RawCircuit; undo: T }
  try {
    drawn = await editor.draw(raw.projectId, result.plan)
  } catch (e) {
    const reason = e instanceof Error ? e.message : ''
    if (/未能恢复|恢复不完整|未完全恢复|回滚失败|无法恢复/.test(reason)) throw Error(reason)
    if (/已切换|切回原理图/.test(reason)) throw Error(reason)
    if (
      ['TIMEOUT', 'INVALID_JSON', 'INVALID_ENVELOPE', 'PROCESS_ERROR', 'DISCONNECTED'].includes(
        (e as NodeJS.ErrnoException)?.code ?? '',
      )
    )
      throw Error('没能确认画图结果，请检查原图后再试。')
    throw Error('没画成，图已恢复原样')
  }
  signal.throwIfAborted()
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
  let restored: { raw: RawCircuit; kept: number }
  try {
    restored = await editor.undo([drawn.undo])
    if (restored.raw.projectId !== raw.projectId) throw Error()
  } catch {
    throw Error(`${reason} 没能确认完整恢复，请检查原图。`)
  }
  throw Error(`${reason} 已撤销这次示范。${keptText(restored.kept)}`)
}
