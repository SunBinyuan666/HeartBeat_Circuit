import { useEffect, useRef, useState } from 'react'
import type { CustomState, Picture, PrintView, Wish } from '../shared/types'

// 都是实心图形，缩到 5 mm 也认得出。
const icons = {
  爱心: 'M12 21C5 15.500 2.500 12 2.500 8.200c0-2.900 2.200-5 4.800-5 1.900 0 3.700 1.100 4.700 3 1-1.900 2.800-3 4.700-3 2.600 0 4.800 2.100 4.800 5C21.500 12 19 15.500 12 21z',
  星星: 'M12 2l3 6.600 7.200.8-5.400 4.900 1.500 7.100L12 17.800l-6.300 3.600 1.500-7.100-5.400-4.900L9 8.600z',
  闪电: 'M13.500 1.500l-9 12H11l-1.500 9 10-12.700h-6.700z',
  笑脸: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M12 4.200a7.800 7.800 0 1 1 0 15.600 7.800 7.800 0 0 1 0-15.600M9 8a1.600 1.600 0 1 0 0 3.200A1.600 1.600 0 0 0 9 8M15 8a1.600 1.600 0 1 0 0 3.200A1.600 1.600 0 0 0 15 8M7 13h10a5 5 0 0 1-10 0z',
  灯泡: 'M12 2a7 7 0 0 0-4 12.700V17h8v-2.300A7 7 0 0 0 12 2M8 18.300h8v1.700H8zM9.500 21h5v1.500h-5z',
  猫: 'M4 3l4.500 3.500a11 11 0 0 1 7 0L20 3v10.500a8 7.500 0 0 1-16 0zM9 11a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3M15 11a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3M12 15.500l1.700 1.700h-3.400z',
}
type IconName = keyof typeof icons
const most = 120

