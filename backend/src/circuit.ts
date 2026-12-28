export type Pin = {id:string; number:string; name:string; x:number; y:number}
export type Part = {
  lcsc?:string
  primitiveId:string; designator:string|null; name:string|null; value:string|null; led:boolean; pins:Pin[]
}
type Wire = {primitiveId:string; net:string|null; points:number[][]}
type Port = Omit<Wire,'points'> & {x:number; y:number}
export type RawCircuit = {projectId:string; pages:{id?:string; parts:Part[]; wires:Wire[]; ports:Port[]}[]}
export type Net = string|null

export function buildCircuit(raw:RawCircuit) {
  const parts = raw.pages.flatMap(p=>p.parts)
  const pages = new Map<string,RawCircuit['pages'][number]>()
  const positions = new Map<string,string>()
  const graph = new Map<string,{id:string; nodes:string[]}[]>()
  const label = (net:string|null) => net && !net.startsWith('$') ? '#'+net.toUpperCase() : ''
  function link(id:string,nodes:string[]) {
    const edge = {id,nodes}
    for (const node of nodes) {
      if (!graph.has(node)) graph.set(node,[])
      graph.get(node)!.push(edge)
    }
  }
  raw.pages.forEach((page,i)=>{
    for (const p of [...page.parts,...page.wires,...page.ports]) pages.set(p.primitiveId,page)
    const at = (x:number,y:number)=>i+':'+x+','+y
    for (const w of page.wires) {
      const nodes = w.points.map(p=>at(p[0]!,p[1]!))
      if (label(w.net)) nodes.push(label(w.net))
      link(w.primitiveId,nodes)
    }
    for (const p of page.ports)
      if (graph.has(at(p.x,p.y)) && label(p.net)) link('',[at(p.x,p.y),label(p.net)])
    for (const p of page.parts) for (const q of p.pins) positions.set(q.id,at(q.x,q.y))
  })
  const groups = new Map<string,string>()
  const labels = new Map<string,string[]>()
  const visited = new Set<object>()
  for (const start of graph.keys()) {
    if (groups.has(start)) continue
    const nodes = new Set([start])
    for (const node of nodes) for (const edge of graph.get(node)!) {
      if (visited.has(edge)) continue
      visited.add(edge)
      for (const next of edge.nodes) nodes.add(next)
    }
    // 取固定标识，避免导线枚举顺序影响复检。
    const sorted = [...nodes].sort()
    const key = sorted[0]!
    labels.set(key,sorted.filter(n=>n.startsWith('#')).map(n=>n.slice(1)))
    for (const node of nodes) groups.set(node,key)
  }
  const net = (pin?:Pin):Net => pin ? groups.get(positions.get(pin.id)!) ?? null : null
  const names = (n:Net)=>n ? labels.get(n) ?? [] : []
  const named = (name:string)=>groups.get(label(name)) ?? null
  const members = new Map<string,Pin[]>()
  for (const p of parts) for (const q of p.pins) {
    const n = net(q)
    if (!n) continue
    if (!members.has(n)) members.set(n,[])
    members.get(n)!.push(q)
  }
  const pins = (n:Net)=>n ? members.get(n) ?? [] : []
  function path(a:Pin|string,b:Pin|string) {
    const point = (p:Pin|string)=>typeof p==='string' ? label(p) : positions.get(p.id)!
    const end = point(b)
    const queue = [{node:point(a),ids:[] as string[]}]
    const seen = new Set<object>()
    while (queue.length) {
      const {node,ids} = queue.shift()!
      if (node===end) return ids
      for (const edge of graph.get(node) ?? []) {
        if (seen.has(edge)) continue
        seen.add(edge)
        for (const next of edge.nodes) {
          // 经过同名标号的跳转没有实体导线，不能让学生删掉两端的引出线。
          const jump = node.startsWith('#') && typeof a!=='string' || next.startsWith('#') && typeof b!=='string'
          if (edge.id) queue.push({node:next,ids:jump ? ids : [...ids,edge.id]})
          else queue.unshift({node:next,ids})
        }
      }
    }
    return []
  }
  const select = (test:(p:Part)=>boolean)=>parts.filter(test)
  return {parts,select,net,names,pins,path,named,pageOf:(id:string)=>pages.get(id)}
}
export type Circuit = ReturnType<typeof buildCircuit>
