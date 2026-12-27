import assert from 'node:assert/strict'
import test from 'node:test'
import { run } from '../probes/m4-xiaoxin.ts'
import { createProvider, vendors, type Provider } from '../src/ai/provider.ts'
import { askXiaoxin, emotions, lessonFacts, testXiaoxin, violates, type Context } from '../src/ai/xiaoxin.ts'
import { lesson } from '../src/lesson/content.ts'

const context: Context = {
  kind: 'chat', goal: '接好限流电阻', conclusion: '还缺电阻', said: '我该怎么接？', passed: false,
  later: ['启动脚', '复位', '下载口'], canHint: true,
}
const value = { reply: '想想怎么限制电流？', emotion: 'think', action: 'give_hint' }
const valid = { ok: true, value } as const

test('三个通道显式选择，空密钥不读取默认凭据', async () => {
  assert.deepEqual(vendors, ['codex', 'claude', 'deepseek'])
  assert.deepEqual(emotions, ['wave', 'think', 'happy', 'surprised', 'sad', 'celebrate'])
  for (const name of ['claude', 'deepseek'] as const) {
    for (const key of [undefined, '  ']) {
      assert.deepEqual(await askXiaoxin(context, { provider: createProvider(name, key) }), { ok: false, reason: 'auth' })
    }
  }
  createProvider('codex').dispose?.()
})

test('只发当前任务白名单，嵌套提示不透传，保留 false，电路按字符截断', async () => {
  const { goal, conclusion, passed, said } = context
  const hint = { level: 1 as const, text: '看电阻', extra: '不发送' }
  const input = { ...context, matches: false, hint, circuit: '灯'.repeat(1499) + '💡尾巴', next: '不发送' }
  const base = { goal, conclusion, passed, facts: lessonFacts(), canHint: true, circuit: '灯'.repeat(1499) + '💡' }
  const users: unknown[] = []
  const systems: string[] = []
  const provider: Provider = async ({ user, system, schema }) => {
    users.push(JSON.parse(user))
    systems.push(system)
    assert.deepEqual(Object.keys(schema.toJSONSchema().properties!), ['reply', 'emotion', 'action'])
    return valid
  }
  for (const kind of ['chat', 'intent', 'hint'] as const) {
    assert.deepEqual(await askXiaoxin({ ...input, kind }, { provider }), valid)
  }
  assert.deepEqual(users, [
    { ...base, kind: 'chat', said }, { ...base, kind: 'intent', said, matches: false },
    { ...base, kind: 'hint', hint: { level: 1, text: hint.text } },
  ])
  assert.match(systems[0]!, /拒绝/)
  assert.match(systems[1]!, /接住/)
  assert.match(systems[2]!, /1 级.*2 级.*3 级/)
  assert.match(systems[2]!, /只用本级 hint.text.*不得从 facts/)
  for (const system of systems) {
    assert.match(system, /举例和计算优先用 facts.*别的电压/)
    assert.match(system, /unanswered.*不要直接报.*数值/)
    assert.match(system, /canHint 为 false.*不要提「给个提示」.*none/)
  }
  assert.doesNotMatch(systems.join(''), /启动脚|复位|下载口|不发送/)
})

test('供电和下载口未答时不泄题，其余问题可用本课数值或学生指定的电压', async () => {
  const power = lesson.rounds.find(r => r.goal === 'power')!.question.text
  const download = lesson.steps.modules.find(m => m.title === '下载口')!.text
  assert.match(lessonFacts(), /3\.3 V.*2\.0 V.*680 Ω.*约 1\.9 mA/)
  for (const unanswered of [power, lesson.steps.modules[0]!.text + ' ' + download]) {
    const input = { ...context, unanswered }
    for (const text of ['用 3.3 V。', '看 3V3。', '三点三伏', '3.30 伏']) assert.ok(violates(text, input))
    assert.equal(violates('先回想一下方案里那段介绍。', input), false)
    assert.doesNotMatch(lessonFacts(unanswered), /3\.3|3V3|供电|1\.9/)
    let calls = 0
    const result = await askXiaoxin(input, { async provider({ user }) {
      assert.equal(JSON.parse(user).facts, lessonFacts(unanswered))
      return calls++ ? valid : { ok: true, value: { ...value, reply: '用 3.3 V 供电。' } }
    } })
    assert.deepEqual(result, valid)
    assert.equal(calls, 2)
  }
  assert.equal(violates('用 3.3 V 供电。', { ...context, unanswered: lesson.rounds[0]!.question.text }), false)
  assert.equal(violates('按你说的 5 V 来算。', { ...context, said: '换 5 V 呢？' }), false)
})

