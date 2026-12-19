import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { choices, type EdaStatus, type Panel, type Settings, type State } from '../shared/types'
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
              {s.unsaved && <p>按 Ctrl+S 保存后，我看到的就是最新的图</p>}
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

const labels = { interval: '自动检查间隔', depth: '讲解深度', theme: '主题' }
const names = {
  '30': '30 秒',
  '60': '60 秒',
  '120': '120 秒',
  save: '只在保存时',
  beginner: '初学',
  advanced: '进阶',
  dark: '电路板深色',
  light: '白纸浅色',
}
function Preferences({ settings }: { settings: Settings }) {
  const [failed, setFailed] = useState(false)
  return (
    <article>
      <h2>设置</h2>
      {(['interval', 'depth', 'theme'] as const).map((key) => (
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

function Lesson({ state }: { state: State }) {
  const [answer, choose] = useState('')
  const [notice, show] = useState('')
  const connected = state.status.kind === 'connected'
  const { interval, depth } = state.settings
  return (
    <aside>
      <section aria-label="进度区">
        <div className="row">
          <strong>第 1 课 · 点灯板</strong>
          <small>示例内容</small>
        </div>
        <div className="row">
          <span>回合 1/8</span>
          <div className="dots" aria-hidden="true">
            {Array.from('12345678', (i) => (
              <i key={i} />
            ))}
          </div>
          <span>知识点 0/4</span>
        </div>
      </section>
      <div className="scroll">
        <section aria-label="对话区">
          <b>小芯</b>
          <p>你好呀！我是小芯，一起点亮第一盏灯吧。</p>
          <p>先猜一猜，整块板的“大脑”是哪颗元件？</p>
          <div className="options">
            {['主控 U1', '电阻 R1', '灯 D1'].map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={answer === v}
                disabled={!!answer}
                onClick={() => choose(v)}
              >
                {v}
              </button>
            ))}
          </div>
          {answer && (
            <p role="status">
              {answer === '主控 U1' ? '猜对了！' : '这块板的大脑是 U1。'}
              {depth === 'beginner' ? '它能控制小灯亮灭。' : '它通过 GPIO 引脚 PA5 输出高低电平。'}
            </p>
          )}
        </section>
        <section aria-label="动画区">
          <small>点灯电路 · 示意</small>
          <Diagram />
        </section>
      </div>
      <section className="action" aria-label="行动区">
        {state.overlap && (
          <div className="row warning">
            面板挡住了嘉立创右侧
            <button type="button" onClick={api.makeRoom}>
              给面板腾位置
            </button>
          </div>
        )}
        <b>现在去嘉立创里</b>
        <p>从元件库放一个主控 U1（STM32F103C8T6）。</p>
        <div className="options">
          {['给个提示', '帮我看看'].map((v) => (
            <button
              type="button"
              key={v}
              disabled={!connected}
              onClick={() => show(`「${v}」这个功能还在做。`)}
            >
              {v}
            </button>
          ))}
        </div>
        <small role="status">
          {!connected
            ? '请先打开嘉立创专业版 4.1 以上'
            : notice ||
              (interval === 'save' ? '只在保存时检查（示例）' : `下次检查还有 ${interval} 秒（示例）`)}
        </small>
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
              <button key={p} type="button" aria-pressed={p === page} onClick={() => setPage(p)}>
                {p}
              </button>
            ))}
          </nav>
        )}
        {page === '设置' ? (
          <Preferences settings={state.settings} />
        ) : page !== '原理图' ? (
          <article>
            <h2>{page}</h2>还没有{page}。
          </article>
        ) : expanded ? (
          <article className="sheet">
            <h2>原理图 · 示例内容</h2>
            <Diagram />
          </article>
        ) : null}
        <div className="lesson" hidden={page !== '原理图'}>
          <Lesson state={state} />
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
