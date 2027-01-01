import { useState } from 'react'
import lesson from '../../../backend/content/lesson1.json'
import { understand } from '../../../backend/src/lesson/need.ts'
import type { State, Way } from '../shared/types'
import { Board } from './board'
import { Icon } from './icons'
import { ways } from './ways'

const { needs, modules } = lesson.steps
const materials = modules.flatMap((m) => m.bom)
// 画图时替用户定下的选择，方案和完成总结共用。
export const defaults = '一盏灯，外接 3.3 V 供电，用 SWD 下载。'
const partCount = materials.reduce((sum, item) => sum + item.count, 0)

function Bom() {
  return (
    <ul className="bom" aria-label="器件清单">
      {materials.map(({ ref, name, count, lcsc }) => (
        <li key={ref} title={`立创编号 ${lcsc}`}>
          <small>{ref}</small>
          <span>
            {name}
            {count > 1 && ` × ${count}`}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function Start({ state, cancel }: { state: State; cancel?: () => void }) {
  const { lesson: course, status } = state
  const [way, setWay] = useState<Way>('auto')
  const [text, setText] = useState('')
  const [plan, setPlan] = useState(false)
  const [editing, setEditing] = useState(false)
  const [chosen, setChosen] = useState<number[]>(needs.map((n) => n.lesson))
  const [heard, setHeard] = useState('')
  const project = status.kind === 'connected' && status.projectId ? (status.project ?? '当前工程') : ''
  // 不是练习工程时，默认新建一个，避免画进用户自己的设计。
  const [target, setTarget] = useState<'current' | 'practice'>()
  const goal = target ?? (/^(第一课点灯板|芯动回路练习)/.test(project) ? 'current' : 'practice')
  const into = goal === 'current' && project ? 'current' : 'practice'
  function next() {
    const result = understand(text)
    if (!result.supported) {
      setHeard(
        result.other.length
          ? `「${result.other.join('、')}」我还画不了。目前只会画这块 STM32 点灯板。`
          : '这个我还画不了。目前只会画这块 STM32 点灯板。',
      )
      return
    }
    setHeard('')
    setChosen(result.needs)
    setPlan(true)
  }
  const differs = chosen.some((v, i) => v !== needs[i].lesson)
  return (
    <>
      <section className="stage" aria-label="电路预览">
        <Board lesson={course} preview={plan} />
      </section>
      <section className="dock" aria-label="行动区">
        {!plan ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              next()
            }}
          >
            <div className="feed">
              <h1>这块板，想怎么画？</h1>
              {course.confirming && <p className="caution">重新开始会清空上次的学习进度。</p>}
              <div className="ways-large" role="radiogroup" aria-label="画图方式">
                {ways.map(({ id, icon, title, detail }) => (
                  <label key={id} className={way === id ? 'chosen' : undefined}>
                    <input type="radio" name="way" checked={way === id} onChange={() => setWay(id)} />
                    <Icon name={icon} size={24} />
                    <span>
                      <strong>{title}</strong>
                      <small>{detail}</small>
                    </span>
                    {id === 'auto' && <em>推荐</em>}
                  </label>
                ))}
              </div>
              {heard && <p role="status">{heard}</p>}
            </div>
            <div className="foot">
              <div className="ask">
                <input
                  aria-label="想做什么板"
                  placeholder="我想做一个 STM32 点灯板"
                  maxLength={200}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </div>
              <div className="actions">
                {cancel && (
                  <button type="button" className="quiet" onClick={cancel}>
                    取消
                  </button>
                )}
                <button type="submit" className="primary">
                  看看方案
                </button>
              </div>
            </div>
          </form>
        ) : (
          <>
            <div className="feed">
              <h1>点灯板方案，{partCount} 个元件</h1>
              <Bom />
              <p>
                <span className="muted">
                  {text.trim() ? '按你说的，再加上默认选择：' : '我先这样定：'}
                </span>
                {defaults}
              </p>
              {editing && (
                <div className="needs">
                  {needs.map((n, i) => (
                    <fieldset key={n.text} className="toggle">
                      <legend>{n.text}</legend>
                      {n.options.map((option, value) => (
                        <button
                          type="button"
                          key={option}
                          aria-pressed={chosen[i] === value}
                          onClick={() => setChosen(chosen.with(i, value))}
                        >
                          {option}
                        </button>
                      ))}
                    </fieldset>
                  ))}
                </div>
              )}
              {differs && (
                <div role="status">
                  {needs.map(
                    (n, i) =>
                      chosen[i] !== n.lesson && (
                        <p key={n.text}>
                          「{n.options[chosen[i]]}」这块板还不支持，先按「{n.options[n.lesson]}」画。
                          {n.note}
                        </p>
                      ),
                  )}
                </div>
              )}
              <fieldset className="targets">
                <legend>画进哪个工程</legend>
                <label>
                  <input
                    type="radio"
                    name="target"
                    checked={into === 'practice'}
                    onChange={() => setTarget('practice')}
                  />
                  新建工程「第一课点灯板」
                </label>
                {project && (
                  <label>
                    <input
                      type="radio"
                      name="target"
                      checked={into === 'current'}
                      onChange={() => setTarget('current')}
                    />
                    <span>
                      当前工程 <strong>{project}</strong>
                    </span>
                  </label>
                )}
              </fieldset>
            </div>
            <div className="foot">
              <small>画原理图不会自动保存。做电路板时，嘉立创在导入和检查时会自己存盘。</small>
              <div className="actions">
                <button type="button" className="quiet" onClick={() => setPlan(false)}>
                  返回
                </button>
                <button type="button" className="quiet" onClick={() => setEditing(!editing)}>
                  改一改
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => window.panel.begin(way, into, course.revision)}
                >
                  开始画
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </>
  )
}
