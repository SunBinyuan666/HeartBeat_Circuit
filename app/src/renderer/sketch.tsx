import type { Goal } from '../../../backend/src/lesson/sketch.ts'
import type { State } from '../shared/types'

type Lesson = State['lesson']
type Slot = keyof Lesson['sketch']['parts']
type Line = keyof Lesson['sketch']['links']

// 坐标取元件中心。连线止于边框，位号和引脚文字都放在框内。
const boxes: Record<Slot, [number, number, number, number]> = {
  U1: [151, 148, 108, 116],
  C1: [30, 36, 42, 24],
  C2: [88, 36, 42, 24],
  C3: [146, 36, 42, 24],
  R1: [253, 106, 42, 24],
  D1: [253, 157, 42, 24],
  R2: [51, 106, 44, 24],
  SW1: [51, 151, 44, 24],
  C6: [51, 187, 44, 24],
  J2: [151, 249, 130, 32],
}
const paths: Record<Line, string> = {
  supply: 'M207 39V54H178V90',
  ground: 'M266 39V72H196V90',
  c1High: 'M30 17V24',
  c1Low: 'M30 48V57',
  c2High: 'M88 17V24',
  c2Low: 'M88 48V57',
  c3High: 'M146 17V24',
  c3Low: 'M146 48V57',
  pa5: 'M205 106H232',
  anode: 'M274 106H289V132H253V145',
  cathode: 'M253 169V187',
  bypass: 'M205 106H217V132H253V145',
  boot: 'M97 106H73',
  pull: 'M29 106H11V115',
  button: 'M97 163H84V151H73',
  buttonGround: 'M29 151H11V160',
  reset: 'M84 163V187H73',
  resetGround: 'M29 187H11V196',
  jHigh: 'M52 249H86',
  jLow: 'M216 249H250',
  pa13: 'M126 206V233',
  pa14: 'M176 206V233',
}
const frames: Record<Goal, [number, number, number, number]> = {
  mcu: [92, 85, 118, 126],
  power: [172, 13, 119, 70],
  decoupling: [2, 1, 170, 77],
  led: [225, 139, 56, 69],
  resistor: [224, 86, 72, 43],
  boot0: [2, 86, 78, 44],
  reset: [2, 134, 78, 77],
  swd: [15, 218, 270, 54],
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

export function Sketch({ lesson }: { lesson: Lesson }) {
  const {
    sketch: { parts, links, goals },
    current,
    report,
    resolved,
  } = lesson
  const slots = Object.keys(boxes) as Slot[]
  const round = current?.round
  const target = round && round.phase !== 'passed' ? frames[round.goal] : undefined
  const marks = new Map<Slot, string>()
  const other: string[] = []
  const matches = (ids: string[]) => slots.find((slot) => parts[slot].ids.some((id) => ids.includes(id)))
  for (const [i, issue] of (report?.issues ?? []).entries()) {
    if (resolved.includes(issue.id)) continue
    const hit = matches(issue.primitiveIds)
    const slot = hit && hit !== 'U1' ? hit : (anchors[issue.rule] ?? hit)
    if (slot && !marks.has(slot)) marks.set(slot, String(i + 1))
    else other.push(`${i + 1}. ${issue.title}`)
  }
  for (const [name, result] of Object.entries(goals)) {
    if (result.status !== 'problem') continue
    const slot = matches(result.primitiveIds) ?? slots.find((s) => parts[s].goal === name) ?? 'U1'
    if (!marks.has(slot)) marks.set(slot, '!')
  }
  const lit = current?.finished && goals.resistor.status === 'pass'
  const direct = !parts.R2.present && links.boot.on && links.pull.on
  return (
    <>
      <svg className="sketch" viewBox="0 0 300 276" aria-label="你的电路 · 简化示意">
        <title>你的电路 · 简化示意</title>
        {target && (
          <rect
            className="target"
            x={target[0]}
            y={target[1]}
            width={target[2]}
            height={target[3]}
            rx="8"
          />
        )}
        <g className="labels">
          {[30, 88, 146].map((x) => (
            <g key={x}>
              <text x={x} y="9">
                3V3
              </text>
              <text x={x} y="66">
                GND
              </text>
            </g>
          ))}
          <text x="207" y="29">
            3V3
          </text>
          <text x="266" y="29">
            GND
          </text>
          <text x="253" y="196">
            GND
          </text>
          <text x="34" y="249">
            3V3
          </text>
          <text x="270" y="249">
            GND
          </text>
          {[115, 160, 196].map((y) => (
            <path
              key={y}
              transform={`translate(11 ${y})`}
              d="M-8 0H8M-5 4H5M-2 8H2"
              stroke="currentColor"
            />
          ))}
        </g>
        {(Object.keys(links) as Line[]).map((name) => {
          const line = links[name]
          if (!line) return null
          const bad = name === 'bypass' || goals[line.goal].status === 'problem'
          return (
            <path
              key={name}
              data-link={name}
              d={paths[name]}
              className={`trace ${line.on ? 'on' : 'off'}${bad ? ' fault' : ''}`}
            />
          )
        })}
        {lit && <path className="trace flow" d={paths.pa5 + paths.anode + paths.cathode} />}
        {slots.map((slot) => {
          if (direct && slot === 'R2') return <path key={slot} className="trace on" d="M73 106H29" />
          const { present, ref } = parts[slot]
          const [x, y, w, h] = boxes[slot]
          const mark = marks.get(slot)
          const active = present && !lesson.busy && !lesson.checking && round?.phase !== 'check'
          const look = () => window.panel.locate(slot)
          return (
            <g
              key={slot}
              data-slot={slot}
              transform={`translate(${x} ${y})`}
              className={`part ${present ? 'on' : 'off'}${mark ? ' fault' : ''}${lit && slot === 'D1' ? ' lit' : ''}`}
            >
              <title>{ref}</title>
              <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={slot === 'D1' ? 12 : 5} />
              <text textLength={ref.length > 4 ? w - 6 : undefined} lengthAdjust="spacingAndGlyphs">
                {ref}
                {slot === 'U1' ? ' · 主控' : slot === 'J2' ? ' · 下载口' : ''}
              </text>
              {slot === 'U1' && (
                <g className="pins">
                  <text x="-27" y="-42">
                    BOOT0
                  </text>
                  <text x="33" y="-42">
                    PA5
                  </text>
                  <text x="-29" y="15">
                    NRST
                  </text>
                  <text x="-25" y="43">
                    PA13
                  </text>
                  <text x="25" y="43">
                    PA14
                  </text>
                </g>
              )}
              {active && (
                <foreignObject x={-w / 2} y={-h / 2} width={w} height={h}>
                  <button
                    className="slot"
                    type="button"
                    title={ref}
                    aria-label={`在嘉立创里看 ${ref}`}
                    onClick={look}
                  />
                </foreignObject>
              )}
              {mark && (
                <g className="mark" transform={`translate(${w / 2 - 2} ${-h / 2})`}>
                  <circle r="9" />
                  <text data-issue={mark}>{mark}</text>
                </g>
              )}
            </g>
          )
        })}
      </svg>
      {other.map((text) => (
        <div className="disconnected" key={text}>
          {text}
        </div>
      ))}
    </>
  )
}
