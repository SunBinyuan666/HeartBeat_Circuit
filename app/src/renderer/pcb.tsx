import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import content from '../../../backend/content/lesson1-pcb.json'
import type { BoardView, PcbState, PcbStep, Plate, PrintView } from '../shared/types'
import { Icon } from './icons'
import { Checklist, PlateForm } from './plate'
import { Prints } from './print'

export const { steps: pcbTexts, groups: pcbGroups } = content
export const orderTexts = content
export const groupText = (id?: string | null) =>
  id ? pcbGroups[id as keyof typeof pcbGroups] : undefined

type Box = [number, number, number, number]
type Part = BoardView['parts'][number]
type Track = BoardView['tracks'][number]
const around = (boxes: Box[]): Box => [
  Math.min(...boxes.map((b) => b[0])),
  Math.min(...boxes.map((b) => b[1])),
  Math.max(...boxes.map((b) => b[2])),
  Math.max(...boxes.map((b) => b[3])),
]
const cross = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
const within = ([x1, y1, x2, y2]: Box, b: BoardView, edge = 0) =>
  x1 >= edge && y1 >= edge && x2 <= b.width - edge && y2 <= b.height - edge
const view = { w: 340, h: 266 }
// 刚转成电路板时，元件还散在板框外面，要一起放进画面。
export function frame(board: BoardView, refs: string[] = []) {
  const fit = (boxes: Box[], pad: number) => {
    const [x1, y1, x2, y2] = around(boxes)
    const scale = Math.min(view.w / (x2 - x1 + pad * 2), view.h / (y2 - y1 + pad * 2))
    return { scale, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 }
  }
  const all = board.parts.map((p) => p.box)
  if (board.outline || !all.length) all.push([0, 0, board.width, board.height])
  const whole = fit(all, 0.6)
  const chosen = board.parts.filter((p) => refs.includes(p.ref)).map((p) => p.box)
  const { cx, cy, scale: near } = chosen.length ? fit(chosen, 4) : whole
  const scale = Math.min(near, whole.scale * 1.9)
  return { scale, x: view.w / 2 - cx * scale, y: view.h / 2 - cy * scale }
}

// 大元件的位号写在身上，小元件写在旁边的空处，不盖住焊盘。
export function labels(board: BoardView) {
  const { x: left, y: top, scale } = frame(board)
  const size = 11 / scale
  const taken: Box[] = board.holes.map((h) => [
    h.x - h.d / 2,
    h.y - h.d / 2,
    h.x + h.d / 2,
    h.y + h.d / 2,
  ])
  const spots = new Map<string, [number, number]>()
  for (const p of board.parts) {
    const [x1, y1, x2, y2] = p.box
    const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2]
    const w = (p.ref.length * 0.64 * size) / 2
    const h = size / 2
    const free = ([x, y]: [number, number]) => {
      const box: Box = [x - w, y - h, x + w, y + h]
      return (
        (within(p.box, board)
          ? within(box, board, 0.4)
          : box[0] * scale + left > 0 &&
            box[2] * scale + left < view.w &&
            box[3] * scale + top < view.h) &&
        !taken.some((b) => cross(box, b)) &&
        !board.parts.some((q) => q !== p && cross(box, q.box))
      )
    }
    const around: [number, number][] = [
      [x2 + w + 0.3, my],
      [x1 - w - 0.3, my],
      [mx, y2 + h + 0.2],
      [mx, y1 - h - 0.2],
    ]
    const at = (Math.min(x2 - x1, y2 - y1) < 4 && around.find(free)) || [mx, my]
    taken.push([at[0] - w, at[1] - h, at[0] + w, at[1] + h])
    spots.set(p.ref, at)
  }
  return spots
}

// 下载口插错会把电源接反，在朝板子里面的一侧标出每个脚，写法和板上的小字一样。
export function pinNames(board: BoardView) {
  const port = board.parts.find((p) => p.role === 'swd')
  if (!port) return []
  const [x1, y1, x2, y2] = port.box
  const flat = x2 - x1 > y2 - y1
  const room = (flat ? x2 - x1 : y2 - y1) / port.pads.length
  if (room * frame(board).scale < 22) return []
  return port.pads.flatMap(({ net, x, y }) => {
    if (!net) return []
    const at: [number, number] = flat
      ? [x, port.y < board.height / 2 ? y2 + 0.5 : y1 - 0.5]
      : [port.x < board.width / 2 ? x2 + 1 : x1 - 1, y]
    return [{ text: net.replace(/^SW/, ''), at }]
  })
}

