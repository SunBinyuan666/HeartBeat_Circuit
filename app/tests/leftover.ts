// 嘉立创关窗后还会监视工程文件夹，闲置 10 分钟才放手。这期间删掉文件夹，它会一直空转，后面的测试就会变慢。
// 所以真机测试只登记自己建的文件夹，过 11 分钟再清。也可以手动运行：node tests/leftover.ts
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const list = '.artifacts/leftover.json'
const wait = 11 * 60_000
type Item = { path: string; at: number }

async function read(file: string): Promise<Item[]> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

export async function sweep(now = Date.now(), file = list) {
  const items = await read(file)
  const left: Item[] = []
  for (const item of items) {
    const removed =
      now - item.at >= wait &&
      (await rm(item.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).then(
        () => true,
        () => false,
      ))
    if (!removed) left.push(item)
  }
  if (items.length) await writeFile(file, JSON.stringify(left, null, 2))
  return left
}

export async function removeLater(path: string, now = Date.now(), file = list) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify([...(await read(file)), { path, at: now }], null, 2))
}

if (import.meta.main) {
  const left = await sweep()
  console.log(left.length ? `还有 ${left.length} 个没到时间：` : '都清完了。')
  for (const { path } of left) console.log(path)
}
