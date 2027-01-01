import { AnimatePresence, motion } from 'motion/react'
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import type { Cost, CustomStage, CustomState, Prefs, State } from '../shared/types'
import { Icon } from './icons'
import { enter, type Level } from './motion'
import {
  type Buy,
  Confirm,
  Issues,
  type Layer,
  Layers,
  markIssues,
  Order,
  orderTexts,
  PcbBoard,
  Routes,
} from './pcb'
import { PrintForm } from './print'
import { PartSymbol, type SymbolName } from './symbols'
import { Toggle } from './toggle'
import { Bubble } from './xiaoxin'

type Plan = NonNullable<CustomState['plan']>
type Part = Plan['parts'][number]
type Net = CustomState['nets'][number]

const stages: [CustomStage, string][] = [
  ['plan', '方案'],
  ['parts', '选件'],
  ['wire', '连线'],
  ['draw', '画图'],
  ['place', '摆放'],
  ['route', '布线'],
  ['check', '检查'],
]
const examples = ['光敏电阻自动路灯', '温度太高就响的报警器', 'USB 供电的三色氛围灯']
const review = [
  '有正负极的元件，先对着原理图确认方向，尤其是灯、二极管和电解电容。',
  '芯片的 1 脚要对准板上的圆点标记。',
  '接口的正负极写在原理图上，接线前再对一遍。',
]
const solder = '寄回来的是空板，元件照着 BOM.csv 另外买。插件元件要自己焊，先焊矮的，再焊高的。'
const symbols: Partial<Record<Part['kind'], SymbolName>> = {
  resistor: 'resistor',
  sensor: 'resistor',
  potentiometer: 'resistor',
  fuse: 'resistor',
  capacitor: 'capacitor',
  led: 'led',
  diode: 'led',
  switch: 'button',
}

// 一个功能块的连接图：横线是网络，竖着的是元件，圆点表示接在这条线上。
const box = { w: 340, h: 250, top: 26, bottom: 222, left: 78, right: 332 }
export function circuit(parts: Part[], nets: Net[], flow: string[] = []) {
  const refs = parts.map((p) => p.ref)
  const rank = (n: Net) => (n.kind === 'power' ? 0 : n.kind === 'ground' ? 2 : 1)
  const place = (n: Net) => (flow.includes(n.name) ? flow.indexOf(n.name) : flow.length)
  const rows = nets
    .filter((n) => n.refs.some((r) => refs.includes(r)))
    .toSorted((a, b) => rank(a) - rank(b) || (b.voltage ?? 0) - (a.voltage ?? 0) || place(a) - place(b))
  const gap = (box.bottom - box.top) / Math.max(1, rows.length - 1)
  const rails = rows.map((net, i) => ({ net, y: rows.length > 1 ? box.top + i * gap : 124 }))
  const step = (box.right - box.left) / parts.length
  const columns = parts.map((part, i) => {
    const ys = rails.filter((r) => r.net.refs.includes(part.ref)).map((r) => r.y)
    // 符号放在相邻两个接点之间最宽的地方，不压住圆点。
    let middle = (ys[0] ?? 124) + (ys.length ? 24 : 0)
    let widest = 0
    for (let k = 1; k < ys.length; k++)
      if (ys[k] - ys[k - 1] > widest) {
        widest = ys[k] - ys[k - 1]
        middle = (ys[k] + ys[k - 1]) / 2
      }
    return { part, x: box.left + step * (i + 0.5), ys, middle }
  })
  return { rails, columns, step }
}

