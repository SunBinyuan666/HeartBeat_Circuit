import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Command } from '../../../backend/src/lesson/protocol.ts'
import {
  choices,
  type DemoAction,
  type EdaStatus,
  type Panel,
  type Settings,
  type State,
} from '../shared/types'
import { Badge, Completion, useCelebration } from './badges'
import { Archive, Calculator, Materials, TopicCount, Why } from './learning'
import { Sketch } from './sketch'
import { AISettings, Bubble, Chat, ChatPanel, Exchange } from './xiaoxin'
import './style.css'

declare global {
  interface Window {
    panel: Panel
  }
}
const api = window.panel
const reasons = {
  not_running: '还没找到嘉立创窗口。',
  not_installed: '找不到嘉立创程序，请检查安装和 PATH。',
  version: '版本过低或命令行与客户端版本不一致。',
  error: '暂时读不到编辑器，正在重试。',
}

function Connection({ status: s }: { status: EdaStatus }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const label =
    s.kind === 'connecting'
      ? '正在连接嘉立创…'
      : s.kind === 'disconnected'
        ? '嘉立创未连接'
        : `${s.unsaved ? '嘉立创未保存' : '嘉立创已连接'} · ${s.project ?? '还没打开工程'}`
  return (
    <div className="connection">
      <button
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
        }}
        type="button"
        aria-label={label}
        aria-expanded={open}
        className={s.kind === 'connected' && s.unsaved ? 'dirty' : s.kind}
        onClick={() => setOpen(!open)}
        title={label}
      >
        {label}
      </button>
      {open && (
        <div className="details">
          {s.kind === 'connected' ? (
            <>
              {s.unsaved && <p>未保存的改动也能读到。按 Ctrl+S 保存可触发检查。</p>}
              版本 {s.version}
              <br />
              工程 {s.project ?? '还没打开工程'}
              <br />
              页面 {s.page ?? '未选择'}
            </>
          ) : s.kind === 'connecting' ? (
            '正在查找编辑器会话…'
          ) : (
            <>
              {reasons[s.reason]}
              <p>需要嘉立创EDA 专业版 4.1 以上</p>
              <button type="button" onClick={async () => setFailed(!(await api.openEda()))}>
                打开嘉立创
              </button>
              {failed && <p role="alert">启动失败，请从开始菜单打开。</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

const labels = { interval: '自动检查间隔', depth: '讲解深度', theme: '主题', ai: '小芯的 AI 来源' }
const names = {
  codex: 'Codex 命令行',
  claude: 'Claude',
  deepseek: 'DeepSeek',
  off: '不用 AI',
  '30': '30 秒',
  '60': '60 秒',
  '120': '120 秒',
  save: '只在保存时',
  beginner: '初学',
  advanced: '进阶',
  dark: '电路板',
  light: '简洁',
}
function Preferences({ settings, hasKey }: { settings: Settings; hasKey: boolean }) {
  const [failed, setFailed] = useState(false)
  return (
    <article>
      <h2>设置</h2>
      {(['interval', 'depth', 'theme', 'ai'] as const).map((key) => (
        <label key={key}>
          {labels[key]}
          <select
            value={settings[key]}
            onChange={async (e) => {
              try {
                await api.save({ ...settings, [key]: e.target.value })
                setFailed(false)
              } catch {
                setFailed(true)
              }
            }}
          >
            {choices[key].map((v) => (
              <option key={v} value={v}>
                {names[v]}
              </option>
            ))}
          </select>
        </label>
      ))}
      {failed && <p role="alert">设置保存失败，请检查目录权限。</p>}
      <AISettings key={settings.ai} ai={settings.ai} hasKey={hasKey} />
    </article>
  )
}

function Diagram() {
  return (
    <svg viewBox="0 0 320 100" role="img" aria-label="PA5 经电阻 R1 和发光二极管 D1 接地">
      <title>点灯电路</title>
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="M26 42H80m42 0h66m24 0h76v12M80 33h42v18H80zM188 29l24 13-24 13zM212 28v28M272 54h32m-26 6h20m-15 6h10" />
        <circle cx="22" cy="42" r="4" />
        <path className="light" d="M202 25l12-12m-7 0h7v7m0 10 12-12m-7 0h7v7" />
        <path className="flow" d="M26 42H80M122 42h66M212 42h76" />
      </g>
      <g fill="currentColor" textAnchor="middle" fontSize="13">
        <text x="22" y="86">
          PA5
        </text>
        <text x="101" y="86">
          R1
        </text>
        <text x="200" y="86">
          D1
        </text>
        <text x="288" y="86">
          GND
        </text>
      </g>
    </svg>
  )
}

const steps = ['说需求', '看方案', '画出来', '找问题', '弄懂原因', '动手修', '复检']
const intro = [
  '',
  '先聊聊你想做的点灯板吧。下面三个问题，每题挑一个你喜欢的选项。',
  '这块板有五个搭档。点开认识一下，答完题就能看到它要用的元件。',
  '',
  '来给整张图做个体检。检查完，点开每个问题看看线连到了哪里。',
  '咱们把相似的问题放在一起。每组猜一题，再看看背后的道理。',
  '轮到你出手了。照着清单，回嘉立创把接线理一理吧。',
  '改好了吗？咱们再把整张图过一遍。',
]

function Locate({ name, disabled }: { name: string; disabled?: boolean }) {
  return (
    <button className="locate" type="button" disabled={disabled} onClick={() => api.locate(name)}>
      在嘉立创里看
    </button>
  )
}

function Location({ lesson }: { lesson: State['lesson'] }) {
  const { location } = lesson
  if (!location) return null
  return (
    <div role="alert">
      {location.message}
      {location.ref && (
        <button type="button" className="locate" onClick={api.copyRef}>
          复制位号
        </button>
      )}
    </div>
  )
}

function Report({ lesson }: { lesson: State['lesson'] }) {
  const { report } = lesson
  if (!report) return <p>还没有检查过</p>
  return (
    <>
      <p>
        {new Date(report.at).toLocaleString()} · {report.issues.length} 处问题 · {report.warnings}{' '}
        条嘉立创提醒
      </p>
      <Location lesson={lesson} />
      {report.issues.map((issue, i) => (
        <div className="card" key={issue.id}>
          <b>
            {i + 1}. {issue.title}
          </b>
          <p>{issue.message}</p>
          <Locate
            name={issue.id}
            disabled={!!lesson.busy || !lesson.current || lesson.mismatch || !issue.primitiveIds.length}
          />
        </div>
      ))}
    </>
  )
}

function Countdown({ at }: { at: number }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  return <small>下次检查还有 {Math.max(0, Math.ceil((at - now) / 1000))} 秒</small>
}

function DemoProgress({ state }: { state: State }) {
  const { busy, current, checking, revision } = state.lesson
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  if (!busy) return null
  const r = current?.round
  const title =
    busy.kind === 'opening'
      ? '正在打开嘉立创…'
      : busy.kind === 'undo'
        ? '正在撤销…'
        : busy.kind === 'demo'
          ? '小芯正在画…'
          : checking
            ? '自动演示 8/8 · 正在检查整张图…'
            : `自动演示 ${r?.number}/8 · ${r?.title}`
  return (
    <div className="row demo">
      <div>
        <strong role="status">{title}</strong>
        <div>
          {busy.stopping
            ? '画完这一笔就停'
            : r?.phase === 'passed' && busy.kind === 'auto'
              ? '示范完成'
              : `已用 ${Math.max(0, Math.floor((now - busy.since) / 1000))} 秒`}
        </div>
      </div>
      {(busy.kind === 'auto' || busy.kind === 'opening') && (
        <button type="button" disabled={busy.stopping} onClick={() => api.demo('stopAuto', revision)}>
          停止
        </button>
      )}
    </div>
  )
}

function Lesson({
  state,
  settings,
  archive,
  visible,
}: {
  state: State
  settings: () => void
  archive: () => void
  visible: boolean
}) {
  const {
    current: c,
    revision,
    hasProgress,
    confirming,
    checking,
    mismatch,
    project,
    error,
    busy,
    notice,
    undo,
  } = state.lesson
  const r = c?.round
  const connected = state.status.kind === 'connected'
  const available = state.status.kind === 'connected' && !!state.status.projectId
  const paused = !available || mismatch
  const online = state.settings.ai !== 'off'
  const locked = paused || !!busy || checking
  const [chat, setChat] = useState(false)
  const [seen, setSeen] = useState(0)
  const chatting = chat && online && !!c && !paused && !busy
  const { event, playing } = useCelebration(state, visible && !chatting)
  const closeChat = () => setChat(false)
  // 打算和提示的回复就在课程页，不算未读。
  const lastReply = state.messages.findLast(
    (m) => m.kind === 'chat' && (m.status === 'done' || m.status === 'error'),
  )
  useEffect(() => {
    if (!chatting) setChat(false)
    else if (lastReply) setSeen(lastReply.id)
  }, [chatting, lastReply])
  const { checklist } = state.lesson
  const canHint = r?.canDemo && r.hints.length < 3 && !locked
  const actionArea = useRef<HTMLDivElement>(null)
  const { location, lost, lostTargets, sketch } = state.lesson
  const problem = r && sketch.goals[r.goal]
  const feedback = busy?.kind || error || location?.message || notice || lost.join()
  useEffect(() => {
    if (feedback) actionArea.current?.scrollTo(0, 0)
  }, [feedback])
  const demoButton = (label: string, action: DemoAction, disabled = false) => (
    <button type="button" disabled={disabled || !!busy} onClick={() => api.demo(action, revision)}>
      {label}
    </button>
  )
  const replies = state.messages.filter((m) => m.step === 3 && m.round + 1 === r?.number)
  const intent = r?.question && replies.findLast((m) => m.kind === 'intent')
  const hints =
    r?.task && r.hints.length ? replies.filter((m) => m.kind === 'hint').slice(-r.hints.length) : []
  const emphasize = state.messages.at(-1)?.action === 'give_hint'
  const [draft, setDraft] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const opened = useRef<HTMLDivElement>(null)
  const recap = useRef<HTMLDivElement>(null)
  const watch = useRef<HTMLElement>(null)
  const send = (action: Command['action']) => api.lesson({ revision, action })
  const button = (label: string, action: Command['action'], disabled = false) => (
    <button
      key={label}
      type="button"
      className={action.type === 'hint' && emphasize ? 'suggested' : undefined}
      disabled={disabled}
      onClick={() => {
        if (action.type === 'intent') setDraft('')
        send(action)
      }}
    >
      {label}
    </button>
  )
  const prompt = r?.phase === 'intent'
  const phase = r?.phase === 'check' ? 'draw' : r?.phase
  const showRecap = c?.ready && (c.step === 1 || c.step === 2)
  const auto = busy?.kind === 'auto'
  const scrollKey = [
    c?.step,
    c?.free,
    r?.number,
    phase,
    c?.lastOpened,
    c?.scanned,
    c?.explain?.text,
  ].join('-')
  useEffect(() => {
    if (!scrollKey || auto) return
    // 新版内核的 scrollIntoView 会返回 Promise，不能当成清理函数交给 React。
    if (showRecap) {
      recap.current?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (event?.topics.length || c?.finished) {
      dialog.current?.scrollIntoView({ block: 'start' })
      return
    }
    const target = phase === 'watch' ? watch.current : (opened.current ?? dialog.current)
    target?.scrollIntoView({ block: opened.current || phase === 'watch' ? 'nearest' : 'start' })
  }, [scrollKey, phase, showRecap, auto, event?.topics, c?.finished])
  const failed = !!error || r?.message.includes('没读到图')
  const surprised =
    r?.problem || (c?.free && r?.focusPassed && checklist.some((i) => i.status === 'problem'))
  const thinking = checking || r?.phase === 'check' || !!busy
  return (
    <aside>
      <section aria-label="进度区">
        <div className="row">
          <strong>第 1 课 · 点灯板</strong>
          <small className={c?.finished ? 'passed' : undefined}>
            {c?.finished ? '已完成' : c ? `第 ${c.step} 步` : '入门练习'}
          </small>
        </div>
        <div className="steps">
          {steps.map((name, i) => (
            <span key={name} aria-current={c?.step === i + 1 ? 'step' : undefined}>
              {name}
            </span>
          ))}
        </div>
        <div className="row progress">
          <span>
            {c?.free ? '自由画图' : '回合'}{' '}
            {c?.free ? c.completed.length : (r?.number ?? state.lesson.completed.length)}/8
          </span>
          <div className="dots" aria-hidden="true">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((number) => (
              <i
                key={number}
                className={state.lesson.completed.some((item) => item.number === number) ? 'done' : ''}
                data-current={r?.number === number || undefined}
              >
                {playing && event?.rounds.includes(number) && <span className="pulse" />}
              </i>
            ))}
          </div>
          <b>{r?.title ?? (c && c.step < 3 ? steps[c.step - 1] : '')}</b>
          <TopicCount archive={state.lesson.archive} />
        </div>
      </section>
      {chatting && (
        <ChatPanel
          messages={state.messages}
          settings={settings}
          close={closeChat}
          title={r?.title ?? steps[c.step - 1] ?? '点灯板'}
          hint={canHint ? () => send({ type: 'hint' }) : undefined}
        />
      )}
      <div className="scroll" hidden={chatting}>
        <section aria-label="对话区" ref={dialog}>
          {c?.finished && (
            <Completion
              topics={state.lesson.archive.topics}
              playing={playing && !!event?.finished}
              open={archive}
            />
          )}
          <div role="status" aria-atomic="true">
            {event?.topics.map((topic) => (
              <div key={topic.id} className={playing ? 'award playing' : 'award'}>
                <Badge topic={topic} />
                <div>
                  <strong>拿到徽章：{topic.title}</strong>
                  {topic.method === 'demo' && <small>看了示范</small>}
                </div>
              </div>
            ))}
          </div>
          <small>{online ? 'AI 回答可能有误，对错以检查为准' : '预设讲解'}</small>
          {!c ? (
            <>
              <Bubble emotion={connected ? 'wave' : 'sad'}>我是小芯，咱们一起点亮第一盏灯吧！</Bubble>
              {project && <p>上次的工程 · {project}</p>}
              <p>可以新建练习工程，也可以用当前打开的工程。</p>
            </>
          ) : null}
          {c && paused && <Bubble emotion="sad">我暂时看不到这张图了，连上原工程就能继续。</Bubble>}
          <fieldset disabled={locked}>
            {c?.free && (
              <fieldset className="checklist" aria-label="自由画图清单">
                {checklist.map(({ title, status }, index) => (
                  <button
                    type="button"
                    key={title}
                    className={status}
                    aria-pressed={index + 1 === r?.number}
                    disabled={r?.phase === 'check'}
                    onClick={() => send({ type: 'focus', index })}
                  >
                    <span>
                      <span aria-hidden="true">
                        {status === 'pass' ? '✓' : status === 'problem' ? '!' : '○'}
                      </span>{' '}
                      {title}
                    </span>
                    <small>
                      {status === 'pass' ? '已画对' : status === 'problem' ? '有问题' : '未画好'}
                    </small>
                  </button>
                ))}
              </fieldset>
            )}
            {c && !r && (
              <>
                {!c.finished && (
                  <Bubble
                    emotion={
                      failed
                        ? 'sad'
                        : thinking
                          ? 'think'
                          : (c.step === 4 && c.scanned) || (c.step === 6 && c.message)
                            ? 'surprised'
                            : c.explain || c.step === 2 || c.step === 5
                              ? 'think'
                              : 'wave'
                    }
                  >
                    <div role="status">
                      {checking
                        ? '我在核对整张图，稍等一下。'
                        : c.explain
                          ? '整张图都检查过了。能给我讲讲你的设计吗？'
                          : c.step === 4 && c.scanned
                            ? '我找到了几处值得留意的接线。点开一起看看吧。'
                            : intro[c.step]}
                    </div>
                  </Bubble>
                )}
                {c.report && (
                  <>
                    {c.report.warnings > 0 && <p>另有 {c.report.warnings} 条嘉立创提醒，不影响通过</p>}
                    {c.step === 4 && (
                      <>
                        <b>发现 {c.report.issues.length} 处问题</b>
                        {c.report.issues.map((issue, i) => (
                          <div key={issue.id} className="card" ref={i === c.lastOpened ? opened : null}>
                            {button(
                              `${i + 1}. ${issue.title}`,
                              { type: 'open', index: i },
                              c.opened.includes(i),
                            )}
                            {c.opened.includes(i) && <p>{issue.message}</p>}
                            <Locate name={issue.id} disabled={!issue.primitiveIds.length} />
                          </div>
                        ))}
                      </>
                    )}
                    {c.step === 6 && (
                      <>
                        <b>{c.message || `需要修改 ${c.report.issues.length} 处`}</b>
                        {c.report.issues.map((issue, i) => (
                          <div key={issue.id} className="card">
                            <b>
                              {i + 1}. {issue.title}
                            </b>
                            <p>{issue.message}</p>
                            <Locate name={issue.id} disabled={!issue.primitiveIds.length} />
                          </div>
                        ))}
                      </>
                    )}
                  </>
                )}
                {c.explain && (
                  <>
                    <p>{c.explain.text}</p>
                    {!c.finished && (
                      <div className="options">
                        {c.explain.options.map((v, i) => button(v, { type: 'answer', value: i }))}
                      </div>
                    )}
                    {c.explain.feedback && (
                      <Bubble emotion="celebrate">
                        <div role="status">{c.explain.feedback}</div>
                      </Bubble>
                    )}
                  </>
                )}
                {c.cards.map((card, i) => (
                  <div
                    className="card"
                    ref={i === c.lastOpened ? opened : null}
                    key={card.title ?? card.text}
                  >
                    {card.title &&
                      c.step !== 5 &&
                      button(card.title, { type: 'open', index: i }, !!card.detail)}
                    {c.step === 5 && (
                      <>
                        <b>{card.title}</b>
                        {c.report?.issues.map(
                          (issue, n) =>
                            issue.rule === card.rule && (
                              <div key={issue.id}>
                                {n + 1}. {issue.message}
                                <Locate name={issue.id} disabled={!issue.primitiveIds.length} />
                              </div>
                            ),
                        )}
                      </>
                    )}
                    {card.detail && <p>{card.detail}</p>}
                    {card.text && (
                      <>
                        <p>{card.text}</p>
                        <div className="options">
                          {card.options.map((v, j) => (
                            <button
                              type="button"
                              key={v}
                              aria-pressed={card.selected === j}
                              onClick={() => send({ type: 'choose', index: i, value: j })}
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                        {card.feedback && (
                          <Bubble emotion={card.correct ? 'happy' : 'surprised'}>
                            <div role="status">{card.feedback}</div>
                          </Bubble>
                        )}
                        {card.why && <Why card={card} depth={state.settings.depth} />}
                        {card.calculator && <Calculator />}
                      </>
                    )}
                  </div>
                ))}
                {c.summary && (
                  <div className="learning" ref={recap}>
                    <b>需求摘要</b>
                    <ul>
                      {c.summary.items.map(({ choice, note }) => (
                        <li key={choice}>
                          <strong>{choice}</strong>
                          {note && <p>{note}</p>}
                        </li>
                      ))}
                    </ul>
                    {c.summary.message}
                  </div>
                )}
                {c.step === 2 && (
                  <div ref={recap}>
                    <Materials cards={c.cards} />
                  </div>
                )}
              </>
            )}
            {prompt && (
              <>
                <Bubble emotion="wave">{r.hello}</Bubble>
                <div className="options">
                  {r.intents.map((text) => button(text, { type: 'intent', text }))}
                </div>
                <form
                  className="options"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (draft.trim()) send({ type: 'intent', text: draft })
                    setDraft('')
                  }}
                >
                  <input
                    aria-label="我的打算"
                    placeholder="也可以自己说…"
                    maxLength={200}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <button type="submit" disabled={!draft.trim()}>
                    说好了
                  </button>
                </form>
              </>
            )}
            {r?.question && (
              <>
                {intent && <Exchange message={intent} settings={settings} />}
                <Bubble
                  emotion={
                    r.question.selected === null ? 'think' : r.question.correct ? 'happy' : 'surprised'
                  }
                >
                  {(!intent || intent.status === 'error' || intent.status === 'stopped') && (
                    <div>{r.reply}</div>
                  )}
                  {r.question.text}
                </Bubble>
                <div className="options">
                  {r.question.options.map((v, i) => (
                    <button
                      type="button"
                      key={v}
                      disabled={r.question?.selected !== null}
                      aria-pressed={r.question?.selected === i}
                      onClick={() => send({ type: 'answer', value: i })}
                    >
                      {v}
                    </button>
                  ))}
                </div>
                {r.question.feedback && (
                  <Bubble emotion={r.question.correct ? 'happy' : 'surprised'}>
                    <div role="status">{r.question.feedback}</div>
                  </Bubble>
                )}
              </>
            )}
            {r?.help && (
              <Bubble emotion="surprised">
                <div role="status">这儿有点绕，试试这条线索。{r.help}</div>
              </Bubble>
            )}
            {hints.map((m) => (
              <Exchange key={m.id} message={m} settings={settings} />
            ))}
          </fieldset>
        </section>
        <section aria-label="动画区" ref={watch}>
          {c && c.step >= 3 ? (
            <>
              <small>你的电路 · 简化示意</small>
              <Sketch lesson={state.lesson} />
            </>
          ) : (
            <>
              <small>点灯电路 · 示意（不是你的图）</small>
              <Diagram />
            </>
          )}
          {r?.watch && (
            <Bubble
              emotion={
                r.question?.correct === false ? 'surprised' : r.question?.correct ? 'happy' : 'wave'
              }
            >
              {r.watch}
            </Bubble>
          )}
          {r?.phase === 'watch' && button('看完了，去画', { type: 'draw' }, locked)}
        </section>
        {r && (r.card || r.calculator) && (
          <div className="round-more" key={r.number}>
            {r.calculator && <Calculator />}
            {r.card && <Why card={r.card} depth={state.settings.depth} />}
          </div>
        )}
      </div>
      <section className="action" aria-label="行动区">
        <div className="course-tools" hidden={chatting} ref={actionArea}>
          {busy && <DemoProgress state={state} />}
          <Location lesson={state.lesson} />
          {!locked &&
            lost.map((title, i) => (
              <div key={title} className="warning">
                「{title}」的连接不见了，先补回来吧。
                {lostTargets[i] && (
                  <Locate name={lostTargets[i]} disabled={checking || r?.phase === 'check'} />
                )}
              </div>
            ))}
          {error && (
            <Bubble emotion="sad">
              <div role="alert">{error}</div>
            </Bubble>
          )}
          {notice && <p role="status">{notice}</p>}
          {state.overlap && (
            <div className="row warning">
              面板挡住了嘉立创右侧
              <button type="button" onClick={api.makeRoom}>
                给面板腾位置
              </button>
            </div>
          )}
          {paused && !busy && (
            <div role="status" className="warning">
              {c ? '课程暂停。' : ''}
              {!connected ? (
                '请先打开嘉立创专业版 4.1 以上'
              ) : !available ? (
                '请先打开一个工程'
              ) : (
                <>
                  你现在打开的是另一个工程，原工程是「{project}」。
                  {button('改用这个工程', { type: 'bind' })}
                </>
              )}
            </div>
          )}
          {!c && !busy && (!hasProgress || confirming) && (
            <div className="practice">
              {demoButton('新建练习工程并自动演示', 'practiceAuto')}
              {demoButton('新建练习工程', 'practice')}
            </div>
          )}
          {!c &&
            !busy &&
            (!hasProgress ? (
              button('开始第一课', { type: 'start' }, paused)
            ) : confirming ? (
              <>
                <p>重新开始会清空上次的学习进度，确定吗？</p>
                <div className="options">
                  {button('取消', { type: 'cancel' })}
                  {button('确认重新开始', { type: 'confirm' }, paused)}
                </div>
              </>
            ) : (
              <div className="options">
                {button('继续上次学习', { type: 'resume' })}
                {button('重新开始', { type: 'restart' })}
              </div>
            ))}
          <fieldset disabled={locked} hidden={!!busy && busy.kind !== 'demo'}>
            {c &&
              !r &&
              (checking ? (
                <p role="status">正在检查整张图…</p>
              ) : c.step === 4 && !c.scanned ? (
                button('运行规则检查', { type: 'scan' })
              ) : c.step <= 5 ? (
                button(
                  c.step === 1 ? '确认选择' : c.step === 2 ? '确认方案，开始画图' : '继续',
                  { type: 'next' },
                  !c.ready,
                )
              ) : c.step === 6 ? (
                button('我修好了', { type: 'fix' })
              ) : c.step === 7 ? (
                c.explain ? (
                  <b>整图检查通过，回答上面的思考题吧。</b>
                ) : (
                  button('复检', { type: 'review' })
                )
              ) : (
                <b className="passed">第一课完成 · 检查通过</b>
              ))}
            {r && (
              <>
                <div className="mode">
                  {c.free
                    ? button('跟着小芯一步步来', { type: 'guided' }, r.phase === 'check')
                    : button('我想自己连着画', { type: 'free' }, r.phase === 'check')}
                </div>
                {r.task && r.phase !== 'passed' && <p>{r.task}</p>}

                {r.hints.map((h, i) => (
                  <p key={h}>
                    提示 {i + 1}/3 · {h}
                  </p>
                ))}
                {(r.message || checking) && (
                  <Bubble
                    emotion={
                      failed
                        ? 'sad'
                        : thinking
                          ? 'think'
                          : surprised
                            ? 'surprised'
                            : r.phase === 'passed' || r.focusPassed
                              ? 'happy'
                              : 'think'
                    }
                  >
                    <div
                      role="status"
                      className={
                        r.quiet ? 'quiet' : r.phase === 'passed' || r.focusPassed ? 'passed' : ''
                      }
                    >
                      {r.praise && `${r.praise} `}
                      {r.quiet && '● '}
                      {checking ? '我看看图上已经有什么了…' : r.message}
                      {r.drawing && problem?.status === 'problem' && problem.id === r.problem && (
                        <Locate name={problem.id} disabled={!problem.primitiveIds.length} />
                      )}
                    </div>
                  </Bubble>
                )}
                {r.phase === 'passed' ? (
                  <div className="options">
                    {button(c.free || r.number === 8 ? '进入找问题' : '下一回合', { type: 'next' })}
                  </div>
                ) : (
                  <>
                    <div className="options">
                      {r.task && !r.focusPassed && button('给个提示', { type: 'hint' }, !canHint)}
                      {r.canDemo && button('示范这一步', { type: 'demo' })}
                      {button('帮我看看', { type: 'manual' }, !r.drawing)}
                    </div>
                    {state.nextCheckAt !== null ? (
                      <Countdown key={state.nextCheckAt} at={state.nextCheckAt} />
                    ) : (
                      r.drawing && !locked && <small>只在保存时检查</small>
                    )}
                  </>
                )}
              </>
            )}
            {c && (c.step <= 3 || undo) && (
              <div className="demo-options">
                {c.step <= 3 && demoButton('自动画完剩下的', 'auto', r?.phase === 'check')}
                {undo && demoButton(undo, 'undoDemo', checking || r?.phase === 'check')}
              </div>
            )}
          </fieldset>
        </div>
        {online ? (
          <Chat
            key={state.status.kind === 'connected' ? state.status.projectId : null}
            disabled={!c || paused || !!busy}
            open={chatting}
            show={() => setChat(true)}
            unread={!chatting && !!lastReply && lastReply.id > seen}
          />
        ) : (
          <div className="row composer">
            <span>在设置里选好 AI 来源，就能和小芯聊天</span>
            <button type="button" disabled={!!busy} onClick={settings}>
              去设置
            </button>
          </div>
        )}
      </section>
    </aside>
  )
}

const pages = ['原理图', '检查报告', '学习档案', '设置']
function App({ state }: { state: State }) {
  const [page, setPage] = useState('原理图')
  const { expanded, paused } = state
  function toggle() {
    setPage('原理图')
    api.toggle()
  }
  function openArchive() {
    if (!expanded) api.toggle()
    setPage('学习档案')
  }
  return (
    <main data-theme={state.settings.theme}>
      <header>
        <strong>芯动回路</strong>
        {paused && !expanded && (
          <button
            type="button"
            onClick={() => {
              setPage('原理图')
              api.dock()
            }}
          >
            贴回嘉立创
          </button>
        )}
        {!expanded && (
          <button
            type="button"
            disabled={!!state.lesson.busy}
            aria-label={page === '设置' ? '返回' : '设置'}
            onClick={() => setPage(page === '设置' ? '原理图' : '设置')}
          >
            {page === '设置' ? '返回' : '⚙'}
          </button>
        )}
        <button type="button" aria-label="最小化" onClick={api.minimize}>
          −
        </button>
        <button type="button" onClick={toggle}>
          {expanded ? '收起' : '展开'}
        </button>
        <button type="button" aria-label="关闭" onClick={api.close}>
          ×
        </button>
      </header>
      <Connection status={state.status} />
      <div className="workspace">
        {expanded && (
          <nav>
            {pages.map((p) => (
              <button
                key={p}
                type="button"
                disabled={!!state.lesson.busy}
                aria-pressed={p === page}
                onClick={() => setPage(p)}
              >
                {p}
              </button>
            ))}
          </nav>
        )}
        {page === '设置' ? (
          <Preferences settings={state.settings} hasKey={state.hasKey} />
        ) : page === '学习档案' ? (
          <Archive archive={state.lesson.archive} />
        ) : page === '检查报告' ? (
          <article>
            <h2>{page}</h2>
            <Report lesson={state.lesson} />
          </article>
        ) : expanded ? (
          <article className="sheet">
            {state.lesson.current && state.lesson.current.step >= 3 ? (
              <>
                <h2>你的电路 · 简化示意</h2>
                <Sketch lesson={state.lesson} />
              </>
            ) : (
              <>
                <h2>点灯电路 · 示意（不是你的图）</h2>
                <Diagram />
              </>
            )}
          </article>
        ) : null}
        <div className="lesson" hidden={page !== '原理图'}>
          <Lesson
            state={state}
            settings={() => setPage('设置')}
            archive={openArchive}
            visible={page === '原理图'}
          />
        </div>
      </div>
    </main>
  )
}
function Root() {
  const [state, set] = useState<State>()
  useEffect(() => {
    const off = api.subscribe(set)
    api.read().then(set)
    return off
  }, [])
  return state ? <App state={state} /> : null
}
const root = document.getElementById('root')
if (root) createRoot(root).render(<Root />)