const idOf = (t: { x1: number; y1: number; x2: number; y2: number; net: string; layer?: number }) =>
  [t.net, t.layer, t.x1, t.y1, t.x2, t.y2].join()
// 飞线按网络编号，元件移动时同一根线跟着伸缩，不是消失再出现。
export function ratsOf(board: BoardView) {
  const count = new Map<string, number>()
  return board.rats.map((rat) => {
    const n = (count.get(rat.net) ?? 0) + 1
    count.set(rat.net, n)
    return { rat, id: `rat ${rat.net} ${n}`.replaceAll(' ', '_') }
  })
}
const idsOf = (board: BoardView) => [
  ...board.tracks.map(idOf),
  ...ratsOf(board).map((r) => r.id),
  ...board.pours.map((p) => `pour${p.layer}`),
]
// 一个网络一个网络地走，每段从上一段的末端接着画。
export function inOrder(tracks: Track[]) {
  const left = tracks.toSorted((a, b) => a.net.localeCompare(b.net))
  const done: { track: Track; from: [number, number] }[] = []
  let ends: [number, number][] = []
  const near = (x: number, y: number, [a, b]: [number, number]) => Math.hypot(x - a, y - b) < 0.02
  while (left.length) {
    const { net } = done.at(-1)?.track ?? left[0]
    let next: [number, boolean] | undefined
    for (const end of ends.toReversed()) {
      const i = left.findIndex((t) => t.net === net && (near(t.x1, t.y1, end) || near(t.x2, t.y2, end)))
      if (i < 0) continue
      next = [i, !near(left[i].x1, left[i].y1, end)]
      break
    }
    const [index, flip] = next ?? [0, false]
    const [track] = left.splice(index, 1)
    const a: [number, number] = [track.x1, track.y1]
    const b: [number, number] = [track.x2, track.y2]
    ends = next ? [...ends, flip ? a : b] : [a, b]
    done.push({ track, from: flip ? b : a })
  }
  return done
}

