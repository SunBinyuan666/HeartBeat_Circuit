import { constants, copyFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCircuit, type Circuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { drcIssues, type EdaAdapter, type Undo } from '../../../backend/src/eda/adapter.ts'
import type { Watch } from '../../../backend/src/eda/watch.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import {
  ahead,
  answerHistory,
  checked,
  drawing,
  initial,
  reduce,
  refreshFree,
  view,
} from '../../../backend/src/lesson/engine.ts'
import { type PinLayouts, planGoal } from '../../../backend/src/lesson/plan.ts'
import { command, type Saved, saved } from '../../../backend/src/lesson/protocol.ts'
import { type Goal, sketch } from '../../../backend/src/lesson/sketch.ts'
import type { RawBoard } from '../../../backend/src/pcb/board.ts'
import { pcbActions } from '../../../backend/src/pcb/types.ts'
import { type Cache, runRules } from '../../../backend/src/rules.ts'
import { type DemoAction, type EdaStatus, type Settings, type Way, ways } from '../shared/types'
import {
  additions,
  type DemoEditor,
  drawingInfo,
  drawRound,
  isEdaTimeout,
  keptText,
  replacement,
  type UndoIds,
} from './demo'
import { pcbLesson, type Request } from './pcb'

const demoCommand = command.pick({ revision: true })
const saveTip = '图还没保存，满意就按 Ctrl+S'
const stopped = `已停止自动演示。${saveTip}`
type Job = {
  kind: 'demo' | 'auto' | 'undo' | 'opening' | 'pcb'
  since: number
  at?: number
  abort: AbortController
  stopping: '' | 'pause' | 'stop'
  drawing: ReturnType<typeof drawingInfo> | null
  target?: string
  way?: Way
  session?: Session
}
type Asking =
  | { kind: 'pcb'; items: string }
  | { kind: 'store' }
  | { kind: 'write'; project: string }
  | { kind: 'replace'; refs: string[]; wires: number; title: string }
type Course = Saved['state']
type Session = { auto: boolean; before: Course; retryRound?: number }

export function storage(dir: string) {
  const file = join(dir, 'lesson.json')
  let backup = false
  return {
    load(): Saved | null {
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        return null
      }
      try {
        const input = JSON.parse(raw)
        const data = saved.parse(input)
        backup = input.version !== 3
        return data
      } catch {
        renameSync(file, join(dir, 'lesson.bad.json'))
        return null
      }
    },
    save(data: Saved) {
      if (backup) {
        try {
          copyFileSync(file, join(dir, 'lesson.v2.json'), constants.COPYFILE_EXCL)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
        backup = false
      }
      writeFileSync(`${file}.tmp`, JSON.stringify(data))
      renameSync(`${file}.tmp`, file)
    },
  }
}

