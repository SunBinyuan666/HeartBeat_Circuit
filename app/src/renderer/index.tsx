import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { EdaStatus, Panel, Settings, State } from '../shared/types'
import { Design } from './design'
import { Icon } from './icons'
import { Archive } from './learning'
import { Lesson, Locate, Location } from './lesson'
import { enter, useLevel } from './motion'
import { AISettings, ModelPicker } from './xiaoxin'
import './style.css'

declare global {
  interface Window {
    panel: Panel
  }
}
const api = window.panel
const reasons = {
  not_running: '还没找到嘉立创窗口。',
  not_installed: '没找到嘉立创EDA。请先手动打开它，面板会自动连上。',
  version: '版本过低或命令行与客户端版本不一致。',
  error: '暂时读不到编辑器，正在重试。',
}

function Connection({ status: s }: { status: EdaStatus }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const connected = s.kind === 'connected'
  const short = connected
    ? (s.project ?? '还没打开工程')
    : s.kind === 'connecting'
      ? '正在连接嘉立创…'
      : '嘉立创未连接'
  const label = connected ? `${s.unsaved ? '嘉立创未保存' : '嘉立创已连接'} · ${short}` : short
  return (
    <div className="connection">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        className={connected && s.unsaved ? 'dirty' : s.kind}
        title={label}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
        }}
      >
        <i aria-hidden="true" />
        <span>{short}</span>
      </button>
      {open && (
        <div className="details">
          {connected ? (
            <>
              {s.unsaved && <p>有改动还没保存。按 Ctrl+S 保存，也会触发一次检查。</p>}
              <p>版本 {s.version}</p>
              <p>工程 {s.project ?? '还没打开工程'}</p>
              <p>页面 {s.page ?? '未选择'}</p>
            </>
          ) : s.kind === 'connecting' ? (
            <p>正在查找编辑器会话…</p>
          ) : (
            <>
              <p>{reasons[s.reason]}</p>
              <p>需要嘉立创EDA 专业版 4.1 以上</p>
              <button
                type="button"
                className="primary"
                onClick={async () => setFailed(!(await api.openEda()))}
              >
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

const groups = [
  { title: '外观', keys: ['theme', 'motion'] },
  { title: '学习', keys: ['questions', 'depth', 'interval'] },
  { title: '小芯', keys: ['ai', 'chat', 'design'] },
] as const
type Choice = Exclude<keyof Settings, 'models'>
const speeds = { fast: '快', normal: '均衡', careful: '认真' }
const labels: Record<Choice, string> = {
  interval: '自动检查间隔',
  depth: '讲解深度',
  theme: '主题',
  ai: '小芯的 AI 来源',
  chat: '聊天和讲解用',
  design: '设计电路用',
  questions: '提问频率',
  motion: '动画强度',
}
const names: Record<Choice, Record<string, string>> = {
  chat: speeds,
  design: speeds,
  interval: { '30': '30 秒', '60': '60 秒', '120': '120 秒', save: '只在保存时' },
  depth: { beginner: '初学', advanced: '进阶，默认展开推导' },
  theme: { dark: '电路板', light: '图纸' },
  ai: { codex: 'Codex', claude: 'Claude', deepseek: 'DeepSeek', off: '不用 AI' },
  questions: { normal: '每一步都问', few: '只问关键几步', off: '不主动问' },
  motion: { full: '完整', light: '减少循环动画', off: '关闭' },
}
function Preferences({ settings, hasKey }: { settings: Settings; hasKey: boolean }) {
  const [failed, setFailed] = useState(false)
  async function save(patch: Partial<Settings>) {
    try {
      await api.save({ ...settings, ...patch })
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <>
      <h1>设置</h1>
      {groups.map(({ title, keys }) => (
        <section key={title} className="setting-group">
          <h2>{title}</h2>
          {keys
            .filter((key) => settings.ai !== 'off' || (key !== 'chat' && key !== 'design'))
            .map((key) => (
              <label key={key}>
                <span>{labels[key]}</span>
                <select value={settings[key]} onChange={(e) => save({ [key]: e.target.value })}>
                  {Object.entries(names[key]).map(([v, name]) => (
                    <option key={v} value={v}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          {title === '小芯' && settings.ai !== 'off' && (
            <ModelPicker
              key={settings.ai}
              ai={settings.ai}
              value={settings.models[settings.ai]}
              pick={(id) => save({ models: { ...settings.models, [settings.ai]: id } })}
            />
          )}
        </section>
      ))}
      {failed && <p role="alert">设置保存失败，请检查目录权限。</p>}
      <AISettings key={settings.ai} ai={settings.ai} hasKey={hasKey} />
    </>
  )
}

function Report({ lesson }: { lesson: State['lesson'] }) {
  const { report } = lesson
  if (!report) return <p className="muted">画完八步后会检查整张图，结果显示在这里。</p>
  return (
    <>
      <p>
        {new Date(report.at).toLocaleString()}，{report.issues.length} 处问题，{report.warnings}{' '}
        条嘉立创提醒
      </p>
      <Location lesson={lesson} />
      {report.issues.map((issue, i) => (
        <div className="fix" key={issue.id}>
          <strong>
            {i + 1}. {issue.title}
          </strong>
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

type Page = 'lesson' | 'archive' | 'settings'
function App({ state }: { state: State }) {
  const [page, setPage] = useState<Page>('lesson')
  const [tab, setTab] = useState<'archive' | 'report'>('archive')
  const level = useLevel(state.settings.motion)
  const { expanded, paused, lesson } = state
  // 上次停在第一课里的，打开还回到第一课，其他时候先问想做什么板。
  const [example, setExample] = useState(
    () => lesson.hasProgress && state.custom.status === 'idle' && !state.custom.plan,
  )
  const flip = (next: Page) => setPage(page === next ? 'lesson' : next)
  const tool = (
    label: string,
    icon: Parameters<typeof Icon>[0]['name'],
    run: () => void,
    on = false,
  ) => (
    <button type="button" aria-label={label} title={label} aria-pressed={on || undefined} onClick={run}>
      <Icon name={icon} size={18} />
    </button>
  )
  return (
    <MotionConfig reducedMotion={level === 'off' ? 'always' : 'never'}>
      <main data-theme={state.settings.theme} data-motion={level} data-expanded={expanded || undefined}>
        <header>
          <Connection status={state.status} />
          {paused && !expanded && tool('贴回嘉立创', 'back', api.dock)}
          {example &&
            !lesson.busy &&
            tool('定制整块板', 'auto', () => {
              setPage('lesson')
              setExample(false)
            })}
          {tool('学习档案', 'book', () => flip('archive'), page === 'archive')}
          {tool('设置', 'settings', () => flip('settings'), page === 'settings')}
          {tool(expanded ? '收起' : '展开', expanded ? 'shrink' : 'expand', api.toggle)}
          {tool('最小化', 'minimize', api.minimize)}
          {tool('关闭', 'close', api.close)}
        </header>
        <div className="workspace">
          {example ? (
            <Lesson
              state={state}
              settings={() => setPage('settings')}
              archive={() => setPage('archive')}
              visible={page === 'lesson'}
              level={level}
            />
          ) : (
            <Design
              state={state}
              settings={() => setPage('settings')}
              example={() => setExample(true)}
              visible={page === 'lesson'}
              level={level}
            />
          )}
          <AnimatePresence>
            {page !== 'lesson' && (
              <motion.article
                key={page}
                className="page"
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.24, ease: enter }}
              >
                <button type="button" className="link" onClick={() => setPage('lesson')}>
                  <Icon name="back" size={16} />
                  返回
                </button>
                {page === 'settings' ? (
                  <Preferences settings={state.settings} hasKey={state.hasKey} />
                ) : (
                  <>
                    <div className="toggle" role="tablist" aria-label="档案">
                      {(['archive', 'report'] as const).map((id) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={tab === id}
                          onClick={() => setTab(id)}
                        >
                          {id === 'archive' ? '学习档案' : '检查报告'}
                        </button>
                      ))}
                    </div>
                    {tab === 'archive' ? (
                      <Archive archive={lesson.archive} />
                    ) : (
                      <Report lesson={lesson} />
                    )}
                  </>
                )}
              </motion.article>
            )}
          </AnimatePresence>
        </div>
      </main>
    </MotionConfig>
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
