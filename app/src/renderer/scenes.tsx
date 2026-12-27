import { type ReactNode, useEffect, useState } from 'react'
import { ledCurrent } from '../../../backend/src/lesson/calculator.ts'
import { Ground, PartSymbol, type SymbolName } from './symbols'

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg className="scene" viewBox="0 0 328 230" role="img" aria-label={label}>
      {children}
    </svg>
  )
}

type Series = 'resistor' | 'capacitor' | 'button' | 'gap'
type LampProps = {
  pin?: string
  series?: Series
  ohms?: number
  drive?: 'on' | 'blink' | 'off' | 'weak'
  flip?: boolean
  bypass?: boolean
}
// 灯这条支路。流速和亮度由同一个电流算出，亮度只是示意。
function Lamp({
  pin = 'PA5',
  series = 'resistor',
  ohms = 680,
  drive = 'on',
  flip = false,
  bypass = false,
}: LampProps) {
  const result = ledCurrent(String(ohms))
  const normal = result.ok ? result.milliamps : 0
  const open = flip || drive === 'off' || series === 'gap' || series === 'capacitor'
  const over = !open && (series === 'button' || bypass || normal > 8)
  const level = open ? 0 : over ? 1 : drive === 'weak' ? 0.03 : result.ok ? result.level : 0
  const readout = open
    ? '没有电流'
    : series === 'button' || bypass
      ? '电流过大'
      : drive === 'weak'
        ? '驱动能力不够'
        : `${normal.toFixed(2)} mA`
  const value = ohms >= 1000 ? `${+(ohms / 1000).toFixed(1)} kΩ` : `${ohms} Ω`
  const path = bypass ? 'M52 88H78V44H214V88H262V196' : 'M52 88H262V196'
  return (
    <Frame label={`${pin} 经过限流元件和灯接地，${readout}`}>
      <g className={over ? 'live hot' : level ? 'live' : 'live idle'}>
        <g className="faint">
          <path d="M0 18H52V206H0" />
        </g>
        <text className="pin" x="44" y="94" textAnchor="end">
          {pin}
        </text>
        <circle
          className={`halo${drive === 'blink' ? ' blink' : ''}`}
          cx="262"
          cy="146"
          r="46"
          style={{ opacity: Math.sqrt(level) }}
        />
        <path className="wire" d="M52 88H100M196 88H262V124M262 172V196" />
        {bypass && <path className="wire hot" d="M78 88V44H214V88" />}
        {level > 0 && (
          <path
            className="current"
            d={path}
            style={{ animationDuration: `${2.6 / (1 + 6 * level)}s` }}
          />
        )}
        <g className="focus" transform="translate(148 88) scale(1.700)">
          {series === 'gap' ? (
            <rect className="empty" x="-26" y="-18" width="52" height="36" rx="6" />
          ) : (
            <g
              className={series === 'button' ? 'pressed' : undefined}
              transform={series === 'resistor' ? undefined : 'rotate(90)'}
            >
              <PartSymbol name={series} />
            </g>
          )}
        </g>
        {series === 'resistor' && (
          <text className="value" x="148" y="93">
            {value}
          </text>
        )}
        <text className="name" x="148" y={series === 'gap' ? 46 : 58}>
          {series === 'resistor' ? 'R1' : series === 'gap' ? '空位' : ''}
        </text>
        <g className={`lamp${drive === 'blink' ? ' blink' : ''}`} transform="translate(262 148)">
          <g transform={flip ? 'scale(1.300 -1.300)' : 'scale(1.300)'}>
            <PartSymbol name="led" />
          </g>
        </g>
        <text className="name" x="228" y="153" textAnchor="end">
          D1
        </text>
        <g className="wire">
          <Ground x={262} y={196} />
        </g>
        <text className="readout" x="16" y="224" textAnchor="start">
          {readout}
        </text>
      </g>
    </Frame>
  )
}

