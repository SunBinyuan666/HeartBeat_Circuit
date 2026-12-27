import { type CSSProperties, useEffect, useRef, useState } from 'react'
import type { Goal } from '../../../backend/src/lesson/sketch.ts'
import type { State } from '../shared/types'
import { Ground, PartSymbol, type Slot, type SymbolName } from './symbols'

type Lesson = State['lesson']
type Line = keyof Lesson['sketch']['links']

// 位置和自动画图的图纸对应：复位在左上，去耦在左下，灯在右上，启动脚在右侧，下载口在右下。
const spots: Record<
  Slot,
  { at: [number, number]; symbol?: SymbolName; label: [number, number, string?] }
> = {
  U1: { at: [170, 161], label: [0, 0] },
  C1: { at: [22, 212], symbol: 'capacitor', label: [12, 17, 'start'] },
  C2: { at: [54, 212], symbol: 'capacitor', label: [12, 17, 'start'] },
  C3: { at: [86, 212], symbol: 'capacitor', label: [12, 17, 'start'] },
  R1: { at: [262, 56], symbol: 'resistor', label: [0, -12] },
  D1: { at: [306, 82], symbol: 'led', label: [-15, 5, 'end'] },
  R2: { at: [262, 150], symbol: 'resistor', label: [0, -12] },
  SW1: { at: [26, 68], symbol: 'button', label: [15, 5, 'start'] },
  C6: { at: [80, 68], symbol: 'capacitor', label: [12, 17, 'start'] },
  J2: { at: [284, 230], symbol: 'header', label: [0, 0] },
}
const lines: Record<Line, string> = {
  supply: 'M150 96V40M142 40h16',
  ground: 'M190 96V78H208V84',
  c1High: 'M22 190H54V182M46 182h16',
  c1Low: 'M22 234H54V240',
  c2High: 'M54 190V182M46 182h16',
  c2Low: 'M54 234V240',
  c3High: 'M86 190H54V182M46 182h16',
  c3Low: 'M86 234H54V240',
  pa5: 'M222 112H232V56H234',
  anode: 'M290 56H306V62',
  cathode: 'M306 102V108',
  bypass: 'M232 56V34H306V56',
  boot: 'M222 150H234',
  pull: 'M290 150H306V158',
  button: 'M118 112H110V46H26',
  buttonGround: 'M26 90V96',
  reset: 'M118 112H110V46H80',
  resetGround: 'M80 90V96',
  jHigh: 'M306 206H318V200M310 200h16',
  jLow: 'M306 254H318V260',
  pa13: 'M222 186H252V222H262',
  pa14: 'M222 204H240V238H262',
}
const grounds: Partial<Record<Line, [number, number]>> = {
  ground: [208, 84],
  c1Low: [54, 240],
  c2Low: [54, 240],
  c3Low: [54, 240],
  cathode: [306, 108],
  pull: [306, 158],
  buttonGround: [26, 96],
  resetGround: [80, 96],
  jLow: [318, 260],
}
const names: Partial<Record<Line, [number, number, string]>> = {
  supply: [150, 34, '3V3'],
  ground: [208, 72, 'GND'],
  c2High: [54, 176, '3V3'],
  jHigh: [318, 194, '3V3'],
}
export const frames: Record<Goal, [number, number, number, number]> = {
  mcu: [84, 82, 172, 158],
  power: [96, 16, 148, 124],
  decoupling: [0, 160, 120, 98],
  led: [226, 26, 112, 104],
  resistor: [206, 22, 132, 110],
  boot0: [196, 120, 140, 66],
  reset: [2, 28, 142, 102],
  swd: [196, 172, 140, 104],
}
const anchors: Record<string, Slot> = {
  R01: 'R1',
  R02: 'R2',
  R03: 'C1',
  R05: 'D1',
  R06: 'J2',
  R07: 'U1',
  R08: 'SW1',
}
const slots = Object.keys(spots) as Slot[]
const view = { x: 0, y: 14, w: 340, h: 266 }

function camera(goal?: Goal): CSSProperties {
  if (!goal) return { transform: 'translate(0px, 0px) scale(1)' }
  const [x, y, w, h] = frames[goal]
  const scale = Math.min(2, (view.w / w) * 0.92, (view.h / h) * 0.92)
  const left = view.x + view.w / 2 - (x + w / 2) * scale
  const top = view.y + view.h / 2 - (y + h / 2) * scale
  return { transform: `translate(${left}px, ${top}px) scale(${scale})` }
}

// 图上的问题标记和报告编号一致。没有对应元件的问题另外列出。
export function findMarks(lesson: Lesson) {
  const { sketch, report, resolved } = lesson
  const marks = new Map<Slot, string>()
  const other: string[] = []
  const matches = (ids: string[]) =>
    slots.find((slot) => sketch.parts[slot].ids.some((id) => ids.includes(id)))
  for (const [i, issue] of (report?.issues ?? []).entries()) {
    if (resolved.includes(issue.id)) continue
    const hit = matches(issue.primitiveIds)
    const slot = hit && hit !== 'U1' ? hit : (anchors[issue.rule] ?? hit)
    if (slot && !marks.has(slot)) marks.set(slot, String(i + 1))
    else other.push(`${i + 1}. ${issue.title}`)
  }
  for (const [name, result] of Object.entries(sketch.goals)) {
    if (result.status !== 'problem') continue
    const slot = matches(result.primitiveIds) ?? slots.find((s) => sketch.parts[s].goal === name) ?? 'U1'
    if (!marks.has(slot)) marks.set(slot, '!')
  }
  return { marks, other }
}

