import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { buildCircuit } from '../../backend/src/circuit.ts'
import { initial, view } from '../../backend/src/lesson/engine.ts'
import { sketch } from '../../backend/src/lesson/sketch.ts'
import fixture from '../../backend/tests/fixtures/blink-circuit.json'
import { controller } from '../src/main/lesson'
import { Archive, Calculator, Why } from '../src/renderer/learning'
import { Sketch } from '../src/renderer/sketch'

test('学习档案按画图进度切换小芯表情，未完成和已掌握都有文字说明', () => {
  const state = initial()
  const html = () => renderToStaticMarkup(<Archive archive={view(state).archive} />)
  expect(html()).toContain('小芯，挥手')
  expect(html().match(/未开始/g)).toHaveLength(4)
  expect(html()).toContain('目前没有答错的题，继续保持！')
  state.completed.push('hinted')
  expect(html()).toContain('小芯，开心')
  expect(html()).toContain('学习中')
  expect(html()).toContain('1. 放主控 · 用了提示')
  expect(html()).toContain('2. 接电源 · 未完成')
  state.completed.push('demo', ...Array(6).fill('independent'))
  expect(html()).toContain('小芯，庆祝')
  expect(html()).toContain('已掌握 · 看了示范')
  expect(html().match(/独立掌握/g)).toHaveLength(3)
})

test('错题按作答顺序生成折叠项，题目、选择、答案和原因都能复习', () => {
  const { archive } = view({
    ...initial(),
    mistakes: [
      { id: 'module:2', chosen: 1 },
      { id: 'round:power', chosen: 0 },
    ],
  })
  const html = renderToStaticMarkup(<Archive archive={archive} />)
  expect(html).not.toContain('目前没有答错的题')
  expect(html).not.toMatch(/<details[^>]* open/)
  const items = html.split('<details').slice(1)
  expect(items).toHaveLength(2)
  expect(items[0]).toMatch(/看方案 · 主控模块.*谁来执行程序？.*导线.*主控芯片.*全场最忙/)
  expect(items[1]).toMatch(/回合 2 · 接电源.*几伏.*12 V.*3\.3 V.*为什么.*标准口粮/)
})

test('讲解深度决定初始展开状态，手册按钮不含网址，DRC 只给讲解', () => {
  const issues = (['R01', 'DRC'] as const).map((rule) => ({
    rule,
    id: rule,
    title: rule,
    message: '',
    primitiveIds: [],
  }))
  const [led, drc] = view({
    ...initial(),
    step: 5,
    choices: [1, 0],
    report: { issues, warnings: 0, at: 1 },
  }).cards
  const closed = renderToStaticMarkup(<Why card={led} depth="beginner" />)
  expect(closed).not.toMatch(/<details[^>]* open/)
  expect(closed).toContain('打开手册')
  expect(closed).toContain('DS5319 Rev 20 · 第 64 页')
  expect(closed).not.toContain('https://')
  const open = renderToStaticMarkup(<Why card={drc} depth="advanced" />)
  expect(open).toMatch(/<details[^>]* open/)
  expect(open).toContain(drc.why)
  expect(open).not.toContain('打开手册')
})

test('计算器默认显示 680 Ω 的电流和相对亮度', () => {
  const html = renderToStaticMarkup(<Calculator />)
  expect(html).toContain('680 Ω')
  expect(html).toContain('1.91 mA')
  expect(html).toContain('相对亮度')
  expect(html).toContain('animation-duration:')
  expect(html).toContain('class="bulb"')
  expect(html).toContain('灯压降按 2.0 V 估算，亮度只是示意')
})

test('缩略图只给实物定位，问题号沿用报告顺序，修复后移除标记，完成才点灯', () => {
  const base = controller(
    { load: () => null, save: () => {} },
    async () => fixture.raw,
    () => {},
  ).snapshot().lesson
  const html = () => renderToStaticMarkup(<Sketch lesson={base} />)
  expect(html()).not.toContain('<button')
  const raw = structuredClone(fixture.raw)
  const led = raw.pages[0].parts.find((p) => p.designator === 'D1')
  if (!led) throw Error()
  led.designator = 'LED9'
  base.sketch = sketch(buildCircuit(raw))
  base.current = view({ ...initial(), step: 3 })
  expect(html()).toContain('class="target"')
  expect(html()).toContain('aria-label="在嘉立创里看 LED9"')
  expect(html().match(/<button/g)).toHaveLength(10)
  base.report = {
    at: 1,
    warnings: 0,
    issues: [
      { id: 'boot', rule: 'R02', title: '启动脚', message: '', primitiveIds: base.sketch.parts.U1.ids },
      { id: 'led', rule: 'R01', title: '支路', message: '', primitiveIds: [led.primitiveId] },
    ],
  }
  base.current = view({ ...initial(), step: 6, report: base.report })
  expect(html()).toMatch(/data-slot="D1".*?data-issue="2"/)
  expect(html()).toMatch(/data-slot="R2".*?data-issue="1"/)
  base.resolved = ['led']
  expect(html()).not.toContain('data-issue="2"')
  expect(html()).not.toContain('trace flow')
  base.report = { at: 2, warnings: 0, issues: [] }
  base.current = view({ ...initial(), step: 8, report: base.report, answer: 1 })
  expect(html()).toContain('trace flow')
  expect(html()).toContain('part on lit')
})
