import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildCircuit, type Circuit, type RawCircuit } from '../../../backend/src/circuit.ts'
import { drcIssues, type EdaAdapter } from '../../../backend/src/eda/adapter.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { checked, drawing, initial, reduce, view } from '../../../backend/src/lesson/engine.ts'
import { checkGoal } from '../../../backend/src/lesson/goals.ts'
import { command, type Saved, saved } from '../../../backend/src/lesson/protocol.ts'
import { type Cache, runRules } from '../../../backend/src/rules.ts'
import type { EdaStatus, Settings } from '../shared/types'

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

export function controller(
  store: ReturnType<typeof storage>,
  read: () => Promise<RawCircuit>,
  publish: () => void,
  now = Date.now,
  drc?: EdaAdapter['runDrc'],
) {
  let data = store.load()
  if (data?.state.phase === 'check') data.state.phase = 'draw'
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
  let conclusion = data?.state.message ?? ''
  let scanError = ''
  const matches = () => !!projectId && projectId === data?.projectId
  const enabled = () => active && matches() && data && drawing(data.state)
  function material() {
    return active && matches() && data
      ? { projectId: data.projectId, state: data.state, circuit, conclusion }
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
  function snapshot() {
    const current = data ? view(data.state) : null
    return {
      nextCheckAt,
      lesson: {
        revision,
        confirming,
        error: error || scanError,
        checking,
        report: current?.report,
        project: data?.projectName,
        hasProgress: !!data,
        mismatch: active && !!projectId && !matches(),
        current: active ? current : null,
        completed: current?.completed ?? [],
      },
    }
  }
  function connect(status: EdaStatus) {
    const id = status.kind === 'connected' ? status.projectId : null
    projectName = status.kind === 'connected' ? (status.project ?? id ?? '') : ''
    if (id === projectId) return
    circuit = undefined
    checking = false
    scanError = ''
    projectId = id
    generation++
    queued = false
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
    const result = graph ? checkGoal(lesson.rounds[round].goal, graph) : null
    data.state = reduce(data.state, { type: 'result', round, token, result, quiet })
    if (graph) {
      circuit = graph
      conclusion = data.state.message
    }
    const again = queued
    queued = false
    schedule()
    update()
    if (again) trigger()
  }
  function trigger(quiet = false) {
    if (!active || !matches() || !data) return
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
    read()
      .then((parts) => complete(id, now() >= deadline ? null : parts, quiet))
      .catch(() => complete(id, null, false))
  }
  function fail(message: string) {
    generation++
    checking = false
    scanError = message
    revision++
    publish()
  }
  async function scan() {
    if (!data || checking) return
    checking = true
    scanError = ''
    const id = ++generation
    deadline = now() + 15000
    revision++
    publish()
    try {
      const raw = await read()
      if (id !== generation) return
      if (!drc || raw.projectId !== data.projectId) throw Error()
      const graph = buildCircuit(raw)
      const result = runRules(graph, cache)
      const extra = drcIssues(await drc(), result.issues)
      if (id !== generation) return
      if (now() >= deadline) return fail('检查超时，请再试一次。')
      cache = result.cache
      circuit = graph
      data.state = checked(data.state, {
        at: now(),
        warnings: extra.warnings,
        issues: [...result.issues, ...extra.issues],
      })
      checking = false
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
    if (checking && now() >= deadline) return fail('检查超时，请再试一次。')
    if (data?.state.phase === 'check' && now() >= deadline) complete(generation, null, false)
    else if (nextCheckAt !== null && now() >= nextCheckAt) trigger(true)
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
    if (!active) {
      if (e.type === 'restart' && data && !confirming) confirming = true
      else if (e.type === 'cancel' && confirming) confirming = false
      else if (e.type === 'resume' && data && !confirming) active = true
      else if (projectId && ((e.type === 'start' && !data) || (e.type === 'confirm' && confirming))) {
        data = { version: 2, projectId, projectName, state: initial() }
        conclusion = ''
        circuit = undefined
        active = true
        confirming = false
      } else return
      update(true)
      return
    }
    if (!data || !projectId) return
    if (!matches()) {
      if (e.type === 'bind') {
        cache = undefined
        conclusion = ''
        circuit = undefined
        if (data.state.step >= 4)
          data.state = { ...initial(), step: 4, round: 7, completed: data.state.completed, choices: [] }
        data.projectId = projectId
        data.projectName = projectName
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
    if (e.type === 'manual') return trigger()
    const before = drawing(data.state)
    const next = reduce(data.state, e)
    if (next === data.state) return
    if (next.round !== data.state.round || next.step !== data.state.step) conclusion = ''
    // 进度只需保留打算是否匹配，学生的原话只留在内存对话里。
    if (e.type === 'intent') {
      const round = lesson.rounds[next.round]
      const correct = round.intents[round.match]
      const matches = view(next).round?.reply === view({ ...next, intent: correct }).round?.reply
      next.intent = matches ? correct : round.intents[round.match === 0 ? 1 : 0]
    }
    data.state = next
    update(before !== drawing(next))
    if (e.type === 'intent' || e.type === 'hint') return e
  }
  return { snapshot, material, dispatch, connect, setInterval, tick, save: () => trigger() }
}
