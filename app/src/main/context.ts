import { type Context, type Kind, lessonFacts } from '../../../backend/src/ai/xiaoxin.ts'
import type { Circuit, Part, Pin } from '../../../backend/src/circuit.ts'
import { lesson } from '../../../backend/src/lesson/content.ts'
import { type Report, view } from '../../../backend/src/lesson/engine.ts'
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

export function canHint(material: Material) {
  // 暂停或忙碌时拿不到 material，检查中仍可聊天。
  if (!material || material.checking || material.state.step !== 3) return false
  const r = view(material.state).round
  return !!r?.task && !r.focusPassed && r.canDemo && r.hints.length < 3
}

export function context(material: Material, kind: Kind, input: unknown): Context | undefined {
  if (!material) return
  const { state: s, circuit, conclusion } = material
  const said = kind !== 'hint' && typeof input === 'string' ? input.trim() : ''
  if (kind !== 'hint' && (!said || said.length > 200)) return
  if (s.step === 3) {
    const r = lesson.rounds[s.round]
    const level = s.hints
    if (kind === 'hint' && level !== 1 && level !== 2 && level !== 3) return
    const unanswered =
      !s.free && !view(s).round?.quiz.answered && s.phase !== 'passed' ? r.question.text : undefined
    // 任务和图上的网络名也可能写着供电电压。
    const hidePower = r.goal === 'power' && !!unanswered
    return {
      kind,
      said,
      facts: lessonFacts(unanswered),
      canHint: canHint(material),
      goal: hidePower || kind === 'hint' ? r.title : `${r.title} · ${r.task}`,
      conclusion: conclusion || '还没检查',
      passed: s.free ? !!s.work[s.round]?.passed : s.phase === 'passed',
      unanswered,
      later: s.free ? [] : lesson.rounds.slice(s.round + 1).map((r) => r.title),
      ...(kind === 'hint' && { hint: { level: level as 1 | 2 | 3, text: r.hints[level - 1] } }),
      ...(circuit && !hidePower && { circuit: describe(circuit, r.goal) }),
    }
  }
  if (kind !== 'chat') return
  const pcb = material.pcb
  if (pcb && s.step === 8) {
    const title = {
      board: '转成电路板',
      place: '摆元件',
      route: '布线',
      pour: '铺铜',
      check: '检查',
      order: '生产文件和下单',
    }
    const m = pcb.measures
    const done = !!pcb.steps.find((step) => step.id === pcb.step)?.done
    return {
      kind,
      said,
      facts: lessonFacts(),
      canHint: false,
      goal: `PCB · ${title[pcb.step]}`,
      passed: done,
      later: [],
      conclusion:
        pcb.issues.map((i) => `${i.title}。${i.message}`).join('\n') ||
        (done ? '本步已通过' : '本步还未通过'),
      circuit: m
        ? [
            `去耦距离 ${m.decoupling.map((d) => `${d.ref} ${d.mm} mm`).join('、')}`,
            `电源主干 ${m.power === null ? '未测得' : `${m.power} mm`}`,
            `信号线 ${m.signal === null ? '未测得' : `${m.signal} mm`}`,
            `${m.tracks} 段走线，${m.vias} 个过孔，${m.rats} 条飞线`,
          ].join('，')
        : undefined,
    }
  }
  const issues = s.report?.issues
  return {
    kind,
    said,
    facts: lessonFacts(),
    canHint: false,
    goal: { 4: '整图检查', 6: '动手修', 8: '第一课完成 · 回顾点灯板设计' }[s.step],
    conclusion: issues
      ? issues.map((i) => `${i.title}：${i.message}`).join('\n') || '没有发现问题'
      : '还没检查',
    passed: issues?.length === 0,
    later: [],
    ...(circuit && { circuit: describe(circuit, undefined, issues?.length ? s.report : null) }),
  }
}
