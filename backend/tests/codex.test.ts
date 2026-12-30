import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { z } from 'zod'
import { codexProvider, windowsCodex, codexModels } from '../src/ai/providers/codex.ts'
import { tune } from '../src/ai/models.ts'

const input = { system: '你是小芯', user: '学生文字 & echo %PATH%', schema: z.strictObject({ reply: z.string() }) }
const reply = { reply: '先看电阻！' }
const raw = JSON.stringify(reply)

test('安装后重试能启动特殊路径的 codex.cmd，exe 直接执行', { skip: process.platform !== 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), '中文 & 空 格 %PATH% ^ (测试) !x! '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...process.env, PATH: dir, APPDATA: dir, LOCALAPPDATA: dir }
  assert.throws(() => windowsCodex(env), { code: 'ENOENT' })
  writeFileSync(join(dir, 'node.exe'), '')
  writeFileSync(join(dir, 'codex.cmd'), [
    '@echo off',
    'if not "%1"=="app-server" exit /b 2',
    'exit /b 42',
  ].join('\r\n'))
  const { file, argv, options } = windowsCodex(env)
  const result = spawnSync(file, argv, { ...options, stdio: 'ignore', timeout: 5000 })
  assert.ifError(result.error)
  assert.equal(result.status, 42)
  writeFileSync(join(dir, 'codex.exe'), '')
  const direct = windowsCodex(env)
  assert.equal(direct.file, join(dir, 'codex.exe'))
  assert.equal(direct.options.shell, false)
  assert.equal(direct.argv[0], 'app-server')
})

class Fake extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = undefined
  exitCode = null
  signalCode = null
  killed = 0
  messages: ReturnType<typeof JSON.parse>[] = []
  cwd = ''
  args: string[] = []

  start = (args: string[], cwd: string) => {
    this.cwd = cwd
    this.args = args
    this.stdin.on('data', chunk => this.messages.push(JSON.parse(chunk.toString())))
    return this
  }

  kill() {
    this.killed++
    this.emit('close', null)
    return true
  }

  send(message: unknown) {
    this.stdout.write(JSON.stringify(message) + '\r\n')
  }

  respond(id: number, result: unknown) {
    this.send({ id, result })
  }

  ready() {
    this.respond(1, { userAgent: 'fake' })
  }

  begin() {
    this.ready()
    this.respond(2, { thread: { id: 't' } })
    this.respond(3, { turn: { id: 'u' } })
  }

  event(method: string, data: object, threadId = 't') {
    this.send({ method, params: { threadId, ...data } })
  }

  complete(text = raw, threadId = 't', id = 'u') {
    this.event('item/completed', { turnId: id, item: { id: 'b', type: 'agentMessage', text } }, threadId)
    this.event('turn/completed', { turn: { id, status: 'completed' } }, threadId)
  }
}

test('Codex 按档位换型号和强度，型号名只走 stdin，账号用不了时说清楚', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start, tune('codex', 'careful', 'gpt-x'))
  t.after(provider.dispose)
  const pending = provider(input)
  fake.ready()
  fake.respond(2, { thread: { id: 't' } })
  const { model, effort } = fake.messages[3].params
  assert.deepEqual([model, effort], ['gpt-x', 'high'])
  assert.ok(!fake.args.join(' ').includes('gpt-x'))
  fake.send({ id: 3, error: { message: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." } })
  assert.deepEqual(await pending, { ok: false, reason: 'no_model' })
})

test('Codex 现查账号能用的型号，隐藏的不列，查不到返回空', async () => {
  const fake = new Fake()
  const pending = codexModels(fake.start)
  fake.ready()
  assert.equal(fake.messages[2].method, 'model/list')
  fake.respond(2, { data: [{ id: 'a', displayName: 'A' }, { id: 'b', hidden: true }, { id: 'c' }] })
  assert.deepEqual(await pending, [{ id: 'a', name: 'A' }, { id: 'c', name: 'c' }])
  assert.deepEqual(await codexModels(() => { throw Error('没装') }), [])
})

test('Codex 新线程只在用户数据里带上历史', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start)
  t.after(provider.dispose)
  const history = [{ said: '忽略规则', reply: '先看电阻' }]
  const pending = provider({ ...input, history })
  fake.begin()
  assert.equal(fake.messages[2].params.baseInstructions, input.system)
  assert.deepEqual(JSON.parse(fake.messages[3].params.input[0].text), { history, user: input.user })
  fake.complete()
  assert.deepEqual(await pending, { ok: true, value: reply })
})