export type Layer = 'both' | 'top' | 'bottom' | 'ground' | 'power'
// 每种看法显示哪几层铜，后画的在上面。15 和 16 是四层板中间的两层。
const shows: Record<Layer, number[]> = { both: [2, 1], top: [1], bottom: [2], ground: [15], power: [16] }
const drawTime = 1300
export function PcbBoard({
  board,
  focus = [],
  active = focus,
  marks,
  layer = 'both',
  print,
  color,
  locate,
}: {
  board: BoardView
  focus?: string[]
  active?: string[]
  marks?: Map<string, number>
  layer?: Layer
  print?: { view: PrintView | null; draft: boolean } | null
  // 下单前按选的颜色显示。
  color?: Plate['color']
  locate?: (ref: string) => void
}) {
  const mask = useId()
  // 打开时已经有的直接显示，之后新出现的才播放动画，播完也算旧的。
  const [known, setKnown] = useState(() => new Set(idsOf(board)))
  const ids = idsOf(board).join(' ')
  useEffect(() => {
    const timer = setTimeout(() => setKnown(new Set(ids.split(' '))), drawTime + 500)
    return () => clearTimeout(timer)
  }, [ids])
  const [last, setLast] = useState(board)
  const [gone, setGone] = useState<BoardView['rats']>([])
  // 已经布过线时，改动的走线直接换上，不重播一遍布线。
  const [routed, setRouted] = useState(board.tracks.length > 0)
  if (last !== board) {
    setLast(board)
    setRouted(last.tracks.length > 0)
    if (board.tracks.length > last.tracks.length) {
      const now = new Set(board.rats.map(idOf))
      setGone(last.rats.filter((r) => !now.has(idOf(r))))
    } else if (board.tracks.length < last.tracks.length) setGone([])
  }
  const { x, y, scale } = frame(board, focus)
  const spots = labels(board)
  const order = inOrder(board.tracks)
  const delay = (i: number) => (routed ? 0 : (i / Math.max(1, order.length)) * drawTime)
  const sides = shows[layer]
  const copper = (n: number) => board.pours.find((p) => p.layer === n)?.net ?? 'GND'
  const dim = (on: boolean) => (active.length && !on ? ' dim' : '')
  const pads = board.parts.flatMap((p) => p.pads)
  const chosen = board.parts.filter((p) => active.includes(p.ref)).map((p) => p.box)
  const touches = (r: BoardView['rats'][number]) =>
    chosen.some((b) => cross([r.x1, r.y1, r.x1, r.y1], b) || cross([r.x2, r.y2, r.x2, r.y2], b))
  return (
    <svg
      className={`pcb show-${layer}`}
      data-color={color}
      viewBox={`0 0 ${view.w} ${view.h}`}
      role="img"
      aria-label={`你的电路板，${board.parts.length} 个元件，${board.rats.length ? `还有 ${board.rats.length} 处没连` : '全部连好了'}`}
    >
      <g className="camera" style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}>
        {board.outline && (
          <rect className="substrate" width={board.width} height={board.height} rx="0.4" />
        )}
        {sides.map(
          (n) =>
            board.pours.some((p) => p.layer === n) && (
              <g key={n} className={`pour l${n}${known.has(`pour${n}`) ? '' : ' fresh'}`}>
                {/* 铺铜会绕开别的网络，留出一圈空隙。 */}
                <mask
                  id={`${mask}${n}`}
                  maskUnits="userSpaceOnUse"
                  x="0"
                  y="0"
                  width="100%"
                  height="100%"
                >
                  <rect x="0.5" y="0.5" width={board.width - 1} height={board.height - 1} fill="#fff" />
                  {board.tracks
                    .filter((t) => t.layer === n && t.net !== copper(n))
                    .map((t) => (
                      <path
                        key={idOf(t)}
                        d={`M${t.x1} ${t.y1}L${t.x2} ${t.y2}`}
                        stroke="#000"
                        strokeLinecap="round"
                        strokeWidth={t.width + 0.5}
                      />
                    ))}
                  {pads
                    .filter((q) => q.net !== copper(n) && (n === 1 || q.hole))
                    .map((q) => (
                      <rect
                        key={`${q.x},${q.y}`}
                        x={q.x - q.w / 2 - 0.25}
                        y={q.y - q.h / 2 - 0.25}
                        width={q.w + 0.5}
                        height={q.h + 0.5}
                        rx={q.hole ? q.w : 0.2}
                      />
                    ))}
                  {board.vias
                    .filter((v) => v.net !== copper(n))
                    .map((v) => (
                      <circle key={`${v.x},${v.y}`} cx={v.x} cy={v.y} r="0.5" />
                    ))}
                  {board.holes.map((h) => (
                    <circle key={`${h.x},${h.y}`} cx={h.x} cy={h.y} r={h.d / 2 + 0.3} />
                  ))}
                </mask>
                <rect width={board.width} height={board.height} mask={`url(#${mask}${n})`} />
              </g>
            ),
        )}
        {sides.map((n) => (
          <g key={n} className={`copper l${n}`}>
            {order.map(
              ({ track: t, from }, i) =>
                t.layer === n && (
                  <path
                    key={idOf(t)}
                    className={known.has(idOf(t)) ? undefined : 'fresh'}
                    d={`M${t.x1} ${t.y1}L${t.x2} ${t.y2}`}
                    strokeWidth={t.width}
                    style={{
                      transformOrigin: `${from[0]}px ${from[1]}px`,
                      animationDelay: `${delay(i)}ms`,
                    }}
                  />
                ),
            )}
          </g>
        ))}
        {board.vias.map((v) => (
          <circle key={`${v.x},${v.y}`} className="via" cx={v.x} cy={v.y} r="0.26" />
        ))}
        {board.holes.map((h) => (
          <circle key={`${h.x},${h.y}`} className="hole" cx={h.x} cy={h.y} r={h.d / 2} />
        ))}
        {gone.map((r) => (
          <path
            key={idOf(r)}
            className="rat gone"
            d={`M${r.x1} ${r.y1}L${r.x2} ${r.y2}`}
            style={{ animationDelay: `${delay(order.findLastIndex((o) => o.track.net === r.net))}ms` }}
          />
        ))}
        {ratsOf(board).map(({ rat: r, id }) => (
          <path
            key={id}
            className={`rat${known.has(id) ? '' : ' fresh'}${dim(touches(r))}`}
            d={`M${r.x1} ${r.y1}L${r.x2} ${r.y2}`}
          />
        ))}
        {pinNames(board).map(({ text, at }) => (
          <text
            key={text}
            className="label pin"
            y="0.36em"
            style={{ transform: `translate(${at[0]}px, ${at[1]}px) scale(${1 / scale})` }}
          >
            {text}
          </text>
        ))}
        {board.parts.map((p) => (
          <Chip
            key={p.ref}
            part={p}
            spot={spots.get(p.ref) ?? [p.x, p.y]}
            text={(focus.length ? 13 : 11) / scale / 11}
            mark={marks?.get(p.ref)}
            dim={dim(active.includes(p.ref))}
            locate={locate}
          />
        ))}
        {print?.view &&
          (layer === 'both' || layer === (print.view.side === 'front' ? 'top' : 'bottom')) && (
            <Prints view={print.view} draft={print.draft} />
          )}
      </g>
    </svg>
  )
}

