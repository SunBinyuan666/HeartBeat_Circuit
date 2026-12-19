export type EdaStatus =
  | { kind: 'disconnected'; reason: 'not_running' | 'not_installed' | 'version' | 'error' }
  | { kind: 'connecting' }
  | { kind: 'connected'; project: string | null; page: string | null; unsaved: boolean; version: string }

export const choices = {
  interval: ['60', '30', '120', 'save'],
  depth: ['beginner', 'advanced'],
  theme: ['dark', 'light'],
} as const
export type Settings = { [K in keyof typeof choices]: (typeof choices)[K][number] }
export type State = {
  settings: Settings
  status: EdaStatus
  expanded: boolean
  paused: boolean
  overlap: boolean
}
export type Panel = {
  read: () => Promise<State>
  subscribe: (listener: (state: State) => void) => () => void
  save: (settings: Settings) => Promise<void>
  openEda: () => Promise<boolean>
  minimize: () => void
  toggle: () => void
  close: () => void
  dock: () => void
  makeRoom: () => void
}
