import type { Way } from '../shared/types'
import { Icon, type IconName } from './icons'

export const ways: { id: Way; icon: IconName; title: string; detail: string }[] = [
  { id: 'auto', icon: 'auto', title: 'AI 帮我画', detail: '说一句需求，小芯一口气画完' },
  { id: 'together', icon: 'together', title: '一起画', detail: '它画一步、讲一步，随时换你来' },
  { id: 'self', icon: 'self', title: '我自己画', detail: '卡住或接错时它才开口' },
]

export function Ways({
  way,
  disabled,
  choose,
}: {
  way: Way
  disabled: boolean
  choose: (way: Way) => void
}) {
  return (
    <fieldset className="ways" aria-label="画图方式">
      {ways.map(({ id, icon, title }) => (
        <button
          key={id}
          type="button"
          title={title}
          aria-label={title}
          aria-pressed={way === id}
          disabled={disabled}
          onClick={() => way !== id && choose(id)}
        >
          <Icon name={icon} size={18} />
          {way === id && <span>{title}</span>}
        </button>
      ))}
    </fieldset>
  )
}