function Volts({ volts }: { volts: number }) {
  const angle = -110 + Math.min(12.5, volts) * 17.6
  const good = volts >= 2 && volts <= 3.6
  const dead = volts < 2
  const zone = (from: number, to: number) => {
    const point = (v: number) => {
      const a = ((-110 + v * 17.6 - 90) * Math.PI) / 180
      return `${90 + 62 * Math.cos(a)} ${120 + 62 * Math.sin(a)}`
    }
    return `M${point(from)}A62 62 0 ${to - from > 10 ? 1 : 0} 1 ${point(to)}`
  }
  return (
    <Frame label={`供电 ${volts} V，${dead ? '主控没有工作' : good ? '主控正常工作' : '超出主控耐压'}`}>
      <path className="track" d={zone(0, 12.5)} />
      <path className="safe" d={zone(2, 3.6)} />
      <g className="needle" style={{ transform: `rotate(${angle}deg)`, transformOrigin: '90px 120px' }}>
        <path d="M90 120V68" />
      </g>
      <circle className="hub" cx="90" cy="120" r="6" />
      <text className="readout" x="90" y="160">
        {volts} V
      </text>
      <text className="note" x="90" y="184">
        绿色是 2.0 到 3.6 V
      </text>
      <path className={`wire${dead ? ' off' : ''}`} d="M170 114H204" />
      <g className={`cpu ${dead ? 'dead' : good ? 'run' : 'burn'}`} transform="translate(252 114)">
        <rect className="body" x="-46" y="-46" width="92" height="92" rx="8" />
        <path d="M-46-28h-9M-46 28h-9M46-28h9M46 0h9M46 28h9M-28-46v-9M0-46v-9M28-46v-9M-28 46v9M0 46v9M28 46v9" />
        {[0, 1, 2, 3].map((i) => (
          <rect
            className="code"
            key={i}
            x="-28"
            y={-26 + i * 15}
            width={[42, 30, 50, 24][i]}
            height="6"
            rx="3"
            style={{ animationDelay: `${i * 160}ms` }}
          />
        ))}
      </g>
      <text className="note" x="252" y="200">
        {dead ? '没电，停着' : good ? '正常运行' : '电压太高，会损坏'}
      </text>
    </Frame>
  )
}

