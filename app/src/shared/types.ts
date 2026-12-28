import type { Reason, Vendor } from '../../../backend/src/ai/provider.ts'
import type { Kind, Reply, testXiaoxin } from '../../../backend/src/ai/xiaoxin.ts'
import type { Command } from '../../../backend/src/lesson/protocol.ts'
import type { PcbAction } from '../../../backend/src/pcb/types.ts'
import type { controller } from '../main/lesson'

export * from '../../../backend/src/pcb/types.ts'

export type EdaStatus =
  | { kind: 'disconnected'; reason: 'not_running' | 'not_installed' | 'version' | 'error' }
  | { kind: 'connecting' }
  | {
      kind: 'connected'
      projectId: string | null
      project: string | null
      page: string | null
      documentType?: number | null
      unsaved: boolean
      version: string
    }

export const choices = {
  interval: ['60', '30', '120', 'save'],
  depth: ['beginner', 'advanced'],
  theme: ['dark', 'light'],
  ai: ['codex', 'claude', 'deepseek', 'off'],
  questions: ['normal', 'few', 'off'],
  motion: ['full', 'light', 'off'],
} as const
export type Settings = { [K in keyof typeof choices]: (typeof choices)[K][number] }
export type KeyVendor = Exclude<Vendor, 'codex'>
export type Message = Pick<Reply, 'emotion' | 'action'> & {
  id: number
  kind: Kind
  step: number
  round: number
  said: string
  text: string
  status: 'queued' | 'thinking' | 'typing' | 'done' | 'stopped' | 'error'
  reason?: Reason
}
export type TestResult = Awaited<ReturnType<typeof testXiaoxin>>
export type State = ReturnType<ReturnType<typeof controller>['snapshot']> & {
  messages: Message[]
  hasKey: boolean
  settings: Settings
  status: EdaStatus
  expanded: boolean
  paused: boolean
  overlap: boolean
}
export const ways = ['auto', 'together', 'self'] as const
export type Way = (typeof ways)[number]
export const demoActions = ['pause', 'stop', 'undoLast', 'undoAll', 'allow', 'deny'] as const
export type DemoAction = (typeof demoActions)[number]
export type Panel = {
  pcb: (action: PcbAction, revision: number) => void
  begin: (way: Way, target: 'current' | 'practice', revision: number) => void
  way: (way: Way, revision: number) => void
  demo: (action: DemoAction, revision: number) => void
  ask: (text: string) => void
  stop: () => void
  retry: (id: number) => void
  saveKey: (vendor: KeyVendor, key: string) => Promise<string>
  clearKey: (vendor: KeyVendor) => Promise<string>
  testAI: () => Promise<TestResult | null>
  stopTest: () => void
  locate: (key: string) => void
  copyRef: () => void
  lesson: (event: Command) => void
  read: () => Promise<State>
  subscribe: (listener: (state: State) => void) => () => void
  save: (settings: Settings) => Promise<void>
  openEda: () => Promise<boolean>
  openManual: (key: string, page: number) => void
  minimize: () => void
  toggle: () => void
  close: () => void
  dock: () => void
  makeRoom: () => void
}
