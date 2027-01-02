import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { History, Provider } from '../../../backend/src/ai/provider.ts'
import {
  designBoard,
  type Event,
  exchange,
  type Learned,
  learn,
  proceed,
  type Resume,
  revise,
} from '../../../backend/src/design/agent.ts'
import { inspectBoard, makeBoard } from '../../../backend/src/design/board.ts'
import { estimate, type Prefs, priceOf } from '../../../backend/src/design/cost.ts'
import { draw, erase, front, keep } from '../../../backend/src/design/draw.ts'
import { alternatives, type Eda, known } from '../../../backend/src/design/library.ts'
import { type Design, designSchema, sizes } from '../../../backend/src/design/model.ts'
import {
  arrange,
  limit,
  type Print,
  printed,
  printMarks,
  printView,
  type Wish,
} from '../../../backend/src/design/print.ts'
import { review } from '../../../backend/src/design/review.ts'
import { answer, type Story, tell } from '../../../backend/src/design/talk.ts'
import { boardView, type RawBoard, same } from '../../../backend/src/pcb/board.ts'
import { drcIssues } from '../../../backend/src/pcb/check.ts'
import { orderUrl, produce, quote, verifyFiles } from '../../../backend/src/pcb/files.ts'
import { isPlate, type Plate, plain } from '../../../backend/src/pcb/plate.ts'
import type { Execute } from '../../../backend/src/pcb/scripts.ts'
import type { PcbIssue } from '../../../backend/src/pcb/types.ts'
import type { CustomAction, CustomStage, CustomState, Shape } from '../shared/types'

export type Link = { projectId: string; pcb: Execute }
export type Made = Link & { path: string | null; eda: Eda }
type Ports = {
  provider: (use: 'chat' | 'design') => Provider | null
  // 新板画进新建的工程，绝不碰用户自己的图。
  create: (name: string, signal: AbortSignal) => Promise<Made>
  // 改板子时回到面板自己建的那个工程，没开着就打开。工程已经不在了返回空。
  reopen: (home: Home, signal: AbortSignal) => Promise<Made | null>
  // 重画之前把整个工程复制一份，用户手工改过的地方也在里面。
  backup: (path: string) => Promise<unknown>
  current: () => Link | null
  // 正在用哪家的哪个型号，只写进本机的失败记录。
  about?: () => string
  open: (url: string) => Promise<void>
  reveal: (path: string) => void
  // 模拟环境换成假的打包和核对。
  files?: { produce: typeof produce; verify: typeof verifyFiles }
}
type Home = { projectId: string; path: string | null }
type Saved = Home & {
  version: 1
  design: Design
  // 改之前的那一版，不满意可以换回来。
  previous?: Design
  shape?: Shape
  story: Story
  hashes: string[]
  // 旧版存下的没有这一项，那时小电阻电容都用 0603。
  prefs?: Prefs
  plate?: Plate
  // 用户看过、确认没问题的位号。
  confirmed?: string[]
  // 印在板上的字和图案，ids 是它们在嘉立创里的编号，先字后图。
  print?: { wish: Wish; print: Print; ids: string[] }
}
type Swap = { ref: string; lcsc: string }
// 停下的原因，除了给用户看的那句，其余写进失败记录。
class Failure extends Error {
  constructor(
    message: string,
    readonly detail: { reason: string; asks: { ref: string; role: string }[]; [key: string]: unknown },
  ) {
    super(message)
  }
}
// 停在半路的设计，选好的元件和接线都在里面。
type Pending = {
  from: Design | null
  text: string
  made: Made | null
  resume: Resume
  printed?: Wish
  name: string
}
type Go = Pending & { answer: string }
const answers = {
  again: '',
  other: '同意换个做法，功能尽量不变',
  drop: '同意去掉这部分功能，其余照旧',
}
const engine = {
  designBoard,
  revise,
  proceed,
  learn,
  exchange,
  draw,
  erase,
  front,
  keep,
  makeBoard,
  tell,
  answer,
}
const stages: Record<Event['stage'], CustomStage | null> = {
  plan: 'plan',
  search: 'parts',
  select: 'parts',
  pins: 'parts',
  wire: 'wire',
  verify: 'wire',
  repair: 'wire',
  review: 'draw',
  draw: 'draw',
  readback: 'draw',
  done: null,
  failed: null,
}
const reasons: Record<string, string> = {
  auth: 'AI 还没登录或密钥无效，请到设置里检查。',
  balance: 'AI 账户余额不足，请到设置里换一个来源或充值。',
  rate_limit: 'AI 用得太频繁或额度用完了，过一会儿再试。',
  no_model: '你的账号用不了设置里选的型号，请到设置里换一个。',
  network: '连不上 AI，请检查网络后重试。',
  not_installed: '没找到 Codex，请先安装并登录，或在设置里换成自己的密钥。',
  timeout: 'AI 想得太久，这次没有结果，请重试。',
}
const stopped = '已停下。已经画好的部分留在工程里。'
// 小芯或用户要改板子大小时，一次改多少。
const steps = { bigger: 1.35, smaller: 0.75 }
const hard = (issues: PcbIssue[]) => issues.filter((i) => !i.soft)