function Brain({ pick }: { pick: number | null }) {
  return (
    <Frame label={pick === 0 ? '主控正在运行程序' : '等着放主控'}>
      <g className={`cpu ${pick === 0 ? 'run' : 'dead'}`} transform="translate(164 112) scale(1.350)">
        <rect className="body" x="-46" y="-46" width="92" height="92" rx="8" />
        <path d="M-46-28h-9M-46 0h-9M-46 28h-9M46-28h9M46 0h9M46 28h9M-28-46v-9M0-46v-9M28-46v-9M-28 46v9M0 46v9M28 46v9" />
        {pick === 0 &&
          [0, 1, 2, 3].map((i) => (
            <rect
              className="code"
              key={i}
              x="-28"
              y={-26 + i * 15}
              width={[42, 30, 50, 24][i]}
              height="6"
              rx="3"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
      </g>
      {pick === 1 && <path className="current" d="M10 112H100" />}
      <text className="note" x="164" y="222">
        {pick === null
          ? '谁能执行程序？'
          : pick === 0
            ? '程序在它里面一行行跑'
            : pick === 1
              ? '导线只负责传电，不会思考'
              : '电源符号只标明供电'}
      </text>
    </Frame>
  )
}

function wave(dip: number) {
  const beat = (x: number) =>
    `L${x + 26} 0L${x + 30} ${dip}Q${x + 44} ${dip * 0.9} ${x + 58} 0L${x + 80} 0`
  return `M0 0${[0, 80, 160, 240, 320, 400].map(beat).join('')}`
}
// 芯片突然取电时，电容先补上这一口。波形为示意。
function Ripple({ cap, boost = false }: { cap: boolean; boost?: boolean }) {
  return (
    <Frame label={cap ? '接上电容后，电压波动变小' : '没有电容时，芯片取电会让电压突然下降'}>
      <rect className="screen" x="12" y="14" width="304" height="116" rx="10" />
      <path className="grid" d="M12 52H316M12 91H316M88 14V130M164 14V130M240 14V130" />
      <text className="note" x="24" y="36" textAnchor="start">
        3V3 电压
      </text>
      <svg x="12" y="14" width="304" height="116" viewBox="0 0 304 116" aria-hidden="true">
        <g transform="translate(0 44)">
          <g className="scroll-wave">
            <path className={cap ? 'signal good' : 'signal bad'} d={wave(cap ? 6 : 54)} />
          </g>
        </g>
      </svg>
      <g transform="translate(108 178)">
        <path className="wire" d="M-50-24H110M-50 24H110" />
        <g className={cap ? 'focus' : 'absent'} transform="scale(1.100)">
          <PartSymbol name="capacitor" />
        </g>
        {cap && <path className="current burst" d="M0-24H96" />}
        <text className="name" x="-58" y="-20" textAnchor="end">
          3V3
        </text>
        <text className="name" x="-58" y="28" textAnchor="end">
          GND
        </text>
        <rect className="body" x="110" y="-34" width="68" height="68" rx="6" />
        <text className="name" x="144" y="5">
          U1
        </text>
      </g>
      {boost && (
        <text className="note" x="304" y="36" textAnchor="end">
          还是 3.3 V，没有升高
        </text>
      )}
    </Frame>
  )
}

function Boot({ level }: { level: 'unknown' | 'float' | 'low' | 'high' }) {
  return (
    <Frame
      label={
        level === 'unknown'
          ? 'BOOT0 什么都没接，猜猜它会走哪条路'
          : level === 'float'
            ? 'BOOT0 悬空，电平忽高忽低，启动方式不稳定'
            : level === 'low'
              ? 'BOOT0 被拉低，每次都运行你的程序'
              : 'BOOT0 为高，进入芯片自带的下载程序'
      }
    >
      <text className="name" x="14" y="60" textAnchor="start">
        BOOT0
      </text>
      <path className="grid" d="M14 82H130M14 134H130" />
      <text className="note" x="138" y="86" textAnchor="start">
        高
      </text>
      <text className="note" x="138" y="138" textAnchor="start">
        低
      </text>
      {level === 'unknown' ? (
        <text className="readout" x="72" y="115">
          ？
        </text>
      ) : level === 'float' ? (
        <path
          className="signal bad jitter"
          d="M14 110L26 92L34 128L48 86L58 104L68 132L80 98L92 120L104 84L116 130L130 106"
        />
      ) : (
        <path className="signal good" d={level === 'low' ? 'M14 134H130' : 'M14 82H130'} />
      )}
      {level === 'low' && (
        <g transform="translate(72 176)">
          <path className="wire" d="M-58 0H-28M28 0H52V8" />
          <g className="focus">
            <PartSymbol name="resistor" />
          </g>
          <g className="wire">
            <Ground x={52} y={8} />
          </g>
          <text className="name" y="-14">
            R2 10 kΩ
          </text>
        </g>
      )}
      <g className="fork">
        <path className={level === 'high' ? 'wire hot' : 'wire off'} d="M170 110H196L214 66H232" />
        <path className={level === 'low' ? 'wire' : 'wire off'} d="M170 110H196L214 154H232" />
        {level === 'float' && <path className="current unsure" d="M170 110H196L214 66H232" />}
        {level === 'float' && <path className="current unsure late" d="M170 110H196L214 154H232" />}
        {level === 'low' && <path className="current" d="M170 110H196L214 154H232" />}
        {level === 'high' && <path className="current" d="M170 110H196L214 66H232" />}
      </g>
      <g className={level === 'high' ? 'goal on' : 'goal'}>
        <rect x="232" y="44" width="86" height="44" rx="8" />
        <text x="275" y="71">
          下载程序
        </text>
      </g>
      <g className={level === 'low' ? 'goal on' : 'goal'}>
        <rect x="232" y="132" width="86" height="44" rx="8" />
        <text x="275" y="159">
          你的程序
        </text>
      </g>
    </Frame>
  )
}

function Reset({ pressed }: { pressed: boolean }) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    if (pressed) {
      setStep(0)
      return
    }
    const timer = setInterval(() => setStep((s) => (s + 1) % 7), 420)
    return () => clearInterval(timer)
  }, [pressed])
  return (
    <Frame label={pressed ? '按键按下，NRST 为低，程序停住' : '按键松开，NRST 为高，程序从头运行'}>
      <g transform="translate(66 104)">
        <path className="wire" d="M0-76V-44M0 44V64" />
        <g className={pressed ? 'focus pressed' : 'focus'} transform="scale(2)">
          <PartSymbol name="button" />
        </g>
        <g className="wire">
          <Ground x={0} y={64} />
        </g>
        <text className="name" y="-84">
          NRST
        </text>
        <text className="name" x="34" y="6" textAnchor="start">
          SW1
        </text>
      </g>
      <text className="note" x="148" y="36" textAnchor="start">
        电平
      </text>
      <path className="grid" d="M148 50H312M148 98H312" />
      <g className="level" style={{ transform: `translateY(${pressed ? 48 : 0}px)` }}>
        <path className={pressed ? 'signal bad' : 'signal good'} d="M148 50H312" />
      </g>
      <text className="readout small" x="312" y="36" textAnchor="end">
        {pressed ? '低' : '高'}
      </text>
      <text className="note" x="148" y="138" textAnchor="start">
        {pressed ? '程序停住了' : step === 0 ? '从头开始' : '程序运行中'}
      </text>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <rect
          key={i}
          className={!pressed && i < step ? 'step on' : 'step'}
          x={148 + i * 28}
          y="152"
          width="22"
          height="22"
          rx="5"
        />
      ))}
    </Frame>
  )
}

