import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Message, Model, Settings } from '../shared/types'
import { type Emotion, Face } from './face'
import { Icon } from './icons'

const moods = {
  wave: '挥手',
  think: '思考',
  happy: '开心',
  surprised: '惊讶',
  sad: '难过',
  celebrate: '庆祝',
}
export function ModelPicker({
  ai,
  value,
  pick,
}: {
  ai: Exclude<Settings['ai'], 'off'>
  value: string
  pick: (id: string) => void
}) {
  const [list, setList] = useState<Model[] | null>(null)
  async function load() {
    setList(await window.panel.models().catch(() => []))
  }
  const shown = value && !list?.some((m) => m.id === value) ? [{ id: value, name: value }] : []
  return (
    <>
      <p className="muted">
        档位越高想得越久，也越费{ai === 'codex' ? '额度' : '钱'}。设计电路建议用「认真」。
      </p>
      <details className="models" onToggle={(e) => e.currentTarget.open && !list?.length && load()}>
        <summary>指定型号{value && `，现在是 ${value}`}</summary>
        <label>
          <span>型号</span>
          <select value={value} onChange={(e) => pick(e.target.value)}>
            <option value="">自动，按档位选</option>
            {[...shown, ...(list ?? [])].map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {!list && <p className="muted">正在查你能用的型号…</p>}
        {list && !list.length && <p className="muted">没查到型号列表，用自动就行。</p>}
        {value && <p className="muted">聊天和设计都用这个型号，档位只管想多久。</p>}
      </details>
    </>
  )
}

function reason(value: Message['reason'], ai: Settings['ai']) {
  const labels: Partial<Record<NonNullable<Message['reason']>, string>> = {
    not_installed: '没找到 Codex。请先安装 Codex 桌面版或命令行并登录，再点「测试连接」',
    auth:
      ai === 'codex'
        ? 'Codex 还没登录。请打开 Codex 登录 ChatGPT 账号，再点「测试连接」'
        : '登录或密钥无效',
    balance: '余额不足',
    rate_limit: '用得太快或额度用完，等一会儿再试',
    network: '网络连不上',
    no_model: '你的账号用不了这个型号，请在设置里换一个',
    timeout: '等太久没有回应',
    refusal: '这个问题它不肯答，换个说法',
  }
  return (value && labels[value]) || '回答出了点问题'
}

export function AISettings({ ai, hasKey }: { ai: Settings['ai']; hasKey: boolean }) {
  const api = window.panel
  const field = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [testing, setTesting] = useState(false)
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current++
      api.stopTest()
    },
    [],
  )
  if (ai === 'off') return null
  function stop() {
    generation.current++
    api.stopTest()
    setTesting(false)
    setResult('')
  }
  async function changeKey(save: boolean) {
    if (ai !== 'claude' && ai !== 'deepseek') return
    stop()
    const input = field.current
    try {
      const pending = save ? api.saveKey(ai, input?.value ?? '') : api.clearKey(ai)
      if (input) input.value = ''
      setError(await pending)
    } catch {
      setError('密钥更新失败。')
    }
  }
  async function test() {
    const id = ++generation.current
    setTesting(true)
    setResult('')
    try {
      const value = await api.testAI()
      if (id !== generation.current || !value) return
      if (!value.ok)
        return setResult(
          `${'design' in value ? '聊天正常，但设计用的不行：' : ''}${reason(value.reason, ai)}`,
        )
      const score = `${value.passed}/${value.total}`
      setResult(
        value.passed === value.total
          ? `连接正常，边界测试 ${score} 通过`
          : `连接正常，但边界测试只过了 ${score}。${value.failed.join('；')}`,
      )
    } catch {
      if (id === generation.current) setResult(reason('api', ai))
    } finally {
      if (id === generation.current) setTesting(false)
    }
  }
  return (
    <div className="ai-settings">
      <p>你的问题、最近 8 轮内的对话、当前目标、检查结论和相关的电路片段会发给所选的 AI 服务。</p>
      {ai === 'codex' ? (
        <p>用量计入本机登录的 ChatGPT 账号，仅供开发试用。</p>
      ) : (
        <>
          <input
            type="password"
            autoComplete="off"
            ref={field}
            aria-label="密钥"
            placeholder={hasKey ? '输入新密钥可替换' : '输入密钥'}
          />
          {hasKey && <p>已保存密钥</p>}
          <div className="options">
            <button type="button" onClick={() => changeKey(true)}>
              保存密钥
            </button>
            <button type="button" disabled={!hasKey} onClick={() => changeKey(false)}>
              清除密钥
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      )}
      <div className="options">
        <button type="button" onClick={test} disabled={testing || (ai !== 'codex' && !hasKey)}>
          测试连接
        </button>
        {testing && (
          <button type="button" onClick={stop}>
            停止测试
          </button>
        )}
      </div>
      <p role="status">{testing ? '正在测试…' : result}</p>
    </div>
  )
}

