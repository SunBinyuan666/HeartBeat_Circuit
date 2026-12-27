import { motion } from 'motion/react'
import { useRef, useState } from 'react'
import type { State } from '../shared/types'
import { enter, fly, type Level } from './motion'
import { GlyphIcon, visual } from './scenes'

export type Quiz = NonNullable<State['lesson']['current']>['quizzes'][number]

// 首次作答后仍能点别的选项看后果，但记录不再改变。
export function useQuiz(quiz: Quiz | undefined, level: Level, answer: (value: number) => void) {
  const [picked, setPicked] = useState<{ id: string; value: number | null }>()
  const latest = useRef(0)
  const pick = picked && picked.id === quiz?.id ? picked.value : (quiz?.answered?.chosen ?? null)
  async function choose(value: number, card: HTMLElement) {
    if (!quiz) return
    const { id } = quiz
    const turn = ++latest.current
    if (!quiz.answered) answer(value)
    if (visual(id)?.slot && level !== 'off') {
      // 飞到位后再换画面，先不提前揭晓。
      setPicked({ id, value: pick })
      await fly(card.querySelector('.glyph'), document.querySelector('.stage .empty, .stage .cpu'))
      if (turn !== latest.current) return
    }
    setPicked({ id, value })
  }
  return { pick, choose }
}

export function Options({
  quiz,
  pick,
  choose,
}: {
  quiz: Quiz
  pick: number | null
  choose: (value: number, card: HTMLElement) => void
}) {
  const { answered } = quiz
  return (
    <div className="cards">
      {quiz.options.map((text, i) => {
        const glyph = visual(quiz.id)?.icons[i] ?? 'chip'
        return (
          <motion.button
            key={text}
            type="button"
            className={answered?.answer === i ? 'part-card right' : 'part-card'}
            aria-pressed={pick === i}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.26, delay: i * 0.05, ease: enter }}
            onClick={(e) => choose(i, e.currentTarget)}
          >
            <GlyphIcon glyph={glyph} />
            {typeof glyph === 'string' && <span>{text}</span>}
          </motion.button>
        )
      })}
    </div>
  )
}