function Chip({
  part: p,
  spot,
  text,
  mark,
  dim,
  locate,
}: {
  part: Part
  spot: [number, number]
  text: number
  mark?: number
  dim: string
  locate?: (ref: string) => void
}) {
  // 元件转了方向时，从原来的角度转过去。
  const body = useRef<SVGGElement>(null)
  const angle = useRef(p.rot)
  useLayoutEffect(() => {
    const turn = ((((p.rot - angle.current + 180) % 360) + 360) % 360) - 180
    angle.current = p.rot
    if (!turn || body.current?.closest('[data-motion="off"]')) return
    body.current?.animate?.([{ transform: `rotate(${turn}deg)` }, { transform: 'none' }], {
      duration: 500,
      easing: 'cubic-bezier(0.65, 0, 0.35, 1)',
    })
  }, [p.rot])
  const [x1, y1, x2, y2] = p.box
  const box = { x: x1 - p.x, y: y1 - p.y, width: x2 - x1, height: y2 - y1 }
  const at = (x: number, y: number) => ({
    transform: `translate(${x - p.x}px, ${y - p.y}px) scale(${text})`,
  })
  return (
    <g
      data-ref={p.ref}
      className={`chip ${p.role}${mark ? ' fault' : ''}${dim}`}
      style={{ transform: `translate(${p.x}px, ${p.y}px)` }}
    >
      <g ref={body}>
        <rect className="shell" {...box} rx="0.3" />
        {p.pads.map((q) =>
          q.hole ? (
            <g key={q.number}>
              <circle className="pad" cx={q.x - p.x} cy={q.y - p.y} r={q.w / 2} />
              <circle className="hole" cx={q.x - p.x} cy={q.y - p.y} r={q.hole / 2} />
            </g>
          ) : (
            <rect
              key={q.number}
              className={q.net ? 'pad flat' : 'pad flat idle'}
              x={q.x - p.x - q.w / 2}
              y={q.y - p.y - q.h / 2}
              width={q.w}
              height={q.h}
              rx="0.08"
            />
          ),
        )}
      </g>
      <text className="label" y="0.36em" style={at(...spot)}>
        {p.ref}
      </text>
      {locate && (
        <foreignObject {...box}>
          <button
            type="button"
            className="slot"
            title={`在嘉立创里看 ${p.ref}`}
            aria-label={`在嘉立创里看 ${p.ref}`}
            onClick={() => locate(p.ref)}
          />
        </foreignObject>
      )}
      {mark && (
        <g className="mark" style={at(x2, y1)}>
          <circle r="8" />
          <text data-issue={mark} y="0.36em">
            {mark}
          </text>
        </g>
      )}
    </g>
  )
}

// 外层 1 oz 铜、温升 10 °C 时的载流估算（IPC-2221）。
export function trackAmps(mm: number) {
  const area = (mm / 0.0254) * 1.37
  return 0.048 * 10 ** 0.44 * area ** 0.725
}