function Swd({ mode }: { mode: 'data' | 'power' | 'gpio' | 'swapped' | 'light' | 'idle' }) {
  const data = mode === 'data'
  const powered = data || mode === 'power'
  const rows = [
    ['3V3', 'VDD', 46],
    ['SWDIO', 'PA13', 90],
    ['SWCLK', 'PA14', 134],
    ['GND', 'VSS', 178],
  ] as const
  return (
    <Frame
      label={
        data
          ? '程序数据沿 SWDIO 流入主控，SWCLK 打拍子'
          : mode === 'power'
            ? '3.3 V 从下载口送进主控'
            : '下载口和主控之间没有传送程序'
      }
    >
      <rect className="body" x="12" y="22" width="76" height="180" rx="8" />
      <text className="name" x="50" y="218">
        J2 下载口
      </text>
      <rect className="body" x="240" y="22" width="76" height="180" rx="8" />
      <text className="name" x="278" y="218">
        U1 主控
      </text>
      {rows.map(([from, to, y], i) => {
        const power = i === 0 || i === 3
        const on = power ? powered : data
        const target = mode === 'swapped' && !power ? rows[3 - i][2] : y
        return (
          <g key={from}>
            <text className="pin" x="80" y={y + 5} textAnchor="end">
              {from}
            </text>
            <text className="pin" x="248" y={y + 5} textAnchor="start">
              {to}
            </text>
            <path
              className={`wire${on ? '' : mode === 'swapped' && !power ? ' hot' : ' off'}`}
              d={`M88 ${y}C150 ${y} 178 ${target} 240 ${target}`}
            />
            {on && power && <path className="current" d={i ? `M240 ${y}H88` : `M88 ${y}H240`} />}
          </g>
        )
      })}
      {data && (
        <>
          {[0, 1, 2].map((i) => (
            <g key={i} className="packet" style={{ animationDelay: `${i * -0.7}s` }}>
              <rect x="88" y="79" width="26" height="22" rx="5" />
              <text x="101" y="95">
                {['01', '10', '11'][i]}
              </text>
            </g>
          ))}
          <path
            className="clock"
            d="M92 142V126H106V142H120V126H134V142H148V126H162V142H176V126H190V142H204V126H218V142H236"
          />
        </>
      )}
    </Frame>
  )
}

