import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, watch } from 'node:fs'
import { extname, join, relative } from 'node:path'

export type SaveEvent = {
  kind: 'schematic' | 'pcb'
  file: string
  at: number
  contentChanged: boolean
}

function kindOf(file: string) {
  switch (extname(file).toLowerCase()) {
    case '.esch2': return 'schematic'
    case '.epcb2': return 'pcb'
  }
}

function snapshot(path: string) {
  try {
    const stat = statSync(path, { bigint: true })
    if (!stat.isFile()) return
    const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
    return { hash, mtime: stat.mtimeNs }
  } catch {
    // 编辑器可能正在替换文件，或暂时持有独占锁。
    return undefined
  }
}

export function watchSaves(projectDir: string, onSave: (e: SaveEvent) => void) {
  const previous = new Map<string, { hash: string; mtime: bigint }>()
  const timers = new Map<string, { timer: NodeJS.Timeout; ignored: boolean }>()
  let closed = false
  let activeWrites = 0
  let ignoreUntil = 0
  // 先建立基线，才能识别启动后第一次只更新修改时间的保存。
  for (const entry of readdirSync(projectDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !kindOf(entry.name)) continue
    const path = join(entry.parentPath, entry.name)
    const state = snapshot(path)
    if (state) previous.set(relative(projectDir, path), state)
  }

  function schedule(file: string, kind: SaveEvent['kind'], ignored: boolean, retry = 0) {
    const pending = timers.get(file)
    clearTimeout(pending?.timer)
    ignored = ignored && (pending?.ignored ?? true)
    const timer = setTimeout(() => {
      timers.delete(file)
      const current = snapshot(join(projectDir, file))
      if (!current) {
        if (retry < 8) schedule(file, kind, ignored, retry + 1)
        else previous.delete(file)
        return
      }
      const last = previous.get(file)
      const contentChanged = last?.hash !== current.hash
      if (!contentChanged && last?.mtime === current.mtime) return
      previous.set(file, current)
      if (!ignored) onSave({ kind, file, at: Date.now(), contentChanged })
    }, retry ? 150 : 300)
    timers.set(file, { timer, ignored })
  }

  const watcher = watch(projectDir, { recursive: true }, (_, file) => {
    if (closed || !file) return
    const kind = kindOf(file)
    // 收到通知时判断，避免防抖或重试跨过忽略窗口。
    if (kind) schedule(file, kind, activeWrites > 0 || performance.now() < ignoreUntil)
  })
  return {
    async ignoreOwnWrites<T>(work: () => Promise<T>): Promise<T> {
      activeWrites++
      try {
        return await work()
      } finally {
        activeWrites--
        if (!activeWrites) ignoreUntil = performance.now() + 800
      }
    },
    close() {
      closed = true
      watcher.close()
      for (const { timer } of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
