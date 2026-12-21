import type { Context, Kind } from '../../../backend/src/ai/xiaoxin.ts'
import type { Circuit, Part, Pin } from '../../../backend/src/circuit.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import type { Report } from '../../../backend/src/lesson/engine.ts'
import { anode, cap, checks, model } from '../../../backend/src/lesson/goals.ts'
import type { controller } from './lesson'

export type Material = ReturnType<ReturnType<typeof controller>['material']>
type Goal = (typeof lesson.rounds)[number]['goal']
const goals = {
  R01: 'resistor',
  R02: 'boot0',
  R03: 'decoupling',
  R04: 'crystal',
  R05: 'resistor',
  R06: 'swd',
  R07: 'power',
  R08: 'reset',
  DRC: 'drc',
} as const

function describe(c: Circuit, goal?: Goal, report?: Report | null) {
  const t = checks(c)
  const focus = new Set<string>(
    goal ? [goal] : report ? report.issues.map((i) => goals[i.rule]) : lesson.rounds.map((r) => r.goal),
  )
  const ids = new Set(report?.issues.flatMap((i) => i.primitiveIds))
  const lamps = t.lamps()
  const resistors = new Set<Part>()
  if (focus.has('resistor')) {
    for (const net of [t.signal('PA5'), ...lamps.map((p) => c.net(anode(p)))]) {
      if (!t.low(net)) for (const r of t.across(net, () => true)) resistors.add(r)
    }
  }
  if (focus.has('boot0')) {
    const net = t.signal('BOOT0')
    if (!t.low(net)) for (const r of t.across(net, () => true)) resistors.add(r)
  }
  const mcu = (p: Part) => p === t.chip || /STM32/i.test(model(p))
  const relevant = (p: Part) => {
    if (ids.has(p.primitiveId) || resistors.has(p)) return true
    if (mcu(p)) return !focus.has('drc') || focus.size > 1
    const ref = p.designator ?? ''
    if ((focus.has('led') || focus.has('resistor')) && lamps.includes(p)) return true
    if (focus.has('decoupling') && cap(p) && !t.touches(p, t.signal('NRST'))) return true
    if (focus.has('reset') && (/^(SW|KEY|S\d)/i.test(ref) || (cap(p) && t.touches(p, t.signal('NRST')))))
      return true
    if (focus.has('swd') && /^(J|H|P\d|CN)/i.test(ref)) return true
    return focus.has('crystal') && (/^[XY]/i.test(ref) || /MHz|crystal|晶振/i.test(model(p)))
  }

  // 只取位号和引脚名，不传工程名、图元 ID、坐标或整张图。
  const pin = (q: Pin) => q.name || q.number
  const owners = new Map<Pin, string>()
  const parts = c.select(relevant)
  for (const p of parts) for (const q of p.pins) owners.set(q, p.designator ?? '?')
  const lines: string[] = []
  for (const p of parts) {
    const pins = []
    for (const q of p.pins) {
      const net = c.net(q)
      if (!net && mcu(p)) continue
      const names = c.names(net)
      const to = names.length
        ? names
        : c
            .pins(net)
            .filter((other) => other !== q && owners.has(other))
            .map((other) => `${owners.get(other)}.${pin(other)}`)
      pins.push(`${pin(q)}→${to.join('/') || (net ? '未命名网络' : '未接')}`)
    }
    lines.push([p.designator, p.name, p.value, ...pins].filter(Boolean).join(' '))
  }
  return lines.join('\n').slice(0, 1500)
}

export function context(material: Material, kind: Kind, input: unknown): Context | undefined {
  if (!material) return
  const { state: s, circuit, conclusion } = material
  const said = kind !== 'hint' && typeof input === 'string' ? input.trim() : ''
  if (kind !== 'hint' && (!said || said.length > 200)) return
  if (s.step === 3 && s.phase !== 'intent') {
    const r = lesson.rounds[s.round]
    const level = s.hints
    if (kind === 'hint' && level !== 1 && level !== 2 && level !== 3) return
    return {
      kind,
      said,
      goal: `${r.title} · ${r.task}`,
      conclusion: conclusion || '还没检查',
      passed: s.phase === 'passed',
      later: lesson.rounds.slice(s.round + 1).map((r) => r.title),
      ...(kind === 'intent' && { matches: s.intent === r.intents[r.match] }),
      ...(kind === 'hint' && { hint: { level: level as 1 | 2 | 3, text: r.hints[level - 1] } }),
      ...(circuit && { circuit: describe(circuit, r.goal) }),
    }
  }
  if (kind !== 'chat' || s.step < 4 || s.step > 7) return
  const issues = s.report?.issues
  return {
    kind,
    said,
    goal: ['找问题', '弄懂原因', '动手修', '复检'][s.step - 4],
    conclusion: issues
      ? issues.map((i) => `${i.title}：${i.message}`).join('\n') || '没有发现问题'
      : '还没检查',
    passed: issues?.length === 0,
    later: [],
    // 整图无问题后只剩限流电阻思考题。
    ...(circuit && {
      circuit: describe(circuit, issues?.length === 0 ? 'resistor' : undefined, s.report),
    }),
  }
}
