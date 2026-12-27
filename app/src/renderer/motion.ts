import { animate } from 'motion/react'
import { useEffect, useState } from 'react'
import type { Settings } from '../shared/types'

export type Level = Settings['motion']
export const enter = [0.2, 0.8, 0.2, 1] as const
export const move = [0.65, 0, 0.35, 1] as const

// 系统开启“减少动态效果”时，优先于面板里的动画强度。
export function useLevel(chosen: Level): Level {
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced ? 'off' : chosen
}

// 器件从卡片飞到电路里的空位。目标在 SVG 内，不能直接用共享布局动画。
export async function fly(from: Element | null, to: Element | null) {
  const host = document.querySelector('main')
  if (!from || !to || !host) return
  const a = from.getBoundingClientRect()
  const b = to.getBoundingClientRect()
  if (!a.width || !b.width) return
  const clone = from.cloneNode(true) as HTMLElement
  clone.classList.add('flying')
  Object.assign(clone.style, {
    left: `${a.left}px`,
    top: `${a.top}px`,
    width: `${a.width}px`,
    height: `${a.height}px`,
  })
  host.append(clone)
  try {
    await animate(
      clone,
      {
        x: b.left + b.width / 2 - (a.left + a.width / 2),
        y: b.top + b.height / 2 - (a.top + a.height / 2),
        scale: [1, 1.04, Math.min(1.6, b.width / a.width)],
      },
      { duration: 0.32, ease: move },
    )
  } finally {
    clone.remove()
  }
}
