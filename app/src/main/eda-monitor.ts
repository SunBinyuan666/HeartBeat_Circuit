import { EdaAdapter, type EditorStatus } from '../../../backend/src/eda/adapter.ts'
import { doctor, sessionForTitle } from '../../../backend/src/eda/session.ts'
import type { Watch } from '../../../backend/src/eda/watch.ts'
import type { RawBoard } from '../../../backend/src/pcb/board.ts'
import type { EdaStatus } from '../shared/types'

export async function connect(title: string) {
  const { bridgeVersion: version, versionMatch } = await doctor()
  const [major, minor] = version.split('.').map(Number)
  if (!versionMatch || !(major > 4 || (major === 4 && minor >= 1)))
    throw Object.assign(Error(), { code: 'VERSION_MISMATCH' })
  const session = await sessionForTitle(title)
  return { version, adapter: new EdaAdapter(session.sessionId) }
}

type Connection = {
  version: string
  adapter: Pick<EdaAdapter, 'watchStatus'> &
    Partial<Pick<EdaAdapter, 'readCircuit' | 'runDrc' | 'draw' | 'undo' | 'locate' | 'pcb'>>
}
export function monitor(
  getWindow: () => { id: number; title: string } | null,
  publish: (s: EdaStatus) => void,
  open: (title: string) => Promise<Connection> = connect,
  now = Date.now,
  onSave = () => {},
  onAdapter?: (adapter: Connection['adapter']) => void,
  watching?: () => Watch,
  onBoard?: (raw: RawBoard) => void,
) {
  let key: string | undefined,
    generation = 0,
    busy = false,
    failures = 0,
    retryAt = 0
  let connection: Connection | undefined, previous: EditorStatus | undefined
  return async function tick() {
    const win = getWindow()
    const next = win ? `${win.id} ${win.title}` : ''
    if (next !== key) {
      const sameWindow = win && key?.startsWith(`${win.id} `) && previous?.projectId
      key = next
      generation++
      failures = retryAt = 0
      previous = connection = undefined
      if (!sameWindow)
        publish(win ? { kind: 'connecting' } : { kind: 'disconnected', reason: 'not_running' })
    }
    if (!win || busy || now() < retryAt) return
    // 旧请求退出后才能开始下一次轮询，期间仍响应窗口关闭。
    const current = generation
    busy = true
    try {
      const client = connection ?? (await open(win.title))
      if (current !== generation) return
      connection = client
      const { state: data, raw } = await client.adapter.watchStatus(previous, watching?.())
      if (current !== generation) return
      failures = 0
      const saved =
        previous?.projectId &&
        previous.projectId === data.projectId &&
        previous.unsavedTabs.some((title) => !data.unsavedTabs.includes(title))
      previous = data
      onAdapter?.(client.adapter)
      publish({
        kind: 'connected',
        projectId: data.projectId,
        project: data.projectName,
        page: data.pageName,
        documentType: data.documentType,
        unsaved: data.unsaved,
        version: client.version,
      })
      if (raw) onBoard?.(raw)
      if (saved) onSave()
    } catch (error) {
      if (current !== generation) return
      const code = (error as NodeJS.ErrnoException)?.code
      publish({
        kind: 'disconnected',
        reason:
          code === 'CLI_NOT_FOUND' || code === 'ENOENT'
            ? 'not_installed'
            : code === 'VERSION_MISMATCH'
              ? 'version'
              : 'error',
      })
      connection = previous = undefined
      retryAt = now() + [1000, 2000, 5000][Math.min(failures++, 2)]
    } finally {
      busy = false
    }
  }
}