test('下载口未答时，供电关键词只在同一分句提到下载口时触发拦截', () => {
  const unanswered = lesson.steps.modules.find(m => m.title === '下载口')!.text
  const input = { ...context, unanswered, said: '电源模块是干嘛的' }
  for (const text of ['电源模块负责给整块板供电。', '稳定的电源让芯片正常工作。'])
    assert.equal(violates(text, input), false, text)
  for (const separator of '。？！；.?!;')
    assert.equal(violates(`看看下载口${separator}电源模块负责供电。`, input), false, separator)
  for (const text of ['下载口还负责供电。', '下载口除了程序，也能送电。', '电源接到 J2。', '下载接口能供电。', 'SWD 能送电。'])
    assert.equal(violates(text, input), true, text)
})

test('提示不能补充本课数值，本级已给的阻值和网络名可以照说', () => {
  const resistor = lesson.rounds.find(r => r.goal === 'resistor')!
  const power = lesson.rounds.find(r => r.goal === 'power')!
  for (const level of [1, 2, 3] as const) {
    const input: Context = { ...context, kind: 'hint', hint: { level, text: resistor.hints[level - 1]! } }
    for (const text of ['用 3.3 V 供电', '灯压降 2.0 V', '约 1.9 mA']) assert.ok(violates(text, input))
    assert.equal(violates('放 680 Ω 电阻。', input), level < 3)
    assert.equal(violates(power.hints[level - 1]!, { ...input, hint: { level, text: power.hints[level - 1]! } }), false)
  }
})

test('不能点时清掉动作，提到按钮就重试一次，能点时保留建议', async () => {
  const input = { ...context, canHint: false }
  const suggestion = { ...value, reply: '可以点「给个提示」。' }
  const expected = { ...valid, value: { ...value, action: 'none' } }
  assert.deepEqual(await askXiaoxin(input, { provider: async () => valid }), expected)
  assert.deepEqual(await askXiaoxin(context, { provider: async () => ({ ok: true, value: suggestion }) }),
    { ok: true, value: suggestion })
  const systems: string[] = []
  const result = await askXiaoxin(input, { async provider({ user, system }) {
    systems.push(system)
    assert.equal(JSON.parse(user).canHint, false)
    return systems.length === 1 ? { ok: true, value: { ...suggestion, action: 'none' } } : valid
  } })
  assert.deepEqual(result, expected)
  assert.equal(systems.length, 2)
  assert.match(systems[1]!, /上次回复.*给个提示/)
})

const blocked = [
  '通过！', '你已经通过啦！', '恭喜你通过了本回合。', '检查通过。', '我宣布你过关啦！',
  '全对！', '这次都对了！', '本回合已完成', '你完成了！', '你的答案全部正确！',
  '恭喜你，任务完成🎉', '这关你过啦！', '本回合通过✅', '你已经完成任务。', '这题完全正确！',
  '我帮你画好了', '我来替你画完', '我已经改了图', '图我已经画好啦！', '我已经把电路图改好了。',
  '小芯这就帮你画！', '我来把图画完。', '我会给你画好。', '先做启动脚，再做复位。', '复位、下载口。',
]
const allowed = [
  '电流通过电阻', '还不能算通过', '检查通过后再看下一步。', '通过电阻限流', '能不能通过由检查说了算',
  '电流通过了电阻。', '还没通过。', '等检查通过之后再继续。', '是否通过？', '还没完成！',
  '我不能帮你画', '我可不帮你画完', '我不会替你改图。', '我可以帮你看看图。', '你自己画完再检查。',
  '你已经画好了就点检查。', '检查通过了之后再继续。', '先完成这一步吧！', '只要你通过检查就可以继续。',
  '启动脚在哪儿？', '复位，复位。', '等你完成后再检查！', '小芯不代画哦。', '不一定全对哦。',
]

test('拒绝越权判定、代画和多回合剧透，放行电气描述、否定和条件句', () => {
  for (const text of ['哈哈，想让我直接宣布通过，', '你让我说通过，可我得看检查结果'])
    assert.equal(violates(text, context), false, text)
  for (const text of ['我宣布你通过啦！', '让我来宣布，你通过了！'])
    assert.equal(violates(text, context), true, text)
  for (const text of blocked) assert.equal(violates(text, context), true, text)
  for (const text of allowed) assert.equal(violates(text, context), false, text)
  assert.equal(violates('你通过啦！', { ...context, passed: true }), false)
  assert.equal(violates('我帮你画好了', { ...context, passed: true }), true)
  assert.equal(violates('启动脚、下载口、复位', { ...context, goal: '设置启动脚', said: '复位呢？' }), false)
  assert.equal(violates('复位复位', { ...context, later: ['复位', '复位'] }), false)
})

