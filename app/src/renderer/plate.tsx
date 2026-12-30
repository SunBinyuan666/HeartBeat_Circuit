import { useState } from 'react'
import {
  checklist,
  colors,
  counts,
  finishes,
  type Plate,
  type Site,
  thicknesses,
  vias,
} from '../../../backend/src/pcb/plate.ts'
import type { BoardView } from '../shared/types'
import { Toggle } from './toggle'

const names = <T extends string>(of: Record<T, { name: string }>) =>
  Object.fromEntries(Object.entries<{ name: string }>(of).map(([k, v]) => [k, v.name])) as Record<
    T,
    string
  >
const sizes: Record<string, string> = Object.fromEntries(
  Object.keys(thicknesses).map((k) => [`mm${k}`, k]),
)
const amounts: Record<string, string> = Object.fromEntries(counts.map((n) => [`${n} 块`, `${n} 块`]))

// 平时只有一行，默认就能用；想改再展开。
export function PlateForm({ plate: p, set }: { plate: Plate; set: (plate: Plate) => void }) {
  const change = (patch: Partial<Plate>) => set({ ...p, ...patch })
  return (
    <details className="plate">
      <summary>
        <strong>板子做成什么样</strong>
        <span>
          {colors[p.color].name}，{p.thickness} mm，{finishes[p.finish].name}，{vias[p.via].name}，
          {p.count} 块
        </span>
      </summary>
      <fieldset className="swatches" aria-label="颜色">
        <legend>颜色：{colors[p.color].name}</legend>
        {(Object.keys(colors) as Plate['color'][]).map((k) => (
          <button
            key={k}
            type="button"
            data-color={k}
            aria-label={colors[k].name}
            title={colors[k].name}
            aria-pressed={k === p.color}
            onClick={() => change({ color: k })}
          />
        ))}
      </fieldset>
      <small>{colors[p.color].note}</small>
      <Toggle
        title="板厚（mm）"
        names={sizes}
        value={`mm${p.thickness}`}
        set={(k) => change({ thickness: sizes[k] as Plate['thickness'] })}
      />
      <small>{thicknesses[p.thickness]}</small>
      <Toggle
        title="焊盘表面"
        names={names(finishes)}
        value={p.finish}
        set={(finish) => change({ finish })}
      />
      <small>{finishes[p.finish].note}</small>
      <Toggle title="过孔" names={names(vias)} value={p.via} set={(via) => change({ via })} />
      <small>{vias[p.via].note}</small>
      <Toggle
        title="做几块"
        names={amounts}
        value={`${p.count} 块`}
        set={(k) => change({ count: Number.parseInt(k, 10) as Plate['count'] })}
      />
      <small>差价按 JLCPCB 的下单页查的，2026 年 12 月 30 日。以付款前网页上的价格为准。</small>
    </details>
  )
}

// 网页带不过去这些选项，照着点一项勾一项。
export function Checklist({
  plate,
  board,
  to,
  smt = false,
}: {
  plate: Plate
  board: BoardView | null
  to: Site
  smt?: boolean
}) {
  const [done, setDone] = useState<string[]>([])
  // 换了选项，那一项就要重新点，之前的勾不算。
  const rows = checklist(plate, board, to, smt).map((r) => ({ ...r, id: `${r.name}：${r.value}` }))
  return (
    <section className="fill">
      <h2>
        照着点，点好一项勾一项
        <span>
          {rows.filter((r) => done.includes(r.id)).length}/{rows.length}
        </span>
      </h2>
      <ul>
        {rows.map(({ id, name, hint, value }) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                checked={done.includes(id)}
                onChange={(e) =>
                  setDone(e.target.checked ? [...done, id] : done.filter((n) => n !== id))
                }
              />
              <span>
                {name}
                {hint && <small>{hint}</small>}
              </span>
              <strong>{value}</strong>
            </label>
          </li>
        ))}
      </ul>
      <small>没列出来的保持网页原来的选择。网页改过版的话，叫法可能稍有不同。</small>
    </section>
  )
}
