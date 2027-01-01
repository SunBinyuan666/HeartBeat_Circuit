import type { Model } from '../../../backend/src/ai/models.ts'
import type { Reason, Vendor } from '../../../backend/src/ai/provider.ts'
import type { Kind, Reply, testXiaoxin } from '../../../backend/src/ai/xiaoxin.ts'
import type { Cost, Prefs } from '../../../backend/src/design/cost.ts'
import type { Design } from '../../../backend/src/design/model.ts'
import type { Picture, PrintView, Wish } from '../../../backend/src/design/print.ts'
import type { Review } from '../../../backend/src/design/review.ts'
import type { Story } from '../../../backend/src/design/talk.ts'
import type { Command } from '../../../backend/src/lesson/protocol.ts'
import type { Plate } from '../../../backend/src/pcb/plate.ts'
import type { BoardView, PcbAction, PcbIssue, PcbState } from '../../../backend/src/pcb/types.ts'
import type { controller } from '../main/lesson'

export * from '../../../backend/src/pcb/types.ts'
export type { Cost, Picture, Plate, Prefs, PrintView, Wish }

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
  chat: ['fast', 'normal', 'careful'],
  design: ['careful', 'normal', 'fast'],
  questions: ['normal', 'few', 'off'],
  motion: ['full', 'light', 'off'],
} as const
type Choices = { [K in keyof typeof choices]: (typeof choices)[K][number] }
// 空着的型号按档位自动选。
export type Settings = Choices & { models: Record<Vendor, string> }
export type { Model }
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
export type TestResult =
  Awaited<ReturnType<typeof testXiaoxin>> | { ok: false; reason: Reason; design: true }
export type State = ReturnType<ReturnType<typeof controller>['snapshot']> & {
  custom: CustomState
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
// 板子几层，面积在默认基础上放大几倍。
export type Shape = { layers: 2 | 4; grow: number }
export type CustomStage = 'plan' | 'parts' | 'wire' | 'draw' | 'place' | 'route' | 'check'
export type CustomState = {
  revision: number
  status: 'idle' | 'running' | 'stopped' | 'failed' | 'done'
  stage: CustomStage | null
  request: string
  message: string
  plan: {
    title: string
    summary: string
    assumptions: string[]
    blocks: Design['blocks']
    parts: (Pick<Design['parts'][number], 'ref' | 'kind' | 'role' | 'why'> & {
      name: string
      lcsc: string
      // 常用件用「10kΩ」这样的叫法，别的只有型号。
      label: string
      spec: string
      footprint: string
      // 核对过引脚、可以直接换上去的型号，price 是买够这块板用量的参考价。
      options: { lcsc: string; name: string; use: string; price: number | null }[]
    })[]
  } | null
  prefs: Prefs
  layers: 2 | 4
  // 有上一版可以换回去。
  back: boolean
  cost: Cost | null
  // 板子做成什么样：颜色、板厚、表面、过孔、数量。
  plate: Plate
  nets: (Pick<Design['nets'][number], 'name' | 'kind' | 'voltage'> & { refs: string[] })[]
  doubts: string[]
  // 和最初方案不同的地方：换了什么型号或做法，为什么。
  notes: string[]
  // 程序认不准、要用户看过才能导出的地方。
  confirm: { ref: string; message: string; ok: boolean }[]
  // 停下来等用户拿主意。asks 为空表示只是中断，可以直接接着做。
  stuck: { asks: { ref: string; role: string }[] } | null
  story: Story
  focus: { block: string | null; refs: string[] }
  board: BoardView | null
  issues: PcbIssue[]
  // 布局体检：按资料里的规则看做得好不好，不影响能不能导出。
  review: Review[]
  checked: boolean
  changes: string | null
  files: PcbState['files']
  ordered: PcbState['ordered']
  // 自己的丝印。draft 是还没印上去的预览，view 是预览或已经印好的样子。
  print: { wish: Wish; view: PrintView | null; problem: string | null; draft: boolean } | null
  // 板上现在有没有自己的丝印。
  printed: boolean
  chat: {
    id: number
    said: string
    reply: string
    emotion: Reply['emotion']
    refs: string[]
    status: 'thinking' | 'done' | 'stopped' | 'error'
  }[]
}
export type CustomAction =
  | { type: 'start'; text: string; prefs?: Prefs; name?: string; layers?: 2 | 4 }
  | { type: 'board'; layers?: 2 | 4; size?: 'bigger' | 'smaller' }
  | { type: 'say'; text: string }
  | { type: 'swap'; ref: string; lcsc: string }
  | { type: 'make'; make: Prefs['make'] }
  | { type: 'confirm'; ref: string; ok: boolean }
  | { type: 'choose'; how: 'again' | 'other' | 'drop' }
  | { type: 'plate'; plate: Plate }
  | { type: 'print'; step: 'preview' | 'put'; wish: Wish }
  | { type: 'print'; step: 'cancel' | 'wipe' }
  | {
      type:
        | 'stop'
        | 'retry'
        | 'redraw'
        | 'back'
        | 'check'
        | 'export'
        | 'folder'
        | 'orderCn'
        | 'orderGlobal'
        | 'shop'
        | 'reset'
    }
export type Panel = {
  custom: (action: CustomAction) => void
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
  models: () => Promise<Model[]>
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
