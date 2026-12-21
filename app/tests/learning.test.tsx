import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { initial, view } from '../../backend/src/lesson/engine.ts'
import { Calculator, Why } from '../src/renderer/learning'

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
  expect(html).toContain('灯压降按 2.0 V 估算，亮度只是示意')
})