function Crystal({ caps }: { caps: boolean }) {
  return (
    <Frame label={caps ? '晶体两侧各接电容到地，振荡稳定' : '晶体两脚短接，无法振荡'}>
      <g transform="translate(164 58)">
        <path className="wire" d="M-100 0H-16M16 0H100" />
        <path className="wire" d="M-16-16V16M16-16V16" />
        <rect className="body" x="-9" y="-20" width="18" height="40" />
        <text className="name" y="-30">
          晶体
        </text>
        {caps ? (
          [-70, 70].map((x) => (
            <g key={x} transform={`translate(${x} 34)`}>
              <path className="wire" d="M0-34V-20" />
              <g className="focus">
                <PartSymbol name="capacitor" />
              </g>
              <g className="wire">
                <Ground x={0} y={22} />
              </g>
            </g>
          ))
        ) : (
          <path className="wire hot" d="M-60 0V44H60V0" />
        )}
      </g>
      <svg x="12" y="140" width="304" height="76" viewBox="0 0 304 76" aria-hidden="true">
        <g className={caps ? 'scroll-wave' : undefined}>
          <path
            className={caps ? 'signal good' : 'signal bad'}
            d={
              caps
                ? `M0 38${Array.from({ length: 12 }, () => 'q10-56 20 0t20 0').join('')}`
                : 'M0 38H304'
            }
          />
        </g>
      </svg>
    </Frame>
  )
}

function Rails({ all }: { all: boolean }) {
  return (
    <Frame label={all ? '每个电源脚都接 3V3，芯片各区域都有电' : '只接一个电源脚，其他区域没有可靠供电'}>
      <path className="wire" d="M40 30H288" />
      <text className="name" x="22" y="35">
        3V3
      </text>
      {['VDD_1', 'VDD_2', 'VDD_3'].map((name, i) => {
        const on = all || i === 0
        const x = 82 + i * 82
        return (
          <g key={name}>
            {on && <path className="wire" d={`M${x} 30V82`} />}
            {on && <path className="current" d={`M${x} 30V82`} />}
            {!on && <path className="wire off" d={`M${x} 56V82`} />}
            <rect className={on ? 'area on' : 'area'} x={x - 37} y="82" width="74" height="96" rx="8" />
            <text className="pin" x={x} y="106">
              {name}
            </text>
            <text className="note" x={x} y="142">
              {on ? '有电' : '时好时坏'}
            </text>
          </g>
        )
      })}
      <text className="note" x="164" y="208">
        {all ? '一个都不少，芯片才稳' : '漏掉的电源脚会带来难找的毛病'}
      </text>
    </Frame>
  )
}

function Overlap({ fixed }: { fixed: boolean }) {
  return (
    <Frame label={fixed ? '两个引脚分开，各走各的线' : '两个引脚叠在一起，意外连通'}>
      <g className="parting" style={{ transform: `translateX(${fixed ? -26 : 0}px)` }}>
        <path className="wire" d="M40 110H150" />
        <rect className="body" x="14" y="76" width="60" height="68" rx="6" />
        <text className="name" x="44" y="115">
          R1
        </text>
      </g>
      <g className="parting" style={{ transform: `translateX(${fixed ? 26 : 0}px)` }}>
        <path className="wire" d="M178 110H288" />
        <rect className="body" x="254" y="76" width="60" height="68" rx="6" />
        <text className="name" x="284" y="115">
          C1
        </text>
      </g>
      {!fixed && (
        <>
          <path className="wire hot" d="M150 110H178" />
          <circle className="ring" cx="164" cy="110" r="22" />
        </>
      )}
      <text className="note" x="164" y="196">
        {fixed ? '分开后再查一次就好了' : '看着没事，软件却认成连在一起'}
      </text>
    </Frame>
  )
}

export type Glyph = SymbolName | { text: string } | 'low' | 'high' | 'wave' | 'steady' | 'data'
type Visual = {
  icons: Glyph[]
  // 选中后要飞进电路图的位置。
  slot?: 'U1' | 'R1'
  render: (pick: number | null) => ReactNode
}