// 明暗分界按整张图的直方图取，深浅照片和线稿都能用。
export function threshold(levels: number[]) {
  const count = new Array(256).fill(0)
  for (const v of levels) count[v]++
  const total = levels.length
  const all = levels.reduce((n, v) => n + v, 0)
  let [best, cut, low, sum] = [-1, 127, 0, 0]
  for (let i = 0; i < 255; i++) {
    low += count[i]
    sum += i * count[i]
    if (!low || low === total) continue
    const gap = sum / low - (all - sum) / (total - low)
    const spread = low * (total - low) * gap * gap
    if (spread > best) [best, cut] = [spread, i]
  }
  return cut
}
// 透明的地方当白纸。整张同色又带透明的（比如白色标志），按有没有颜色来分。
export function ink(pixels: ArrayLike<number>, w: number, h: number): Picture {
  const levels: number[] = []
  const alpha: number[] = []
  for (let i = 0; i < w * h * 4; i += 4) {
    const a = pixels[i + 3] / 255
    const grey = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114
    levels.push(Math.round(grey * a + 255 * (1 - a)))
    alpha.push(a)
  }
  const flat = Math.max(...levels) - Math.min(...levels) < 24
  const cut = threshold(levels)
  const on = (i: number) => (flat ? alpha[i] > 0.5 && alpha.some((a) => a < 0.5) : levels[i] <= cut)
  return {
    w,
    h,
    rows: Array.from({ length: h }, (_, y) =>
      Array.from({ length: w }, (_, x) => (on(y * w + x) ? '1' : '0')).join(''),
    ),
  }
}
const invert = (p: Picture): Picture => ({
  ...p,
  rows: p.rows.map((r) => r.replace(/./g, (c) => (c === '1' ? '0' : '1'))),
})
function paint(w: number, h: number, draw: (to: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const to = canvas.getContext('2d', { willReadFrequently: true })
  if (!to) throw Error('没有画布')
  draw(to)
  return ink(to.getImageData(0, 0, w, h).data, w, h)
}
const drawIcon = (name: IconName) =>
  paint(most, most, (to) => {
    to.scale(most / 24, most / 24)
    to.fill(new Path2D(icons[name]), 'evenodd')
  })
async function readImage(file: File) {
  const image = await createImageBitmap(file)
  const scale = Math.min(1, most / Math.max(image.width, image.height))
  const [w, h] = [image.width, image.height].map((v) => Math.max(1, Math.round(v * scale)))
  return paint(w, h, (to) => {
    to.imageSmoothingQuality = 'high'
    to.drawImage(image, 0, 0, w, h)
  })
}

export const outline = (rows: string[]) =>
  rows
    .flatMap((r, y) =>
      [...r.matchAll(/1+/g)].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`),
    )
    .join('')

// 画在电路板上。背面的字从正面看是反的，和嘉立创里看到的一样。
export function Prints({ view, draft }: { view: PrintView; draft: boolean }) {
  const flip = view.side === 'back' ? -1 : 1
  return (
    <g className={`prints${draft ? ' draft' : ''}`}>
      {view.texts.map((t) => (
        <text
          key={t.text}
          y="0.36em"
          style={{
            transform: `translate(${t.x}px, ${t.y}px) scale(${(flip * t.size) / 11}, ${t.size / 11})`,
          }}
        >
          {t.text}
        </text>
      ))}
      {view.stamps.map((s) => (
        <path
          key="stamp"
          d={outline(s.rows)}
          style={{
            transform: `translate(${flip < 0 ? s.x + s.w : s.x}px, ${s.y}px) scale(${(flip * s.w) / s.rows[0].length}, ${s.h / s.rows.length})`,
          }}
        />
      ))}
    </g>
  )
}

export function PrintForm({
  state: { print, printed, plan },
  ready,
  act,
  side: see,
}: {
  state: Pick<CustomState, 'print' | 'printed' | 'plan'>
  ready: boolean
  act: Window['panel']['custom']
  side: (side: Wish['side']) => void
}) {
  const [wish, setWish] = useState<Wish>(
    () =>
      print?.wish ?? {
        text: [...`${plan?.title ?? ''} V1.0`.trim()].slice(-24).join(''),
        side: 'front',
        picture: null,
      },
  )
  const [chosen, setChosen] = useState<IconName | 'image' | undefined>(
    print?.wish.picture ? 'image' : undefined,
  )
  const [trouble, setTrouble] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  // 已经印好的，不动它就不用重算位置。
  const same = useRef(printed ? wish : undefined)
  const change = (patch: Partial<Wish>) => setWish({ ...wish, ...patch })
  useEffect(() => {
    if (wish === same.current) return
    const timer = setTimeout(() => act({ type: 'print', step: 'preview', wish }), 250)
    return () => clearTimeout(timer)
  }, [wish, act])
  useEffect(() => see(wish.side), [wish.side, see])
  useEffect(() => () => act({ type: 'print', step: 'cancel' }), [act])
  const fresh = print?.draft && JSON.stringify(print.wish) === JSON.stringify(wish)
  return (
    <div className="print-form">
      <label>
        <span>印什么字</span>
        <input
          value={wish.text}
          maxLength={40}
          placeholder="比如：小明 V1.0"
          onChange={(e) => change({ text: e.target.value })}
        />
      </label>
      <fieldset className="stamps" aria-label="图案">
        <legend>加个图案</legend>
        {(Object.keys(icons) as IconName[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-label={k}
            title={k}
            aria-pressed={chosen === k}
            onClick={() => {
              setTrouble(undefined)
              setChosen(chosen === k ? undefined : k)
              change({ picture: chosen === k ? null : drawIcon(k) })
            }}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d={icons[k]} fillRule="evenodd" />
            </svg>
          </button>
        ))}
      </fieldset>
      <div className="links">
        <button type="button" className="quiet" onClick={() => file.current?.click()}>
          {chosen === 'image' ? '换一张图片' : '用自己的图片'}
        </button>
        {chosen === 'image' && wish.picture && (
          <>
            <button
              type="button"
              className="quiet"
              onClick={() => wish.picture && change({ picture: invert(wish.picture) })}
            >
              黑白反过来
            </button>
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setChosen(undefined)
                change({ picture: null })
              }}
            >
              不要图片
            </button>
          </>
        )}
        <input
          ref={file}
          type="file"
          hidden
          aria-label="选图片"
          accept="image/png,image/jpeg,image/webp"
          onChange={async (e) => {
            const [picked] = e.target.files ?? []
            e.target.value = ''
            if (!picked) return
            try {
              if (picked.size > 20 * 1024 * 1024) throw Error()
              const picture = await readImage(picked)
              setTrouble(undefined)
              setChosen('image')
              setWish((w) => ({ ...w, picture }))
            } catch {
              setTrouble('这张图打不开。请用 20 MB 以内的 PNG、JPG 或 WebP。')
            }
          }}
        />
      </div>
      <fieldset className="toggle" aria-label="印在哪一面">
        <legend>印在哪一面</legend>
        {(['front', 'back'] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-pressed={wish.side === side}
            onClick={() => change({ side })}
          >
            {side === 'front' ? '正面' : '背面'}
          </button>
        ))}
      </fieldset>
      {(trouble || (fresh && print.problem)) && (
        <p className="caution" role="alert">
          {trouble ?? (fresh && print.problem)}
        </p>
      )}
      <small>
        上面的电路板是预览，位置由程序挑，不压焊盘和元件。丝印只有一种颜色，太细的线会消失，适合线条粗的图。
        {wish.side === 'back' && '背面的字从正面看是反的，翻过来就正了。'}
        图片请用自己有权使用的。
      </small>
      {!ready && <small>要先通过检查才能印。</small>}
    </div>
  )
}
