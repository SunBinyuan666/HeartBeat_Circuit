import type { Message } from '../shared/types'

export type Emotion = Message['emotion']
const eyes = {
  open: 'M33 47v6M57 47v6',
  arc: 'M28 53q5-8 10 0M52 53q5-8 10 0',
  up: 'M36 44v5M60 44v5',
  wide: 'M33 45v9M57 45v9',
}
// 形象取自概念片：圆角芯片，头顶红灯，两侧金色引脚。
const faces: Record<Emotion, { eyes: keyof typeof eyes; mouth: string; extra?: string }> = {
  wave: { eyes: 'open', mouth: 'M38 65q7 7 14 0' },
  think: { eyes: 'up', mouth: 'M41 67h9' },
  happy: { eyes: 'arc', mouth: 'M36 63q9 11 18 0' },
  surprised: { eyes: 'wide', mouth: 'M45 64a4 4 0 1 0 .1 0' },
  sad: { eyes: 'open', mouth: 'M38 69q7-7 14 0' },
  celebrate: {
    eyes: 'arc',
    mouth: 'M35 62q10 14 20 0z',
    extra: 'M8 22l5 5M82 22l-5 5M14 10l3 6M76 10l-3 6',
  },
}

export function Face({ emotion, size = 40 }: { emotion: Emotion; size?: number }) {
  const { eyes: look, mouth, extra } = faces[emotion]
  return (
    <svg className={`face ${emotion}`} viewBox="0 0 90 90" width={size} height={size} aria-hidden="true">
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path className="pins" d="M6 40h12M6 54h12M6 68h12M72 40h12M72 54h12M72 68h12" />
        <path className="pins" d="M45 14v14" />
        <circle className="lamp" cx="45" cy="10" r="6" />
        <rect className="chip" x="17" y="28" width="56" height="54" rx="14" />
        <path className="shine" d="M29 37h32" />
        <path className="eyes" d={eyes[look]} />
        <path className="mouth" d={mouth} />
        {extra && <path className="spark" d={extra} />}
      </g>
    </svg>
  )
}
