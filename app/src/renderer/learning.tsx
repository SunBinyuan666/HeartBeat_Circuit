import { useState } from 'react'
import { ledCurrent } from '../../../backend/src/lesson/calculator.ts'
import type { Settings, State } from '../shared/types'

type Lesson = NonNullable<State['lesson']['current']>
type Card = Lesson['cards'][number]

export function Materials({ cards }: { cards: Card[] }) {
  const rows = cards.flatMap((card) => card.bom ?? [])
  return (
    <table className="bom">
      <caption>物料清单</caption>
      <thead>
        <tr>
          <th>位号</th>
          <th>名称</th>
          <th>数量</th>
          <th>立创编号</th>
        </tr>
      </thead>
      <tbody aria-live="polite">
        {rows.map(({ ref, name, count, lcsc }) => (
          <tr key={ref}>
            <td>{ref}</td>
            <td>{name}</td>
            <td>{count}</td>
            <td>{lcsc}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function Why({
  card,
  depth,
}: {
  card: Pick<Card, 'title' | 'why' | 'steps' | 'source'>
  depth: Settings['depth']
}) {
  const { title, why, steps, source } = card
  return (
    <details className="learning" open={depth === 'advanced'} key={depth}>
      <summary>为什么 · {title}</summary>
      <p>{why}</p>
      <ol>
        {steps?.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ol>
      {source && (
        <>
          <strong>手册依据</strong>
          <blockquote lang="en">{source.quote}</blockquote>
          <p>{source.means}</p>
          <small>
            {source.name} · {source.doc} · 第 {source.page} 页
          </small>
          <button type="button" onClick={() => window.panel.openManual(source.manual, source.page)}>
            打开手册
          </button>
        </>
      )}
    </details>
  )
}

export function Calculator() {
  const [input, setInput] = useState('680')
  const result = ledCurrent(input)
  const slider = result.ok ? Math.max(100, Math.min(10000, result.ohms)) : 680
  return (
    <div className="learning calculator">
      <b>限流电阻计算器</b>
      <label>
        阻值（Ω）
        <input value={input} placeholder="680 或 1k" onChange={(e) => setInput(e.target.value)} />
      </label>
      <input
        type="range"
        aria-label="调节阻值"
        aria-valuetext={`${slider} Ω`}
        min="2"
        max="4"
        step="0.005"
        value={Math.log10(slider)}
        onChange={(e) => setInput(String(Math.round(10 ** e.target.valueAsNumber)))}
      />
      <div className="row">
        <small>100 Ω</small>
        <small>10 kΩ</small>
      </div>
      <output>
        {result.ok && (
          <>
            (3.3 V − 2.0 V) ÷ {result.ohms} Ω ≈ <strong>{result.milliamps.toFixed(2)} mA</strong>
            <div className="row">
              <small>相对亮度</small>
              <progress aria-label="相对亮度" value={result.level} />
            </div>
          </>
        )}
        <span className={!result.ok || result.milliamps > 8 ? 'warning' : undefined}>
          {result.message}
        </span>
      </output>
      <small>灯压降按 2.0 V 估算，亮度只是示意</small>
    </div>
  )
}
