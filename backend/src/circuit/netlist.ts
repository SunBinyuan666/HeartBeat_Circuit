export type Pin = { number: string; name: string; net: string }
export type Component = { designator: string; value: string; model: string; pins: Map<string, Pin> }
export type Connectivity = { components: Map<string, Component>; nets: Map<string, string[]> }

function indexNets(components: Map<string, Component>): Connectivity {
  const nets = new Map<string, string[]>()
  for (const { designator, pins } of components.values()) {
    for (const { number, net } of pins.values()) {
      if (!net) continue
      const members = nets.get(net) ?? []
      members.push(designator + '.' + number)
      nets.set(net, members)
    }
  }
  for (const members of nets.values()) members.sort()
  return { components, nets }
}

type JlcComponent = { props: Record<string, string>; pinInfoMap: Record<string, Pin> }

export function parseJlcNetlist(json: string): Connectivity {
  const raw: Record<string, JlcComponent> = JSON.parse(json).components
  const components = new Map<string, Component>()
  for (const { props, pinInfoMap } of Object.values(raw)) {
    const designator = props.Designator
    if (!designator || components.has(designator)) throw new Error('位号缺失或重复 ' + designator)
    const model = props['Manufacturer Part'] || props.DeviceName || props['Supplier Part'] || ''
    const pins = new Map<string, Pin>()
    for (const { number, name, net } of Object.values(pinInfoMap)) {
      pins.set(number, { number, name, net })
    }
    components.set(designator, { designator, value: props.Value ?? '', model, pins })
  }
  return indexNets(components)
}

export function parseProtel2Netlist(text: string): Connectivity {
  const components = new Map<string, Component>()
  const lines = text.split(/\r?\n/).map(line => line.trim())
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i]
    if (start !== '[' && start !== '(') continue
    const end = lines.indexOf(start === '[' ? ']' : ')', i + 1)
    if (end < 0) throw new Error('Protel2 块未结束，起始行 ' + (i + 1))
    const block = lines.slice(i + 1, end)
    i = end
    if (start === '[') {
      // 空行可能是属性值，必须在划分元件块之后再提取字段。
      const field = (key: string) => {
        const pos = block.indexOf(key)
        return pos < 0 ? '' : block[pos + 1] ?? ''
      }
      const designator = field('DESIGNATOR') || field('Designator')
      if (!designator || components.has(designator)) throw new Error('位号缺失或重复 ' + designator)
      const model = field('Manufacturer Part') || field('PARTTYPE')
      components.set(designator, { designator, value: field('Value'), model, pins: new Map() })
      continue
    }

    const [net, ...members] = block.filter(Boolean)
    if (!net) throw new Error('Protel2 网络名缺失')
    for (const line of members) {
      const match = /^(\S+)-([^\s-]+)(?:\s+(\S+))?/.exec(line)
      const component = match && components.get(match[1]!)
      if (!component) throw new Error('无法解析网络引脚 ' + line)
      const number = match[2]!
      const existing = component.pins.get(number)
      if (existing && existing.net !== net) {
        throw new Error('引脚出现在多个网络 ' + component.designator + '.' + number)
      }
      const label = match[3] ?? ''
      const name = label.startsWith(component.model + '-') ? label.slice(component.model.length + 1) : label
      component.pins.set(number, { number, name, net })
    }
  }
  return indexNets(components)
}

function connectedPins(conn: Connectivity) {
  const result = new Map<string, string>()
  for (const { designator, pins } of conn.components.values()) {
    for (const pin of pins.values()) {
      if (pin.net) result.set(designator + '.' + pin.number, pin.net)
    }
  }
  return result
}

export function compareConnectivity(a: Connectivity, b: Connectivity): string[] {
  const left = connectedPins(a)
  const right = connectedPins(b)
  return [...new Set([...left.keys(), ...right.keys()])].sort()
    .filter(pin => left.get(pin) !== right.get(pin))
    .map(pin => pin + ' ' + (left.get(pin) ?? '未连接') + ' → ' + (right.get(pin) ?? '未连接'))
}

export function hasSeriesResistor(conn: Connectivity, from: string, to: string) {
  const pins = connectedPins(conn)
  const a = pins.get(from)
  const b = pins.get(to)
  // 网表已把导线合并成网络，同网即存在不经过电阻的直接通路。
  const bypassed = !!a && a === b
  const resistors: string[] = []
  if (a && b) {
    for (const { designator, pins } of conn.components.values()) {
      if (!/^R\d/i.test(designator) || pins.size !== 2) continue
      const [x, y] = pins.values()
      if ((x?.net === a && y?.net === b) || (x?.net === b && y?.net === a)) {
        resistors.push(designator)
      }
    }
  }
  const throughResistor = !bypassed && resistors.length > 0
  return { connected: bypassed || throughResistor, throughResistor, bypassed, resistors: resistors.sort() }
}