function Circuit({
  plan,
  nets,
  block,
  flow,
  focus,
}: {
  plan: Plan
  nets: Net[]
  block: Plan['blocks'][number]
  flow: string[]
  focus: string[]
}) {
  const parts = plan.parts.filter((p) => block.refs.includes(p.ref))
  const { rails, columns, step } = circuit(parts, nets, flow)
  const small = step < 44
  return (
    <svg
      className="board circuit"
      viewBox={`0 0 ${box.w} ${box.h}`}
      role="img"
      aria-label={`${block.name}，${parts.map((p) => `${p.ref} ${p.role}`).join('，')}`}
    >
      {rails.map(({ net, y }, i) => {
        const at = flow.indexOf(net.name)
        return (
          <g key={net.name} className={`rail ${net.kind}`}>
            <path
              className="enter"
              pathLength="1"
              style={{ animationDelay: `${i * 60}ms` }}
              d={`M${box.left - 4} ${y}H${box.right}`}
            />
            {at >= 0 && (
              <path
                className="current"
                style={{ animationDelay: `${at * -0.3}s` }}
                d={`M${box.left - 4} ${y}H${box.right}`}
              />
            )}
            <text x={box.left - 9} y={y + 3.5} textAnchor="end">
              {net.name.length > 11 ? `${net.name.slice(0, 10)}…` : net.name}
            </text>
          </g>
        )
      })}
      {columns.map(({ part, x, ys, middle }, i) => {
        const symbol = symbols[part.kind]
        const upright = symbol === 'resistor'
        const scale = small ? 0.62 : 0.8
        const half = symbol ? (upright ? 28 : 22) * scale : 16
        const low = Math.min(...ys, middle - half)
        const high = Math.max(...ys, middle + half)
        return (
          <g
            key={part.ref}
            className={`part on${focus.includes(part.ref) ? ' active' : ''}`}
            style={{ '--i': i } as CSSProperties}
          >
            <title>{`${part.ref} ${part.name || part.role}`}</title>
            <path d={`M${x} ${low}V${middle - half}M${x} ${middle + half}V${high}`} />
            {ys.map((y) => (
              <circle key={y} className="dot" cx={x} cy={y} r="2.800" />
            ))}
            <g transform={`translate(${x} ${middle}) rotate(${upright ? 90 : 0}) scale(${scale})`}>
              {symbol ? (
                <PartSymbol name={symbol} />
              ) : (
                <rect className="body" x="-19" y="-20" width="38" height="40" rx="4" />
              )}
            </g>
            <text
              className="ref"
              x={symbol ? x + (upright ? 9 : 12) : x}
              y={middle + 4}
              textAnchor={symbol ? 'start' : 'middle'}
            >
              {part.ref}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function Blocks({ plan, focus, pick }: { plan: Plan; focus: string[]; pick: (id: string) => void }) {
  return (
    <div className="blocks">
      {plan.blocks.map((b, i) => (
        <motion.button
          type="button"
          key={b.id}
          className={
            b.refs.some((r) => focus.includes(r)) && focus.length < plan.parts.length
              ? 'block active'
              : 'block'
          }
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: i * 0.08, ease: enter }}
          onClick={() => pick(b.id)}
        >
          <strong>{b.name}</strong>
          <small>{b.purpose}</small>
          <span className="refs">
            {b.refs.map((r) => (
              <i key={r}>{r}</i>
            ))}
          </span>
        </motion.button>
      ))}
    </div>
  )
}

function Progress({ stage }: { stage: CustomStage | null }) {
  const at = stages.findIndex(([id]) => id === stage)
  return (
    <ol className="steps" aria-label="进度">
      {stages.map(([id, name], i) => (
        <li
          key={id}
          aria-current={i === at ? 'step' : undefined}
          className={i < at ? 'pass' : undefined}
        >
          {name}
        </li>
      ))}
    </ol>
  )
}

const money = (v: number) => `¥${v.toFixed(2)}`
const makers = { hand: '自己焊', factory: '工厂贴片' }
const sizes = { '0805': '好焊（0805）', '0603': '小巧（0603）' }
const limits = { '40': '40', '60': '60', '80': '80', '100': '100' }
const sheets = { '2': '两层', '4': '四层' }

// 点开一个元件，看它是什么、为什么选它，也能换。
function Parts({ plan, swap }: { plan: Plan; swap: (ref: string, lcsc: string) => void }) {
  const [open, setOpen] = useState<string>()
  return (
    <ul className="bom" aria-label="器件清单">
      {plan.parts.map((p) => (
        <li key={p.ref} className={open === p.ref ? 'open' : undefined}>
          <button
            type="button"
            aria-expanded={open === p.ref}
            onClick={() => setOpen(open === p.ref ? undefined : p.ref)}
          >
            <small>{p.ref}</small>
            <span>{p.label || p.name || p.role}</span>
          </button>
          {open === p.ref && (
            <div className="detail" ref={(e) => e?.scrollIntoView({ block: 'nearest' })}>
              <p>
                {p.role}。{p.why}
              </p>
              <small>
                {p.spec}
                <br />
                型号 {p.name}，封装 {p.footprint || '未知'}，立创编号 {p.lcsc}
              </small>
              {p.options.length ? (
                p.options.map((o) => (
                  <div className="option" key={o.lcsc}>
                    <span>
                      {o.name}
                      <small>
                        {o.use}，5 块板约 {o.price === null ? '未知' : money(o.price)}
                      </small>
                    </span>
                    <button
                      type="button"
                      aria-label={`${p.ref} 换成 ${o.lcsc}`}
                      onClick={() => swap(p.ref, o.lcsc)}
                    >
                      换成这个
                    </button>
                  </div>
                ))
              ) : (
                <small>没有核对过的替换件。想换可以直接在下面告诉小芯。</small>
              )}
              {p.options.length > 0 && (
                <small>换完会在原来的工程里重新画、重新检查，上一版会先留备份。</small>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

// 程序认不准的地方，照样画出来，看过才能下单。
function Check({
  list,
  set,
}: {
  list: CustomState['confirm']
  set: (ref: string, ok: boolean) => void
}) {
  const left = list.filter((c) => !c.ok).length
  return (
    <section className="look-over" aria-label="要你确认的地方">
      <strong>{left ? `有 ${left} 处要你看一眼` : '都看过了'}</strong>
      {left > 0 && (
        <small>这几处资料不全，我判断不了对错，不代表一定有问题。看过没问题，才能导出和下单。</small>
      )}
      {list.map((c) => (
        <label key={c.ref + c.message}>
          <input type="checkbox" checked={c.ok} onChange={(e) => set(c.ref, e.target.checked)} />
          <span>
            {c.ref} {c.message}。
          </span>
        </label>
      ))}
    </section>
  )
}

// 按资料里的规则量一遍。都是建议，不拦着导出，所以不用警告的口气。
function Review({ rows }: { rows: CustomState['review'] }) {
  const order = [false, null, true]
  return (
    <section className="review" aria-label="布局体检">
      <small>按 PCB 设计资料量出来的。没做到的是还能更好的地方，不影响导出和下单。</small>
      <ul>
        {rows
          .toSorted((a, b) => order.indexOf(a.ok) - order.indexOf(b.ok))
          .map((r) => (
            <li key={r.title + r.message}>
              <strong>
                {r.title}
                <span className={r.ok ? 'good' : undefined}>
                  {r.ok ? '做到了' : r.ok === null ? '你对一下' : '还能更好'}
                </span>
              </strong>
              <p>{r.message}</p>
            </li>
          ))}
      </ul>
    </section>
  )
}

function Costs({
  cost,
  make,
  shop,
  ready,
}: {
  cost: Cost
  make: (make: Prefs['make']) => void
  shop: () => void
  ready: boolean
}) {
  const partial = cost.unknown.length > 0 || cost.board === null || cost.assembly === null
  const rows = cost.rows.toSorted((a, b) => (b.cost ?? Infinity) - (a.cost ?? Infinity))
  return (
    <div className="costs">
      <Toggle title={`做 ${cost.boards} 块，谁来焊？`} names={makers} value={cost.make} set={make} />
      <dl>
        <dt>元件</dt>
        <dd>{money(cost.parts)}</dd>
        <dt>打板</dt>
        <dd>{cost.board === null ? '未知' : `约 ${money(cost.board)}`}</dd>
        <dt>贴片</dt>
        <dd>
          {cost.make === 'hand'
            ? '不用'
            : cost.assembly === null
              ? '未知'
              : `约 ${money(cost.assembly)}`}
        </dd>
        <dt>合计</dt>
        <dd>
          <strong>
            {partial ? '至少' : '约'} {money(cost.total)}
          </strong>
        </dd>
      </dl>
      {partial && (
        <p className="caution">
          {cost.unknown.length > 0 && `${cost.unknown.join('、')} 查不到价格，`}
          写「未知」的没有算进合计。
        </p>
      )}
      <small>
        {cost.at} 查的参考价，不含运费和税
        {cost.make === 'hand' ? '，小元件按最少一包算' : ''}。
        {cost.global > 0 && `有 ${cost.global} 种是立创国际站的价格，通常比国内贵。`}
        打板{cost.make === 'factory' && '和贴片'}按嘉立创国际站的价格算，国内站可能更便宜。
      </small>
      <details>
        <summary>每种元件多少钱</summary>
        <ul>
          {rows.map((r) => (
            <li key={r.lcsc}>
              <span>
                {r.name} <small>{r.refs.join('、')}</small>
              </span>
              <small>{r.buy} 个</small>
              <span>{r.cost === null ? '未知' : money(r.cost)}</span>
            </li>
          ))}
        </ul>
      </details>
      <button type="button" disabled={!ready} onClick={shop}>
        到立创商城看准确价格
      </button>
      <small>会把元件清单交给立创商城，打开它的下单页。买不买由你在网页上决定。</small>
    </div>
  )
}

function Ask({
  label,
  placeholder,
  submit,
  children,
  text,
  setText,
}: {
  label: string
  placeholder: string
  submit: (text: string) => void
  children: ReactNode
  text: string
  setText: (text: string) => void
}) {
  const composing = useRef(false)
  return (
    <form
      className="options composer"
      onSubmit={(e) => {
        e.preventDefault()
        if (composing.current || !text.trim()) return
        submit(text.trim())
        setText('')
      }}
    >
      <input
        aria-label={label}
        placeholder={placeholder}
        maxLength={300}
        value={text}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (composing.current || e.nativeEvent.isComposing)) e.preventDefault()
        }}
        onChange={(e) => setText(e.target.value)}
      />
      {children}
    </form>
  )
}

export function Design({
  state,
  settings,
  example,
  visible,
  level,
}: {
  state: State
  settings: () => void
  example: () => void
  visible: boolean
  level: Level
}) {
  const { custom: c, lesson } = state
  const act = window.panel.custom
  const { plan, board, story, focus, status, stage } = c
  const running = status === 'running'
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string>()
  const [view, setView] = useState<'plan' | 'board'>('board')
  const [layer, setLayer] = useState<Layer>('both')
  const [list, setList] = useState<'parts' | 'cost' | 'print' | 'review'>()
  const [prefs, setPrefs] = useState(c.prefs)
  const [name, setName] = useState('')
  const [layers, setLayers] = useState<2 | 4>(2)
  const [buy, setBuy] = useState<Buy>()
  const online = state.settings.ai !== 'off'
  const unseen = c.confirm.filter((x) => !x.ok).length
  const asks = c.stuck?.asks ?? []

  // 画到哪一块就讲哪一块。用户自己点开别的块时，等下一块开始再跟上。
  useEffect(() => {
    if (focus.block) setPicked(undefined)
  }, [focus.block])
  const [shown, setShown] = useState<string>()
  useEffect(() => {
    if (focus.block) setShown(focus.block)
  }, [focus.block])
  const id = picked ?? focus.block ?? (running && stage !== 'plan' ? shown : undefined)
  const block = plan?.blocks.find((b) => b.id === id)
  const onBoard = !!board && view === 'board'
  const hasBoard = !!board
  useEffect(() => {
    if (hasBoard) setView('board')
  }, [hasBoard])
  useEffect(() => {
    if (!c.files) setBuy(undefined)
  }, [c.files])
  // 还没开始画就失败了，把那句话放回输入框，不用重写。
  const lost = status === 'failed' && !plan ? c.request : ''
  useEffect(() => {
    if (lost) setText((now) => now || lost)
  }, [lost])
  const last = c.chat.at(-1)
  const talking = last?.status === 'thinking'
  const active =
    !running && last?.status === 'done' && last.refs.length ? last.refs : (block?.refs ?? [])

  const feed = useRef<HTMLDivElement>(null)
  // 只在对话有新内容时滚到底，别的状态更新不打断正在看的地方。
  const scene = last && `${last.id}-${last.status}`
  useEffect(() => {
    if (scene) feed.current?.scrollTo({ top: feed.current.scrollHeight })
  }, [scene])
  useEffect(() => {
    const box = feed.current
    const target = list && box?.querySelector('.bom, .costs, .print-form')
    if (box && target)
      box.scrollBy({ top: target.getBoundingClientRect().top - box.getBoundingClientRect().top })
  }, [list])

  // 选正反面时，板子跟着换到能看见的那一面。
  const lookAt = useCallback((side: 'front' | 'back') => {
    setView('board')
    setPicked(undefined)
    setLayer(side === 'front' ? 'both' : 'bottom')
  }, [])

  if (status === 'idle' || (!plan && !running)) {
    return (
      <div className="lesson custom" hidden={!visible}>
        <section className="stage welcome" aria-label="开始">
          <Bubble emotion={status === 'failed' ? 'sad' : 'wave'}>
            {c.message ||
              '告诉我你想做什么，一句话就行。我来选元件、画原理图、排电路板，边画边讲给你听。'}
          </Bubble>
        </section>
        <section className="dock" aria-label="行动区">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (!text.trim()) return
              act({ type: 'start', text: text.trim(), prefs, layers, name: name.trim() })
              setText('')
              setName('')
            }}
          >
            <div className="feed">
              <h1>想做一块什么板？</h1>
              <textarea
                aria-label="想做什么板"
                placeholder="学校让我们做光敏电阻自动路灯，帮我画一个控制板"
                rows={3}
                maxLength={300}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="quick">
                {examples.map((e) => (
                  <button key={e} type="button" onClick={() => setText(e)}>
                    {e}
                  </button>
                ))}
              </div>
              <div className="wishes">
                <Toggle
                  title="谁来焊？"
                  names={makers}
                  value={prefs.make}
                  set={(make) => setPrefs({ ...prefs, make })}
                />
                <Toggle
                  title="小元件要多大？"
                  names={sizes}
                  value={prefs.size}
                  set={(size) => setPrefs({ ...prefs, size })}
                />
                <Toggle
                  title="最多用多少个元件？"
                  names={limits}
                  value={`${prefs.max ?? 60}` as keyof typeof limits}
                  set={(n) => setPrefs({ ...prefs, max: Number(n) as Prefs['max'] })}
                />
                <Toggle
                  title="电路板几层？"
                  names={sheets}
                  value={`${layers}` as const}
                  set={(n) => setLayers(n === '4' ? 4 : 2)}
                />
                <label className="name">
                  工程名字
                  <input
                    placeholder="空着就按板子的主题取"
                    maxLength={40}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              </div>
              <small>
                {layers === 4
                  ? '四层板中间多一层地和一层电源，线多、芯片脚多时好布，打板更贵。'
                  : '一般的板两层就够，线太多布不通时可以再换成四层。'}
                元件越多，画得越久。
              </small>
              <small>
                会新建一个工程，不动你自己的图；之后再改，都在这个工程里改。目前做 24V
                以内的低压小板，WiFi、蓝牙用现成模块插上去。不做市电和锂电池充电。
              </small>
            </div>
            <div className="foot">
              {!online && (
                <p className="note-line">
                  要先接上 AI 才能设计。
                  <button type="button" className="link" onClick={settings}>
                    去设置
                  </button>
                </p>
              )}
              <div className="actions">
                <button type="button" className="quiet" onClick={example}>
                  看一个例子
                </button>
                <button
                  type="submit"
                  className="primary"
                  disabled={!text.trim() || !online || !!lesson.busy}
                >
                  开始画
                </button>
              </div>
            </div>
          </form>
        </section>
      </div>
    )
  }

  const order = plan?.blocks.findIndex((b) => b.id === id) ?? -1
  const next = plan?.blocks[(order + 1) % plan.blocks.length]
  const said = block && (story[block.id]?.say ?? block.purpose)
  return (
    <div className="lesson custom" hidden={!visible}>
      <div className="top">
        <div className="between">
          <strong className="now">{plan?.title ?? '正在想方案'}</strong>
          {!running && (
            <button type="button" className="link" onClick={() => act({ type: 'reset' })}>
              做一块新板
            </button>
          )}
        </div>
        {running && <Progress stage={stage} />}
      </div>
      <section className={`stage${board ? ' barred' : ''}`} aria-label={onBoard ? '电路板' : '电路方案'}>
        <div className={onBoard ? 'layer' : 'layer plan'}>
          <AnimatePresence mode="wait" initial={false}>
            {onBoard ? (
              <PcbBoard
                key="board"
                board={board}
                focus={level !== 'off' && picked ? active : []}
                active={active}
                marks={markIssues(c.issues)}
                layer={layer}
                print={c.print}
                color={c.files ? c.plate.color : undefined}
              />
            ) : plan && block && c.nets.length ? (
              <motion.div
                key={block.id}
                className="fill-layer"
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.28, ease: enter }}
              >
                <Circuit
                  plan={plan}
                  nets={c.nets}
                  block={block}
                  flow={story[block.id]?.flow ?? []}
                  focus={focus.refs.length < block.refs.length ? focus.refs : []}
                />
              </motion.div>
            ) : plan ? (
              <Blocks key="blocks" plan={plan} focus={focus.refs} pick={setPicked} />
            ) : (
              <div key="wait" className="welcome">
                <Bubble emotion="think">「{c.request}」，我想想怎么做最合适…</Bubble>
              </div>
            )}
          </AnimatePresence>
        </div>
        {board && (
          <div className="stage-bar">
            <button type="button" onClick={() => setView(onBoard ? 'plan' : 'board')}>
              {onBoard ? '看电路' : '看电路板'}
            </button>
            {onBoard && board.tracks.length > 0 && (
              <Layers layer={layer} set={setLayer} count={board.layers} />
            )}
          </div>
        )}
      </section>
      <section className="dock" aria-label="行动区">
        <div className="feed" ref={feed}>
          {buy ? (
            <>
              <p>{orderTexts.buy[buy].ask}</p>
              <Confirm to={buy} />
            </>
          ) : (
            <>
              <p role="status" className={status === 'failed' ? 'caution' : 'task'}>
                {c.message}
              </p>
              {asks.length > 0 && (
                <div className="choices">
                  <button type="button" onClick={() => act({ type: 'choose', how: 'drop' })}>
                    去掉这部分功能
                  </button>
                  <button type="button" onClick={() => act({ type: 'choose', how: 'again' })}>
                    照原样再试一次
                  </button>
                  <small>也可以在下面直接告诉我用哪个型号，或者想怎么改。</small>
                </div>
              )}
              {c.changes && <p className="muted">这次改动：{c.changes}</p>}
              {!running && !c.files && c.notes.length > 0 && (
                <div className="muted">
                  和最初方案不同的地方：
                  <ul className="notes">
                    {c.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}
              {!running && !c.files && c.doubts.length > 0 && (
                <div className="muted">
                  我拿不准、你最好留意的：
                  <ul className="notes">
                    {c.doubts.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}
              {!running && !c.files && c.confirm.length > 0 && (
                <Check list={c.confirm} set={(ref, ok) => act({ type: 'confirm', ref, ok })} />
              )}
              {plan && !block && (running || status === 'done') && !c.files && (
                <Bubble emotion={status === 'done' ? 'celebrate' : 'happy'}>
                  {plan.summary}
                  {plan.assumptions.length > 0 && (
                    <span className="assumed">
                      我先这样定：
                      {plan.assumptions.map((a) => a.replace(/[。；，;,.\s]+$/, '')).join('；')}
                      。想改随时说。
                    </span>
                  )}
                </Bubble>
              )}
              {block && (
                <Bubble emotion="happy">
                  <strong>{block.name}</strong>
                  {'\n'}
                  {said}
                </Bubble>
              )}
              {c.issues.length > 0 && <Issues issues={c.issues} disabled />}
              {status === 'failed' && !running && c.issues.length > 0 && c.nets.length > 0 && (
                <div className="choices">
                  <button type="button" onClick={() => act({ type: 'board', size: 'bigger' })}>
                    放大板子，重新摆放和布线
                  </button>
                  {c.layers === 2 && (
                    <button type="button" onClick={() => act({ type: 'board', layers: 4 })}>
                      换成四层板，重新布线
                    </button>
                  )}
                  <small>原理图不变，也不用再问 AI。重做前会先留一份备份。</small>
                </div>
              )}
              {c.files && (
                <Order
                  pcb={c}
                  review={review}
                  solder={solder}
                  plate={c.plate}
                  setPlate={(plate) => act({ type: 'plate', plate })}
                  smt={c.prefs.make === 'factory'}
                />
              )}
              {plan && !running && (
                <div className="links">
                  {next && (
                    <button type="button" className="quiet" onClick={() => setPicked(next.id)}>
                      {block ? `接着讲「${next.name}」` : '一块一块讲给我听'}
                    </button>
                  )}
                  {block && (
                    <button type="button" className="quiet" onClick={() => setPicked(undefined)}>
                      看整块
                    </button>
                  )}
                  <button
                    type="button"
                    className="quiet"
                    aria-expanded={list === 'parts'}
                    onClick={() => setList(list === 'parts' ? undefined : 'parts')}
                  >
                    {list === 'parts' ? '收起清单' : `${plan.parts.length} 个元件`}
                  </button>
                  {c.back && (
                    <button
                      type="button"
                      className="quiet"
                      title="在同一个工程里把改之前的那一版重新画出来"
                      onClick={() => act({ type: 'back' })}
                    >
                      换回上一版
                    </button>
                  )}
                  {c.cost && (
                    <button
                      type="button"
                      className="quiet"
                      aria-expanded={list === 'cost'}
                      onClick={() => setList(list === 'cost' ? undefined : 'cost')}
                    >
                      {list === 'cost'
                        ? '收起价格'
                        : `大概 ¥${Math.ceil(c.cost.total)}${c.cost.unknown.length ? ' 起' : ''}`}
                    </button>
                  )}
                  {c.review.length > 0 && (
                    <button
                      type="button"
                      className="quiet"
                      aria-expanded={list === 'review'}
                      onClick={() => setList(list === 'review' ? undefined : 'review')}
                    >
                      {list === 'review'
                        ? '收起体检'
                        : `布局体检 ${c.review.filter((r) => r.ok).length}/${c.review.filter((r) => r.ok !== null).length}`}
                    </button>
                  )}
                  {board && (c.checked || c.printed) && (
                    <button
                      type="button"
                      className="quiet"
                      aria-expanded={list === 'print'}
                      onClick={() => setList(list === 'print' ? undefined : 'print')}
                    >
                      {list === 'print' ? '先不印' : c.printed ? '改板上的字' : '印上自己的字'}
                    </button>
                  )}
                </div>
              )}
              {list === 'print' && !running && board && (
                <PrintForm state={c} ready={c.checked} act={act} side={lookAt} />
              )}
              {list === 'review' && !running && c.review.length > 0 && <Review rows={c.review} />}
              {list === 'parts' && plan && !running && (
                <Parts plan={plan} swap={(ref, lcsc) => act({ type: 'swap', ref, lcsc })} />
              )}
              {list === 'cost' && c.cost && !running && (
                <Costs
                  cost={c.cost}
                  ready={c.checked && !unseen}
                  make={(make) => act({ type: 'make', make })}
                  shop={() => act({ type: 'shop' })}
                />
              )}
              {c.chat.map((m) => (
                <div className="exchange" key={m.id}>
                  <div className="bubble student">{m.said}</div>
                  <Bubble emotion={m.emotion}>{m.reply || '小芯正在想…'}</Bubble>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="foot">
          {buy ? (
            <div className="actions">
              <button type="button" className="quiet" onClick={() => setBuy(undefined)}>
                返回
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  act({ type: buy === 'cn' ? 'orderCn' : 'orderGlobal' })
                  setBuy(undefined)
                }}
              >
                打开下单网页
              </button>
            </div>
          ) : (
            !running && (
              <div className="actions">
                {list === 'print' && board ? (
                  <>
                    {c.printed && (
                      <button
                        type="button"
                        className="quiet"
                        disabled={!c.checked}
                        onClick={() => {
                          act({ type: 'print', step: 'wipe' })
                          setList(undefined)
                        }}
                      >
                        擦掉
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={!c.checked || !c.print?.draft || !c.print.view}
                      onClick={() => {
                        if (c.print) act({ type: 'print', step: 'put', wish: c.print.wish })
                        setList(undefined)
                      }}
                    >
                      {c.printed ? '改成这样' : '印上去'}
                    </button>
                  </>
                ) : c.files ? (
                  <Routes choose={setBuy} disabled={false} />
                ) : c.checked ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={unseen > 0}
                    onClick={() => act({ type: 'export' })}
                  >
                    {unseen ? `先确认上面 ${unseen} 处` : '导出生产文件'}
                  </button>
                ) : board ? (
                  <button type="button" className="primary" onClick={() => act({ type: 'check' })}>
                    重新检查
                  </button>
                ) : (
                  <>
                    <button type="button" className="quiet" onClick={() => act({ type: 'retry' })}>
                      从头重做
                    </button>
                    {c.stuck ? (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => act({ type: 'choose', how: asks.length ? 'other' : 'again' })}
                      >
                        {asks.length ? '换个做法' : '接着做'}
                      </button>
                    ) : (
                      c.nets.length > 0 && (
                        <button
                          type="button"
                          className="primary"
                          onClick={() => act({ type: 'redraw' })}
                        >
                          再画一次
                        </button>
                      )
                    )}
                  </>
                )}
              </div>
            )
          )}
          {!buy && (
            <Ask
              label="问小芯，或者说想改什么"
              placeholder={
                running
                  ? '边画边问我…'
                  : asks.length
                    ? '用哪个型号，或者想怎么改'
                    : '问问题，或者说想改什么'
              }
              text={text}
              setText={setText}
              submit={(t) => act({ type: 'say', text: t })}
            >
              <button
                type="submit"
                className="square"
                aria-label="发送"
                disabled={!text.trim() || talking}
              >
                <Icon name="send" />
              </button>
              {running && (
                <button
                  type="button"
                  className="square"
                  aria-label="停止"
                  title="停止"
                  onClick={() => act({ type: 'stop' })}
                >
                  <Icon name="stop" />
                </button>
              )}
            </Ask>
          )}
        </div>
      </section>
    </div>
  )
}
