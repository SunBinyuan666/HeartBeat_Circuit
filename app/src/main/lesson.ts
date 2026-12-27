import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCircuit, type Circuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { drcIssues, type EdaAdapter, type Undo } from '../../../backend/src/eda/adapter.ts'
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
import { command, type Saved, saved } from '../../../backend/src/lesson/protocol.ts'
import { type Goal, sketch } from '../../../backend/src/lesson/sketch.ts'
import { type Cache, runRules } from '../../../backend/src/rules.ts'
import type { DemoAction, EdaStatus, Settings } from '../shared/types'
import { type DemoEditor, drawRound, keptText, prepare } from './demo'

const demoCommand = command.pick({ revision: true })
const saveTip = '图还没保存，满意就按 Ctrl+S'
const stopped = `已停止自动演示。${saveTip}`
type Job = {
  kind: 'demo' | 'auto' | 'undo' | 'opening'
  since: number
  abort: AbortController
  stopping: boolean
  writing: boolean
  target?: string
  auto?: boolean
}

export function storage(dir: string) {
  const file = join(dir, 'lesson.json')
  return {
    load(): Saved | null {
      let raw: string
      try {
        raw = readFileSync(file, 'utf8')
      } catch {
        return null
      }
      try {
        return saved.parse(JSON.parse(raw))
      } catch {
        renameSync(file, join(dir, 'lesson.bad.json'))
        return null
      }
    },
    save(data: Saved) {
      writeFileSync(`${file}.tmp`, JSON.stringify(data))
      renameSync(`${file}.tmp`, file)
    },
  }
}

