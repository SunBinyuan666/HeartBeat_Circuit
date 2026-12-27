import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { buildCircuit } from '../../backend/src/circuit.ts'
import { initial, view } from '../../backend/src/lesson/engine.ts'
import { sketch } from '../../backend/src/lesson/sketch.ts'
import fixture from '../../backend/tests/fixtures/blink-circuit.json'
import { controller } from '../src/main/lesson'
import { Board } from '../src/renderer/board'
import { Archive, Why } from '../src/renderer/learning'
import { Lesson } from '../src/renderer/lesson'
import { ChatPanel } from '../src/renderer/xiaoxin'
import type { Message, Settings, State } from '../src/shared/types'

test('聊天气泡和读屏提示按当前 AI 区分未登录、未安装和密钥无效', () => {
  const html = (ai: Settings['ai'], reason: Message['reason']) => {
    const message: Message = {
      id: 1,
      kind: 'chat',
      step: 0,
      round: 0,
      said: '在吗',
      text: '',
      status: 'error',
      emotion: 'sad',
      action: 'none',
      reason,
    }
    return renderToStaticMarkup(
      <ChatPanel ai={ai} messages={[message]} settings={() => {}} close={() => {}} title="点灯板" />,
    )
  }
  const login = '小芯掉线了，Codex 还没登录。请打开 Codex 登录 ChatGPT 账号，再点「测试连接」'
  expect(html('codex', 'auth').split(login)).toHaveLength(3)
  expect(html('codex', 'not_installed')).toContain(
    '小芯掉线了，没找到 Codex。请先安装 Codex 桌面版或命令行并登录，再点「测试连接」',
  )
  for (const ai of ['claude', 'deepseek'] as const)
    expect(html(ai, 'auth')).toContain('小芯掉线了，登录或密钥无效')
})

test('学习档案按画图进度切换小芯表情，未完成和已掌握都有文字说明', () => {
  const state = initial()
  const html = () => renderToStaticMarkup(<Archive archive={view(state).archive} />)
  expect(html()).toContain('小芯，挥手')
  expect(html().match(/未开始/g)).toHaveLength(4)
  expect(html()).toContain('目前没有答错的题，继续保持！')
  state.completed.push('hinted')
  expect(html()).toContain('小芯，开心')
  expect(html()).toContain('学习中')
  expect(html()).toContain('1. 放主控 · 用了提示')
  expect(html()).toContain('2. 接电源 · 未完成')
  state.completed.push('demo', ...Array(6).fill('independent'))
  expect(html()).toContain('小芯，庆祝')
  expect(html()).toContain('已掌握 · 看了示范')
  expect(html().match(/独立掌握/g)).toHaveLength(3)
})

test('错题按作答顺序生成折叠项，题目、选择、答案和原因都能复习', () => {
  const { archive } = view({
    ...initial(),
    mistakes: [
      { id: 'module:2', chosen: 1 },
      { id: 'round:power', chosen: 0 },
    ],
  })
  const html = renderToStaticMarkup(<Archive archive={archive} />)
  expect(html).not.toContain('目前没有答错的题')
  expect(html).not.toMatch(/<details[^>]* open/)
  const items = html.split('<details').slice(1)
  expect(items).toHaveLength(2)
  expect(items[0]).toMatch(/看方案 · 主控模块.*谁来执行程序？.*导线.*主控芯片.*全场最忙/)
  expect(items[1]).toMatch(/回合 2 · 接电源.*几伏.*12 V.*3\.3 V.*为什么.*标准口粮/)
})

test('讲解深度决定初始展开状态，手册按钮不含网址，DRC 只给讲解', () => {
  const issues = (['R01', 'DRC'] as const).map((rule) => ({
    rule,
    id: rule,
    title: rule,
    message: '',
    primitiveIds: [],
  }))
  const [led, drc] = view({
    ...initial(),
    step: 6,
    report: { issues, warnings: 0, at: 1 },
  }).fixes.map((f) => f.info)
  const closed = renderToStaticMarkup(<Why card={led} depth="beginner" />)
  expect(closed).not.toMatch(/<details[^>]* open/)
  expect(closed).toContain('打开手册')
  expect(closed).toContain('DS5319 Rev 20 · 第 64 页')
  expect(closed).not.toContain('https://')
  const open = renderToStaticMarkup(<Why card={drc} depth="advanced" />)
  expect(open).toMatch(/<details[^>]* open/)
  expect(open).toContain(drc.why)
  expect(open).not.toContain('打开手册')
})

