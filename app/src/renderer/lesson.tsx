import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import content from '../../../backend/content/lesson1.json'
import type { Command } from '../../../backend/src/lesson/protocol.ts'
import type { Goal } from '../../../backend/src/lesson/sketch.ts'
import type { DemoAction, State } from '../shared/types'
import { Badge, Completion, useCelebration } from './badges'
import { Board, findMarks } from './board'
import type { Emotion } from './face'
import { Icon, type IconName } from './icons'
import { Why } from './learning'
import { enter, type Level } from './motion'
import { Options, type Quiz, useQuiz } from './quiz'
import { usePlay, visual } from './scenes'
import { Start } from './start'
import { Ways } from './ways'
import { Bubble, Chat, ChatPanel } from './xiaoxin'

const { rounds } = content
const key: string[] = ['decoupling', 'resistor', 'reset', 'swd']
const moduleGoals = ['power', 'mcu', 'reset', 'swd', 'led']
const ruleGoals: Record<string, string> = {
  R01: 'resistor',
  R02: 'boot0',
  R03: 'decoupling',
  R05: 'led',
  R06: 'swd',
  R07: 'power',
  R08: 'reset',
}
function goalOf(id: string) {
  const [kind, name] = id.split(':')
  const goal =
    kind === 'module'
      ? moduleGoals[Number(name) - 1]
      : kind === 'card'
        ? ruleGoals[name]
        : kind === 'explain'
          ? 'resistor'
          : rounds.find((r) => r.id === name)?.goal
  return goal as Goal | undefined
}
type Learn = { goal?: Goal; id?: string; review?: boolean }

function Seconds({ since }: { since: number }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  return <small>已用 {Math.max(0, Math.floor((now - since) / 1000))} 秒</small>
}

function Countdown({ at }: { at: number }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  return <small>{Math.max(0, Math.ceil((at - now) / 1000))} 秒后检查</small>
}

export function Locate({ name, disabled }: { name: string; disabled?: boolean }) {
  return (
    <button className="link" type="button" disabled={disabled} onClick={() => window.panel.locate(name)}>
      <Icon name="look" size={16} />
      在嘉立创里看
    </button>
  )
}

export function Location({ lesson }: { lesson: State['lesson'] }) {
  const { location } = lesson
  if (!location) return null
  return (
    <div role="alert" className="note-line">
      {location.message}
      {location.ref && (
        <button type="button" className="link" onClick={window.panel.copyRef}>
          复制位号
        </button>
      )}
    </div>
  )
}

