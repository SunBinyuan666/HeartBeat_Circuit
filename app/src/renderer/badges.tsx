import { useLayoutEffect, useRef, useState } from 'react'
import type { State } from '../shared/types'
import { Face } from './face'
import { defaults } from './start'

type Topic = State['lesson']['archive']['topics'][number]
const icons: Record<string, string> = {
  power: 'M27 11 15 26h8l-2 11 12-16h-8z',
  light: 'M20 29c0-4-4-4-4-10a8 8 0 0 1 16 0c0 6-4 6-4 10zM21 33h6m-5 4h4M24 29v-8m-3-2 3 3 3-3',
  boot: 'M24 11v13m-6-9a11 11 0 1 0 12 0',
  swd: 'M24 11v13m-6-6 6 6 6-6M16 23h-2v10h20V23h-2M19 33v4m5-4v4m5-4v4',
}

export function Badge({ topic }: { topic: Topic }) {
  return (
    <svg
      className={topic.status === 'mastered' ? 'badge earned' : 'badge'}
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <title>{topic.title}</title>
      <path d="M14 2v4m10-4v4m10-4v4M14 42v4m10-4v4m10-4v4M2 14h4m-4 10h4m-4 10h4M42 14h4m-4 10h4m-4 10h4" />
      <path className="rim" d="M12 6h27l3 3v30l-3 3H9l-3-3V12z" />
      <path className="icon" d={icons[topic.id]} strokeWidth="2.5" />
    </svg>
  )
}

type Celebration = { rounds: number[]; topics: Topic[]; finished: boolean; playing: boolean }

// 只比较同一工程内连续的课程快照。恢复、撤销和切换模式只更新基准。
export function useCelebration(state: State, visible: boolean) {
  const previous = useRef(state)
  const [event, setEvent] = useState<Celebration>()
  useLayoutEffect(() => {
    const { lesson: before, status } = previous.current
    previous.current = state
    const { lesson, status: now } = state
    const c = lesson.current
    if (
      !before.current ||
      !c ||
      before.mismatch ||
      lesson.mismatch ||
      status.kind !== 'connected' ||
      now.kind !== 'connected' ||
      status.projectId !== now.projectId ||
      before.busy?.kind === 'undo' ||
      lesson.busy?.kind === 'undo'
    ) {
      setEvent(undefined)
      return
    }
    if (c.finished) {
      if (!before.current.finished) setEvent({ rounds: [], topics: [], finished: true, playing: true })
      return
    }
    if (before.busy?.kind === 'auto' || lesson.busy?.kind === 'auto' || before.current.free !== c.free) {
      setEvent(undefined)
      return
    }
    if (before.current.round?.number !== c.round?.number || before.current.step !== c.step)
      setEvent(undefined)
    if (!c.round) return
    const rounds = lesson.completed
      .filter((r) => !before.completed.some((old) => old.number === r.number))
      .map((r) => r.number)
    const topics = lesson.archive.topics.filter(
      (t) =>
        t.status === 'mastered' &&
        !before.archive.topics.some((old) => old.id === t.id && old.status === 'mastered'),
    )
    if (rounds.length || topics.length) setEvent({ rounds, topics, finished: false, playing: true })
    else if (lesson.completed.length < before.completed.length) setEvent(undefined)
  }, [state])

  // 隐藏后保留卡片内容，去掉动画，避免 display 恢复时重新播放。
  useLayoutEffect(() => {
    if (!event?.playing) return
    const motion = matchMedia('(prefers-reduced-motion: no-preference)')
    const stop = () => setEvent({ ...event, playing: false })
    if (!visible || document.hidden || !motion.matches) return stop()
    const timer = setTimeout(stop, event.finished ? 2500 : 1000)
    document.addEventListener('visibilitychange', stop)
    motion.addEventListener('change', stop)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', stop)
      motion.removeEventListener('change', stop)
    }
  }, [event, visible])
  return { event, playing: !!event?.playing }
}

export function Completion({
  lesson,
  playing,
  later,
  stored,
}: {
  lesson: State['lesson']
  playing: boolean
  later: number
  stored: boolean
}) {
  const count = Object.values(lesson.sketch.parts).filter((p) => p.present).length
  const byDemo = lesson.completed.filter((r) => r.mode === 'demo').length
  return (
    <div className={playing ? 'completion playing' : 'completion'}>
      <Face emotion="celebrate" size={64} />
      <h1 role="status">点灯板画完了，检查通过</h1>
      <div className="badges">
        {lesson.archive.topics.map((topic) => (
          <Badge key={topic.id} topic={topic} />
        ))}
      </div>
      <dl>
        <dt>画了什么</dt>
        <dd>
          {count} 个元件，八个步骤
          {byDemo === 8 ? '都由小芯画' : byDemo ? `，其中 ${byDemo} 步由小芯画` : '都是你自己画的'}。
        </dd>
        <dt>按默认定的</dt>
        <dd>{defaults}</dd>
        <dt>可以回顾</dt>
        <dd>{later ? `还有 ${later} 道题没做，随时能回来看。` : '题目都做过了。'}</dd>
      </dl>
      {!stored && <small>图还没保存，满意就在嘉立创里按 Ctrl+S。</small>}
    </div>
  )
}