// 图片来自用户选的文件，尺寸和内容都要核对过才用。
function readWish(input: unknown): Wish | null {
  const { text, side, picture } = (input ?? {}) as Wish
  if (typeof text !== 'string' || text.length > 100 || !['front', 'back'].includes(side)) return null
  if (!picture) return { text, side, picture: null }
  const { w, h, rows } = picture
  const fits = (n: number) => Number.isInteger(n) && n > 0 && n <= limit.picture
  if (!fits(w) || !fits(h) || !Array.isArray(rows) || rows.length !== h) return null
  if (!rows.every((r) => typeof r === 'string' && r.length === w && /^[01]+$/.test(r))) return null
  return { text, side, picture: { w, h, rows } }
}

// parts.json 是现搜到并核对过的元件，failures.json 是最近的失败，都只存在本机。
export function customStorage(dir: string, version = '') {
  const file = join(dir, 'custom.json')
  function list<T>(name: string): T[] {
    try {
      const data = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      return Array.isArray(data) ? data : []
    } catch {
      return []
    }
  }
  // 记不下来不影响画板。
  function keep(name: string, rows: unknown[]) {
    try {
      const path = join(dir, name)
      writeFileSync(`${path}.tmp`, JSON.stringify(rows, null, 1))
      renameSync(`${path}.tmp`, path)
    } catch {}
  }
  return {
    learned: () =>
      list<Learned>('parts.json').filter((p) =>
        [p?.lcsc, p?.kind, p?.name, p?.use].every((v) => typeof v === 'string'),
      ),
    learn(parts: Learned[]) {
      const now = new Map([...this.learned(), ...parts].map((p) => [p.lcsc, p]))
      if (parts.length) keep('parts.json', [...now.values()].slice(-100))
    },
    failed(row: object) {
      const rows = [...list('failures.json'), { at: new Date().toISOString(), version, ...row }]
      keep('failures.json', rows.slice(-50))
    },
    load(): Saved | null {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8'))
        return data.version === 1 ? { ...data, design: designSchema.parse(data.design) } : null
      } catch {
        return null
      }
    },
    save(data: Saved) {
      writeFileSync(`${file}.tmp`, JSON.stringify(data))
      renameSync(`${file}.tmp`, file)
    },
  }
}