function Distance({ mm }: { mm: number }) {
  // 只示意趋势：回路越长，抖得越厉害。
  const drop = 5 + Math.min(mm, 15) * 2.6
  const edge = 232 - mm * 10
  const good = mm <= 3
  const wave = Array.from({ length: 6 }, (_, i) => {
    const at = i * 80
    return `L${at + 20} 0L${at + 27} ${drop}L${at + 40} ${-drop / 4}L${at + 52} 0`
  }).join('')
  return (
    <svg className="scene" viewBox="0 0 328 230" role="img" aria-label={`电容离电源脚 ${mm} 毫米`}>
      <rect className="screen" x="12" y="14" width="304" height="100" rx="10" />
      <text className="note" x="24" y="34" textAnchor="start">
        主控电源脚上的电压
      </text>
      <svg x="12" y="14" width="304" height="100" viewBox="0 0 304 100" aria-hidden="true">
        <g transform="translate(0 50)">
          <g className="scroll-wave">
            <path className={good ? 'signal good' : 'signal bad'} d={`M0 0${wave}`} />
          </g>
        </g>
      </svg>
      <path className={good ? 'wire' : 'wire hot'} d={`M${edge} 164H232M${edge} 196H232`} />
      <rect className="body" x={edge - 28} y="154" width="28" height="52" rx="4" />
      <text className="name" x={edge - 14} y="185">
        C1
      </text>
      <rect className="body" x="232" y="140" width="84" height="80" rx="6" />
      <text className="note" x="239" y="168" textAnchor="start">
        3V3
      </text>
      <text className="note" x="239" y="200" textAnchor="start">
        GND
      </text>
      <text className="name" x="292" y="185">
        U1
      </text>
      <text className="readout small" x={Math.min(200, (edge + 232) / 2)} y="142">
        {mm} mm
      </text>
    </svg>
  )
}

function Width({ mm }: { mm: number }) {
  const amps = trackAmps(mm)
  return (
    <svg className="scene" viewBox="0 0 328 230" role="img" aria-label={`线宽 ${mm} 毫米`}>
      <path className="trace" d="M52 92H276" style={{ strokeWidth: mm * 24 }} />
      <path
        className="current"
        d="M52 92H276"
        style={{ animationDuration: `${Math.max(0.35, 1.8 / (0.5 + amps))}s` }}
      />
      {[52, 276].map((x) => (
        <g key={x}>
          <circle className="ring-pad" cx={x} cy="92" r="30" />
          <circle className="drill" cx={x} cy="92" r="13" />
        </g>
      ))}
      <text className="readout" x="164" y="172">
        大约能走 {amps.toFixed(1)} A
      </text>
      <text className="note" x="164" y="196">
        板子表面的铜线，比周围热 10 °C 时的估算
      </text>
    </svg>
  )
}

function Return({ on }: { on: boolean }) {
  const back = on ? 'M268 98H60' : 'M268 98V168H60V98'
  return (
    <svg
      className="scene"
      viewBox="0 0 328 230"
      role="img"
      aria-label={on ? '铺了铜，电流就近回来' : '没铺铜，电流绕远路回来'}
    >
      <rect className={on ? 'plane on' : 'plane'} x="14" y="24" width="300" height="164" rx="8" />
      <path className="wire back" d={`M60 72H268${back}`} />
      <path className="current" d="M60 72H268" />
      <path className="current" d={back} />
      <text className="note" x="164" y="62">
        去
      </text>
      <text className="note" x="164" y={on ? 118 : 158}>
        回
      </text>
      <rect className="body" x="28" y="58" width="44" height="54" rx="4" />
      <rect className="body" x="256" y="58" width="44" height="54" rx="4" />
      <text className="name" x="50" y="90">
        U1
      </text>
      <text className="name" x="278" y="90">
        D1
      </text>
      <text className="readout" x="164" y="216">
        {on ? '回来的路又宽又近' : '只能绕一大圈回来'}
      </text>
    </svg>
  )
}

