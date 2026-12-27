import { spawn } from 'node:child_process'
import { edaLocator } from '../locate.ts'

export class EdaError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'EdaError'
    this.code = code
  }
}

type Runner = (command: string, args: string[], stdin: string, timeoutMs: number) =>
  Promise<{ stdout: string; exitCode: number | null }>

const runProcess: Runner = (command, args, stdin, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.resume()
    const timer = setTimeout(() => {
      child.kill()
      reject(new EdaError('TIMEOUT', '嘉立创命令超时'))
    }, timeoutMs)
    child.on('error', reject)
    child.on('close', exitCode => {
      clearTimeout(timer)
      resolve({ stdout, exitCode })
    })
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin.end(stdin, 'utf8')
  })

export function createCli({ command, run = runProcess, locator = edaLocator }: {
  command?: string; run?: Runner; locator?: typeof edaLocator
} = {}) {
  return async function cli<T>(args: string[], stdin = '', timeoutMs = 30000): Promise<T> {
    const exe = command ?? await locator.find()
    if (!exe) throw new EdaError('CLI_NOT_FOUND', '找不到嘉立创命令行程序')
    let result
    try {
      result = await run(exe, args, stdin, timeoutMs)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        if (command === undefined) locator.forget(exe)
        throw new EdaError('CLI_NOT_FOUND', '找不到嘉立创命令行程序')
      }
      if (code === 'ETIMEDOUT') throw new EdaError('TIMEOUT', '嘉立创命令超时')
      if (error instanceof EdaError) throw error
      throw new EdaError('PROCESS_ERROR', String(error))
    }
    let envelope
    try {
      envelope = JSON.parse(result.stdout.trim())
    } catch {
      throw new EdaError('INVALID_JSON', '嘉立创输出不是 JSON')
    }
    if (envelope?.ok === false && typeof envelope.error?.code === 'string') {
      throw new EdaError(envelope.error.code, envelope.error.message ?? '嘉立创调用失败')
    }
    if (envelope?.ok !== true) throw new EdaError('INVALID_ENVELOPE', '嘉立创信封格式错误')
    if (result.exitCode !== 0) throw new EdaError('PROCESS_ERROR', '嘉立创进程异常退出')
    if (command === undefined) locator.remember(exe)
    return envelope.value as T
  }
}

export type Cli = ReturnType<typeof createCli>