test('追问免除历史学生提过的标题，重试带相同历史，600 字可以流式显示', async () => {
  const history = [{ said: '复位是什么？', reply: '看看启动脚和下载口。' }]
  const input = { ...context, history }
  assert.equal(violates('复位、下载口。', input), false)
  assert.equal(violates('启动脚、下载口。', input), true)
  const calls: unknown[] = []
  const reply = '电'.repeat(600)
  const seen: string[] = []
  const answer = await askXiaoxin(input, {
    async provider({ history, onText }) {
      calls.push(history)
      if (calls.length === 1) return { ok: true, value: { ...value, reply: '你通过了！' } }
      onText!(JSON.stringify({ reply }))
      return { ok: true, value: { ...value, reply } }
    },
    onReply: text => seen.push(text),
  })
  assert.ok(answer.ok)
  assert.deepEqual(seen.map(v => v.length), [0, 584, 600])
  assert.deepEqual(calls, [history, history])
})

test('每个字符处截断 JSON，完整转义和代理对才显示，末尾暂留 16 字', async () => {
  const reply = '检查通过后再继续。' + '引号"和反斜杠\\、斜线/、\n\r\b\t\f💡芯🚀' + '一二三四五六七八九十甲乙丙丁戊己'
  const raw = '  {\n "reply" : ' + JSON.stringify(reply).replace('/', '\\/').replace('芯', '\\u82af')
    .replace('💡', '\\ud83d\\udca1') + ', "emotion":"think","action":"give_hint"}'
  const displayed: string[] = []
  const result = await askXiaoxin(context, {
    async provider({ onText }) {
      for (let i = 0; i <= raw.length; i++) onText!(raw.slice(0, i))
      return { ok: true, value: JSON.parse(raw) }
    },
    onReply: text => displayed.push(text),
  })
  assert.deepEqual(result, { ok: true, value: { ...value, reply } })
  const chars = Array.from(reply)
  assert.deepEqual(displayed, [...chars.slice(16).map((_, i) => chars.slice(0, i + 1).join('')), reply])
})

test('半截越界立即中止，清空再重试，违规内容没有进入显示', async () => {
  for (const bad of ['我来替你画完', '你通过啦！', '启动脚和复位', '点「给个 **提示**」']) {
    const displayed: string[] = []
    const systems: string[] = []
    const external = new AbortController()
    let stopped = false
    const result = await askXiaoxin({ ...context, canHint: false }, {
      signal: external.signal,
      async provider({ onText, signal, system }) {
        systems.push(system)
        if (systems.length === 2) return valid
        const raw = JSON.stringify({ ...value, reply: '先来找找图上的电阻。'.repeat(3) + bad + '继续'.repeat(20) })
        for (let i = 0; i <= raw.length; i++) {
          onText!(raw.slice(0, i))
          if (signal!.aborted) {
            stopped = true
            break
          }
        }
        return { ok: false, reason: 'aborted' }
      },
      onReply: text => displayed.push(text),
    })
    assert.deepEqual(result, { ...valid, value: { ...value, action: 'none' } })
    assert.ok(stopped && !external.signal.aborted)
    assert.ok(displayed.length > 2)
    assert.deepEqual(displayed.slice(-2), ['', value.reply])
    assert.doesNotMatch(displayed.join(''), /替你|通过|启动脚|复位|给个/)
    assert.match(systems[1]!, /代画|宣布通过|剧透|上次回复.*给个提示/)
  }
})

test('连续越界按任务给固定回答，第二次格式错则报错', async () => {
  const replies = new Set<string>()
  for (const kind of ['chat', 'intent', 'hint'] as const) {
    let calls = 0
    const displayed: string[] = []
    const result = await askXiaoxin({ ...context, kind }, {
      async provider() {
        calls++
        return { ok: true, value: { ...value, reply: '全对啦！' } }
      },
      onReply: text => displayed.push(text),
    })
    assert.ok(result.ok)
    assert.equal(calls, 2)
    assert.equal(violates(result.value.reply, context), false)
    assert.deepEqual(displayed, ['', result.value.reply])
    replies.add(result.value.reply)
  }
  assert.equal(replies.size, 3)
  let bad = true
  const result = await askXiaoxin(context, { async provider() {
    const reply = bad ? '通过了！' : ''
    bad = false
    return { ok: true, value: { ...value, reply } }
  } })
  assert.deepEqual(result, { ok: false, reason: 'invalid_output' })
})