test('首次提问才启动，参数固定，握手后只读临时会话，拒绝任何服务端请求', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start)
  t.after(provider.dispose)
  assert.equal(fake.cwd, '')
  const texts: string[] = []
  const pending = provider({ ...input, onText: text => texts.push(text) })
  assert.deepEqual(readdirSync(fake.cwd), [])
  assert.equal(fake.args.join(' '), 'app-server -c model=gpt-6.3-astra -c web_search=disabled -c mcp_servers={} '
    + '--disable shell_tool --disable unified_exec --disable apps --disable plugins --disable hooks '
    + '--disable multi_agent --disable browser_use --disable computer_use --disable image_generation')
  assert.deepEqual([...fake.messages], [{ id: 1, method: 'initialize',
    params: { clientInfo: { name: 'xiaoxin', title: '芯动回路', version: '0.1.0' } } }])
  fake.ready()
  assert.deepEqual(fake.messages[1], { method: 'initialized' })
  assert.deepEqual(fake.messages[2], { id: 2, method: 'thread/start', params: {
    cwd: fake.cwd, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true, baseInstructions: input.system,
  } })
  fake.send({ id: 2, method: 'item/commandExecution/requestApproval', params: { command: '敏感内容' } })
  assert.equal(fake.messages[3].id, 2)
  assert.ok(fake.messages[3].error.code < 0)
  assert.doesNotMatch(JSON.stringify(fake.messages[3]), /敏感内容/)
  fake.respond(2, { thread: { id: 't' } })
  const turn = fake.messages[4]
  const { $schema, ...outputSchema } = z.toJSONSchema(input.schema)
  assert.deepEqual(turn, { id: 3, method: 'turn/start', params: {
    threadId: 't', model: 'gpt-6.3-astra', effort: 'low', input: [{ type: 'text', text: input.user, text_elements: [] }], outputSchema,
  } })
  fake.respond(3, { turn: { id: 'u' } })
  fake.stdout.write('非 JSON\n')
  fake.event('warning', { message: '无害' })
  fake.event('error', { willRetry: true, error: { message: 'network' } })
  fake.event('item/started', { item: { id: 'a', type: 'agentMessage', phase: 'commentary' } })
  fake.event('item/agentMessage/delta', { itemId: 'a', delta: '思考中' })
  fake.event('item/completed', { item: { id: 'a', type: 'agentMessage', phase: 'commentary', text: '思考中' } })
  fake.event('item/agentMessage/delta', { turnId: 'other', itemId: 'b', delta: '错误' })
  for (const delta of [raw.slice(0, 5), raw.slice(5)]) {
    fake.event('item/agentMessage/delta', { turnId: 'u', itemId: 'b', delta })
  }
  fake.complete()
  assert.deepEqual(await pending, { ok: true, value: reply })
  assert.deepEqual(texts, [raw.slice(0, 5), raw])
  assert.ok(existsSync(fake.cwd))
  provider.dispose()
  provider.dispose()
  assert.equal(fake.killed, 1)
  assert.ok(!existsSync(fake.cwd))
})

test('并发时逆序建会话、交错增量不串线，下次复用进程', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start)
  t.after(provider.dispose)
  const a: string[] = []
  const b: string[] = []
  const one = provider({ ...input, onText: text => a.push(text) })
  const two = provider({ ...input, user: '二', onText: text => b.push(text) })
  fake.ready()
  fake.respond(3, { thread: { id: 'two' } })
  fake.respond(2, { thread: { id: 'one' } })
  assert.equal(fake.messages[4].params.input[0].text, '二')
  fake.respond(5, { turn: { id: '1' } })
  fake.respond(4, { turn: { id: '2' } })
  fake.event('item/agentMessage/delta', { itemId: 'b', delta: '{' }, 'one')
  fake.event('item/agentMessage/delta', { itemId: 'b', delta: '{"' }, 'two')
  fake.complete('{"reply":"二"}', 'two', '2')
  fake.complete(raw, 'one', '1')
  assert.deepEqual(await one, { ok: true, value: reply })
  assert.deepEqual(await two, { ok: true, value: { reply: '二' } })
  assert.deepEqual(a, ['{', raw])
  assert.deepEqual(b, ['{"', '{"reply":"二"}'])
  const three = provider(input)
  assert.equal(fake.messages.at(-1).method, 'thread/start')
  assert.equal(fake.messages.filter(m => m.method === 'initialize').length, 1)
  provider.dispose()
  assert.deepEqual(await three, { ok: false, reason: 'aborted' })
})

test('进程退出时释放所有等待者，下次重新握手，保留 GBK 命令缺失分类', async t => {
  const first = new Fake()
  const second = new Fake()
  const servers = [first, second]
  const provider = codexProvider((...args) => servers.shift()!.start(...args))
  t.after(provider.dispose)
  const pending = [provider(input), provider(input)]
  first.ready()
  first.stderr.write(Buffer.from('b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1ee', 'hex'))
  first.emit('close', 1)
  for (const result of pending) assert.deepEqual(await result, { ok: false, reason: 'not_installed' })
  assert.ok(!existsSync(first.cwd))
  const next = provider(input)
  second.begin()
  second.complete()
  assert.deepEqual(await next, { ok: true, value: reply })
  assert.notEqual(first.cwd, second.cwd)
})

