import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'

const root = join(import.meta.dirname, '..', '..')

test('说明书里的图片都在仓库里，大小写也一致', () => {
  const text = readFileSync(join(root, 'README.md'), 'utf8')
  const images = [...text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match => match[1]!).filter(path => !/^https?:/.test(path))
  assert.ok(images.includes('docs/images/boards-4layer.png'))
  for (const path of images) {
    const folder = join(root, dirname(path))
    assert.ok(existsSync(folder) && readdirSync(folder).includes(basename(path)), `缺少图片：${path}`)
  }
})
