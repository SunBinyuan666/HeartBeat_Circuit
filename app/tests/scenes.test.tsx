import { writeFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { quizzes } from '../../backend/src/lesson/engine.ts'
import { GlyphIcon, visual } from '../src/renderer/scenes'

test('每道题都有动画，每个选项都有图形，作答后画面会变', () => {
  const page: string[] = []
  for (const [id, { text, options, answer }] of quizzes) {
    const item = visual(id)
    expect(item, id).toBeDefined()
    expect(item.icons, id).toHaveLength(options.length)
    const [before, ...after] = [null, ...options.keys()].map((pick) =>
      renderToStaticMarkup(item.render(pick)),
    )
    for (const html of [before, ...after]) expect(html).toMatch(/^<svg[^>]*aria-label="[^"]+"/)
    expect(new Set([before, ...after]).size, id).toBeGreaterThan(1)
    page.push(
      `<h4>${id} ${text}</h4><div style="display:flex;gap:6px">${[before, ...after]
        .map(
          (html, i) =>
            `<div style="width:250px">${html}<br>${i ? `${i - 1 === answer ? '✔' : ''}${options[i - 1]}` : '作答前'}${i ? renderToStaticMarkup(<GlyphIcon glyph={item.icons[i - 1]} />) : ''}</div>`,
        )
        .join('')}</div>`,
    )
  }
  if (process.env.SCENES) writeFileSync(process.env.SCENES, page.join(''))
})