export function Board({
  lesson,
  focus,
  drawing,
  preview = false,
}: {
  lesson: Lesson
  focus?: Goal
  drawing?: Goal
  preview?: boolean
}) {
  const { parts, links, goals } = lesson.sketch
  const { marks } = findMarks(lesson)
  const { current, busy } = lesson
  const lit = preview || (current?.finished && goals.resistor.status === 'pass')
  const direct = !parts.R2.present && links.boot.on && links.pull.on
  // 新画好的元件依次落位。第一次显示和切换页面时不重播。
  const [seen, setSeen] = useState(() => new Set(slots.filter((s) => parts[s].present)))
  const fresh = slots.filter((s) => parts[s].present && !seen.has(s))
  const present = slots.filter((s) => parts[s].present).join()
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const timer = setTimeout(() => setSeen(new Set(present ? (present.split(',') as Slot[]) : [])), 900)
    return () => clearTimeout(timer)
  }, [present])
  const state = (goal: Goal, on: boolean) => {
    if (preview || on) return drawing === goal ? 'on active' : 'on'
    return drawing === goal ? 'ghost active' : 'ghost'
  }
  const dim = (goal: Goal) => (focus && goal !== focus && goal !== 'mcu' ? ' dim' : '')
  return (
    <svg
      className="board"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      role="img"
      aria-label={preview ? '画完后的点灯板预览' : '你的电路，简化示意'}
    >
      <g className="camera" style={camera(focus)}>
        {(Object.keys(lines) as Line[]).map((name) => {
          const line = links[name]
          if (!line || (preview && name === 'bypass')) return null
          const { goal } = line
          const bad = !preview && (name === 'bypass' || goals[goal].status === 'problem')
          const ground = grounds[name]
          const text = names[name]
          return (
            <g
              key={name}
              data-link={name}
              className={`line ${state(goal, line.on)}${bad ? ' fault' : ''}${dim(goal)}`}
            >
              <path d={lines[name]} pathLength={line.on && !preview ? 1 : undefined} />
              {ground && <Ground x={ground[0]} y={ground[1]} />}
              {text && (
                <text x={text[0]} y={text[1]}>
                  {text[2]}
                </text>
              )}
            </g>
          )
        })}
        {lit && (
          <path className="current" d={`${lines.pa5}${lines.anode}${lines.cathode}`} pathLength="60" />
        )}
        {slots.map((slot) => {
          const { goal, present: placed, ref } = parts[slot]
          const { at, symbol, label } = spots[slot]
          if (direct && slot === 'R2')
            return (
              <path key={slot} className="line on" d="M234 150H290" fill="none" stroke="currentColor" />
            )
          const on = preview || placed
          const mark = preview ? undefined : marks.get(slot)
          const box = slot === 'U1' ? [104, 130] : slot === 'J2' ? [44, 72] : [44, 44]
          const order = fresh.indexOf(slot)
          return (
            <g
              key={slot}
              data-slot={slot}
              className={`part ${state(goal, placed)}${mark ? ' fault' : ''}${lit && slot === 'D1' ? ' lit' : ''}${dim(goal)}`}
              transform={`translate(${at[0]} ${at[1]})`}
            >
              {slot === 'D1' && <circle className="glow" r="34" />}
              <g
                className={order >= 0 ? 'land' : undefined}
                style={order >= 0 ? { animationDelay: `${order * 60}ms` } : undefined}
              >
                {slot === 'U1' ? (
                  <rect className="body" x="-52" y="-65" width="104" height="130" rx="6" />
                ) : (
                  symbol && <PartSymbol name={symbol} />
                )}
              </g>
              <text
                className="ref"
                x={label[0]}
                y={label[1]}
                textAnchor={(label[2] as 'start' | 'end') ?? 'middle'}
              >
                {ref}
              </text>
              {slot === 'U1' && (
                <g className="pins">
                  <text y="16">STM32F103</text>
                  <text x="-20" y="-52">
                    VDD
                  </text>
                  <text x="20" y="-52">
                    VSS
                  </text>
                  <text x="-47" y="-36" textAnchor="start">
                    NRST
                  </text>
                  <text x="47" y="-36" textAnchor="end">
                    PA5
                  </text>
                  <text x="47" y="-7" textAnchor="end">
                    BOOT0
                  </text>
                  <text x="47" y="29" textAnchor="end">
                    PA13
                  </text>
                  <text x="47" y="47" textAnchor="end">
                    PA14
                  </text>
                </g>
              )}
              {on && !preview && placed && !busy && !lesson.checking && (
                <foreignObject x={-box[0] / 2} y={-box[1] / 2} width={box[0]} height={box[1]}>
                  <button
                    className="slot"
                    type="button"
                    title={`在嘉立创里看 ${ref}`}
                    aria-label={`在嘉立创里看 ${ref}`}
                    onClick={() => window.panel.locate(slot)}
                  />
                </foreignObject>
              )}
              {mark && (
                <g className="mark" transform={`translate(${box[0] / 2 - 2} ${-box[1] / 2 + 2})`}>
                  <circle r="9" />
                  <text data-issue={mark} y="4">
                    {mark}
                  </text>
                </g>
              )}
            </g>
          )
        })}
      </g>
    </svg>
  )
}