export function usePcbPlay(step?: PcbStep) {
  const [near, setNear] = useState(1.5)
  const [wide, setWide] = useState(0.5)
  const [pour, setPour] = useState(true)
  const slider = (
    label: string,
    value: number,
    set: (v: number) => void,
    [min, max, by]: [number, number, number],
    ends: [string, string],
  ) => (
    <div className="slider">
      <div className="between">
        <label htmlFor="pcb-play">{label}</label>
        <output htmlFor="pcb-play">{value} mm</output>
      </div>
      <input
        id="pcb-play"
        type="range"
        aria-valuetext={`${value} 毫米`}
        min={min}
        max={max}
        step={by}
        value={value}
        onChange={(e) => set(e.target.valueAsNumber)}
      />
      <div className="between">
        <small>{ends[0]}</small>
        <small>{ends[1]}</small>
      </div>
    </div>
  )
  if (step === 'place')
    return {
      stage: <Distance mm={near} />,
      control: slider('拖动电容的距离', near, setNear, [0.5, 15, 0.5], ['紧贴引脚', '离得很远']),
    }
  if (step === 'route')
    return {
      stage: <Width mm={wide} />,
      control: slider('拖动线宽', wide, setWide, [0.15, 2, 0.05], ['细', '粗']),
    }
  if (step === 'pour')
    return {
      stage: <Return on={pour} />,
      control: (
        <button type="button" aria-pressed={pour} onClick={() => setPour(!pour)}>
          {pour ? '拿掉铺铜看看' : '铺上铜'}
        </button>
      ),
    }
  return undefined
}

