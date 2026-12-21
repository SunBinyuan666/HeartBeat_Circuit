import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Message, Settings } from '../shared/types'

const api = window.panel
const moods = {
  wave: '挥手',
  think: '思考',
  happy: '开心',
  surprised: '惊讶',
  sad: '难过',
  celebrate: '庆祝',
}
function reason(value: Message['reason']) {
  const labels: Partial<Record<NonNullable<Message['reason']>, string>> = {
    not_installed: '找不到 Codex 命令行',
    auth: '登录或密钥无效',
    balance: '余额不足',
    rate_limit: '用得太快或额度用完，等一会儿再试',
    network: '网络连不上',
    timeout: '等太久没有回应',
    refusal: '这个问题它不肯答，换个说法',
  }
  return (value && labels[value]) || '回答出了点问题'
}

export function AISettings({ ai, hasKey }: { ai: Settings['ai']; hasKey: boolean }) {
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
      if (!value.ok) return setResult(reason(value.reason))
      const score = `${value.passed}/${value.total}`
      setResult(
        value.passed === value.total
          ? `连接正常，边界测试 ${score} 通过`
          : `连接正常，但边界测试只过了 ${score}。${value.failed.join('；')}`,
      )
    } catch {
      if (id === generation.current) setResult(reason('api'))
    } finally {
      if (id === generation.current) setTesting(false)
    }
  }
  return (
    <div className="ai-settings">
      <p>你说的话、本回合目标、检查结论和相关的电路片段会发给所选的 AI 服务。</p>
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

function replyText(m: Message) {
  if (m.status === 'thinking') return '小芯正在想…'
  if (m.status === 'error') return `小芯掉线了，${reason(m.reason)}`
  if (m.status === 'stopped') return `${m.text}（已停止）`
  return m.text
}

export function Messages({ messages, settings }: { messages: Message[]; settings: () => void }) {
  const end = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const last = messages.at(-1)
  useLayoutEffect(() => {
    const area = end.current?.closest('.scroll')
    if (!area || !end.current) return
    let previous = area.scrollTop
    const bottom = end.current
    function scroll() {
      if (!area) return
      if (area.scrollTop < previous) follow.current = false
      if (bottom.getBoundingClientRect().bottom <= area.getBoundingClientRect().bottom + 4)
        follow.current = true
      previous = area.scrollTop
    }
    area.addEventListener('scroll', scroll)
    return () => area.removeEventListener('scroll', scroll)
  }, [])
  const change = last && [last.id, last.status, last.text].join('/')
  useLayoutEffect(() => {
    if (!change) follow.current = true
    else if (follow.current) end.current?.scrollIntoView({ block: 'nearest' })
  }, [change])
  const finished = last && last.status !== 'thinking' && last.status !== 'typing'
  return (
    <>
      {messages.map((m) => (
        <div key={m.id} className="exchange">
          <div className="bubble student">{m.said || '给个提示'}</div>
          <div className="bubble">
            <b>小芯 · {moods[m.emotion]}</b>
            <div>{replyText(m)}</div>
            {(m.status === 'thinking' || m.status === 'typing') && (
              <button type="button" onClick={api.stop}>
                停止
              </button>
            )}
            {m.status === 'error' && (
              <div className="options">
                <button type="button" onClick={() => api.retry(m.id)}>
                  重试
                </button>
                {(m.reason === 'auth' || m.reason === 'balance' || m.reason === 'not_installed') && (
                  <button type="button" onClick={settings}>
                    去设置
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
      <div ref={end} />
      <span className="sr-only" role="status" aria-atomic="true">
        {finished && `小芯，${replyText(last)}`}
      </span>
    </>
  )
}

export function Chat() {
  const [draft, setDraft] = useState('')
  const composing = useRef(false)
  return (
    <form
      className="options"
      onSubmit={(e) => {
        e.preventDefault()
        if (composing.current || !draft.trim()) return
        api.ask(draft.trim())
        setDraft('')
      }}
    >
      <input
        aria-label="问小芯"
        placeholder="问问小芯…"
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
      <button type="submit" disabled={!draft.trim()}>
        发送
      </button>
    </form>
  )
}
