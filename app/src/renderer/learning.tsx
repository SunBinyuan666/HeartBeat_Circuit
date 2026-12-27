import type { Explanation } from '../../../backend/src/lesson/engine.ts'
import type { Settings, State } from '../shared/types'
import { Badge } from './badges'
import { Icon } from './icons'
import { Bubble } from './xiaoxin'

const stages = {
  new: { label: '未开始', emotion: 'wave' },
  learning: { label: '学习中', emotion: 'happy' },
  mastered: { label: '已掌握', emotion: 'celebrate' },
} as const
const methods = { independent: '独立掌握', hinted: '用了提示', demo: '看了示范' }
const completions = { independent: '独立完成', hinted: '用了提示', demo: '看示范完成' }
type ArchiveProps = { archive: State['lesson']['archive'] }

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
    <div className="archive">
      <div className="between">
        <h1>学习档案</h1>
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
              <div className="between">
                <h2>{topic.title}</h2>
                <small data-status={topic.status}>
                  {topic.status === 'mastered' && <Icon name="done" size={14} />}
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
      <h2>答错过的题</h2>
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
  )
}

export function Why({ card, depth }: { card: Explanation; depth: Settings['depth'] }) {
  const { title, why, steps, source } = card
  return (
    <details className="learning" open={depth === 'advanced'} key={depth}>
      <summary>推导和手册依据 · {title}</summary>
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
          <button
            type="button"
            className="link"
            onClick={() => window.panel.openManual(source.manual, source.page)}
          >
            打开手册
          </button>
        </>
      )}
    </details>
  )
}
