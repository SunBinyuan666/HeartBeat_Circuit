import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Provider, Reason } from '../provider.ts'

const args = [
  'exec', '--ignore-user-config', '--ignore-rules', '-s', 'read-only',
  '--skip-git-repo-check', '--ephemeral', '--color', 'never', '--json',
  '--output-schema', 'schema.json', '-c', 'model_reasoning_effort=low', '-c', 'web_search=disabled',
  ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'multi_agent',
    'browser_use', 'computer_use', 'image_generation'].flatMap(tool => ['--disable', tool]),
  '-',
]

type Output = { code: number | null; stdout: string; stderr: string | Buffer; timedOut?: boolean }

function run(argv: string[], cwd: string, stdin: string, timeoutMs: number): Promise<Output> {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    // Windows 的 codex.cmd 需要 shell，命令和参数全是常量，学生输入只走 stdin。
    const child = windows
      ? spawn(['codex', ...argv].join(' '), { cwd, shell: true, windowsHide: true })
      : spawn('codex', argv, { cwd })
    let stdout = ''
    const stderr: Buffer[] = []
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (windows && child.pid) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
          if (error) child.kill()
        })
      } else {
        child.kill('SIGKILL')
      }
    }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.on('error', reject)
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, stdout, timedOut, stderr: Buffer.concat(stderr) })
    })
    // 命令提前退出时可能出现 EPIPE，仍需按退出码和 stderr 分类。
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })
}

function classify(message: string): Reason {
  if (/\b401\b|unauthorized|not (?:logged|signed) in|log\s*in required|codex login|please log in|未登录/i.test(message)) return 'auth'
  if (/\b429\b|usage[_ ]limit|rate[_ ]limit|too many requests/i.test(message)) return 'rate_limit'
  if (/network|disconnect|connection|error sending request|dns|ENOTFOUND|ECONN|ETIMEDOUT|offline|网络断开/i.test(message)) return 'network'
  return 'api'
}

function parse({ code, stdout, stderr: raw, timedOut }: Output): Awaited<ReturnType<Provider>> {
  if (timedOut) return { ok: false, reason: 'timeout' }
  let stderr = raw.toString()
  // 中文 Windows 的 cmd 可能用 GBK 报告命令不存在。
  if (Buffer.isBuffer(raw) && stderr.includes('\uFFFD')) stderr = new TextDecoder('gbk').decode(raw)
  if ((code === 1 || code === 9009) && /not recognized|command not found|不是内部或外部命令|找不到指定的文件|不是內部或外部命令/i.test(stderr)) {
    return { ok: false, reason: 'not_installed' }
  }
  let completed = false
  let text: unknown
  const errors = []
  for (const line of stdout.split('\n')) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type === 'error' || event?.type === 'turn.failed') errors.push(line)
    if (event?.type === 'turn.completed') completed = true
    if (event?.type === 'item.completed' && event.item?.type === 'agent_message'
      && event.item.phase !== 'commentary') text = event.item.text
  }
  // 断线重连也会发 error，已有最终回复就不算失败。
  if (code !== 0 || !completed || (errors.length && text === undefined)) {
    return { ok: false, reason: classify([...errors, stderr].join('\n')) }
  }
  if (typeof text !== 'string') return { ok: false, reason: 'invalid_output' }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, reason: 'invalid_output' }
  }
}

export function codexProvider(execute = run, timeoutMs = 60_000): Provider {
  return async ({ system, user, schema }) => {
    const cwd = await mkdtemp(join(tmpdir(), 'xiaoxin-'))
    try {
      const { $schema, ...json } = z.toJSONSchema(schema)
      await writeFile(join(cwd, 'schema.json'), JSON.stringify(json))
      return parse(await execute(args, cwd, system + '\n\n' + user, timeoutMs))
    } catch (error) {
      return { ok: false, reason: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not_installed' : 'api' }
    } finally {
      await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