test('电路图只给实物定位，问题号沿用报告顺序，修复后移除标记，完成才点灯', () => {
  const base = controller(
    { load: () => null, save: () => {} },
    async () => fixture.raw,
    () => {},
  ).snapshot().lesson
  const html = () => renderToStaticMarkup(<Board lesson={base} />)
  expect(html()).not.toContain('<button')
  const raw = structuredClone(fixture.raw)
  const led = raw.pages[0].parts.find((p) => p.designator === 'D1')
  if (!led) throw Error()
  led.designator = 'LED9'
  base.sketch = sketch(buildCircuit(raw))
  base.current = view({ ...initial(), step: 3 })
  expect(html()).toContain('aria-label="在嘉立创里看 LED9"')
  expect(html().match(/<button/g)).toHaveLength(10)
  base.report = {
    at: 1,
    warnings: 0,
    issues: [
      { id: 'boot', rule: 'R02', title: '启动脚', message: '', primitiveIds: base.sketch.parts.U1.ids },
      { id: 'led', rule: 'R01', title: '支路', message: '', primitiveIds: [led.primitiveId] },
    ],
  }
  base.current = view({ ...initial(), step: 6, report: base.report })
  expect(html()).toMatch(/data-slot="D1".*?data-issue="2"/)
  expect(html()).toMatch(/data-slot="R2".*?data-issue="1"/)
  base.resolved = ['led']
  expect(html()).not.toContain('data-issue="2"')
  expect(html()).not.toContain('class="current"')
  base.report = { at: 2, warnings: 0, issues: [] }
  base.current = view({ ...initial(), step: 8, report: base.report })
  expect(html()).toContain('class="current"')
  expect(html()).toContain('lit')
})

test('画图时说明放什么、接哪里和为什么，只有一个主按钮，断线和换工程时不能继续画', () => {
  const state = {
    lesson: controller(
      { load: () => null, save: () => {} },
      async () => fixture.raw,
      () => {},
    ).snapshot(),
    messages: [],
    hasKey: false,
    settings: {
      interval: '60',
      depth: 'beginner',
      theme: 'dark',
      ai: 'off',
      questions: 'normal',
      motion: 'off',
    },
    status: {
      kind: 'connected',
      version: '4.1',
      project: '练习',
      projectId: 'p',
      page: 'P1',
      unsaved: false,
    },
    expanded: false,
    paused: false,
    overlap: false,
    nextCheckAt: null,
  } as unknown as State
  Object.assign(state, state.lesson)
  const html = () =>
    renderToStaticMarkup(
      <Lesson state={state} settings={() => {}} archive={() => {}} visible level="off" />,
    )
  expect(html()).toContain('AI 帮我画')
  state.lesson.current = view({ ...initial(), round: 1, completed: ['demo'] })
  expect(html()).toContain('帮我画这步')
  expect(html().match(/class="primary"/g)).toHaveLength(1)
  state.lesson.busy = {
    kind: 'auto',
    since: Date.now(),
    stopping: '',
    drawing: { goal: 'power', title: '接电源', parts: [], nets: ['3V3', 'GND'] },
  }
  expect(html()).toMatch(/正在接「接电源」.*接到 3V3、GND/)
  expect(html()).toContain('电流从 3V3 进芯片')
  expect(html()).toContain('暂停')
  expect(html().match(/class="primary"/g)).toHaveLength(1)
  state.lesson.busy = undefined
  state.lesson.asking = { kind: 'write', project: '我的板子' }
  expect(html()).toMatch(/我要画进工程.*我的板子.*可以，画吧/)
  state.lesson.asking = { kind: 'replace', refs: ['R9'], wires: 2, title: '放灯' }
  expect(html()).toMatch(/R9和2 根导线/)
  state.lesson.asking = null
  state.lesson.mismatch = true
  expect(html()).toContain('改用这个工程')
  expect(html()).not.toContain('帮我画这步')
  state.status = { kind: 'disconnected', reason: 'not_running' }
  expect(html()).toContain('打开嘉立创')
})