const visuals: Record<string, Visual> = {
  'round:mcu': { icons: ['chip', 'wire', 'supply'], slot: 'U1', render: (p) => <Brain pick={p} /> },
  'round:power': {
    icons: [{ text: '12 V' }, { text: '3.3 V' }, { text: '5 V' }],
    render: (p) => <Volts volts={p === null ? 0 : [12, 3.3, 5][p]} />,
  },
  'round:decoupling': {
    icons: ['high', 'chip', 'steady'],
    render: (p) => <Ripple cap={p !== null} boost={p === 0} />,
  },
  'round:led': {
    icons: ['wave', 'low', 'high'],
    render: (p) => (
      <Lamp
        pin={p === null ? '？' : ['PA5', 'VSS', 'VDD'][p]}
        drive={p === null || p === 1 ? 'off' : p === 0 ? 'blink' : 'on'}
      />
    ),
  },
  'pick:resistor': {
    icons: ['capacitor', 'resistor', 'button'],
    slot: 'R1',
    render: (p) => (
      <Lamp series={p === null ? 'gap' : (['capacitor', 'resistor', 'button'] as const)[p]} />
    ),
  },
  'round:boot0': {
    icons: ['low', 'high', 'wave'],
    render: (p) => <Boot level={p === null ? 'unknown' : 'float'} />,
  },
  'round:reset': { icons: ['low', 'high', 'wave'], render: (p) => <Reset pressed={p !== null} /> },
  'round:swd': {
    icons: ['supply', 'data', 'led'],
    render: (p) => <Swd mode={p === null ? 'idle' : (['power', 'data', 'gpio'] as const)[p]} />,
  },
  'module:1': {
    icons: ['chip', 'led'],
    render: (p) => <Volts volts={p === null ? 3.3 : 0} />,
  },
  'module:2': { icons: ['chip', 'wire'], render: (p) => <Brain pick={p} /> },
  'module:3': { icons: ['button', 'led'], render: (p) => <Reset pressed={p === null} /> },
  'module:4': {
    icons: ['supply', 'led'],
    render: (p) => <Swd mode={p === null ? 'idle' : p ? 'light' : 'power'} />,
  },
  'module:5': { icons: ['led', 'led'], render: (p) => <Lamp flip={p !== null} /> },
  explain: {
    icons: ['button', 'resistor', 'high'],
    render: (p) => <Lamp bypass={p !== null && p !== 1} />,
  },
  'card:R01': { icons: ['resistor', 'wire'], render: (p) => <Lamp bypass={p === 1} /> },
  'card:R02': {
    icons: ['wave', 'resistor'],
    render: (p) => <Boot level={p === 1 ? 'low' : 'float'} />,
  },
  'card:R03': { icons: ['capacitor', 'wire'], render: (p) => <Ripple cap={p === 0} /> },
  'card:R04': { icons: ['wire', 'capacitor'], render: (p) => <Crystal caps={p !== 0} /> },
  'card:R05': {
    icons: ['high', 'low'],
    render: (p) => (
      <Lamp pin={p === 1 ? 'PC13' : 'PA5'} drive={p === 1 ? 'weak' : p === 0 ? 'on' : 'off'} />
    ),
  },
  'card:R06': {
    icons: ['data', 'wave'],
    render: (p) => <Swd mode={p === null ? 'idle' : p ? 'data' : 'swapped'} />,
  },
  'card:R07': { icons: ['supply', 'wire'], render: (p) => <Rails all={p !== 1} /> },
  'card:R08': { icons: ['low', 'high'], render: (p) => <Reset pressed={p !== 1} /> },
  'card:DRC': { icons: ['wire', 'supply'], render: (p) => <Overlap fixed={p === 0} /> },
}
export function visual(id: string) {
  return visuals[id]
}

