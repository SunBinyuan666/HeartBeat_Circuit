import { useState } from 'react'
import { ledCurrent } from '../../../backend/src/lesson/calculator.ts'
import type { Settings, State } from '../shared/types'
import { Badge } from './badges'
import { Bubble } from './xiaoxin'

type Lesson = NonNullable<State['lesson']['current']>
type Card = Lesson['cards'][number]

const stages = {
  new: { icon: '○', label: '未开始', emotion: 'wave' },
  learning: { icon: '◐', label: '学习中', emotion: 'happy' },
  mastered: { icon: '✓', label: '已掌握', emotion: 'celebrate' },
} as const
const methods = { independent: '独立掌握', hinted: '用了提示', demo: '看了示范' }
const completions = { independent: '独立完成', hinted: '用了提示', demo: '看示范完成' }
type ArchiveProps = { archive: Lesson['archive'] }

export function TopicCount({ archive }: ArchiveProps) {
  return (
    <small className="topic-count">
      知识点 {archive.mastered}/{archive.topics.length}
    </small>
  )
}

export function Archive({ archive }: ArchiveProps) {
  const { topics, mistakes, message, status } = archive
  return (
    <article>
      <div className="archive">
        <div className="row">
          <h2>学习档案</h2>
          <TopicCount archive={archive} />
        </div>
        <Bubble emotion={stages[status].emotion}>{message}</Bubble>
        <div className="topics">
          {topics.map((topic) => (
            <section className="topic" key={topic.id} aria-label={topic.title}>
              <div className="medal">
                <Badge topic={topic} />
                {topic.status !== 'mastered' && <small>未获得</small>}
              </div>
              <div>
                <div className="row">
                  <h3>{topic.title}</h3>
                  <small data-status={topic.status}>
                    <span aria-hidden="true">{stages[topic.status].icon}</span>{' '}
                    {stages[topic.status].label}
                    {topic.method && ` · ${methods[topic.method]}`}
                  </small>
                </div>
                <p>{topic.summary}</p>
                {topic.status !== 'mastered' && (
                  <p className="remaining">
                    还差：
                    {topic.rounds
                      .filter((r) => !r.mode)
                      .map((r) => r.title)
                      .join('、')}
                  </p>
                )}
                <ul>
                  {topic.rounds.map(({ id, number, title, mode }) => (
                    <li key={id}>
                      {number}. {title} · {mode ? completions[mode] : '未完成'}
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ))}
        </div>
        <h3>答错过的题</h3>
        {!mistakes.length && <p>目前没有答错的题，继续保持！</p>}
        {mistakes.map(({ id, where, text, chosen, correct, why }) => (
          <details className="learning" key={id}>
            <summary>
              {where}
              <span>{text}</span>
            </summary>
            <dl>
              <dt>当时选了</dt>
              <dd>{chosen}</dd>
              <dt>正确答案</dt>
              <dd className="correct">{correct}</dd>
              {why && (
                <>
                  <dt>为什么</dt>
                  <dd>{why}</dd>
                </>
              )}
            </dl>
          </details>
        ))}
      </div>
    </article>
  )
}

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
  const level = result.ok ? result.level : 0
  const hot = result.ok && result.milliamps > 8
  const slider = result.ok ? Math.max(100, Math.min(10000, result.ohms)) : 680
  return (
    <div className="learning calculator">
      <b>限流电阻计算器</b>
      <svg
        className={hot ? 'branch hot' : 'branch'}
        viewBox="0 0 280 54"
        role="img"
        aria-label="PA5 经限流电阻和灯接地，流速和亮度随电流变化"
      >
        <title>灯支路 · 相对亮度</title>
        <g stroke="currentColor" strokeWidth="2" fill="none">
          <path d="M21 20H76M120 20H178M206 20H259M76 11h44v18H76z" />
          <circle cx="192" cy="20" r="14" />
          <circle
            className="bulb"
            fill="currentColor"
            cx="192"
            cy="20"
            r="12"
            opacity={Math.sqrt(level)}
          />
          {level > 0 && (
            <path
              className="flow"
              d="M21 20H76M120 20H178M206 20H259"
              style={{ animationDuration: `${2.4 / (1 + 6 * level)}s` }}
            />
          )}
        </g>
        <g fill="currentColor" textAnchor="middle">
          <text x="21" y="50">
            PA5
          </text>
          <text x="98" y="50">
            R
          </text>
          <text x="192" y="50">
            灯
          </text>
          <text x="259" y="50">
            GND
          </text>
        </g>
      </svg>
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
        <span className={!result.ok || hot ? 'warning' : undefined}>{result.message}</span>
      </output>
      <small>灯压降按 2.0 V 估算，亮度只是示意</small>
    </div>
  )
}