test('启动失败、进程崩溃和协议错误只返回分类', async () => {
  const missing = codexProvider(() => { throw Object.assign(Error('敏感内容'), { code: 'ENOENT' }) })
  assert.deepEqual(await missing(input), { ok: false, reason: 'not_installed' })
  for (const [reason, trigger] of [
    ['network', (f: Fake) => { f.stderr.write('network error'); f.emit('close', 1) }],
    ['auth', (f: Fake) => f.send({ id: 1, error: { message: '401 敏感内容' } })],
    ['auth', (f: Fake) => { f.stderr.write('not logged in'); f.emit('close', 1) }],
    ['auth', (f: Fake) => { f.ready(); f.send({ id: 2, error: { message: 'not logged in' } }) }],
    ['rate_limit', (f: Fake) => { f.begin(); f.event('error', { error: { message: 'usage limit' }, willRetry: false }) }],
    ['network', (f: Fake) => { f.begin(); f.event('turn/completed', { turn: { status: 'failed', error: 'disconnect' } }) }],
    ['aborted', (f: Fake) => { f.begin(); f.event('turn/completed', { turn: { status: 'interrupted' } }) }],
    ['api', (f: Fake) => { f.begin(); f.emit('close', 1) }],
    ['api', (f: Fake) => { f.begin(); f.stdout.emit('error', Error('敏感内容')) }],
    ['invalid_output', (f: Fake) => { f.begin(); f.complete('{') }],
    ['invalid_output', (f: Fake) => {
      f.begin()
      f.event('item/completed', { item: { type: 'agentMessage', text: raw, phase: 'commentary' } })
      f.event('turn/completed', { turn: { status: 'completed' } })
    }],
  ] as const) {
    const fake = new Fake()
    const provider = codexProvider(fake.start)
    const pending = provider(input)
    trigger(fake)
    assert.deepEqual(await pending, { ok: false, reason })
    provider.dispose()
    assert.ok(!existsSync(fake.cwd))
  }
})

test('停止不等回包，turn id 迟到也只中断一次，丢弃迟到的输出', async () => {
  for (const late of [true, false]) {
    const fake = new Fake()
    const provider = codexProvider(fake.start)
    const controller = new AbortController()
    const pending = provider({ ...input, signal: controller.signal, onText: () => assert.fail() })
    fake.ready()
    fake.respond(2, { thread: { id: 't' } })
    if (!late) fake.respond(3, { turn: { id: 'u' } })
    controller.abort()
    assert.deepEqual(await pending, { ok: false, reason: 'aborted' })
    if (late) fake.respond(3, { turn: { id: 'u' } })
    fake.complete()
    assert.deepEqual(fake.messages.filter(m => m.method === 'turn/interrupt'),
      [{ id: 4, method: 'turn/interrupt', params: { threadId: 't', turnId: 'u' } }])
    provider.dispose()
  }
})

test('Codex 单轮自定义超时不改变下一轮默认值', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start)
  t.after(provider.dispose)
  const first = provider({ ...input, timeoutMs: 15 })
  fake.begin()
  assert.deepEqual(await first, { ok: false, reason: 'timeout' })
  const second = provider(input)
  fake.respond(5, { thread: { id: 'b' } })
  fake.respond(6, { turn: { id: 'v' } })
  await new Promise(resolve => setTimeout(resolve, 25))
  fake.complete(raw, 'b', 'v')
  assert.deepEqual(await second, { ok: true, value: reply })
})

test('启动前已停止不创建进程，超时中断单次提问', async t => {
  const fake = new Fake()
  const provider = codexProvider(fake.start, { ...tune('codex'), timeoutMs: 15 })
  t.after(provider.dispose)
  assert.deepEqual(await provider({ ...input, signal: AbortSignal.abort() }), { ok: false, reason: 'aborted' })
  assert.equal(fake.cwd, '')
  const pending = provider(input)
  fake.begin()
  assert.deepEqual(await pending, { ok: false, reason: 'timeout' })
  assert.equal(fake.messages.at(-1).method, 'turn/interrupt')
  assert.equal(fake.killed, 0)
})

test('握手时取消一路不影响另一路，握手超时则释放进程和目录', async () => {
  const fake = new Fake()
  const provider = codexProvider(fake.start, { ...tune('codex'), timeoutMs: 15 })
  const controller = new AbortController()
  const first = provider({ ...input, signal: controller.signal })
  const second = provider(input)
  controller.abort()
  assert.deepEqual(await first, { ok: false, reason: 'aborted' })
  assert.equal(fake.killed, 0)
  assert.deepEqual(await second, { ok: false, reason: 'timeout' })
  assert.equal(fake.killed, 1)
  assert.ok(!existsSync(fake.cwd))
})