function replyText(m: Message, ai: Settings['ai']) {
  if (m.status === 'queued') return '等小芯说完就回答'
  if (m.status === 'thinking') return '小芯正在想…'
  if (m.status === 'error') return `小芯掉线了，${reason(m.reason, ai)}`
  if (m.status === 'stopped') return `${m.text}（已停止）`
  return m.text
}

export function Bubble({ emotion, children }: { emotion: Emotion; children: ReactNode }) {
  return (
    <div className="speech">
      <Face emotion={emotion} />
      <div className="bubble">
        <span className="sr-only">小芯，{moods[emotion]}</span>
        <div>{children}</div>
      </div>
    </div>
  )
}

export function Exchange({
  ai,
  message: m,
  settings,
  hint,
}: {
  ai: Settings['ai']
  message: Message
  settings: () => void
  hint?: () => void
}) {
  return (
    <div className="exchange">
      <div className="bubble student">{m.said || '给个提示'}</div>
      <Bubble emotion={m.emotion}>
        <div>{replyText(m, ai)}</div>
        {(m.status === 'thinking' || m.status === 'typing') && (
          <button type="button" onClick={window.panel.stop}>
            停止
          </button>
        )}
        {m.status === 'error' && (
          <div className="options">
            <button type="button" onClick={() => window.panel.retry(m.id)}>
              重试
            </button>
            {(m.reason === 'auth' || m.reason === 'balance' || m.reason === 'not_installed') && (
              <button type="button" onClick={settings}>
                去设置
              </button>
            )}
          </div>
        )}
        {hint && m.action === 'give_hint' && (
          <button type="button" onClick={hint}>
            给个提示
          </button>
        )}
      </Bubble>
    </div>
  )
}

export function ChatPanel({
  ai,
  messages,
  settings,
  close,
  title,
  hint,
}: {
  ai: Settings['ai']
  messages: Message[]
  settings: () => void
  close: () => void
  title: string
  hint?: () => void
}) {
  const area = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing) close()
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [close])
  useLayoutEffect(() => {
    const el = area.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  })
  const finished = messages.findLast((m) => ['done', 'stopped', 'error'].includes(m.status))
  return (
    <section aria-label="和小芯聊天" className="chat-panel">
      <div className="between">
        <strong>和小芯聊天</strong>
        <button type="button" className="link" onClick={close}>
          回到课程
        </button>
      </div>
      <div
        className="scroll"
        ref={area}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 5
        }}
      >
        <small>AI 回答可能有误，对错以检查为准</small>
        {!messages.length && (
          <>
            <Bubble emotion="wave">想从哪里聊起？</Bubble>
            <div className="quick">
              {[`${title}是干嘛的？`, '为什么要这样接？', '我卡住了，先看哪里？'].map((text) => (
                <button key={text} type="button" onClick={() => window.panel.ask(text)}>
                  {text}
                </button>
              ))}
            </div>
          </>
        )}
        {messages.map((m) => (
          <Exchange
            key={m.id}
            ai={ai}
            message={m}
            settings={settings}
            hint={m === messages.at(-1) ? hint : undefined}
          />
        ))}
        <span className="sr-only" role="status" aria-atomic="true">
          {finished && `小芯，${replyText(finished, ai)}`}
        </span>
      </div>
    </section>
  )
}

export function Chat({
  open,
  show,
  unread,
  disabled,
  waiting,
}: {
  open: boolean
  show: () => void
  unread: boolean
  disabled: boolean
  waiting: boolean
}) {
  const [draft, setDraft] = useState('')
  const composing = useRef(false)
  return (
    <form
      className="options composer"
      onSubmit={(e) => {
        e.preventDefault()
        if (disabled || composing.current || !draft.trim()) return
        show()
        window.panel.ask(draft.trim())
        setDraft('')
      }}
    >
      <button
        type="button"
        className={unread ? 'avatar unread' : 'avatar'}
        aria-label="和小芯聊天"
        aria-expanded={open}
        disabled={disabled}
        onClick={show}
      >
        <Icon name="words" />
        {unread && <span className="sr-only">有新回答</span>}
      </button>
      <input
        disabled={disabled}
        aria-label="问小芯"
        placeholder={waiting ? '画完这一段就能问我' : disabled ? '连上课程的工程就能问我' : '问问小芯…'}
        maxLength={200}
        value={draft}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (composing.current || e.nativeEvent.isComposing)) e.preventDefault()
        }}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button type="submit" className="square" aria-label="发送" disabled={disabled || !draft.trim()}>
        <Icon name="send" />
      </button>
    </form>
  )
}
