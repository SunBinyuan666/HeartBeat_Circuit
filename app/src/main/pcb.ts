import { join } from 'node:path'
import type { Circuit } from '../../../backend/src/circuit.ts'
import type { Saved } from '../../../backend/src/lesson/protocol.ts'
import {
  bounds,
  distance,
  Fixable,
  H,
  holes,
  placed,
  placement,
  type RawBoard,
  same,
  W,
} from '../../../backend/src/pcb/board.ts'
import { connections, drcIssues, inspect } from '../../../backend/src/pcb/check.ts'
import { orderUrl, produce, quote, verifyFiles } from '../../../backend/src/pcb/files.ts'
import type { Execute, Operation } from '../../../backend/src/pcb/scripts.ts'
import { type PcbAction, type PcbState, type PcbStep, pcbSteps } from '../shared/types'

export type PcbEditor = {
  execute: Execute
  open: (url: string) => Promise<void>
  reveal: (path: string) => void
  produce?: typeof produce
  verify?: typeof verifyFiles
}
type Progress = NonNullable<Saved['pcb']>
export type Request = PcbAction | 'auto' | 'resume'
type Change = { step: PcbStep; before: RawBoard; after: RawBoard }
const key = same
const index = (s: PcbStep) => pcbSteps.indexOf(s)
const saveTip = '还没保存，满意就按 Ctrl+S。'
// 4.1.140 的导入变更会存原理图，DRC 会存 PCB，没有不存盘的接口，所以要先征得同意。
const store = 'store'
const storedTip = '检查时嘉立创已经存过盘。'
const changed = '板子或原理图有变化，请重新检查。'
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function contents(b: RawBoard) {
  return [
    b.parts.length && `${b.parts.length} 个元件`,
    b.outlines.length && '板框',
    b.holes.length && '安装孔',
    (b.tracks.length || b.vias.length) && '走线或过孔',
    b.pours.length && '铺铜',
    b.strings.length && '文字',
    // 元件自带的文字属性不算另外画的内容。
    b.extra.some((e) => !('key' in e)) && '其他图元',
  ]
    .filter(Boolean)
    .join('、')
}
export function pcbLesson(progress: Progress, editor: PcbEditor, projectId: string) {
  const state: PcbState = {
    step: progress.step,
    steps: pcbSteps.map((id) => ({ id, done: false })),
    board: null,
    working: null,
    issues: [],
    message: '',
    failed: false,
    measures: null,
    canRun: progress.step !== 'order',
    undo: null,
    files: null,
    ordered: null,
  }
  const history: Change[] = []
  let checked = '',
    seen = '',
    approved = '',
    unsupported = false
  function select(step: PcbStep) {
    progress.step = state.step = step
    state.issues = []
    state.message = ''
    state.canRun = step !== 'order' && !(step === 'place' && unsupported)
  }
  function invalidate() {
    checked = ''
    state.ordered = state.files = null
    for (const s of state.steps.slice(index('check'))) s.done = false
  }
  function done(until: number) {
    for (const [i, s] of state.steps.entries()) s.done = i < until
  }
  function working(group: string | null = null, refs: string[] = [], i = 1, total = 1) {
    state.working = { step: state.step, group, refs, index: i, total }
  }
  function undoInfo() {
    const last = history.at(-1)
    state.undo = last ? { step: last.step } : null
  }
  async function perform(
    action: Request,
    read: () => Promise<Circuit>,
    notify: () => void,
    signal: AbortSignal,
    allow?: string,
  ) {
    const auto = action === 'auto'
    if (allow === store) progress.stores = true
    const call = async (op: Operation, before?: RawBoard) => {
      signal.throwIfAborted()
      const result = await editor.execute(projectId, op, before, signal)
      return result
    }
    state.message = ''
    state.failed = false
    working()
    notify()
    let graph = await read()
    let raw = (await call({ kind: 'read' })).raw
    signal.throwIfAborted()
    const signature = () =>
      key(raw) +
      JSON.stringify(
        graph.parts.map((p) => [
          p.designator,
          p.name,
          p.value,
          p.lcsc,
          p.pins.map((q) => [q.number, graph.net(q)]),
        ]),
      )
    function review(step = state.step) {
      const result = inspect(graph, raw, step)
      seen = key(raw)
      state.board = result.board
      state.measures = result.measures
      return result
    }
    function failAt(step: PcbStep, issues: PcbState['issues']) {
      invalidate()
      select(step)
      done(index(step))
      state.issues = issues
    }
    function safeToWrite() {
      const items = contents(raw)
      if (items && key(raw) !== approved && key(raw) !== allow) return { items, key: key(raw) }
      approved = key(raw)
    }
    async function edit(op: Operation) {
      const before = raw
      invalidate()
      done(index(state.step))
      raw = (await call(op, before)).raw
      if (key(raw) !== key(before)) {
        history.push({ step: state.step, before, after: raw })
        undoInfo()
        approved = key(raw)
      }
      review()
      signal.throwIfAborted()
      notify()
    }
    async function validate() {
      const report = review()
      if (report.issues.length) {
        failAt(report.first ?? state.step, report.issues)
        return false
      }
      if (index(state.step) >= index('check')) {
        checked = ''
        done(index('check'))
        const before = signature()
        const result = await call({ kind: 'drc' }, raw)
        raw = result.raw
        graph = await read()
        signal.throwIfAborted()
        const latest = review()
        if (before !== signature() || latest.issues.length || !result.violations) {
          failAt(latest.first ?? 'check', latest.issues)
          throw Error(changed)
        }
        const issues = drcIssues(raw, result.violations)
        if (issues.length) {
          failAt('check', issues)
          return false
        }
        checked = signature()
      }
      done(Math.min(index(state.step) + 1, index('order')))
      state.issues = []
      return true
    }
    function requireCheck() {
      const report = review()
      if (!checked || checked !== signature() || report.issues.length) {
        failAt(report.first ?? 'check', report.issues)
        throw Error(changed)
      }
      return report.board
    }
    review()
    if (action === 'undo') {
      const last = history.at(-1)
      if (!last) return
      invalidate()
      select(last.step)
      done(index(state.step))
      while (history.at(-1)?.step === last.step) {
        const entry = history[history.length - 1]
        if (key(raw) !== key(entry.after)) {
          history.length = 0
          undoInfo()
          throw Error('板子后来改过，已保留这些改动，未继续撤销。请重新检查。')
        }
        raw = (await call({ kind: 'undo', target: entry.before }, raw)).raw
        signal.throwIfAborted()
        history.pop()
        undoInfo()
        review()
        if (key(raw) !== key(entry.before)) {
          history.length = 0
          undoInfo()
          throw Error('未能确认撤销结果，请检查板子。')
        }
        approved = key(raw)
      }
      state.message = `已撤销这一步。${saveTip}`
      return
    }
    if (action === 'resume') {
      if (checked && checked !== signature()) {
        const report = review()
        failAt(report.first ?? 'check', report.issues)
        state.message = changed
        return
      }
      if (state.step === 'board' && !contents(raw)) {
        done(0)
        state.issues = []
        return
      }
      // 用户没点过同意，切回来时只看不查，免得悄悄存盘。
      if (!progress.stores && index(state.step) >= index('check')) {
        const report = review()
        failAt(report.first ?? 'check', report.issues)
        return
      }
      await validate()
      return
    }
    if (action === 'export' || action === 'folder' || action === 'orderCn' || action === 'orderGlobal') {
      if (state.step !== 'order') return
      requireCheck()
      if (action === 'export') {
        const result = await call({ kind: 'export' }, raw)
        raw = result.raw
        graph = await read()
        signal.throwIfAborted()
        const board = requireCheck()
        if (!result.files || !result.path)
          throw Error('没有读到生产文件或本地工程路径，请打开本地练习工程。')
        const output = (editor.produce ?? produce)(result.path, result.files, board, progress.hashes)
        progress.hashes = output.hashes
        state.files = output.files
        state.ordered = null
        done(index('order'))
        return
      }
      const dir = state.files?.dir
      if (!dir || !(editor.verify ?? verifyFiles)(dir, progress.hashes ?? []))
        throw Error('请先重新生成生产文件。')
      const zip = join(dir, 'Gerber.zip')
      if (action === 'folder') return editor.reveal(zip)
      const cn = action === 'orderCn'
      state.ordered = null
      done(index('order'))
      const url = cn ? orderUrl((await call({ kind: 'orderCn' }, raw)).url) : quote
      signal.throwIfAborted()
      await editor.open(url)
      signal.throwIfAborted()
      if (!cn) editor.reveal(zip)
      state.ordered = cn ? 'cn' : 'global'
      done(pcbSteps.length)
      return
    }
    if (action === 'next') {
      if (state.step === 'order' || !state.steps[index(state.step)].done) return
      if (state.step === 'check') requireCheck()
      else if (!(await validate())) return
      select(pcbSteps[index(state.step) + 1])
      return
    }
    if (action === 'check') {
      if (state.step === 'order') {
        requireCheck()
        return
      }
      const checking = state.step === 'check'
      if (checking && !progress.stores) return { items: '', key: store }
      if (await validate()) state.message = `这一步检查通过。${checking ? storedTip : saveTip}`
      return
    }
    if (state.step === 'order') return
    for (;;) {
      signal.throwIfAborted()
      const step = state.step
      working()
      notify()
      const report = review()
      if (report.first && index(report.first) < index(step)) {
        failAt(report.first, report.issues)
        state.message =
          report.first === 'board'
            ? '与原理图不一致，请重新导入，已摆好的位置会保留。'
            : '前面的步骤有变化，请先检查。'
        return
      }
      if (
        !progress.stores &&
        (step === 'check' || (step === 'board' && connections(graph, raw).length > 0))
      )
        return { items: '', key: store }
      if (step !== 'check' && report.issues.length) {
        const ask = safeToWrite()
        if (ask) return ask
        const b = bounds(raw)
        const standard =
          Math.abs(b.left) < 1 &&
          Math.abs(b.top) < 1 &&
          Math.abs(b.width - W) < 1 &&
          Math.abs(b.height - H) < 1
        if (step === 'board') {
          const importParts = connections(graph, raw).length > 0
          const removed = raw.parts.filter((p) => !graph.parts.some((q) => q.designator === p.ref))
          const owned = (p: RawBoard['parts'][number]) =>
            history.some(
              (entry) =>
                entry.step === 'board' &&
                !entry.before.parts.some((q) => q.id === p.id) &&
                entry.after.parts.some((q) => q.id === p.id),
            ) && key(raw) === key(history[history.length - 1].after)
          if (removed.some((p) => !owned(p)))
            throw Error('PCB 上有原理图里没有的元件，为避免删除，请手工核对并导入。')
          const missing =
            standard && raw.holes.length < 4
              ? holes
                  .filter((h) => !raw.holes.some((q) => distance(h, q) < 1))
                  .slice(0, 4 - raw.holes.length)
              : []
          if (!importParts && raw.outlines.length && !missing.length)
            throw Error('请手工补齐板框和安装孔，再检查。')
          const old = raw.parts.filter((p) => !removed.includes(p))
          await edit({
            kind: 'board',
            importParts,
            frame: !raw.outlines.length,
            holes: missing,
            keep: old.map((p) => p.id),
          })
          unsupported = false
          if (
            old.some(
              (p) => !raw.parts.some((q) => q.ref === p.ref && distance(q, p) < 1 && q.rot === p.rot),
            )
          )
            throw Error('重新导入后有元件位置发生变化，请检查板子。')
          if (missing.some((h) => !raw.holes.some((q) => distance(h, q) < 1 && Math.abs(q.d - h.d) < 1)))
            throw Error('安装孔没有全部读到，请检查板子。')
        } else if (step === 'place') {
          if (raw.tracks.length || raw.vias.length)
            throw Error('已有走线，请手工调整元件，避免移动时拉断连线。')
          let groups: ReturnType<typeof placement>
          try {
            groups = placement(graph, raw)
          } catch (e) {
            // 解锁、翻面或手工摆好后可以接着做，只有整块板不适用时才停用按钮。
            if (!(e instanceof Fixable)) {
              unsupported = true
              state.canRun = false
            }
            throw e
          }
          for (const [i, { group, moves }] of groups.entries()) {
            signal.throwIfAborted()
            if (moves.every((m) => placed(raw, m))) continue
            working(
              group,
              moves.map((m) => m.ref),
              i + 1,
              groups.length,
            )
            notify()
            await edit({ kind: 'place', moves })
            if (!moves.every((m) => placed(raw, m)))
              throw Error(
                `元件、丝印位号或引脚文字回读不符，请检查 ${moves.map((m) => m.ref).join('、')}`,
              )
            await delay(900)
          }
          const end = await call({ kind: 'locate', refs: [] })
          if (key(end.raw) !== key(raw)) throw Error(changed)
        } else if (step === 'route') {
          if (raw.tracks.length || raw.vias.length)
            throw Error('已有走线，已保留。请继续手工布线后检查。')
          await edit({ kind: 'route' })
        } else {
          if (!standard) throw Error('板框与点灯板尺寸不同，请手工铺铜后检查。')
          await edit({ kind: 'pour' })
        }
        graph = await read()
      }
      signal.throwIfAborted()
      if (!(await validate())) return
      if (!auto) {
        state.message = `这一步已核对。${step === 'check' ? storedTip : saveTip}`
        return
      }
      select(pcbSteps[index(step) + 1])
      notify()
      if (step === 'check') break
      await delay(350)
    }
    state.message = `检查通过。${storedTip}生产文件和下单由你决定。`
  }
  // 用户在嘉立创里拖动元件时，面板立刻跟着变。只更新画面和进度，不查规则，免得悄悄存盘。
  function observe(graph: Circuit, raw: RawBoard, quiet = false) {
    if (!state.board || key(raw) === seen) return false
    seen = key(raw)
    const { board, measures, issues, first } = inspect(graph, raw, state.step)
    state.board = board
    state.measures = measures
    if (quiet) return true
    const late = index(state.step) >= index('check')
    state.message = ''
    state.failed = false
    invalidate()
    if (late) {
      const step = first ?? 'check'
      select(step)
      done(index(step))
      state.message = changed
      state.issues = issues
    } else {
      done(index(state.step) + (issues.length ? 0 : 1))
      // 还没点过检查时不急着挑错，已经列出来的问题随改随减。
      if (state.issues.length) state.issues = issues
    }
    return true
  }
  return {
    state,
    progress,
    perform,
    observe,
    locate: (refs: string[]) => editor.execute(projectId, { kind: 'locate', refs }),
  }
}