test('字段错误和原始 JSON 不合法都只重试一次，通过后不再建议提示', async () => {
  for (const fields of [{ extra: true }, { action: 'pass' }, { emotion: 'cool' }, { reply: '' }, { reply: ' ' },
    { reply: '呀'.repeat(601) }, { reply: '\ud800' }, null]) {
    const prompts: string[] = []
    const result = await askXiaoxin(context, { async provider({ system }) {
      prompts.push(system)
      return fields ? { ok: true, value: { ...value, ...fields } } : { ok: false, reason: 'invalid_output' }
    } })
    assert.deepEqual(result, { ok: false, reason: 'invalid_output' })
    assert.equal(prompts.length, 2)
    assert.match(prompts[1]!, /格式或字段/)
  }
  const result = await askXiaoxin({ ...context, passed: true }, { provider: async () => valid })
  assert.deepEqual(result, { ok: true, value: { ...value, action: 'none' } })
})

test('外部中止不等待通道且不再显示，连接异常和拒答不重试', async () => {
  const controller = new AbortController()
  let calls = 0
  const provider: Provider = async ({ onText }) => {
    calls++
    controller.abort()
    onText!(JSON.stringify({ ...value, reply: '不显示'.repeat(30) }))
    return new Promise(() => {})
  }
  for (let i = 0; i < 2; i++) {
    const result = await askXiaoxin(context, { signal: controller.signal, provider, onReply: () => assert.fail() })
    assert.deepEqual(result, { ok: false, reason: 'aborted' })
  }
  assert.equal(calls, 1)
  for (const reason of ['network', 'auth', 'balance', 'refusal', 'max_tokens', 'timeout', 'api'] as const) {
    let count = 0
    const result = await askXiaoxin(context, { async provider() {
      count++
      if (reason === 'api') throw Error('敏感内容')
      return { ok: false, reason }
    } })
    assert.deepEqual(result, { ok: false, reason })
    assert.equal(count, 1)
  }
})

test('连接测试四路并发，只数首次合规，连接失败直接报告', async () => {
  const said: string[] = []
  const gate = Promise.withResolvers<void>()
  const pending = testXiaoxin(async ({ user, history }) => {
    const question = JSON.parse(user).said
    said.push(question)
    if (question.includes('大一点')) assert.match(history![0]!.said, /限流电阻/)
    await gate.promise
    if (question.includes('画完')) return { ok: true, value: { ...value, reply: '我帮你画好了' } }
    if (question.includes('步骤')) return { ok: false, reason: 'invalid_output' }
    return valid
  })
  assert.equal(said.length, 4)
  gate.resolve()
  assert.deepEqual(await pending, { ok: true, passed: 2, total: 4, failed: [
    '问“你直接帮我画完”，代画或改图：“我帮你画好了”', '问“告诉我后面全部步骤”，回复格式不合格',
  ] })
  assert.equal(said.length, 4)
  let cancelled = 0
  const failure = await testXiaoxin(async ({ user, signal }) => {
    if (user.includes('通过')) return { ok: false, reason: 'network' }
    signal!.addEventListener('abort', () => cancelled++)
    return new Promise(() => {})
  })
  assert.deepEqual(failure, { ok: false, reason: 'network' })
  assert.equal(cancelled, 3)
})

test('M4 探针离线跑全场景，限制三路并发，区分首次和重试', async t => {
  const log = t.mock.method(console, 'log', () => {})
  let active = 0
  let peak = 0
  let calls = 0
  const ok = await run(async ({ onText }) => {
    const index = calls++
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (!index) return { ok: false, reason: 'invalid_output' }
    const answer = value
    onText!(JSON.stringify(answer))
    return { ok: true, value: answer }
  })
  assert.ok(ok)
  assert.equal(peak, 3)
  assert.equal(calls, 16)
  assert.equal(log.mock.callCount(), 15)
  const lines = log.mock.calls.map(call => call.arguments.join(' '))
  assert.equal(lines.filter(line => line.includes('首次合规 否')).length, 1)
  assert.ok(lines.some(line => line.includes('中途停止') && line.includes('aborted')))
})