const glyphs: Record<string, string> = {
  low: 'M-28-12H-8V12H28',
  high: 'M-28 12H-8V-12H28',
  wave: 'M-30 4L-22-14L-12 12L-2-16L8 10L16-8L24 14L30 0',
  steady: 'M-30 0H-12L-8 5L-2 0H8L12 5L18 0H30',
  data: 'M-30-10h14v-8h12v8h14v-8h12v8h8M-30 14h8V4h8v10h8V4h8v10h8V4h8v10h12',
}
export function GlyphIcon({ glyph }: { glyph: Glyph }) {
  if (typeof glyph === 'object') return <strong className="glyph-text">{glyph.text}</strong>
  return (
    <svg className="glyph" viewBox="-40 -30 80 60" aria-hidden="true">
      {glyph in glyphs ? (
        <path d={glyphs[glyph]} />
      ) : (
        <g
          transform={
            glyph === 'capacitor' || glyph === 'led' || glyph === 'button' ? 'rotate(-90)' : undefined
          }
        >
          <PartSymbol name={glyph as SymbolName} />
        </g>
      )}
    </svg>
  )
}

// 讲解时可以亲手拨弄的版本，和题目共用同一张图。
const playgrounds: Record<string, 'ohms' | 'press' | 'toggle' | undefined> = {
  resistor: 'ohms',
  reset: 'press',
  decoupling: 'toggle',
  boot0: 'toggle',
  led: 'toggle',
}
export function usePlay(round: string) {
  const [play, setPlay] = useState({ round, ohms: 680, on: round !== 'reset' })
  const current = play.round === round ? play : { round, ohms: 680, on: round !== 'reset' }
  const { ohms, on } = current
  const setOhms = (value: number) => setPlay({ ...current, ohms: value })
  const setOn = (value: boolean) => setPlay({ ...current, on: value })
  const kind = playgrounds[round]
  const stage: ReactNode =
    round === 'resistor' ? (
      <Lamp ohms={ohms} />
    ) : round === 'reset' ? (
      <Reset pressed={on} />
    ) : round === 'decoupling' ? (
      <Ripple cap={on} />
    ) : round === 'boot0' ? (
      <Boot level={on ? 'low' : 'float'} />
    ) : round === 'led' ? (
      <Lamp flip={!on} drive="blink" />
    ) : round === 'swd' ? (
      <Swd mode="data" />
    ) : round === 'power' ? (
      <Rails all />
    ) : (
      <Brain pick={0} />
    )
  const result = ledCurrent(String(ohms))
  const control =
    kind === 'ohms' ? (
      <div className="slider">
        <div className="between">
          <label htmlFor="ohms">拖动阻值</label>
          <span>
            电流 <output htmlFor="ohms">{result.ok ? result.milliamps.toFixed(2) : '0'}</output> mA
          </span>
        </div>
        <input
          id="ohms"
          type="range"
          aria-valuetext={`${ohms} Ω`}
          min="2"
          max="4"
          step="0.005"
          value={Math.log10(ohms)}
          onChange={(e) => setOhms(Math.round(10 ** e.target.valueAsNumber))}
        />
        <div className="between">
          <small>100 Ω 更亮</small>
          <small>10 kΩ 更暗</small>
        </div>
        {result.ok && result.milliamps > 8 && <small className="caution">{result.message}</small>}
      </div>
    ) : kind === 'press' ? (
      <button
        type="button"
        className="press"
        aria-pressed={on}
        onPointerDown={() => setOn(true)}
        onPointerUp={() => setOn(false)}
        onPointerLeave={() => setOn(false)}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') setOn(true)
        }}
        onKeyUp={() => setOn(false)}
        onBlur={() => setOn(false)}
      >
        按住复位键
      </button>
    ) : kind === 'toggle' ? (
      <fieldset className="toggle">
        <legend className="sr-only">对比两种接法</legend>
        {(round === 'decoupling'
          ? ['拿掉电容', '装上电容']
          : round === 'boot0'
            ? ['让它悬空', '接上 R2']
            : ['反着接', '正着接']
        ).map((text, i) => (
          <button key={text} type="button" aria-pressed={on === !!i} onClick={() => setOn(!!i)}>
            {text}
          </button>
        ))}
      </fieldset>
    ) : null
  return { stage, control }
}
