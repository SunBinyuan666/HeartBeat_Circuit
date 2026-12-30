import { expect, test } from 'vitest'
import { circuit } from '../src/renderer/design'
import { ink, outline } from '../src/renderer/print'

const part = (ref: string) => ({
  ref,
  kind: 'resistor' as const,
  role: '',
  why: '',
  name: '',
  lcsc: '',
  label: '',
  spec: '',
  footprint: '',
  options: [],
})
const net = (
  name: string,
  kind: 'power' | 'ground' | 'signal',
  refs: string[],
  voltage: number | null = null,
) => ({
  name,
  kind,
  voltage,
  refs,
})

test('电源在上，地在下，信号按讲解顺序排，只画这一块用到的网络', () => {
  const nets = [
    net('GND', 'ground', ['R2'], 0),
    net('B', 'signal', ['R2']),
    net('A', 'signal', ['R1', 'R2']),
    net('OTHER', 'signal', ['U9']),
    net('VCC', 'power', ['R1'], 5),
  ]
  const { rails, columns } = circuit([part('R1'), part('R2')], nets, ['A', 'B'])
  expect(rails.map((r) => r.net.name)).toEqual(['VCC', 'A', 'B', 'GND'])
  expect(rails.every((r, i) => !i || r.y > rails[i - 1].y)).toBe(true)
  for (const c of columns) expect(c.ys.every((y) => Math.abs(y - c.middle) >= 5)).toBe(true)
  expect(columns[0].x).toBeLessThan(columns[1].x)
})

test('没有连线的元件也能画', () => {
  const { rails, columns } = circuit([part('R1')], [])
  expect(rails).toEqual([])
  expect(Number.isFinite(columns[0].middle)).toBe(true)
})

test('图片按明暗分成一种颜色，透明当白纸，白色标志按形状印', () => {
  const pixels = (cells: number[][]) => cells.flatMap(([v, a]) => [v, v, v, a])
  const dark = pixels([
    [20, 255],
    [60, 255],
    [200, 255],
    [0, 0],
  ])
  expect(ink(dark, 2, 2).rows).toEqual(['11', '00'])
  const white = pixels([
    [255, 255],
    [255, 0],
    [255, 0],
    [255, 255],
  ])
  expect(ink(white, 2, 2).rows).toEqual(['10', '01'])
  // 整张一个颜色、没有透明，就没有可印的。
  expect(ink(pixels([[90, 255]]), 1, 1).rows).toEqual(['0'])
  expect(outline(['101', '011'])).toBe('M0 0h1v1h-1zM2 0h1v1h-1zM1 1h2v1h-2z')
})
