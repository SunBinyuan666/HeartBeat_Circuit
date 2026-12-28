import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { removeLater, sweep } from './leftover'

test('测试工程登记后先留着，过 11 分钟才清，还开着的和没登记的不动', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xindong-leftover-'))
  const file = join(root, 'list.json')
  try {
    expect(await sweep(0, file)).toEqual([])
    for (const name of ['早', '晚', '别人的']) await mkdir(join(root, name))
    await removeLater(join(root, '早'), 0, file)
    await removeLater(join(root, '晚'), 5 * 60_000, file)
    expect(await sweep(10 * 60_000, file)).toHaveLength(2)
    const opened = async () => [join(root, '早', '工程', '早.eprj3')]
    expect(await sweep(11 * 60_000, file, opened)).toHaveLength(2)
    expect(await sweep(11 * 60_000, file, async () => [])).toEqual([
      { path: join(root, '晚'), at: 5 * 60_000 },
    ])
    expect((await readdir(root)).sort()).toEqual(['list.json', '别人的', '晚'].sort())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