function Track({
  lesson,
  pulse,
  focus,
}: {
  lesson: State['lesson']
  pulse: number[]
  focus?: (index: number) => void
}) {
  const { current: c, completed, checklist } = lesson
  return (
    <ol className="track" aria-label="八个步骤">
      {rounds.map(({ title }, i) => {
        const done = completed.some((item) => item.number === i + 1)
        const status = checklist[i]?.status ?? (done ? 'pass' : 'incomplete')
        const now = c?.round?.number === i + 1
        const text = status === 'pass' ? '已画对' : status === 'problem' ? '有问题' : '未画好'
        const node = (
          <span className={`node ${status}`}>
            {status === 'pass' ? <Icon name="done" size={14} /> : status === 'problem' ? '!' : i + 1}
            {pulse.includes(i + 1) && <span className="pulse" />}
          </span>
        )
        return (
          <li key={title} aria-current={now ? 'step' : undefined}>
            {focus ? (
              <button type="button" aria-label={`${title} ${text}`} onClick={() => focus(i)}>
                {node}
                <span className="node-title">{title}</span>
              </button>
            ) : (
              <>
                {node}
                <span className="node-title">
                  {title}
                  <span className="sr-only"> {text}</span>
                </span>
              </>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export function Lesson({
  state,
  settings,
  archive,
  visible,
  level,
}: {
  state: State
  settings: () => void
  archive: () => void
  visible: boolean
  level: Level
}) {
  const { lesson, status, messages } = state
  const {
    current: c,
    revision,
    busy,
    asking,
    undo,
    way,
    checking,
    mismatch,
    project,
    error,
    notice,
  } = lesson
  const r = c?.round
  const connected = status.kind === 'connected'
  const available = status.kind === 'connected' && !!status.projectId
  const offline = !available || mismatch
  const online = state.settings.ai !== 'off'
  const locked = offline || !!busy || checking || !!asking
  const send = (action: Command['action']) => window.panel.lesson({ revision, action })
  const demo = (action: DemoAction) => window.panel.demo(action, revision)

  const [chat, setChat] = useState(false)
  const [seen, setSeen] = useState(0)
  const chatting = chat && online && !!c && !offline && !busy
  const lastReply = messages.findLast((m) => m.kind === 'chat' && ['done', 'error'].includes(m.status))
  useEffect(() => {
    if (!chatting) setChat(false)
    else if (lastReply) setSeen(lastReply.id)
  }, [chatting, lastReply])
  const { event, playing } = useCelebration(state, visible && !chatting && level !== 'off')

  // 讲解页。先把镜头推近，再换成可以拨弄的特写。
  const [learn, setLearn] = useState<Learn>()
  const [close, setClose] = useState(false)
  const offered = useRef(new Set<string>())
  const last = useRef<Quiz>(undefined)
  const quizzes = c?.quizzes ?? []
  const later = c?.later ?? []
  const quiz = learn?.id ? quizzes.find((q) => q.id === learn.id) : undefined
  last.current = quiz
  const play = usePlay(learn?.goal ?? 'mcu')
  const { pick, choose } = useQuiz(quiz, level, (value) => {
    if (learn?.id) send({ type: 'answer', id: learn.id, value })
  })
  const [wording, setWording] = useState(0)
  const open = (next: Learn | undefined) => {
    setWording(0)
    setLearn(next)
  }
  const target = learn && `${learn.goal}-${!!learn.id}`
  useEffect(() => {
    if (!target) return setClose(false)
    if (level === 'off') return setClose(true)
    const timer = setTimeout(() => setClose(true), 420)
    return () => clearTimeout(timer)
  }, [target, level])
  useEffect(() => {
    if (!c || offline) setLearn(undefined)
  }, [c, offline])
  const wants =
    state.settings.questions === 'normal' ||
    (state.settings.questions === 'few' && !!r && key.includes(r.goal))
  const offer =
    way === 'together' && r?.phase === 'draw' && !r.quiz.answered && wants && !locked
      ? r.quiz.id
      : undefined
  useEffect(() => {
    if (!offer || offered.current.has(offer)) return
    offered.current.add(offer)
    setWording(0)
    setLearn({ goal: goalOf(offer), id: offer })
  }, [offer])
  // 换了画法就收起讲解，尤其是切到自动画图时，不留着题目。
  const lastWay = useRef(way)
  useEffect(() => {
    if (lastWay.current !== way) setLearn(undefined)
    lastWay.current = way
  }, [way])
  // 换到别的步骤后，不再停在上一步的讲解里。自动画图不打断正在看的讲解。
  const place = way === 'auto' ? '' : `${c?.step}-${r?.number}-${lesson.courseId}`
  const previous = useRef(place)
  useEffect(() => {
    const before = previous.current
    previous.current = place
    if (before && place && before !== place)
      setLearn((now) => (now?.id && now.id === offer ? now : undefined))
  }, [place, offer])

  // 讲到哪一步，嘉立创的画板也选中并放大到对应的元件。自己画时不去动它。
  const follow = !locked && c ? (learn?.goal ?? (way === 'together' ? r?.goal : undefined)) : undefined
  const ready = lesson.sketch.parts.U1.present
  useEffect(() => {
    if (follow && ready) window.panel.locate(`goal:${follow}`)
  }, [follow, ready])

  const [nudge, setNudge] = useState<{ id: string; show: boolean }>()
  const stuck = r?.drawing && !locked && !learn ? `${r.id}-${r.hints.length}-${r.message}` : undefined
  const round = r?.id
  useEffect(() => {
    if (!stuck || !round) return
    const timer = setTimeout(
      () => setNudge((n) => (n?.id === round ? n : { id: round, show: true })),
      180000,
    )
    return () => clearTimeout(timer)
  }, [stuck, round])

  const feed = useRef<HTMLDivElement>(null)
  const scene = chatting
    ? 'chat'
    : learn
      ? `learn-${learn.id ?? learn.goal}`
      : [c?.step, r?.number, r?.phase === 'passed', busy?.kind, asking?.kind, lesson.paused].join('-')
  useEffect(() => {
    if (scene) feed.current?.scrollTo(0, 0)
  }, [scene])

  if (!c && busy?.kind !== 'opening') {
    if (lesson.hasProgress && !lesson.confirming) {
      const next = rounds[lesson.completed.length]
      return (
        <div className="lesson" hidden={!visible}>
          <section className="stage" aria-label="电路预览">
            <Board lesson={lesson} preview={!next} />
          </section>
          <section className="dock" aria-label="行动区">
            <div className="feed">
              <Bubble emotion="wave">
                <h1>{next ? `上次画到「${next.title}」` : '上次已经画完八步'}</h1>
                <span>
                  {lesson.completed.length}/8 · {project}
                </span>
              </Bubble>
              {error && <p role="alert">{error}</p>}
            </div>
            <div className="foot">
              <div className="actions">
                <button type="button" className="quiet" onClick={() => send({ type: 'restart' })}>
                  重新开始
                </button>
                <button type="button" className="primary" onClick={() => send({ type: 'resume' })}>
                  {next ? '接着画' : '打开看看'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )
    }
    return (
      <div className="lesson" hidden={!visible}>
        <Start state={state} cancel={lesson.confirming ? () => send({ type: 'cancel' }) : undefined} />
        {error && <p role="alert">{error}</p>}
      </div>
    )
  }

  const primary = (label: string, run: () => void, icon?: IconName, disabled = false) => (
    <button type="button" className="primary" disabled={disabled} onClick={run}>
      {icon && <Icon name={icon} />}
      {label}
    </button>
  )
  const quiet = (label: string, run: () => void, icon?: IconName, disabled = false) => (
    <button type="button" className="quiet" disabled={disabled} onClick={run}>
      {icon && <Icon name={icon} size={18} />}
      {label}
    </button>
  )
  const square = (label: string, icon: IconName, run: () => void, disabled = false) => (
    <button
      type="button"
      className="square"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={run}
    >
      <Icon name={icon} />
    </button>
  )
  const undoButton =
    undo && !busy && square(`撤销「${undo.title}」`, 'undo', () => demo('undoLast'), locked)
  const why = (goal?: Goal) => goal && quiet('为什么这样接', () => open({ goal }), 'why')

  let emotion: Emotion = 'wave'
  let speech: ReactNode = ''
  let body: ReactNode = null
  let actions: ReactNode = null
  let links: ReactNode = null
  const drawing = busy?.drawing
  const { other } = findMarks(lesson)

  if (learn) {
    const card = r?.goal === learn.goal ? r?.card : undefined
    const text = rounds.find((item) => item.goal === learn.goal)
    const info = quiz?.id.startsWith('card:')
      ? c?.fixes.find((f) => `card:${f.rule}` === quiz.id)?.info
      : card
    const wordings = [text?.watch, info?.why].filter((v): v is string => !!v)
    const back = () => open(undefined)
    const nextQuiz = learn.review ? later.find((q) => q.id !== quiz?.id) : undefined
    const done = quiz?.answered
    emotion = done ? (done.correct ? 'happy' : 'surprised') : quiz ? 'think' : 'wave'
    speech = done ? done.feedback : quiz ? quiz.text : wordings[wording % wordings.length]
    body = quiz ? (
      <>
        <Options quiz={quiz} pick={pick} choose={choose} />
        {done && <small>点别的选项，看看会怎样。</small>}
        {done && info && <Why card={info} depth={state.settings.depth} />}
      </>
    ) : (
      <>
        {play.control}
        {info && <Why card={info} depth={state.settings.depth} />}
      </>
    )
    actions = done ? (
      nextQuiz ? (
        <>
          {quiet('先到这里', back)}
          {primary(
            '下一题',
            () => open({ goal: goalOf(nextQuiz.id), id: nextQuiz.id, review: true }),
            'next',
          )}
        </>
      ) : (
        primary(learn.review ? '学完了' : '继续画', back)
      )
    ) : quiz ? (
      <>
        {quiet('稍后再学', back)}
        {learn.review && nextQuiz
          ? quiet(
              '换一题',
              () => open({ goal: goalOf(nextQuiz.id), id: nextQuiz.id, review: true }),
              'next',
            )
          : r?.canDemo &&
            quiet(
              '直接帮我画',
              () => {
                back()
                send({ type: 'demo' })
              },
              'auto',
              locked,
            )}
      </>
    ) : (
      primary('明白了', back)
    )
    links = (
      <>
        {!quiz &&
          wordings.length > 0 &&
          quiet(
            '换个说法',
            () => {
              if (wording + 1 < wordings.length || !online || locked) setWording(wording + 1)
              else {
                setChat(true)
                window.panel.ask(`换个更简单的说法，讲讲「${text?.title}」`)
              }
            },
            'words',
          )}
        {quiz && done && learn.goal && quiet('亲手试试', () => open({ goal: learn.goal }), 'self')}
      </>
    )
  } else if (busy) {
    emotion = 'think'
    const text = rounds.find((item) => item.goal === (drawing?.goal ?? r?.goal))
    speech =
      busy.kind === 'opening'
        ? '正在打开练习工程，第一次会久一点。'
        : busy.kind === 'undo'
          ? '正在撤销，你自己改过的地方会留着。'
          : checking
            ? '八步都画好了，我再核对整张图。'
            : (text?.watch ?? '我来画。')
    body = busy.stopping ? (
      <p role="status">画完这一步就{busy.stopping === 'pause' ? '暂停' : '停下'}。</p>
    ) : null
    actions = (busy.kind === 'auto' || busy.kind === 'opening') && (
      <>
        {busy.kind === 'auto' &&
          primary('暂停', () => demo('pause'), 'pause', !!busy.stopping || checking)}
        {square('停止', 'stop', () => demo('stop'), !!busy.stopping)}
      </>
    )
    links = busy.kind === 'auto' && !checking && why(drawing?.goal ?? r?.goal)
  } else if (offline) {
    emotion = 'sad'
    speech = !connected ? (
      '我看不到嘉立创了。图纸和进度都还在，连上就能接着画。'
    ) : !available ? (
      '嘉立创开着，但还没有打开工程。'
    ) : (
      <>你现在打开的是另一个工程。这节课画在「{project}」里。</>
    )
    actions = !connected
      ? primary('打开嘉立创', () => void window.panel.openEda())
      : available && primary('改用这个工程', () => send({ type: 'bind' }))
  } else if (asking) {
    emotion = 'think'
    speech =
      asking.kind === 'write' ? (
        <>
          我要画进工程「<strong>{asking.project}</strong>」，可以吗？
        </>
      ) : (
        <>
          要画好「{asking.title}」，得先换掉图上的{' '}
          {[asking.refs.join('、'), asking.wires ? `${asking.wires} 根导线` : '']
            .filter(Boolean)
            .join('和')}
          。可以吗？
        </>
      )
    body = <small>不会自动保存，画完也能撤销。</small>
    actions = (
      <>
        {quiet('先不画', () => demo('deny'))}
        {primary('可以，画吧', () => demo('allow'))}
      </>
    )
  } else if (checking || r?.phase === 'check') {
    emotion = 'think'
    speech = c?.step === 4 ? '我在核对整张图，稍等一下。' : '我看看你画的图。'
  } else if (lesson.paused) {
    speech = `先停在这里，已经画好 ${lesson.completed.length} 步。`
    actions = (
      <>
        {primary('继续画', () => window.panel.way('auto', revision), 'play')}
        {undoButton}
        {square('停止', 'stop', () => window.panel.way('together', revision))}
      </>
    )
    links = (
      <>
        {why(r?.goal)}
        {quiet('换我来画', () => window.panel.way('self', revision), 'self')}
      </>
    )
  } else if (c?.finished) {
    emotion = 'celebrate'
    body = <Completion lesson={lesson} playing={playing && !!event?.finished} later={later.length} />
    actions = (
      <>
        {undoButton}
        {later.length
          ? primary(`回顾 ${later.length} 道题`, () =>
              open({ goal: goalOf(later[0].id), id: later[0].id, review: true }),
            )
          : primary('看学习档案', archive)}
      </>
    )
    links = later.length > 0 && quiet('学习档案', archive, 'book')
  } else if (c?.step === 6) {
    emotion = 'surprised'
    speech = c.message || `整张图里有 ${c.report?.issues.length} 处要改，图上标了号。`
    body = c.fixes.map((fix) => (
      <div className="fix" key={fix.rule}>
        <strong>{fix.title}</strong>
        {fix.issues.map((i) => {
          const issue = c.report?.issues[i]
          return (
            issue && (
              <p key={issue.id}>
                {i + 1}. {issue.message}
                <Locate name={issue.id} disabled={!issue.primitiveIds.length} />
              </p>
            )
          )
        })}
        <Why card={fix.info} depth={state.settings.depth} />
        {!fix.quiz.answered &&
          state.settings.questions !== 'off' &&
          quiet('考考我', () => open({ goal: goalOf(fix.quiz.id), id: fix.quiz.id }), 'why')}
      </div>
    ))
    actions = (
      <>
        {undoButton}
        {quiet('回去画', () => send({ type: 'free' }))}
        {primary('改好了，再查一次', () => send({ type: 'review' }))}
      </>
    )
  } else if (c?.step === 4) {
    emotion = 'sad'
    speech = '整张图还没查成。'
    actions = primary('再查一次', () => send({ type: 'scan' }), 'retry')
  } else if (r) {
    const passed = r.phase === 'passed'
    const problem = lesson.sketch.goals[r.goal]
    const aiHint = messages.findLast(
      (m) => m.kind === 'hint' && m.step === 3 && m.round + 1 === r.number,
    )
    emotion =
      passed || r.focusPassed
        ? 'happy'
        : r.problem
          ? 'surprised'
          : r.message.includes('没读到')
            ? 'sad'
            : 'wave'
    speech = passed
      ? `${r.praise ?? ''}${r.praise ? ' ' : ''}${r.message}`
      : r.help
        ? `这儿有点绕，试试这条线索。${r.help}`
        : r.message || `这一步是「${r.title}」。让我画，还是你来？`
    body = !passed && (
      <>
        {!r.focusPassed && <p className="task">{r.task}</p>}
        {r.drawing && problem.status === 'problem' && problem.id === r.problem && (
          <Locate name={problem.id} disabled={!problem.primitiveIds.length} />
        )}
        {r.hints.map((text, i) => (
          <p key={text} className="hint">
            <span className="muted">
              提示 {i + 1}/{3}
            </span>{' '}
            {i === r.hints.length - 1 && aiHint?.status === 'done' ? aiHint.text : text}
          </p>
        ))}
        {nudge?.show && nudge.id === r.id && (
          <p className="nudge">
            <span>不着急。卡住的话，可以先看个提示。</span>
            <button
              type="button"
              className="square small"
              aria-label="关掉这句提醒"
              onClick={() => setNudge({ id: r.id, show: false })}
            >
              <Icon name="close" size={16} />
            </button>
          </p>
        )}
      </>
    )
    const mine = quiet('我画好了', () => send({ type: 'manual' }), undefined, !r.drawing)
    const yours = quiet('帮我画这步', () => send({ type: 'demo' }), 'auto', !r.canDemo)
    actions = passed ? (
      <>
        {undoButton}
        {primary(c?.free || r.number === 8 ? '检查整张图' : '下一步', () => send({ type: 'next' }))}
      </>
    ) : way === 'self' ? (
      <>
        {undoButton}
        {primary('帮我看看', () => send({ type: 'manual' }), 'look', !r.drawing)}
      </>
    ) : (
      <>
        {undoButton}
        {mine}
        {primary('帮我画这步', () => send({ type: 'demo' }), 'auto', !r.canDemo)}
      </>
    )
    links = !passed && (
      <>
        {why(r.goal)}
        {r.canDemo && r.hints.length < 3 && quiet('给个提示', () => send({ type: 'hint' }), 'hint')}
        {way === 'self' && !r.focusPassed && yours}
      </>
    )
  }

  const camera =
    learn?.goal ?? drawing?.goal ?? (way !== 'self' && r && r.phase !== 'passed' ? r.goal : undefined)
  const tag = drawing && {
    title: drawing.parts.length
      ? `正在放 ${drawing.parts.map((p) => p.ref).join('、')}`
      : `正在接「${drawing.title}」`,
    detail: drawing.nets.length ? `接到 ${drawing.nets.join('、')}` : '放到图纸上，再写好位号',
  }
  const title = learn
    ? (rounds.find((item) => item.goal === learn.goal)?.title ?? '讲解')
    : c?.finished
      ? '点灯板'
      : c?.step === 6
        ? '修改问题'
        : c?.step === 4 || (busy && checking)
          ? '整图检查'
          : (r?.title ?? '点灯板')
  const count = c?.finished
    ? '已完成'
    : `${r?.number && !c?.free ? r.number : lesson.completed.length}/8`
  const focus =
    c?.free && !locked && r?.phase !== 'check'
      ? (index: number) => send({ type: 'focus', index })
      : undefined
  const motionKey = scene

  return (
    <div className={`lesson${learn ? ' learning-now' : ''}`} hidden={!visible}>
      <section className="top" aria-label="进度区">
        <Track lesson={lesson} pulse={playing ? (event?.rounds ?? []) : []} focus={focus} />
        <div className="between">
          <span className="now">
            <strong>{title}</strong> <small>{count}</small>
          </span>
          {busy ? (
            <Seconds since={busy.since} />
          ) : (
            state.nextCheckAt !== null && r?.drawing && !learn && <Countdown at={state.nextCheckAt} />
          )}
          {c && c.step === 3 && (
            <Ways
              way={way}
              disabled={
                offline ||
                !!asking ||
                busy?.kind === 'undo' ||
                busy?.kind === 'opening' ||
                !!busy?.stopping
              }
              choose={(next) => window.panel.way(next, revision)}
            />
          )}
        </div>
      </section>
      <section className="stage" aria-label="动画区">
        <div className={close ? 'layer away' : 'layer'}>
          <Board lesson={lesson} focus={camera} drawing={drawing?.goal} />
        </div>
        <AnimatePresence>
          {close && learn && (
            <motion.div
              className="layer"
              key={learn.id ?? learn.goal}
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.28, ease: enter }}
            >
              {quiz ? visual(quiz.id)?.render(pick) : play.stage}
              <small className="sketchy">示意</small>
            </motion.div>
          )}
        </AnimatePresence>
        {tag && !learn && (
          <div className="tag" role="status">
            <strong>{tag.title}</strong>
            <span>{tag.detail}</span>
          </div>
        )}
        <div className="corner" aria-hidden="true">
          <strong>{title}</strong> {count}
        </div>
      </section>
      <section className="dock" aria-label="行动区">
        {chatting ? (
          <ChatPanel
            ai={state.settings.ai}
            messages={messages}
            settings={settings}
            close={() => setChat(false)}
            title={r?.title ?? '点灯板'}
            hint={r?.canDemo && r.hints.length < 3 && !locked ? () => send({ type: 'hint' }) : undefined}
          />
        ) : (
          <div className="feed" ref={feed}>
            {state.overlap && (
              <div className="note-line">
                面板挡住了嘉立创右侧
                <button type="button" className="link" onClick={window.panel.makeRoom}>
                  给面板腾位置
                </button>
              </div>
            )}
            {error && (
              <div role="alert" className="note-line bad">
                <Icon name="alert" size={18} />
                {error}
              </div>
            )}
            <Location lesson={lesson} />
            {notice && !busy && !c?.finished && !learn && (
              <p role="status" className="muted">
                {notice}
              </p>
            )}
            {!locked &&
              !learn &&
              lesson.lost.map((name, i) => (
                <div key={name} className="note-line">
                  「{name}」的连接不见了，先补回来吧。
                  {lesson.lostTargets[i] && <Locate name={lesson.lostTargets[i]} />}
                </div>
              ))}
            {event?.topics.map((topic) => (
              <div key={topic.id} role="status" className={playing ? 'award playing' : 'award'}>
                <Badge topic={topic} />
                <strong>拿到徽章：{topic.title}</strong>
              </div>
            ))}
            <motion.div
              className="turn"
              key={motionKey}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, ease: enter }}
            >
              {speech && (
                <Bubble emotion={emotion}>
                  <div role="status">{speech}</div>
                </Bubble>
              )}
              {body}
              {c?.step === 6 && other.map((text) => <p key={text}>{text}</p>)}
              {links && <div className="links">{links}</div>}
            </motion.div>
          </div>
        )}
        <div className="foot">
          {!chatting && actions && <div className="actions">{actions}</div>}
          {undo &&
            undo.count > 1 &&
            !locked &&
            !learn &&
            !chatting &&
            (lesson.paused || c?.finished) && (
              <button type="button" className="link" onClick={() => demo('undoAll')}>
                撤销刚才自动画的全部 {undo.count} 步
              </button>
            )}
          {online ? (
            <Chat
              key={status.kind === 'connected' ? status.projectId : null}
              disabled={!c || offline || !!busy || !!asking}
              waiting={!!busy || !!asking}
              open={chatting}
              show={() => setChat(true)}
              unread={!chatting && !!lastReply && lastReply.id > seen}
            />
          ) : (
            <button type="button" className="link" disabled={!!busy} onClick={settings}>
              选好 AI 来源，就能和小芯聊天
            </button>
          )}
        </div>
      </section>
    </div>
  )
}