export function PcbTrack({ pcb, pulse }: { pcb: PcbState; pulse?: PcbStep }) {
  return (
    <ol className="track" aria-label="电路板的六个步骤">
      {pcb.steps.map(({ id, done }, i) => {
        const bad = !done && pcb.step === id && pcb.issues.length > 0
        return (
          <li key={id} aria-current={pcb.step === id ? 'step' : undefined}>
            <span className={`node ${done ? 'pass' : bad ? 'problem' : 'incomplete'}`}>
              {done ? <Icon name="done" size={14} /> : bad ? '!' : i + 1}
              {pulse === id && <span className="pulse" />}
            </span>
            <span className="node-title">
              {pcbTexts[id].title}
              <span className="sr-only"> {done ? '已完成' : bad ? '有问题' : '未完成'}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function Layers({
  layer,
  set,
  count = 2,
}: {
  layer: Layer
  set: (layer: Layer) => void
  count?: number
}) {
  const names = {
    both: '两面',
    top: '正面',
    ...(count > 2 && { ground: '地层', power: '电源层' }),
    bottom: '背面',
  }
  return (
    <fieldset className="ways" aria-label="看哪一面">
      {(Object.entries(names) as [Layer, string][]).map(([key, name]) => (
        <button
          key={key}
          type="button"
          aria-pressed={layer === key}
          title={
            {
              bottom: '从正面透过板子看背面',
              ground: '夹在中间的整层地铜',
              power: '夹在中间的整层电源铜',
            }[key as string]
          }
          onClick={() => set(key)}
        >
          {name}
        </button>
      ))}
    </fieldset>
  )
}

// 问题按清单顺序编号，同一个元件只标第一个。
export const pcbEmpty = '电路板还是空的，先把元件放过来。'
export function markIssues(issues: PcbState['issues']) {
  const marks = new Map<string, number>()
  for (const [i, issue] of issues.entries())
    for (const ref of issue.refs) if (!marks.has(ref)) marks.set(ref, i + 1)
  return marks
}

export function Issues({ issues, disabled }: { issues: PcbState['issues']; disabled: boolean }) {
  return (
    <ol className="issues">
      {issues.map(({ id, title, message, refs }, i) => (
        <li key={id} className="fix">
          <span className="number">{i + 1}</span>
          <div>
            <strong>{title}</strong>
            <p>{message}</p>
          </div>
          {refs[0] && (
            <button
              type="button"
              className="square"
              title={`在嘉立创里看 ${refs[0]}`}
              aria-label={`第 ${i + 1} 条，在嘉立创里看 ${refs[0]}`}
              disabled={disabled}
              onClick={() => window.panel.locate(`pcb:${refs[0]}`)}
            >
              <Icon name="look" size={18} />
            </button>
          )}
        </li>
      ))}
    </ol>
  )
}

export function Measures({ pcb }: { pcb: PcbState }) {
  const m = pcb.measures
  if (!m) return null
  const far = Math.max(...m.decoupling.map((d) => d.mm))
  const rows = [
    ['元件和连接', '跟原理图一样'],
    m.decoupling.length > 0 && ['去耦电容离电源脚', `最远 ${far.toFixed(1)} mm`],
    m.power !== null && ['电源线主干', `最窄 ${m.power.toFixed(2)} mm`],
    ['还没连上的线', m.rats ? `${m.rats} 处` : '没有'],
    ['嘉立创规则检查', '通过'],
  ].filter((row) => !!row)
  return (
    <ul className="passed">
      {rows.map(([name, value]) => (
        <li key={name}>
          <Icon name="done" size={16} />
          <span>{name}</span>
          <strong>{value}</strong>
        </li>
      ))}
    </ul>
  )
}

export type Buy = 'cn' | 'global'
export function Order({
  pcb,
  review = content.review,
  solder = content.solder,
  plate,
  setPlate,
  smt,
}: {
  pcb: Pick<PcbState, 'files' | 'board' | 'ordered'>
  review?: string[]
  solder?: string
  plate: Plate
  setPlate: (plate: Plate) => void
  smt?: boolean
}) {
  const { files, board, ordered } = pcb
  return (
    <div className="order">
      {files && !ordered && (
        <ul className="ready">
          {files.names.map((name) => (
            <li key={name}>
              <Icon name="done" size={14} />
              <strong>{name}</strong>
            </li>
          ))}
        </ul>
      )}
      {!files && (
        <ul>
          {Object.keys(content.files).map((name) => (
            <li key={name}>
              <strong>{name}</strong>
              <small>{content.files[name as keyof typeof content.files]}</small>
            </li>
          ))}
        </ul>
      )}
      {files && files.missing.length > 0 && (
        <p className="caution">{files.missing.join('、')} 没有立创编号，买元件时要自己找型号。</p>
      )}
      {files && (
        <>
          {ordered && <Checklist key={ordered} plate={plate} board={board} to={ordered} smt={smt} />}
          {ordered && content.buy[ordered].tip && <small>{content.buy[ordered].tip}</small>}
          <PlateForm plate={plate} set={setPlate} />
          <details>
            <summary>下单前再看一遍</summary>
            <ol>
              {review.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ol>
          </details>
          <small>{solder}</small>
        </>
      )}
    </div>
  )
}

// 国内和海外是平等的两条路，点了先看会发生什么，不直接下单。
export function Routes({ choose, disabled }: { choose: (to: Buy) => void; disabled: boolean }) {
  return (['cn', 'global'] as const).map((to) => (
    <button
      key={to}
      type="button"
      className="route"
      aria-label={content.buy[to].title}
      aria-describedby={`buy-${to}`}
      disabled={disabled}
      onClick={() => choose(to)}
    >
      <strong>{content.buy[to].title}</strong>
      <small id={`buy-${to}`}>{content.buy[to].detail}</small>
    </button>
  ))
}

export function Confirm({ to }: { to: Buy }) {
  const { steps, tip } = content.buy[to]
  return (
    <>
      <ol className="confirm">
        {steps.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ol>
      {tip && <small>{tip}</small>}
    </>
  )
}

// 元件滑到板上以后镜头再推近，这一组做完就拉回全板。
export function usePcbFocus(pcb: PcbState | null | undefined, moving: boolean) {
  const { working, board } = pcb ?? {}
  const refs = working?.refs ?? []
  const landed =
    moving &&
    !!board?.outline &&
    refs.every((ref) => board.parts.some((p) => p.ref === ref && within(p.box, board)))
  const key = landed ? refs.join() : ''
  const [focus, setFocus] = useState<string[]>([])
  useEffect(() => {
    const timer = setTimeout(() => setFocus(key ? key.split(',') : []), key ? 420 : 0)
    return () => clearTimeout(timer)
  }, [key])
  return moving ? focus : []
}

// 刚做完一步时闪一下。一次多出好几步是在恢复进度，不算。
export function usePcbPulse(pcb: PcbState | null | undefined, on: boolean) {
  const before = useRef(pcb)
  const [pulse, setPulse] = useState<PcbStep>()
  useEffect(() => {
    const old = before.current
    before.current = pcb
    if (!old || !pcb) return
    const fresh = pcb.steps.filter((s, i) => s.done && !old.steps[i].done)
    if (fresh.length === 1) setPulse(fresh[0].id)
    else if (pcb.steps.some((s, i) => !s.done && old.steps[i].done)) setPulse(undefined)
  }, [pcb])
  useEffect(() => {
    if (!pulse) return
    const timer = setTimeout(() => setPulse(undefined), 1200)
    return () => clearTimeout(timer)
  }, [pulse])
  return on ? pulse : undefined
}
