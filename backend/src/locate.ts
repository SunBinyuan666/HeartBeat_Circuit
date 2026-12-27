import { execFile } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { win32 as path } from 'node:path'
import { promisify } from 'node:util'

function fileTime(file: string) {
  try {
    const stat = statSync(file)
    if (stat.isFile()) return stat.mtimeMs
  } catch {}
}

function absolute(dir: string) {
  // win32.isAbsolute 也接受缺少盘符的 \目录，会依赖进程当前盘符。
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(dir) && !/["\r\n]/.test(dir)
}

function directories(env: NodeJS.ProcessEnv) {
  return (env.PATH ?? env.Path ?? '').split(';').map(dir => dir.trim().replace(/^"|"$/g, '')).filter(absolute)
}

type Files = { env?: NodeJS.ProcessEnv; fileTime?: typeof fileTime }
type Entry = { DisplayName?: string; InstallLocation?: string }

const uninstall = String.raw`
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
$apps = @(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Select-Object DisplayName, InstallLocation)
ConvertTo-Json -InputObject $apps -Compress
`

async function readRegistry(): Promise<Entry[]> {
  const { stdout } = await promisify(execFile)('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', uninstall], { windowsHide: true, timeout: 10_000 })
  return JSON.parse(stdout.trim())
}

export function createEdaLocator({
  env = process.env, fileTime: modified = fileTime, registry = readRegistry, now = Date.now,
}: Files & { registry?: typeof readRegistry; now?: () => number } = {}) {
  let windowExe: string | undefined
  let last: string | undefined
  let registered: string | undefined
  let pending: Promise<void> | undefined
  let retryAt = 0

  function usable(exe?: string) {
    return exe && absolute(exe) && modified(exe) !== undefined
  }

  async function query() {
    try {
      for (const { DisplayName, InstallLocation } of await registry()) {
        if (!DisplayName || !/嘉立创EDA|LCEDA/i.test(DisplayName) || typeof InstallLocation !== 'string') continue
        const exe = path.join(InstallLocation, 'lceda-pro.exe')
        if (usable(exe)) {
          registered = exe
          return
        }
      }
    } catch {}
    retryAt = now() + 30_000
  }

  return {
    setWindow(exe?: string) { windowExe = exe },
    remember(exe: string) { last = exe },
    forget(exe: string) {
      if (windowExe === exe) windowExe = undefined
      if (last === exe) last = undefined
      if (registered === exe) registered = undefined
    },
    async find() {
      if (usable(windowExe)) return windowExe
      if (usable(last)) return last
      for (const dir of directories(env)) {
        const exe = path.join(dir, 'lceda-pro.exe')
        if (usable(exe)) return exe
      }
      if (usable(registered)) return registered
      registered = undefined
      if (now() < retryAt) return
      pending ??= query().finally(() => { pending = undefined })
      await pending
      return usable(windowExe) ? windowExe : registered
    },
  }
}

export const edaLocator = createEdaLocator()
if (process.platform !== 'win32') edaLocator.find = async () => 'lceda-pro'

export function locateCodex({
  env = process.env, fileTime: modified = fileTime, list = dir => readdirSync(dir),
}: Files & { list?: (dir: string) => string[] } = {}) {
  const dirs = directories(env)
  const hasNode = (dir: string) => modified(path.join(dir, 'node.exe')) !== undefined
  function shim(dir: string) {
    const cmd = path.join(dir, 'codex.cmd')
    if (modified(cmd) !== undefined && (hasNode(dir) || dirs.some(hasNode))) return cmd
  }
  for (const dir of dirs) {
    const exe = path.join(dir, 'codex.exe')
    if (modified(exe) !== undefined) return exe
    const cmd = shim(dir)
    if (cmd) return cmd
  }
  if (env.APPDATA && absolute(env.APPDATA)) {
    const cmd = shim(path.join(env.APPDATA, 'npm'))
    if (cmd) return cmd
  }
  if (!env.LOCALAPPDATA || !absolute(env.LOCALAPPDATA)) return
  const bin = path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin')
  let latest: string | undefined
  let time = -Infinity
  try {
    for (const hash of list(bin)) {
      const exe = path.join(bin, hash, 'codex.exe')
      const mtime = modified(exe)
      if (mtime !== undefined && mtime > time) {
        latest = exe
        time = mtime
      }
    }
  } catch {}
  return latest
}