export function controller<T = Undo>(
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
  function preview(refresh = false) {
    const id = generation
    queueMicrotask(async () => {
      if (id !== generation || !active || !matches() || (!refresh && circuit) || job || checking) return
      try {
        const raw = await serial(read)
        if (id !== generation || job || raw.projectId !== data?.projectId) return
        const graph = buildCircuit(raw)
        show(graph)
        if (data.state.free) {
          data.state = refreshFree(data.state, diagram.goals)
          conclusion = data.state.message
          return update(true)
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
  const history: { before: Saved['state']; auto: boolean; items: T[] }[] = []
  const matches = () => !!projectId && projectId === data?.projectId
  const enabled = () => !job && active && matches() && data && drawing(data.state)
  function material() {
    return !job && active && matches() && data
      ? { projectId: data.projectId, state: data.state, circuit, conclusion, checking }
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
  async function locate(key: string) {
    if (!active || !matches() || !circuit || !focus || job || checking || data?.state.phase === 'check')
      return
    const slot = Object.entries(diagram.parts).find(([name]) => name === key)?.[1]
    const issue = data?.state.report?.issues.find((i) => i.id === key)
    const problem = Object.values(diagram.goals).find((r) => r.status === 'problem' && r.id === key)
    const ids =
      slot?.ids ?? issue?.primitiveIds ?? (problem?.status === 'problem' ? problem.primitiveIds : [])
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
    const single = last && !last.auto && current.step === 3 && data?.state.round === last.before.round
    return {
      nextCheckAt,
      lesson: {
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
        busy: job && { kind: job.kind, since: job.since, stopping: job.stopping },
        undo: last ? (single ? '撤销这次示范' : '撤销自动画的内容') : '',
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
    projectName = status.kind === 'connected' ? (status.project ?? id ?? '') : ''
    if (id === projectId) return
    show()
    checking = false
    history.length = 0
    cache = undefined
    if (job && job.kind !== 'opening') {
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
    if (active && matches()) preview()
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
    if (job || !active || !matches() || !data) return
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
  function begin(kind: Job['kind']) {
    generation++
    location = undefined
    scanError = notice = ''
    queued = false
    const run: Job = {
      kind,
      since: now(),
      abort: new AbortController(),
      stopping: false,
      writing: false,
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
  function resetCourse(id: string) {
    courseId++
    history.length = 0
    cache = undefined
    show()
    conclusion = notice = scanError = ''
    data = { version: 2, projectId: id, projectName, state: initial() }
    active = true
    confirming = false
  }
  function opened() {
    if (job?.kind !== 'opening') return
    if (now() - job.since >= 75000) return finish('', '打开嘉立创超时，请切到练习工程窗口或重新尝试。')
    if (!projectId || job.target !== projectId) return
    const auto = job.auto
    resetCourse(projectId)
    if (auto) void runDemo(true)
    else finish('练习工程已打开，可以自己画了。')
  }
  async function practice(auto: boolean) {
    if (!editor || active || (data && !confirming)) return
    const run = begin('opening')
    run.auto = auto
    update(true)
    try {
      const result = await editor.practice(run.abort.signal)
      if (job !== run) return
      run.target = result.projectId
      opened()
    } catch {
      if (job === run) finish('', '没能打开练习工程，请检查文档目录权限和嘉立创连接后重试。')
    }
  }
  function stop() {
    if (!job || (job.kind !== 'auto' && job.kind !== 'opening')) return
    if (job.writing) {
      job.stopping = true
      revision++
      publish()
      return
    }
    generation++
    checking = false
    finish(job.kind === 'opening' ? '已停止等待嘉立创。' : stopped)
  }
  async function runDemo(auto: boolean) {
    if (!editor || !data || !matches()) return
    const run = begin(auto ? 'auto' : 'demo')
    const batch = { before: data.state, auto, items: [] as T[] }
    let raw: RawCircuit | undefined
    try {
      while (job === run) {
        if (auto && data.state.free) {
          raw = await serial(read)
          if (job !== run) return
          if (raw.projectId !== data.projectId) throw Error('工程已切换，示范已中止。')
          show(buildCircuit(raw))
          data.state = refreshFree(data.state, diagram.goals)
        }
        // 演示代答不占用学生的首次作答机会。
        if (auto) data.state = { ...prepare(data.state), ...answerHistory(data.state) }
        if (data.state.step === 4) {
          void scan()
          return
        }
        if (!drawing(data.state)) return finish('', '请先进入画图阶段。')
        const { round } = data.state
        run.since = now()
        update(true)
        if (!raw) {
          try {
            raw = await serial(read)
          } catch {
            throw Error('没读到图，请切回原理图页再试。')
          }
          if (job !== run) return
          if (raw.projectId !== data.projectId) throw Error('工程已切换，示范已中止。')
          show(buildCircuit(raw))
        }
        if (diagram.goals[lesson.rounds[round].goal].status === 'pass') {
          data.state = data.state.free ? refreshFree(data.state, diagram.goals) : ahead(data.state)
          conclusion = data.state.message
          if (auto) continue
          return finish()
        }
        run.writing = true
        const source = raw
        const drawn = await serial(() => drawRound(editor, source, round, run.abort.signal))
        if (job !== run) return
        run.writing = false
        if (!batch.items.length) history.push(batch)
        batch.items.push(drawn.undo)
        raw = drawn.raw
        show(drawn.graph)
        data.state = reduce(data.state, { type: 'demoed', round }, diagram.goals)
        conclusion = data.state.message
        if (!auto) return finish(saveTip)
        if (run.stopping) return finish(stopped)
        update()
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    } catch (e) {
      if (job === run)
        finish(
          batch.items.length ? saveTip : '',
          e instanceof Error ? e.message : '示范失败，请再试一次。',
        )
    }
  }
  async function undoDemo() {
    const batch = history.at(-1)
    if (!editor || !data || !batch) return
    const run = begin('undo')
    update(true)
    try {
      // 适配器按倒序处理，传入时保持绘图顺序。
      const { raw, kept } = await serial(() => editor.undo(batch.items))
      if (job !== run) return
      if (raw.projectId !== data.projectId) throw Error()
      show(buildCircuit(raw))
      history.pop()
      const restored = { ...batch.before, ...answerHistory(data.state) }
      data.state = restored.free ? refreshFree(restored, diagram.goals) : restored
      conclusion = data.state.message
      cache = undefined
      finish(`已撤销。${keptText(kept)}`)
    } catch {
      if (job === run) finish('', '撤销未完成，请检查原图后重试。')
    }
  }
  function demo(action: DemoAction, input: unknown) {
    if (demoCommand.safeParse(input).data?.revision !== revision) return
    if (action === 'stopAuto') return stop()
    if (job || checking || data?.state.phase === 'check') return
    if (action === 'practice' || action === 'practiceAuto')
      return void practice(action === 'practiceAuto')
    if (!active || !data || !matches()) return
    if (action === 'auto' && data.state.step <= 3) void runDemo(true)
    if (action === 'undoDemo') void undoDemo()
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
      if (job?.kind === 'auto') {
        if (data.state.report?.issues.length)
          return finish(`整图检查发现问题，自动演示已停下，请逐项查看。${saveTip}`)
        data.state = {
          ...reduce(data.state, { type: 'answer', value: lesson.steps.explain.answer }),
          ...answerHistory(data.state),
        }
        return finish(saveTip)
      }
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
    if (job?.kind === 'opening') return opened()
    if (checking && now() >= deadline) return fail('检查超时，请再试一次。')
    if (data?.state.phase === 'check' && now() >= deadline) complete(generation, null, false)
    else if (nextCheckAt !== null && now() >= nextCheckAt) trigger(true)
  }
  // 学生可能在答题期间继续画。切换时重新读图，不把这次读取算作一次错误。
  async function enter(type: 'draw' | 'free' | 'guided') {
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
      conclusion = data.state.message
      checking = false
      update(true)
    } catch {
      if (id === generation) fail('没读到图，请切回原理图页再试。')
    }
  }
  function dispatch(input: unknown) {
    const event = command.safeParse(input).data
    if (!event || job) return
    const e = event.action
    if (
      event.revision !== revision &&
      !(e.type === 'manual' && data?.state.phase === 'check' && event.revision === revision - 1)
    )
      return
    if (!active) {
      if (e.type === 'restart' && data && !confirming) confirming = true
      else if (e.type === 'cancel' && confirming) confirming = false
      else if (e.type === 'resume' && data && !confirming) active = true
      else if (projectId && ((e.type === 'start' && !data) || (e.type === 'confirm' && confirming))) {
        resetCourse(projectId)
      } else return
      update(true)
      if (e.type === 'resume') preview()
      return
    }
    if (!data || !projectId) return
    if (!matches()) {
      if (e.type === 'bind') {
        cache = undefined
        conclusion = ''
        show()
        if (data.state.step >= 4)
          data.state = {
            ...initial(),
            ...answerHistory(data.state),
            step: 4,
            round: 7,
            completed: data.state.completed,
            choices: [],
          }
        data.projectId = projectId
        data.projectName = projectName
        preview()
        update(true)
      }
      return
    }
    if (checking) return
    if (
      (e.type === 'scan' && data.state.step === 4 && !data.state.scanned) ||
      (e.type === 'review' && data.state.step === 7 && data.state.report?.issues.length)
    ) {
      void scan()
      return
    }
    if (e.type === 'draw' || e.type === 'free' || e.type === 'guided') {
      if (reduce(data.state, e, diagram.goals) !== data.state) void enter(e.type)
      return
    }
    if (e.type === 'demo') {
      if (view(data.state).round?.canDemo) void runDemo(false)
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
    // 进度只需保留打算是否匹配，学生的原话只留在内存对话里。
    if (e.type === 'intent') {
      const round = lesson.rounds[next.round]
      const correct = round.intents[round.match]
      const matches = view(next).round?.reply === view({ ...next, intent: correct }).round?.reply
      next.intent = matches ? correct : round.intents[round.match === 0 ? 1 : 0]
    }
    scanError = notice = ''
    if (next.step === 3 && data.state.step === 2) preview()
    location = undefined
    data.state = next
    update(before !== drawing(next))
    if (e.type === 'intent' || e.type === 'hint') return e
  }
  function save() {
    if (checking) return
    if (data && (data.state.step >= 6 || data.state.phase === 'passed')) preview(true)
    else trigger()
  }
  return { snapshot, material, locate, dispatch, demo, connect, setInterval, tick, save }
}