export function controller<T extends UndoIds = Undo>(
  store: ReturnType<typeof storage>,
  read: () => Promise<RawCircuit>,
  publish: () => void,
  now = Date.now,
  drc?: EdaAdapter['runDrc'],
  editor?: DemoEditor<T>,
  focus?: EdaAdapter['locate'],
) {
  let data = store.load()
  if (data?.state.phase === 'check') data.state.phase = 'draw'
  let courseId = 0
  let active = false,
    confirming = false,
    revision = 0,
    error = ''
  let projectId: string | null = null,
    projectName = ''
  let interval: Settings['interval'] = '60'
  let nextCheckAt: number | null = null,
    deadline = 0,
    startedAt = 0,
    queued = false
  let generation = 0
  let checking = false
  let cache: Cache | undefined
  let circuit: Circuit | undefined
  let board: ReturnType<typeof pcbLesson> | undefined
  let pcbPaused = false
  let documentType: number | null | undefined
  let ownWay = data?.state.free || data?.pcb?.way === 'self'
  function initBoard() {
    if (!editor?.pcb || data?.state.step !== 8 || !matches()) return
    data.pcb ??= { step: 'board', way: ownWay ? 'self' : 'together' }
    if (data.pcb.way === 'auto') data.pcb.way = 'together'
    if (practiced) data.pcb.stores = true
    board = pcbLesson(data.pcb, editor.pcb, data.projectId)
    return board
  }
  let diagram = sketch(undefined)
  let resolved: string[] = []
  let location: { message: string; ref?: string } | undefined
  let pending: Promise<unknown> | undefined
  // 读图、定位和示范共用一个队列，超时的旧请求退出后才允许下一次操作。
  function serial<R>(task: () => Promise<R>): Promise<R> {
    const id = generation
    const start = () => {
      if (id !== generation) throw Error('请求已过期')
      return task()
    }
    const run = pending ? pending.then(start, start) : start()
    pending = run
    const clear = () => {
      if (pending === run) pending = undefined
    }
    run.then(clear, clear)
    return run
  }
  function show(graph?: Circuit) {
    location = undefined
    if (circuit === graph) return
    circuit = graph
    diagram = sketch(graph)
    resolved = []
  }
  let reconcile = false
  let interrupted: Goal | undefined
  function align(state: Course) {
    if (state.free) return refreshFree(state, diagram.goals)
    if (
      !lesson.rounds
        .slice(0, state.completed.length)
        .some((r) => diagram.goals[r.goal].status !== 'pass')
    )
      return state
    const free = refreshFree({ ...state, step: 3, report: null }, diagram.goals)
    return reduce(free, { type: 'guided' })
  }
  function resumeView() {
    if (initBoard()) return void runPcb('resume')
    if (data?.state.step === 4 && matches()) void scan()
    else preview()
  }
  function preview(refresh = false) {
    const id = generation
    queueMicrotask(async () => {
      if (id !== generation || !active || !matches() || (!refresh && circuit) || job || checking) return
      try {
        const raw = await serial(read)
        if (id !== generation || job || raw.projectId !== data?.projectId) return
        const graph = buildCircuit(raw)
        show(graph)
        if (data.state.free || reconcile) {
          reconcile = false
          data.state = align(data.state)
          if (
            interrupted &&
            lesson.rounds[data.state.round].goal === interrupted &&
            diagram.goals[interrupted].status === 'pass'
          )
            data.state = reduce(data.state, { type: 'demoed', round: data.state.round }, diagram.goals)
          interrupted = undefined
          conclusion = data.state.message
          update(true)
          if (data.state.step === 4) void scan()
          return
        }
        // 只更新旧报告在图上的标记，DRC 问题等正式复检再消除。
        if (data.state.report?.issues.length && data.state.step >= 6) {
          const { issues } = runRules(graph, cache)
          resolved = data.state.report.issues
            .filter((i) => i.rule !== 'DRC' && !issues.some((current) => current.id === i.id))
            .map((i) => i.id)
        }
        publish()
      } catch {
        // 预览失败时保持虚线，等学生主动检查。
      }
    })
  }
  let conclusion = data?.state.message ?? ''
  let scanError = ''
  let notice = ''
  let job: Job | undefined
  let paused: Session | undefined
  let question: { asking: Asking; session: Session; key?: string; pcb?: Request } | undefined
  let writable = false
  // 练习工程是面板自己建的，方案页写明了会存盘，不用再问。
  let practiced = false
  const layouts: PinLayouts = {}
  const history: {
    session: Session
    before: Course
    title: string
    item: T
    added: ReturnType<typeof additions>
  }[] = []
  const matches = () => !!projectId && projectId === data?.projectId
  const enabled = () =>
    !job && !question && !paused && active && matches() && data && drawing(data.state)
  function material() {
    return !job && active && matches() && data
      ? {
          projectId: data.projectId,
          state: data.state,
          circuit,
          conclusion,
          checking,
          ...(board && { pcb: board.state }),
        }
      : null
  }
  function schedule() {
    nextCheckAt = enabled() && interval !== 'save' ? startedAt + Number(interval) * 1000 : null
  }
  function update(reset = false) {
    revision++
    if (reset) {
      startedAt = now()
      schedule()
    }
    if (data) {
      try {
        store.save(data)
        error = ''
      } catch {
        error = '进度保存失败，请检查目录权限。'
      }
    }
    publish()
  }
  function target(goal: Goal) {
    const result = diagram.goals[goal]
    if (result.status === 'problem' && result.primitiveIds.length) return result.id
    const slot = Object.entries(diagram.parts).find(([, p]) => p.goal === goal && p.present)
    return slot?.[0] ?? (diagram.parts.U1.present ? 'U1' : undefined)
  }
  function zoomAll() {
    if (!focus) return
    const chip = diagram.parts.U1.ids[0] ?? circuit?.parts[0]?.primitiveId
    const page = chip && circuit?.pageOf(chip)?.id
    return serial(() => focus([], page, true)).catch(() => ({ located: false }))
  }
  async function locate(key: string) {
    if (key.startsWith('pcb:') && board && active && matches() && !job && !checking) {
      const target = board,
        ref = key.slice(4)
      if (ref !== 'all' && !target.state.board?.parts.some((p) => p.ref === ref)) return
      try {
        await serial(() => target.locate(ref === 'all' ? [] : [ref]))
        if (target === board) location = undefined
      } catch {
        if (target === board) location = { message: `没能定位，请在 PCB 页查找 ${ref}`, ref }
      }
      publish()
      return
    }
    if (!active || !matches() || !circuit || !focus || job || checking || data?.state.phase === 'check')
      return
    if (key === 'all') {
      await zoomAll()
      return
    }
    const goal = lesson.rounds.find((r) => key === `goal:${r.goal}`)?.goal
    const members = Object.values(diagram.parts)
      .filter((p) => p.goal === goal)
      .flatMap((p) => p.ids)
    const slot = Object.entries(diagram.parts).find(([name]) => name === key)?.[1]
    const issue = data?.state.report?.issues.find((i) => i.id === key)
    const problem = Object.values(diagram.goals).find((r) => r.status === 'problem' && r.id === key)
    const ids = goal
      ? members.length
        ? members
        : diagram.parts.U1.ids
      : (slot?.ids ?? issue?.primitiveIds ?? (problem?.status === 'problem' ? problem.primitiveIds : []))
    if (!ids.length) return
    const graph = circuit
    const page = ids.map(graph.pageOf).find(Boolean)
    const local = ids.filter((id) => graph.pageOf(id) === page)
    const ref =
      page?.parts.find((p) => local.includes(p.primitiveId))?.designator ??
      slot?.ref ??
      (diagram.parts.U1.present ? diagram.parts.U1.ref : undefined)
    const id = generation
    const result = page
      ? await serial(() => focus(local, page.id)).catch(() => ({ located: false, missing: false }))
      : { located: false, missing: true }
    if (id !== generation || job || graph !== circuit) return
    location = result.located
      ? undefined
      : result.missing
        ? { message: '图上已经没有它了，先点「帮我看看」刷新' }
        : {
            message: ref
              ? `没能定位，试试在嘉立创里按 Ctrl+F 搜 ${ref}`
              : '没能定位，请在嘉立创里查看连线',
            ref,
          }
    publish()
  }
  function snapshot() {
    const current = view(data?.state ?? initial())
    // 找问题之后由问题清单说明，不再重复提示。
    const lost =
      active && circuit && current.step === 3 && !current.free
        ? lesson.rounds
            .slice(0, current.completed.length)
            .filter(({ goal }) => diagram.goals[goal].status !== 'pass')
        : []
    const last = history.at(-1)
    const way: Way = job?.kind === 'auto' || paused ? 'auto' : current.free ? 'self' : 'together'
    return {
      nextCheckAt,
      lesson: {
        pcb: board?.state ?? null,
        revision,
        courseId,
        checklist: current.free
          ? lesson.rounds.map(({ title, goal }) => ({ title, status: diagram.goals[goal].status }))
          : [],
        sketch: diagram,
        resolved,
        location,
        lost: lost.map((r) => r.title),
        lostTargets: lost.map((r) => target(r.goal)),
        confirming,
        error: [error, scanError].filter(Boolean).join(' '),
        notice,
        way: board?.progress.way ?? way,
        paused: !!paused || pcbPaused,
        asking: question?.asking ?? null,
        busy: job && { kind: job.kind, since: job.since, stopping: job.stopping, drawing: job.drawing },
        undo:
          last && matches()
            ? { title: last.title, count: history.filter((h) => h.session === last.session).length }
            : null,
        checking,
        report: current.report,
        project: data?.projectName,
        hasProgress: !!data,
        mismatch: active && !!projectId && !matches(),
        current: active ? current : null,
        completed: current.completed,
        archive: current.archive,
      },
    }
  }
  function connect(status: EdaStatus) {
    const id = status.kind === 'connected' ? status.projectId : null
    const previous = documentType
    documentType = status.kind === 'connected' ? status.documentType : null
    projectName = status.kind === 'connected' ? (status.project ?? id ?? '') : ''
    if (id === projectId) {
      if (previous === 1 && documentType === 3 && board && !job && !question && !pcbPaused)
        void runPcb('resume')
      return
    }
    board = undefined
    pcbPaused = false
    show()
    checking = false
    paused = question = undefined
    cache = undefined
    if (job && job.kind !== 'opening') {
      if (job.kind === 'undo' || job.drawing) {
        reconcile = true
        interrupted = job.drawing?.goal
      }
      job.abort.abort()
      job = undefined
      notice = '工程已切换或断开，操作已中止，请检查原工程。'
    } else if (id && data?.projectId !== id) notice = ''
    scanError = ''
    projectId = id
    generation++
    queued = false
    if (job?.kind === 'opening') {
      opened()
      return
    }
    if (active && matches()) resumeView()
    if (data?.state.phase === 'check') {
      data.state.phase = data.state.count >= 3 ? 'help' : 'draw'
      update(true)
    } else {
      revision++
      startedAt = now()
      schedule()
      publish()
    }
  }
  function setInterval(value: Settings['interval']) {
    if (interval === value) return
    interval = value
    startedAt = now()
    schedule()
    publish()
  }
  function complete(id: number, parts: RawCircuit | null, quiet: boolean) {
    if (id !== generation || !data || data.state.phase !== 'check') return
    const { round, token } = data.state
    const graph = parts?.projectId === data.projectId ? buildCircuit(parts) : null
    if (graph) show(graph)
    const result = graph ? diagram.goals[lesson.rounds[round].goal] : null
    data.state = reduce(data.state, { type: 'result', round, token, result, quiet }, diagram.goals)
    if (graph) conclusion = data.state.message
    const again = queued
    queued = false
    schedule()
    update()
    if (again) trigger()
  }
  function trigger(quiet = false) {
    if (job || paused || question || !active || !matches() || !data) return
    if (data.state.phase === 'check') {
      queued = true
      return
    }
    if (!drawing(data.state)) return
    const { round, token } = data.state
    data.state = reduce(data.state, { type: 'check', round, token: token + 1 })
    const id = ++generation
    deadline = now() + 15000
    update(true)
    serial(read)
      .then((parts) => complete(id, now() >= deadline ? null : parts, quiet))
      .catch(() => complete(id, null, false))
  }
  function startJob(kind: Job['kind']) {
    generation++
    location = undefined
    scanError = notice = ''
    queued = false
    const run: Job = {
      kind,
      since: now(),
      abort: new AbortController(),
      stopping: '',
      drawing: null,
    }
    job = run
    return run
  }
  function finish(message = '', failure = '') {
    job?.abort.abort()
    job = undefined
    notice = message
    scanError = failure
    update(true)
  }
  function resetCourse(id: string, mode: Way, made = false) {
    practiced = made
    ownWay = mode === 'self'
    board = undefined
    courseId++
    history.length = 0
    cache = undefined
    show()
    conclusion = notice = scanError = ''
    data = { version: 3, projectId: id, projectName, state: initial() }
    reconcile = false
    active = writable = true
    confirming = false
    job = undefined
    if (mode === 'auto') return void runDemo({ auto: true, before: data.state })
    if (mode === 'self') data.state = refreshFree(data.state, diagram.goals)
    update(true)
    preview()
  }
  function opened() {
    if (job?.kind !== 'opening') return
    if (now() - job.since >= 75000) return finish('', '打开嘉立创超时，请切到练习工程窗口或重新尝试。')
    if (!projectId || job.target !== projectId || !job.way) return
    resetCourse(projectId, job.way, true)
  }
  async function practice(mode: Way) {
    if (!editor) return
    const run = startJob('opening')
    run.way = mode
    update(true)
    try {
      const result = await editor.practice(run.abort.signal)
      if (job !== run) return
      run.target = result.projectId
      opened()
    } catch {
      if (job === run)
        finish(
          '',
          '没能打开练习工程。嘉立创卡住时先把它关掉，再试一次。还不行就检查文档目录能不能写入。',
        )
    }
  }
  function begin(input: unknown) {
    if (
      active ||
      job ||
      (data && !confirming) ||
      !input ||
      typeof input !== 'object' ||
      !('way' in input) ||
      !('target' in input)
    )
      return
    const { way, target, ...rest } = input
    const mode = ways.find((w) => w === way)
    if (!mode || demoCommand.safeParse(rest).data?.revision !== revision) return
    if (target === 'practice') void practice(mode)
    else if (target === 'current' && projectId) resetCourse(projectId, mode)
  }
  function leaveAuto(mode?: Way) {
    if (data?.state.free && mode !== 'self') data.state = reduce(data.state, { type: 'guided' })
  }
  function halt(run: Job, session: Session) {
    paused = run.stopping === 'pause' ? session : undefined
    if (!paused) leaveAuto(run.way)
    finish(paused ? '已暂停自动画。' : stopped)
    if (run.way === 'self') void enter('free')
  }
  function stop(action: 'stop' | 'pause', mode?: Way) {
    if (job?.kind === 'pcb') {
      job.stopping = action
      job.way = mode
      job.abort.abort()
      revision++
      publish()
      return
    }
    if (job?.kind === 'opening' && action === 'stop') return finish('已停止等待嘉立创。')
    if (job?.kind !== 'auto' || !job.session) return
    job.stopping = action
    job.way = mode
    if (job.drawing || checking) {
      revision++
      publish()
      return
    }
    generation++
    halt(job, job.session)
  }
  function way(input: unknown) {
    if (!active || !matches() || !data || !input || typeof input !== 'object' || !('way' in input))
      return
    const { way, ...rest } = input
    const mode = ways.find((w) => w === way)
    if (!mode || demoCommand.safeParse(rest).data?.revision !== revision) return
    if (board && !question) {
      if (job) return mode !== 'auto' ? stop('stop', mode) : undefined
      pcbPaused = false
      board.progress.way = mode
      if (mode === 'auto') return void runPcb('auto')
      return finish()
    }
    if (job?.kind === 'auto') {
      if (mode !== 'auto') stop('stop', mode)
      return
    }
    if (job || question || data.state.step === 8) return
    if (checking || data.state.phase === 'check') {
      if (data.state.step !== 3) return
      generation++
      queued = checking = false
      if (data.state.phase === 'check')
        data.state = { ...data.state, phase: data.state.count >= 3 ? 'help' : 'draw' }
      update(true)
    }
    const session = paused
    paused = undefined
    if (mode === 'auto' && data.state.step === 4) return void scan()
    if (mode === 'auto') return void runDemo(session ?? { auto: true, before: data.state })
    if (mode === 'self' && !data.state.free && [3, 6].includes(data.state.step))
      return void enter('free')
    if (mode === 'together' && data.state.free) return void enter('guided')
    if (session) finish()
  }
  async function runDemo(session: Session, approved?: string) {
    if (!editor || !data || !matches()) return
    const { auto } = session
    const owner = data
    const run = startJob(auto ? 'auto' : 'demo')
    run.session = session
    if (!writable) {
      question = { asking: { kind: 'write', project: projectName || data.projectName }, session }
      return finish()
    }
    update(true)
    try {
      while (job === run) {
        if (auto && !data.state.free && data.state.round === 7 && data.state.phase === 'passed') {
          data.state = reduce(data.state, { type: 'next' })
          update()
          return void scan()
        }
        const raw = await serial(read).catch(() => {
          throw Error('没读到图，请切回原理图页再试。')
        })
        if (job !== run) return
        if (raw.projectId !== data.projectId) throw Error('工程已切换，示范已中止。')
        show(buildCircuit(raw))
        if (auto) {
          data.state = align(data.state)
          reconcile = false
          interrupted = undefined
          if (data.state.step === 6) return void scan()
          if (data.state.free) data.state = reduce(data.state, { type: 'guided' })
          if (data.state.phase === 'passed') {
            if (data.state.round === 7) continue
            data.state = reduce(data.state, { type: 'next' })
          }
        }
        const before = data.state
        if (!drawing(data.state)) return finish('', '请先进入画图阶段。')
        const { round } = data.state
        const { goal, title } = lesson.rounds[round]
        if (diagram.goals[goal].status === 'pass') {
          data.state = data.state.free ? refreshFree(data.state, diagram.goals) : ahead(data.state)
          conclusion = data.state.message
          if (auto) continue
          return finish()
        }
        const result = planGoal(goal, raw, layouts)
        if (!result.ok) throw Error(result.message)
        const { plan } = result
        const replace = replacement(
          raw,
          plan,
          round,
          history.map((h) => h.added),
        )
        if (replace && replace.key !== approved) {
          const { key, refs, wires } = replace
          question = { asking: { kind: 'replace', refs, wires, title }, key, session }
          return finish()
        }
        approved = undefined
        run.since = now()
        run.drawing = drawingInfo(raw, plan, round)
        update(true)
        const drawn = await serial(() => drawRound(editor, raw, round, plan, run.abort.signal))
        // 断线不能撤回已发出的写入。只在原课程仍绑定原工程时接收已核对的撤销记录。
        if (owner !== data) return
        run.drawing = null
        if (drawn.layouts) {
          if (job !== run) return
          Object.assign(layouts, drawn.layouts)
          if (session.retryRound === round)
            throw Error('器件库的引脚仍与计划不一致，暂时画不了这一步，图已恢复原样。')
          // 确认替换和暂停后会重新进入 runDemo，重试次数跟随本次示范。
          session.retryRound = round
          if (run.stopping) return halt(run, session)
          continue
        }
        session.retryRound = undefined
        history.push({
          before,
          session,
          title,
          item: drawn.undo,
          added: additions(drawn.raw, plan, drawn.undo),
        })
        if (job !== run) return
        show(drawn.graph)
        data.state = reduce(data.state, { type: 'demoed', round }, diagram.goals)
        conclusion = data.state.message
        if (!auto) return finish(saveTip)
        if (run.stopping) return halt(run, session)
        update()
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    } catch (e) {
      if (job === run)
        finish(
          history.at(-1)?.session === session ? saveTip : '',
          e instanceof Error ? e.message : '示范失败，请再试一次。',
        )
    }
  }
  async function undo(all: boolean) {
    const last = history.at(-1)
    if (!editor || !data || !last) return
    const entries = all ? history.filter((h) => h.session === last.session) : [last]
    const before = all ? last.session.before : last.before
    const owner = data
    const run = startJob('undo')
    update(true)
    try {
      const { raw, kept } = await serial(() => editor.undo(entries.map((h) => h.item)))
      if (owner !== data) return
      if (raw.projectId !== data.projectId) throw Error()
      history.splice(-entries.length)
      if (job !== run) return
      board = undefined
      delete data.pcb
      show(buildCircuit(raw))
      const restored = { ...before, ...answerHistory(data.state) }
      data.state = align(restored)
      conclusion = data.state.message
      cache = undefined
      finish(`已撤销。${keptText(kept)}`)
    } catch (e) {
      if (job !== run) return
      finish(
        '',
        isEdaTimeout(e)
          ? '嘉立创反应太慢，没能确认撤销结果，请看看图再继续。'
          : '撤销未完成，请检查原图后重试。',
      )
    }
  }
  function demo(action: DemoAction, input: unknown) {
    if (demoCommand.safeParse(input).data?.revision !== revision) return
    if (action === 'pause' || action === 'stop') {
      if (action === 'stop' && board && (pcbPaused || question?.pcb)) {
        pcbPaused = false
        question = undefined
        board.progress.way = 'together'
        board.state.message = stopped
        return finish(stopped)
      }
      if (action === 'stop' && (paused || question)) {
        leaveAuto()
        paused = question = undefined
        return finish(stopped)
      }
      return stop(action)
    }
    if (job || checking || data?.state.phase === 'check' || !active || !data || !matches()) return
    if (question) {
      if (action !== 'allow' && action !== 'deny') return
      const { asking, session, key, pcb } = question
      question = undefined
      if (pcb && board) {
        if (action === 'allow') return void runPcb(pcb, key)
        if (board.progress.way === 'auto') board.progress.way = 'together'
        board.state.message = `已停下，没有${asking.kind === 'store' ? '存盘' : '写入电路板'}。`
        return finish(board.state.message)
      }
      if (action === 'deny') return finish('已停下，这一步没有画。')
      writable = true
      return void runDemo(session, key)
    }
    if (action === 'undoAll' || action === 'undoLast') {
      paused = undefined
      void undo(action === 'undoAll')
    }
  }
  function fail(message: string) {
    generation++
    checking = false
    if (job?.kind === 'auto') return finish(saveTip, message)
    scanError = message
    schedule()
    revision++
    publish()
  }
  async function scan() {
    if (!data || checking) return
    checking = true
    scanError = notice = ''
    const id = ++generation
    deadline = now() + 15000
    revision++
    publish()
    try {
      const raw = await serial(read)
      if (id !== generation) return
      if (!drc || raw.projectId !== data.projectId) throw Error()
      const graph = buildCircuit(raw)
      show(graph)
      const result = runRules(graph, cache)
      const extra = drcIssues(await serial(drc), result.issues)
      if (id !== generation) return
      if (now() >= deadline) return fail('检查超时，请再试一次。')
      cache = result.cache
      data.state = checked(data.state, {
        at: now(),
        warnings: extra.warnings,
        issues: [...result.issues, ...extra.issues],
      })
      checking = false
      if (data.state.step === 8) {
        const target = initBoard()
        if (target && job?.kind === 'auto') {
          if (job.stopping) {
            pcbPaused = job.stopping === 'pause'
            target.progress.way = pcbPaused ? 'auto' : (job.way ?? 'together')
            return finish(pcbPaused ? '已暂停自动画。' : stopped)
          }
          return void runPcb('auto')
        }
        void zoomAll()
      }
      if (job?.kind === 'auto')
        return finish(
          data.state.step === 6 ? `整图检查发现问题，自动演示已停下，请逐项查看。${saveTip}` : saveTip,
        )
      update()
    } catch (e) {
      if (id === generation)
        fail(
          (e as NodeJS.ErrnoException)?.code === 'NEED_SCHEMATIC'
            ? '先切回原理图页，再点一次'
            : '检查失败，请确认工程后再试。',
        )
    }
  }
  function tick() {
    if (job?.kind === 'pcb' && now() - (job.at ?? job.since) >= 150000) {
      if (board) {
        board.state.working = null
        board.state.failed = true
        board.state.message = '嘉立创操作超时，无法确认结果，请检查电路板。'
        if (board.progress.way === 'auto') board.progress.way = 'together'
      }
      generation++
      return finish('', board?.state.message)
    }
    if (job?.kind === 'opening') return opened()
    if (checking && now() >= deadline) return fail('检查超时，请再试一次。')
    if (data?.state.phase === 'check' && now() >= deadline) complete(generation, null, false)
    else if (nextCheckAt !== null && now() >= nextCheckAt) trigger(true)
  }
  async function enter(type: 'free' | 'guided') {
    if (!data) return
    const id = ++generation
    checking = true
    nextCheckAt = null
    deadline = now() + 15000
    scanError = notice = ''
    revision++
    publish()
    try {
      const raw = await serial(read)
      if (id !== generation) return
      if (raw.projectId !== data.projectId || now() >= deadline) throw Error()
      show(buildCircuit(raw))
      data.state = reduce(data.state, { type }, diagram.goals)
      ownWay = data.state.free
      conclusion = data.state.message
      checking = false
      update(true)
    } catch {
      if (id === generation) fail('没读到图，请切回原理图页再试。')
    }
  }
  function dispatch(input: unknown) {
    const event = command.safeParse(input).data
    if (!event) return
    const e = event.action
    if (
      event.revision !== revision &&
      !(e.type === 'manual' && data?.state.phase === 'check' && event.revision === revision - 1)
    )
      return
    if (active && data && e.type === 'answer') {
      const next = reduce(data.state, e)
      if (next !== data.state) {
        data.state = next
        update()
      }
      return
    }
    if (job || question) return
    if (!active) {
      if (e.type === 'restart' && data && !confirming) confirming = true
      else if (e.type === 'cancel' && confirming) confirming = false
      else if (e.type === 'resume' && data && !confirming) active = true
      else return
      update(true)
      if (e.type === 'resume') resumeView()
      return
    }
    if (!data || !projectId) return
    if (!matches()) {
      if (e.type === 'bind') {
        writable = false
        reconcile = true
        history.length = 0
        cache = undefined
        conclusion = ''
        show()
        if (data.state.step >= 4) data.state = { ...data.state, report: null, step: 4, message: '' }
        interrupted = undefined
        data = { ...data, projectId, projectName }
        delete data.pcb
        preview()
        update(true)
      }
      return
    }
    if (checking) return
    if (paused) {
      paused = undefined
      update(true)
    }
    if ((e.type === 'scan' && data.state.step === 4) || (e.type === 'review' && data.state.step === 6))
      return void scan()
    if (e.type === 'free' || e.type === 'guided') {
      if (reduce(data.state, e, diagram.goals) !== data.state) void enter(e.type)
      return
    }
    if (e.type === 'demo') {
      if (view(data.state).round?.canDemo) void runDemo({ auto: false, before: data.state })
      return
    }
    if (e.type === 'manual') {
      scanError = notice = ''
      return trigger()
    }
    const before = drawing(data.state)
    const next = reduce(data.state, e, diagram.goals)
    if (next === data.state) return
    if (next.round !== data.state.round || next.step !== data.state.step) conclusion = ''
    if (next.free) conclusion = next.message
    scanError = notice = ''
    location = undefined
    data.state = next
    if (next.step === 4 && ownWay) data.pcb = { step: 'board', way: 'self' }
    update(before !== drawing(next))
    if (next.step === 4) void scan()
    if (e.type === 'hint') return e
  }
  function save() {
    if (job || question || checking) return
    if (board && !pcbPaused && documentType !== 1) return void runPcb('resume')
    if (data && (data.state.step >= 6 || data.state.phase === 'passed')) preview(true)
    else trigger()
  }
  // 小芯自己在画时不跟，画完它会自己读一遍。
  function watching(): Watch {
    return job ? { wait: 1500 } : { board: active && !!board?.state.board }
  }
  function observe(raw: RawBoard) {
    if (!job && active && matches() && circuit && board?.observe(circuit, raw, !!question)) update()
  }
  async function runPcb(action: Request, allow?: string) {
    if (!board || !data || !active || !matches()) return
    const target = board,
      owner = data
    const run = startJob('pcb')
    if (action === 'auto') target.progress.way = 'auto'
    // 一口气做完整块板要好几次操作，超时按每次操作单独算。
    const notify = () => {
      run.at = now()
      if (job === run) update()
    }
    const readGraph = async () => {
      run.abort.signal.throwIfAborted()
      const raw = await read()
      run.abort.signal.throwIfAborted()
      if (job !== run || raw.projectId !== owner.projectId) throw Error('工程已切换，请检查电路板。')
      const graph = buildCircuit(raw)
      show(graph)
      return graph
    }
    try {
      const ask = await serial(() => target.perform(action, readGraph, notify, run.abort.signal, allow))
      if (job !== run) return
      if (ask && !run.stopping)
        question = {
          asking: ask.items ? { kind: 'pcb', items: ask.items } : { kind: 'store' },
          session: { before: owner.state, auto: action === 'auto' },
          pcb: action,
          key: ask.key,
        }
    } catch (e) {
      if (job !== run) return
      target.state.failed = true
      target.state.message = isEdaTimeout(e)
        ? '嘉立创操作超时，未能确认结果，请检查电路板。'
        : e instanceof Error
          ? e.message
          : '操作失败，请检查电路板。'
    }
    if (job !== run) return
    target.state.working = null
    if (run.stopping) {
      target.state.failed = false
      pcbPaused = run.stopping === 'pause'
      target.progress.way = pcbPaused ? 'auto' : (run.way ?? 'together')
      target.state.message = `${pcbPaused ? '已暂停。' : '已停止。'}${saveTip}`
    } else if (!question && action === 'auto' && target.progress.way === 'auto')
      target.progress.way = 'together'
    finish(target.state.message)
  }
  function pcb(input: unknown) {
    if (
      !board ||
      job ||
      question ||
      checking ||
      !input ||
      typeof input !== 'object' ||
      !('action' in input)
    )
      return
    const { action, ...rest } = input
    const op = pcbActions.find((a) => a === action)
    if (!op || demoCommand.safeParse(rest).data?.revision !== revision) return
    if (pcbPaused) {
      pcbPaused = false
      board.progress.way = 'together'
    }
    void runPcb(op)
  }
  function dispose() {
    generation++
    job?.abort.abort()
    job = undefined
    active = false
  }
  return {
    snapshot,
    material,
    locate,
    dispatch,
    begin,
    way,
    demo,
    connect,
    setInterval,
    tick,
    save,
    watching,
    observe,
    pcb,
    dispose,
  }
}
