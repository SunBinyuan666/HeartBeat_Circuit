import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Parts } from '../../../backend/src/eda/adapter.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { drawing, initial, reduce, view } from '../../../backend/src/lesson/engine.ts'
import { checkGoal } from '../../../backend/src/lesson/goals.ts'
import { command, type Saved, saved } from '../../../backend/src/lesson/protocol.ts'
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
  read: () => Promise<Parts>,
  publish: () => void,
  now = Date.now,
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
  const matches = () => !!projectId && projectId === data?.projectId
  const enabled = () => active && matches() && data && drawing(data.state)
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
        error,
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
  function complete(id: number, parts: Parts | null, quiet: boolean) {
    if (id !== generation || !data || data.state.phase !== 'check') return
    const { round, token } = data.state
    const result =
      parts?.projectId === data.projectId ? checkGoal(lesson.rounds[round].goal, parts) : null
    data.state = reduce(data.state, { type: 'result', round, token, result, quiet })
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
  function tick() {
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
        data = { version: 1, projectId, projectName, state: initial() }
        active = true
        confirming = false
      } else return
      update(true)
      return
    }
    if (!data || !projectId) return
    if (!matches()) {
      if (e.type === 'bind') {
        data.projectId = projectId
        data.projectName = projectName
        update(true)
      }
      return
    }
    if (e.type === 'manual') return trigger()
    const before = drawing(data.state)
    const next = reduce(data.state, e)
    if (next === data.state) return
    data.state = next
    update(before !== drawing(next))
  }
  return { snapshot, dispatch, connect, setInterval, tick, save: () => trigger() }
}