export function customBoard(
  store: ReturnType<typeof customStorage>,
  ports: Ports,
  publish: () => void,
  {
    designBoard,
    revise,
    proceed,
    learn,
    exchange,
    draw,
    erase,
    front,
    keep,
    makeBoard,
    tell,
    answer,
  }: typeof engine = engine,
) {
  const files = ports.files ?? { produce, verify: verifyFiles }
  let saved = store.load()
  let link: Link | null = null
  let raw: RawBoard | null = null
  let job: AbortController | null = null
  let talking: AbortController | null = null
  let pending: Pending | null = null
  let serial = 0
  let prefs: Prefs = { max: 60, ...(saved?.prefs ?? { make: 'hand', size: '0805' }) }
  let shape: Shape = saved?.shape ?? { layers: 2, grow: 1 }
  let name = ''
  let plate = isPlate(saved?.plate) ? saved.plate : plain
  let state: CustomState = blank()
  if (saved) {
    show(saved.design)
    state.request = saved.design.request
    state.story = saved.story
    state.status = 'stopped'
    state.message = '这是上次做的板。在嘉立创里打开它的工程，就能接着检查和导出。'
  }

  function blank(chat: CustomState['chat'] = [], revision = 0): CustomState {
    return {
      revision,
      status: 'idle',
      stage: null,
      request: '',
      message: '',
      plan: null,
      nets: [],
      doubts: [],
      notes: [],
      confirm: [],
      stuck: null,
      prefs,
      plate,
      layers: shape.layers,
      back: false,
      cost: null,
      story: {},
      focus: { block: null, refs: [] },
      board: null,
      issues: [],
      review: [],
      checked: false,
      changes: null,
      files: null,
      ordered: null,
      print: null,
      printed: false,
      chat,
    }
  }
  function update(patch: Partial<CustomState> = {}) {
    state = { ...state, ...patch, revision: state.revision + 1 }
    publish()
  }
  function show(d: Design) {
    const { title, summary, assumptions, blocks } = d
    state.plan = {
      title,
      summary,
      assumptions,
      blocks,
      parts: d.parts.map(({ ref, kind, role, why, spec, device }) => {
        const { lcsc, name, footprint } = device
        const use = known.get(lcsc)
        const count = d.parts.filter((p) => p.device.lcsc === lcsc).length * plate.count
        return {
          ref,
          kind,
          role,
          why,
          name,
          lcsc,
          footprint,
          label: use?.name ?? '',
          spec: use ? `${use.name}，${use.use}` : spec,
          options: alternatives(lcsc).map((o) => ({
            lcsc: o.lcsc,
            name: o.name,
            use: o.use,
            price: priceOf(o.lcsc, count, prefs.make),
          })),
        }
      }),
    }
    price(d)
    state.nets = d.nets.map(({ name, kind, voltage, pins }) => ({
      name,
      kind,
      voltage,
      refs: [...new Set(pins.map((p) => p.split('.')[0]))],
    }))
    state.doubts = d.doubts
    state.notes = d.changes
    const seen = saved?.design === d ? (saved.confirmed ?? []) : []
    state.back = saved?.design === d && !!saved.previous
    state.confirm = d.confirm.map((c) => ({ ...c, ok: seen.includes(c.ref) }))
  }
  function price(d: Design) {
    state.cost = estimate(d, prefs.make, state.board, plate)
  }
  function see(next: RawBoard) {
    raw = next
    state.board = next.parts.length ? boardView(next) : null
    // 摆放上没做到、但不妨碍做板的要求，和体检放在一起给建议。
    const hints =
      saved && next.tracks.length ? inspectBoard(saved.design, next).filter((i) => i.soft) : []
    state.review =
      saved && next.tracks.length
        ? [
            ...hints.map((i) => ({
              rule: i.id,
              title: i.title,
              ok: false,
              message: i.message,
              refs: i.refs,
            })),
            ...review(saved.design, next),
          ]
        : []
    if (saved) price(saved.design)
    if (state.print?.draft) preview(state.print.wish)
    else settled()
  }
  // 板上真的还在的才算印好，用户在嘉立创里删掉就当没印。
  function onBoard() {
    const mine = saved?.print
    const now = raw && mine && printed(raw, mine.print, mine.ids)
    return raw && mine && now ? { raw, now, ...mine } : null
  }
  function settled() {
    const mine = onBoard()
    state.printed = !!mine
    state.print = mine && {
      wish: mine.wish,
      view: printView(mine.raw, mine.now),
      problem: null,
      draft: false,
    }
  }
  function target() {
    const now = ports.current()
    if (!saved) return null
    if (now?.projectId === saved.projectId) link = now
    return link?.projectId === saved.projectId ? link : null
  }
  function persist() {
    if (saved) store.save(saved)
  }
  function record(message: string, detail: object | null) {
    store.failed({ request: state.request, about: ports.about?.() ?? '', message, ...detail })
  }
  async function work(run: (signal: AbortSignal) => Promise<void>) {
    const mine = new AbortController()
    job = mine
    update({ status: 'running', message: '', issues: [] })
    try {
      await run(mine.signal)
    } catch (e) {
      if (job !== mine) return
      const message = mine.signal.aborted ? stopped : e instanceof Error ? e.message : String(e)
      const detail = e instanceof Failure ? e.detail : null
      if (!mine.signal.aborted) record(message, detail)
      update({
        status: mine.signal.aborted ? 'stopped' : 'failed',
        message,
        stage: null,
        stuck: pending && { asks: detail?.asks ?? [] },
      })
    } finally {
      if (job === mine) {
        job = null
        update({ focus: { block: null, refs: [] } })
      }
    }
  }
  const alive = (signal: AbortSignal) => !signal.aborted && job?.signal === signal

  // 改板子、重做都回到原来的工程，不再每次新建一个。
  async function home(signal: AbortSignal): Promise<Made | null> {
    if (!saved) return null
    const made = await ports.reopen(saved, signal)
    signal.throwIfAborted()
    if (made && saved.projectId !== made.projectId) saved.projectId = made.projectId
    return made
  }
  // 先留一份备份再清空，之后画的才是新的一版。
  async function wipe(made: Made, signal: AbortSignal, all = true) {
    update({ message: '正在给上一版留备份' })
    if (made.path) {
      await keep(made.eda)
      await made.pcb(made.projectId, { kind: 'save' }, undefined, signal)
      await ports.backup(made.path)
    }
    signal.throwIfAborted()
    await made.pcb(made.projectId, { kind: 'clear' }, undefined, signal)
    if (all) {
      await front(made.eda)
      await erase(made.eda, signal)
    }
    signal.throwIfAborted()
  }

  // 从一句话或一条修改意见做到检查通过。
  async function build(
    text: string,
    from: Design | null,
    signal: AbortSignal,
    swap?: Swap | 'same',
    go?: Go,
    again = false,
  ) {
    const provider = ports.provider('design')
    if (!provider) throw Error('还没选 AI。请先在设置里选 Codex，或填自己的 API 密钥。')
    // 改板子沿用那块板当时的丝印和选择。
    const wasPrinted = go ? go.printed : from ? saved?.print?.wish : undefined
    // 同一份电路重画，看过的地方不用再看一遍。
    const redo = swap === 'same' && saved?.design === from ? saved?.confirmed : undefined
    const wish = from ? (saved?.prefs ?? { ...prefs, size: '0603' as const }) : prefs
    const title = go?.name ?? (from ? '' : name)
    const shaped = shape
    let made: Made | null = null
    // 上次停下时图还没画，那个空工程还开着就接着用。
    if (go?.made && ports.current()?.projectId === go.made.projectId) made = go.made
    else if (from) {
      update({ stage: 'plan', message: '正在打开原来的工程' })
      made = await home(signal)
    }
    const old = from && made
    // 新板等方案定了才建工程：名字按板子的主题取，方案不成也不会留下空工程。
    async function place(theme: string) {
      if (!made && again) {
        made = await home(signal)
        if (made) await wipe(made, signal)
      }
      made ??= await ports.create(title || theme, signal)
      signal.throwIfAborted()
      link = made
      return made
    }
    if (from) await place(from.title)
    let settled: Saved | null = null
    // 电路一通过检查就存下来开始讲，不用等画完。讲解晚到或失败都不影响板子。
    function settle(design: Design) {
      if (!made) return
      const before = from && from !== design ? from : from ? saved?.previous : undefined
      const mine: Saved = {
        version: 1,
        projectId: made.projectId,
        path: made.path,
        design,
        ...(before && { previous: before }),
        shape: shaped,
        story: {},
        hashes: [],
        prefs: wish,
        plate,
        ...(redo && { confirmed: redo }),
      }
      saved = settled = mine
      show(design)
      persist()
      void tell(design, ports.provider('chat') ?? (provider as Provider), signal).then(
        (story) => {
          if (saved !== mine) return
          mine.story = story
          persist()
          update({ story })
        },
        () => {},
      )
    }
    const onEvent = (e: Event) => {
      if (!alive(signal)) return
      const stage = stages[e.stage]
      if (e.plan)
        state.plan = {
          ...e.plan,
          parts: e.plan.parts.map((p) => ({
            ...p,
            name: '',
            lcsc: '',
            label: '',
            spec: '',
            footprint: '',
            options: [],
          })),
        }
      if (e.design) settle(e.design)
      update({
        ...(stage && { stage }),
        message: words(e),
        focus: { block: blockOf(e.refs), refs: e.refs },
      })
    }
    const options = {
      provider,
      eda: async (theme: string) => (await place(theme)).eda,
      prefs: wish,
      signal,
      onEvent,
      learned: store.learned(),
    }
    // 设计已经通过检查，只是没画成，原样重画就行，不用再问 AI。
    const one = swap === 'same' ? null : swap
    if (one) update({ stage: 'parts', message: `核对 ${one.ref} 要换上的元件` })
    // 只换大小的，程序自己换；引脚不同的才请 AI 重新接线。
    const result =
      (go && (await proceed(go.resume, text, go.answer, options, from ?? undefined))) ||
      (from && swap === 'same' && ({ ok: true, design: from } as const)) ||
      (from &&
        one &&
        (await exchange(from, one.ref, one.lcsc, { eda: (await place('')).eda, signal }))) ||
      (from ? await revise(from, text, options) : await designBoard(text, options))
    if (!result.ok) {
      const { reason, stuck: asks = [], resume, problems, message } = result
      pending = resume ? { from, text, made, resume, printed: wasPrinted, name: title } : null
      signal.throwIfAborted()
      const mind = reason === 'selection' || reason === 'verification'
      throw new Failure(sorry(result), {
        reason,
        asks: mind ? asks : [],
        problems,
        detail: message,
        tried: resume?.tried.filter(([ref]) => asks.some((a) => a.ref === ref)),
      })
    }
    signal.throwIfAborted()
    const { design } = result
    const { eda, ...to } = await place(design.title)
    if (!settled) settle(design)
    if (from) {
      update({ stage: 'draw', ...(from !== design && { changes: summary(from, design) }) })
      if (old) await wipe(old, signal)
      await draw(design, eda, signal, (refs) => {
        if (!alive(signal)) return
        const message = words({ stage: refs.length ? 'draw' : 'readback', refs, message: '' })
        update({ message, focus: { block: blockOf(refs), refs } })
      })
    }
    await board(design, to, signal)
    if (state.checked) store.learn(learn(design))
    await reprint(wasPrinted, to, signal)
  }
  // 只重做电路板：放大、缩小、换层数或重新布线，原理图不动，也不用问 AI。
  async function rebuild(signal: AbortSignal) {
    if (!saved) return
    const printed = saved.print?.wish
    update({ stage: 'place', message: '正在打开原来的工程' })
    const made = await home(signal)
    if (!made) throw Error('原来的工程找不到了。可以点「再画一次」，我会新建一个重新画。')
    link = made
    await wipe(made, signal, false)
    saved.print = undefined
    saved.shape = shape
    saved.hashes = []
    persist()
    await board(saved.design, made, signal)
    await reprint(printed, made, signal)
  }
  async function reprint(wasPrinted: Wish | undefined, made: Link, signal: AbortSignal) {
    // 新画的板上没有原来的字，照原样再印一次。印不下不影响这块板。
    if (wasPrinted && state.checked && raw) {
      const passed = same(raw)
      update({ status: 'running', stage: 'check', message: '正在重新印上原来的字' })
      try {
        await put(wasPrinted, made, signal)
        update({ message: '板子画好了，检查通过，原来的丝印也重新印上了。' })
      } catch (e) {
        if (signal.aborted) throw e
        // 只有板子还是刚才通过检查的样子，才能说检查通过。
        const checked = !!raw && same(raw) === passed
        const why = e instanceof Error ? e.message : String(e)
        update({
          status: checked ? 'done' : 'failed',
          stage: null,
          checked,
          message: checked
            ? `板子画好了，检查通过。原来的丝印没印上：${why}`
            : `板子画好了，但重新印字时出了问题：${why} 请重新检查。`,
        })
      }
    }
  }
  // 印上去，跑一遍规则检查，不过就擦掉，板子还是原来的样子。
  async function put(wish: Wish | null, to: Link, signal: AbortSignal) {
    if (!saved || !raw) throw Error('还没有读到电路板。')
    const before = raw
    const remove = onBoard()?.ids ?? []
    const plan = wish ? arrange(before, wish, remove) : { print: { texts: [], stamps: [] } }
    if ('problem' in plan) throw Error(plan.problem)
    update({ message: wish ? '正在印' : '正在擦掉' })
    const done = await to.pcb(to.projectId, { kind: 'print', print: plan.print, remove }, before, signal)
    const ids = done.made ?? []
    // 已经写进板子了，先记下来，后面就算停下也擦得掉。
    saved.print = wish ? { wish, print: plan.print, ids } : undefined
    persist()
    state.print = null
    see(done.raw)
    update({ checked: false, files: null, ordered: null, message: '正在跑规则检查' })
    const result = await to.pcb(to.projectId, { kind: 'drc' }, done.raw, signal)
    if (same(result.raw) !== same(done.raw)) throw Error('检查时电路板变了，请重新检查。')
    see(result.raw)
    const issues = drcIssues(result.raw, result.violations ?? [{ ruleName: 'DRC 没有返回结果' }])
    if (issues.length && wish) {
      const wiped = await to.pcb(
        to.projectId,
        { kind: 'print', print: { texts: [], stamps: [] }, remove: ids },
        result.raw,
        signal,
      )
      saved.print = undefined
      persist()
      see(wiped.raw)
      throw Error('印上去后规则检查没过，已经擦掉。请换一面或写短一点，再重新检查。')
    }
    signal.throwIfAborted()
    update({
      status: issues.length ? 'failed' : 'done',
      stage: null,
      issues,
      checked: !issues.length,
      message: issues.length
        ? `还有 ${issues.length} 处要处理。`
        : wish
          ? '印好了，检查通过。'
          : '擦掉了，检查通过。',
    })
  }
  function preview(wish: Wish) {
    if (!raw) return
    const plan = arrange(raw, wish, onBoard()?.ids)
    const ok = 'print' in plan
    state.print = {
      wish,
      view: ok ? printView(raw, plan.print) : null,
      problem: ok ? null : plan.problem,
      draft: true,
    }
  }
  function sorry({
    reason,
    message,
    problems,
    stuck = [],
  }: Extract<Awaited<ReturnType<typeof designBoard>>, { ok: false }>) {
    const [first] = problems
    // 格式问题是给 AI 看的，用户看了也帮不上忙。
    if (reason === 'verification' && first?.code === 'schema')
      return 'AI 写的接线表格式一直不对，我还没有画。元件都选好了，也都留着。'
    if (reason === 'verification' && first) {
      const refs =
        first.refs.length && !first.message.includes(first.refs[0]) ? `${first.refs.join('、')} ` : ''
      const more = problems.length > 1 ? `等 ${problems.length} 处` : ''
      return `电路还有错没改好：${refs}${first.message}${more}。照这样做出来是坏板，所以先不画。选好的元件和接线都留着，你想怎么办？`
    }
    if (reason === 'selection') {
      const names = stuck.map((s) => (s.role ? `${s.ref}（${s.role}）` : s.ref)).join('、')
      return `换了几种型号，立创商城里还是没有合适的 ${names}。其他元件都选好了，也都留着，你想怎么办？`
    }
    if (reason === 'invalid_output') return 'AI 这次的回答不完整。前面做好的都留着，可以接着做。'
    return reasons[reason] ?? message
  }
  // 引擎的事件写给开发者看，这里换成用户听得懂的话。
  function words({ stage, refs, message }: Event) {
    switch (stage) {
      case 'plan':
        return state.plan ? '方案定好了，去找元件' : '在想怎么做最合适，大约要一分钟'
      case 'search':
      case 'select':
        return `在立创商城里挑 ${refs.length} 个元件`
      case 'pins':
        return `核对 ${refs.join('、')} 的引脚`
      case 'wire':
        return '把每只引脚接到该接的地方'
      case 'verify':
        return '逐脚检查接线、极性和电流'
      case 'repair':
        return '还有没理顺的地方，正在改'
      case 'review':
        return '电路检查通过，开始画原理图'
      case 'draw':
        return `正在画 ${refs.join('、')}`
      case 'readback':
        return '把画好的图读回来，再核对一遍'
      default:
        return message
    }
  }
  function blockOf(refs: string[]) {
    const own = state.plan?.blocks.filter((b) => refs.some((r) => b.refs.includes(r))) ?? []
    return own.length === 1 ? own[0].id : null
  }
  async function board(design: Design, to: Link, signal: AbortSignal) {
    update({ stage: 'place', message: '正在转成电路板' })
    const result = await makeBoard(design, to.projectId, to.pcb, {
      signal,
      ...shape,
      onEvent({ stage, block, refs, raw, again, grown }) {
        if (!alive(signal)) return
        see(raw)
        const name = design.blocks.find((b) => b.id === block)?.name
        update({
          stage: stage === 'import' ? 'place' : stage === 'pour' ? 'route' : stage,
          message: grown
            ? '这样摆有点挤，把板子放大一点重新摆'
            : name
              ? `正在摆「${name}」`
              : {
                  import: '正在转成电路板',
                  place: '',
                  route: again ? '上次没布好，换细一点的线重新布' : '正在布线',
                  pour: '正在铺地铜',
                  check: '正在跑规则检查',
                }[stage],
          focus: { block: block ?? null, refs },
        })
      },
    })
    signal.throwIfAborted()
    shape = { layers: result.layers, grow: result.grow }
    if (saved?.design === design) {
      saved.shape = shape
      persist()
    }
    state.layers = shape.layers
    see(result.raw)
    if (result.ok) {
      update({
        status: 'done',
        stage: null,
        checked: true,
        message: '原理图和电路板都画好了，检查通过。',
      })
    } else {
      update({
        status: 'failed',
        stage: null,
        issues: result.issues,
        message:
          shape.layers === 2 && result.issues.every((i) => /^(rats|route|width|neck)/.test(i.id))
            ? '两层板上线太密，没能全部连上。可以把板子放大，或者换成四层板再布一次。'
            : `还有 ${result.issues.length} 处要处理。`,
      })
      record('电路板没通过', { reason: 'board', issues: result.issues })
    }
  }
  function summary(from: Design, to: Design) {
    const refs = (d: Design) => new Set(d.parts.map((p) => p.ref))
    const [a, b] = [refs(from), refs(to)]
    const list = (title: string, items: string[]) =>
      items.length ? [`${title} ${items.join('、')}`] : []
    const swapped = to.parts.filter((p) => {
      const old = from.parts.find((q) => q.ref === p.ref)
      return old && old.device.lcsc !== p.device.lcsc
    })
    return (
      [
        ...list(
          '新增',
          [...b].filter((r) => !a.has(r)),
        ),
        ...list(
          '去掉',
          [...a].filter((r) => !b.has(r)),
        ),
        ...list(
          '换料',
          swapped.map((p) => `${p.ref}（${p.device.name}）`),
        ),
      ].join('，') || '只改了连线'
    )
  }

  async function check(signal: AbortSignal) {
    const to = target()
    if (!saved || !to) throw Error('请先在嘉立创里打开这块板的工程。')
    update({ stage: 'check', checked: false, message: '正在检查' })
    const { design } = saved
    let next = (await to.pcb(to.projectId, { kind: 'read' }, undefined, signal)).raw
    see(next)
    let issues = hard(inspectBoard(design, next))
    if (!issues.length) {
      const result = await to.pcb(to.projectId, { kind: 'drc' }, next, signal)
      if (same(result.raw) !== same(next)) throw Error('检查时电路板变了，请重新检查。')
      next = result.raw
      issues = drcIssues(next, result.violations ?? [{ ruleName: 'DRC 没有返回结果' }])
    }
    signal.throwIfAborted()
    see(next)
    update({
      status: issues.length ? 'failed' : 'done',
      stage: null,
      issues,
      checked: !issues.length,
      message: issues.length ? `还有 ${issues.length} 处要处理。` : '检查通过。',
    })
  }
  async function manufacture(
    action: 'export' | 'folder' | 'orderCn' | 'orderGlobal' | 'shop',
    signal: AbortSignal,
  ) {
    const to = target()
    if (!saved || !to || !raw || !state.checked || !state.board) throw Error('请先通过检查。')
    if (action !== 'folder' && state.confirm.some((c) => !c.ok))
      throw Error('黄色标出的地方还没确认，看过没问题再继续。')
    if (action === 'export') {
      update({ message: '正在生成生产文件' })
      const result = await to.pcb(to.projectId, { kind: 'export' }, raw, signal)
      const path = result.path ?? saved.path
      const mine = onBoard()
      if (!result.files || !path) throw Error('没有读到生产文件。')
      const made = files.produce(
        path,
        result.files,
        boardView(result.raw),
        saved.hashes,
        mine ? printMarks(mine.raw, mine.now) : [],
      )
      saved.hashes = made.hashes
      persist()
      return update({ status: 'done', files: made.files, ordered: null, message: '生产文件已生成。' })
    }
    if (action === 'shop') {
      update({ message: '正在把元件清单交给立创商城' })
      const { url } = await to.pcb(to.projectId, { kind: 'shop' }, raw, signal)
      signal.throwIfAborted()
      if (!url)
        return update({
          status: 'done',
          message: '嘉立创没有给出元件下单页，可能还没登录。也可以把导出的 BOM.csv 上传到立创商城配单。',
        })
      await ports.open(orderUrl(url))
      return update({ status: 'done', message: '已打开立创商城的元件下单页，以那里的价格为准。' })
    }
    const dir = state.files?.dir
    if (!dir || !files.verify(dir, saved.hashes)) throw Error('请先重新生成生产文件。')
    const zip = join(dir, 'Gerber.zip')
    if (action === 'folder') ports.reveal(zip)
    else {
      const cn = action === 'orderCn'
      const url = cn
        ? orderUrl((await to.pcb(to.projectId, { kind: 'orderCn' }, raw, signal)).url)
        : quote
      signal.throwIfAborted()
      await ports.open(url)
      if (!cn) ports.reveal(zip)
      state.ordered = cn ? 'cn' : 'global'
    }
    update({ status: 'done' })
  }

  async function say(said: string) {
    const provider = ports.provider('chat')
    const id = ++serial
    const put = (patch: Partial<CustomState['chat'][number]>) =>
      update({ chat: state.chat.map((m) => (m.id === id ? { ...m, ...patch } : m)) })
    const done = state.chat.filter((m) => m.status === 'done').slice(-6)
    const history: History = done.map((m) => ({ said: m.said, reply: m.reply }))
    update({
      chat: [
        ...state.chat.slice(-39),
        { id, said, reply: '', emotion: 'think', refs: [], status: 'thinking' },
      ],
    })
    const fail = (reply: string) => put({ status: 'error', emotion: 'sad', reply })
    if (!provider) return fail('还没选 AI。请先在设置里选 Codex，或填自己的 API 密钥。')
    if (!saved || (job && state.stage && ['plan', 'parts', 'wire'].includes(state.stage)))
      return fail('方案还没定下来，等我选好元件、连好线再聊这块板。')
    talking?.abort()
    const mine = new AbortController()
    talking = mine
    const { design } = saved
    const result = await answer(
      design,
      said,
      {
        stage: state.stage ?? state.status,
        issues: state.issues.map((i) => i.message),
        canChange: !job,
        review: job ? [] : state.review,
      },
      { provider, history, signal: mine.signal },
    ).catch(() => ({ ok: false as const, reason: 'api' as const }))
    if (mine.signal.aborted) return put({ status: 'stopped', reply: '这条先停下了。' })
    if (!result.ok) return fail(reasons[result.reason] ?? '这次没答上来，请再问一次。')
    const { reply, emotion, refs, change, board: redo } = result.value
    put({ status: 'done', reply, emotion, refs })
    if (job || saved?.design !== design) return
    if (redo) reshape(redo)
    if (change) begin(change, design)
    else if (redo) again()
  }
  function reshape({ layers, size }: { layers: 2 | 4 | null; size: 'bigger' | 'smaller' | null }) {
    const grow = shape.grow * (size ? steps[size] : 1)
    shape = { layers: layers ?? shape.layers, grow: Math.min(6, Math.max(0.4, grow)) }
    state.layers = shape.layers
  }
  function again() {
    raw = null
    Object.assign(state, {
      board: null,
      review: [],
      checked: false,
      files: null,
      ordered: null,
      print: null,
      printed: false,
      changes: null,
    })
    void work(rebuild)
  }
  function begin(text: string, from: Design | null, swap?: Swap | 'same', redo = false) {
    const { chat, revision } = state
    state = { ...blank(from ? chat : [], revision), request: from ? from.request : text }
    if (from) show(from)
    raw = null
    pending = null
    void work((signal) => build(text, from, signal, swap, undefined, redo))
  }
  // 从停下的地方接着做，方案和选好的元件都不重来。
  function carryOn(answer: string) {
    if (!pending || job) return
    const go = { ...pending, answer }
    pending = null
    state.stuck = null
    void work((signal) => build(go.text, go.from, signal, undefined, go))
  }

  return {
    snapshot: () => state,
    busy: () => !!job,
    act(input: unknown) {
      const action = input as CustomAction
      if (!action || typeof action !== 'object') return
      const text = 'text' in action && typeof action.text === 'string' ? action.text.trim() : ''
      switch (action.type) {
        case 'start':
          if (job || !text || text.length > 300) return
          if (
            action.prefs &&
            ['hand', 'factory'].includes(action.prefs.make) &&
            ['0805', '0603'].includes(action.prefs.size)
          )
            prefs = {
              make: action.prefs.make,
              size: action.prefs.size,
              max: sizes.find((n) => n === action.prefs?.max) ?? 60,
            }
          shape = { layers: action.layers === 4 ? 4 : 2, grow: 1 }
          name = typeof action.name === 'string' ? action.name.trim().slice(0, 40) : ''
          begin(text, null)
          return
        case 'swap': {
          const part = saved?.design.parts.find((p) => p.ref === action.ref)
          const to = part && alternatives(part.device.lcsc).find((p) => p.lcsc === action.lcsc)
          if (job || !saved || !part || !to) return
          const said = `把 ${part.ref} 换成 ${to.lcsc}（${to.name}，${to.use.slice(0, 40)}），其余都不变`
          begin(said, saved.design, { ref: part.ref, lcsc: to.lcsc })
          return
        }
        case 'make':
          if (job || !saved || !['hand', 'factory'].includes(action.make)) return
          prefs = { ...prefs, make: action.make }
          saved.prefs = { ...(saved.prefs ?? { size: '0603' }), make: action.make }
          persist()
          state.prefs = prefs
          show(saved.design)
          update()
          return
        case 'plate': {
          if (job || !saved || !isPlate(action.plate)) return
          const { color, finish, via, thickness, count } = action.plate
          plate = { color, finish, via, thickness, count }
          saved.plate = plate
          persist()
          state.plate = plate
          show(saved.design)
          update()
          return
        }
        case 'print': {
          if (job || !saved || !raw) return
          if (action.step === 'cancel') {
            settled()
            return update()
          }
          const wish = 'wish' in action ? readWish(action.wish) : null
          if (action.step === 'preview') {
            if (wish) preview(wish)
            return update()
          }
          if (!state.checked || (action.step === 'put' && !wish)) return
          if (action.step === 'wipe' && !onBoard()) return
          void work(async (signal) => {
            const to = target()
            if (!to) throw Error('请先在嘉立创里打开这块板的工程。')
            await put(wish, to, signal)
          })
          return
        }
        case 'say':
          if (!text || text.length > 300) return
          // 正等着拿主意时，说的话就是答复。
          if (pending && !job && state.stuck?.asks.length) carryOn(text)
          else void say(text)
          return
        case 'choose':
          if (Object.hasOwn(answers, action.how) && state.stuck) {
            const asks = state.stuck.asks.map((a) => `${a.ref}（${a.role}）`).join('、')
            const say = answers[action.how]
            carryOn(say && `${asks}：${say}`)
          }
          return
        case 'redraw':
          if (!job && saved && state.nets.length) {
            const { design } = saved
            begin('', design, 'same')
          }
          return
        case 'confirm': {
          const item = state.confirm.find((c) => c.ref === action.ref)
          if (job || !saved || !item || typeof action.ok !== 'boolean') return
          saved.confirmed = [...(saved.confirmed ?? []).filter((r) => r !== action.ref)]
          if (action.ok) saved.confirmed.push(action.ref)
          persist()
          const confirm = state.confirm.map((c) => (c.ref === action.ref ? { ...c, ok: action.ok } : c))
          update({ confirm, ...(!action.ok && { files: null, ordered: null }) })
          return
        }
        case 'stop':
          job?.abort()
          talking?.abort()
          return
        case 'retry':
          // 同一个需求从头重做，还画进那个工程。
          if (!job && state.request)
            begin(state.request, null, undefined, saved?.design.request === state.request)
          return
        case 'board': {
          if (job || !saved || !state.nets.length) return
          const { layers, size } = action
          reshape({
            layers: layers === 2 || layers === 4 ? layers : null,
            size: size === 'bigger' || size === 'smaller' ? size : null,
          })
          again()
          return
        }
        case 'back':
          if (!job && saved?.previous) {
            const { previous, design } = saved
            saved.previous = design
            begin('', previous, 'same')
          }
          return
        case 'check':
          if (!job && saved) void work(check)
          return
        case 'export':
        case 'shop':
        case 'folder':
        case 'orderCn':
        case 'orderGlobal':
          if (!job && saved) void work((signal) => manufacture(action.type as 'export', signal))
          return
        case 'reset':
          if (!job) {
            pending = null
            state = blank([], state.revision)
            update()
          }
      }
    },
    // 用户在嘉立创里拖了元件：面板跟着动，之前的检查作废。
    observe(next: RawBoard) {
      if (job || !saved || !target() || !next.parts.length) return false
      if (raw && same(raw) === same(next)) return true
      const first = !raw
      see(next)
      if (first) update()
      else {
        const issues = hard(inspectBoard(saved.design, next))
        update({
          status: 'failed',
          checked: false,
          files: null,
          issues,
          message: issues.length
            ? `你刚改了电路板，有 ${issues.length} 处要看一下。`
            : '你刚改了电路板，请重新检查。',
        })
      }
      return true
    },
    owns: (projectId: string | null) => !!projectId && saved?.projectId === projectId,
    dispose() {
      job?.abort()
      talking?.abort()
    },
  }
}
