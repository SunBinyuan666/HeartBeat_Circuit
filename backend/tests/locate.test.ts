import assert from 'node:assert/strict'
import test from 'node:test'
import { createEdaLocator, locateCodex } from '../src/locate.ts'

const installed = 'G:\\study\\立创eda\\lceda-pro\\'
const entry = { DisplayName: '嘉立创EDA(专业版) 4.1.140', InstallLocation: installed }
const exe = installed + 'lceda-pro.exe'
const env = { PATH: ';.;relative;C:relative;\\root; "C:\\工具 A" ;;D:\\B;' }

test('嘉立创按窗口、上次成功、PATH 目录、注册表的顺序查找，忽略相对路径和空项', async () => {
  const files = new Set([exe, 'D:\\旧版\\lceda-pro.exe', 'C:\\工具 A\\lceda-pro.exe', 'D:\\B\\lceda-pro.exe'])
  let queries = 0
  const locator = createEdaLocator({
    env, fileTime: file => files.has(file) ? 0 : undefined,
    registry: async () => { queries++; return [entry] },
  })
  locator.remember('D:\\旧版\\lceda-pro.exe')
  locator.setWindow(exe)
  assert.equal(await locator.find(), exe)
  locator.setWindow()
  assert.equal(await locator.find(), 'D:\\旧版\\lceda-pro.exe')
  files.delete('D:\\旧版\\lceda-pro.exe')
  assert.equal(await locator.find(), 'C:\\工具 A\\lceda-pro.exe')
  files.delete('C:\\工具 A\\lceda-pro.exe')
  assert.equal(await locator.find(), 'D:\\B\\lceda-pro.exe')
  assert.equal(queries, 0)
  files.delete('D:\\B\\lceda-pro.exe')
  assert.deepEqual(await Promise.all([locator.find(), locator.find()]), [exe, exe])
  assert.equal(await locator.find(), exe)
  assert.equal(queries, 1)
})

test('注册表只接受嘉立创EDA 或 LCEDA，跳过空位置、相对路径、缺文件及其他产品', async () => {
  for (const DisplayName of [entry.DisplayName, '新版 lceda Pro']) {
    const locator = createEdaLocator({
      env: {}, fileTime: file => file.startsWith('D:\\missing') ? undefined : 1,
      registry: async () => [
        { DisplayName: 'EasyEDA Pro', InstallLocation: 'D:\\easy' },
        { DisplayName: '嘉立创下单助手', InstallLocation: 'D:\\助手' },
        { DisplayName }, { DisplayName, InstallLocation: 'relative' },
        { DisplayName, InstallLocation: 'D:\\missing' },
        { ...entry, DisplayName },
      ],
    })
    assert.equal(await locator.find(), exe)
  }
})

test('查询出错和未安装都节流 30 秒，期间 PATH 新安装立即生效，之后能重查注册表', async () => {
  let time = 0
  let queries = 0
  const env: NodeJS.ProcessEnv = {}
  const locator = createEdaLocator({
    env, fileTime: file => file === exe ? 1 : undefined, now: () => time,
    registry: async () => {
      if (++queries === 1) throw Error('timeout')
      return queries === 2 ? [] : [entry]
    },
  })
  assert.equal(await locator.find(), undefined)
  time = 29_999
  assert.equal(await locator.find(), undefined)
  assert.equal(queries, 1)
  env.PATH = installed
  assert.equal(await locator.find(), exe)
  delete env.PATH
  time = 30_000
  assert.equal(await locator.find(), undefined)
  time = 59_999
  assert.equal(await locator.find(), undefined)
  assert.equal(queries, 2)
  time++
  assert.equal(await locator.find(), exe)
  assert.equal(queries, 3)
})

test('Codex 逐目录找 exe 或有 node 的 cmd，再找 npm 和桌面版最新的 exe', () => {
  const bin = 'C:\\Local\\OpenAI\\Codex\\bin'
  const desktop = bin + '\\aa\\codex.exe'
  const npm = 'C:\\Roaming\\npm\\codex.cmd'
  const cmd = 'C:\\工具 A\\codex.cmd'
  const pathExe = 'D:\\B\\codex.exe'
  const files = new Map<string, number>()
  const find = () => locateCodex({
    env: { ...env, APPDATA: 'C:\\Roaming', LOCALAPPDATA: 'C:\\Local' },
    fileTime: file => files.get(file),
    list: dir => dir === bin ? ['cc', 'aa', 'bb', 'empty'] : [],
  })
  assert.equal(find(), undefined)
  files.set(bin + '\\cc\\codex.exe', 5).set(desktop, 8).set(bin + '\\bb\\codex.exe', 2)
  files.set(npm, 1).set(cmd, 1).set('relative\\codex.exe', 1).set('node.exe', 1)
  assert.equal(find(), desktop)
  files.set('C:\\Roaming\\npm\\node.exe', 1)
  assert.equal(find(), npm)
  files.set(pathExe, 1)
  assert.equal(find(), pathExe)
  files.set('D:\\B\\node.exe', 1)
  assert.equal(find(), cmd)
  files.set('C:\\工具 A\\codex.exe', 1)
  assert.equal(find(), 'C:\\工具 A\\codex.exe')
  files.delete('C:\\工具 A\\codex.exe')
  files.delete(pathExe)
  files.delete(cmd)
  files.delete('C:\\Roaming\\npm\\node.exe')
  assert.equal(find(), npm)
})
