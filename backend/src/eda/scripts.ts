export const projectInfo = 'return (await eda.dmt_Project.getCurrentProjectInfo()) ?? null'

export const watchStatus = `
const deadline = Date.now()+10000
for (;;) {
  const project = await eda.dmt_Project.getCurrentProjectInfo()
  const doc = project?.uuid ? await eda.dmt_SelectControl.getCurrentDocumentInfo() : null
  const tabs = []
  function collect(node) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.tabs)) tabs.push(...node.tabs)
    else Object.values(node).forEach(collect)
  }
  collect(await eda.dmt_EditorControl.getSplitScreenTree())
  const unsavedTabs = tabs.filter(tab => tab.isUnSaved === true).map(tab => tab.title)
  const page = doc?.documentType === 1 ? await eda.dmt_Schematic.getCurrentSchematicPageInfo() : null
  const state = {
    projectId:project?.uuid ?? null, projectName:project?.uuid ? project.friendlyName ?? null : null,
    documentType:doc?.documentType ?? null, pageName:page?.name ?? doc?.title ?? doc?.name ?? null,
    unsaved:unsavedTabs.length > 0, unsavedTabs
  }
  const remaining = deadline-Date.now()
  if (JSON.stringify(state) !== __CLI__.args.previous || remaining <= 0) return state
  await new Promise(resolve => setTimeout(resolve,Math.min(300,remaining)))
}
`

export const context = `
const project = await eda.dmt_Project.getCurrentProjectInfo()
if (!project?.uuid) return null
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo()
if (doc && doc.parentProjectUuid !== project.uuid) throw Error('工程已切换')
const info = {projectName:project.friendlyName, projectId:project.uuid,
  documentType:doc?.documentType ?? null, documentId:doc?.uuid ?? null}
if (doc?.documentType === 1) {
  const page = await eda.dmt_Schematic.getCurrentSchematicPageInfo()
  if (page?.uuid !== doc.uuid) throw Error('页面已切换')
  info.pageName = page.name
  info.schematicName = (await eda.dmt_Schematic.getSchematicInfo(page.parentSchematicUuid)).name
}
`

const consistent = `
async function sync() {
  const result = await eda.sch_Document.waitForAllDocsConsistent()
  if (result?.ok === false) throw Error('原理图未同步')
}
`

const unwrap = `
function unwrap(result) {
  if (!result?.ok) throw Error(result?.error?.message || '源数据操作失败')
  return result.value
}
`

const current = context + consistent + `
if (info.documentType !== 1) throw Error('请切换到原理图')
const ctx = {projectId:info.projectId, schematicName:info.schematicName, pageName:info.pageName}
${unwrap}async function ensurePage() {
  await sync()
  const active = await eda.dmt_SelectControl.getCurrentDocumentInfo()
  if (active?.uuid !== info.documentId || active.parentProjectUuid !== info.projectId) throw Error('页面已切换')
}
await ensurePage()
`

// 只用于刚打开的练习工程或探针副本。
export const openCopyPage = consistent + `
const pcb = __CLI__.args.pcb
const deadline = Date.now()+10000
let page
for (;;) {
  const pages = pcb ? await eda.dmt_Pcb.getAllPcbsInfo() : await eda.dmt_Schematic.getAllSchematicPagesInfo()
  page = pages?.[0]
  if (page?.uuid) break
  if (Date.now() >= deadline) throw Error(pcb ? '等待 PCB 列表超时' : '等待原理图页面列表超时')
  await new Promise(resolve => setTimeout(resolve,200))
}
const tab = await eda.dmt_EditorControl.openDocument(page.uuid)
if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(tab))) throw Error('打开文档失败')
if (!pcb) await sync()
return page.uuid
`

const readBoth = `
const jlc = await eda.sch_Netlist.getNetlist()
const protel2 = await eda.sch_Netlist.getNetlist('Protel2')
if (!JSON.parse(jlc).components || !protel2?.trim()) throw Error('网表不完整')
`
export const netlists = current + readBoth + 'return {jlc,protel2}'
export const fingerprint = current + `
const parts = await eda.sch_PrimitiveComponent.getAll(undefined,false)
const wires = await eda.sch_PrimitiveWire.getAll()
await ensurePage()
const byId = (a,b) => a.primitiveId < b.primitiveId ? -1 : a.primitiveId > b.primitiveId ? 1 : 0
return {
  components:parts.filter(p => p.getState_ComponentType() !== 'sheet').map(p => {
    const component = p.getState_Component()
    return {
      primitiveId:p.getState_PrimitiveId(), designator:p.getState_Designator() ?? null,
      x:p.getState_X(), y:p.getState_Y(), rotation:p.getState_Rotation(), mirror:p.getState_Mirror(),
      componentType:p.getState_ComponentType() ?? null, componentUuid:component?.uuid ?? null,
      componentName:component?.name ?? null, name:p.getState_Name() ?? null, net:p.getState_Net() ?? null,
      footprintUuid:p.getState_Footprint()?.uuid ?? null, value:p.getState_OtherProperty()?.Value ?? null
    }
  }).sort(byId),
  wires:wires.map(w => ({
    primitiveId:w.getState_PrimitiveId(), line:w.getState_Line(), net:w.getState_Net()
  })).sort(byId)
}
`

export const drc = `
const original=await eda.dmt_SelectControl.getCurrentDocumentInfo()
if(original?.documentType===3){
  const page=(await eda.dmt_Schematic.getAllSchematicPagesInfo())[0]
  const tab=await eda.dmt_EditorControl.openDocument(page.uuid)
  if(!tab || !await eda.dmt_EditorControl.waitForDocumentReady(tab)) throw Error('打开原理图失败')
  await eda.dmt_EditorControl.activateDocument(tab)
}
` + current + `
const rows = await eda.sch_Drc.check(true,false,true)
const parts = await eda.sch_PrimitiveComponent.getAll(undefined,true)
const names = new Map(parts.map(p => [p.getState_PrimitiveId(),p.getState_Designator()]))
return rows.map(row => ({...row, primitives:row.primitives.map(p => ({
  ...p, designator:p.designator || names.get(p.primitiveId) || null
}))}))
`
export const snapshot = current + `
const parts = await eda.sch_PrimitiveComponent.getAll(undefined,false)
return parts.map(p => ({designator:p.getState_Designator(), x:p.getState_X(),
  y:p.getState_Y(), rotation:p.getState_Rotation()})).filter(p => p.designator)
`

const addComponent = `
const components = eda.sch_SourcePrimitiveComponent
async function addPart(designator,name,x,y,beforeAdd) {
  for (let attempt = 0; ; attempt++) {
    if (beforeAdd) await beforeAdd()
    try {
      return unwrap(await components.add({...ctx,libraryUuid:'0819f05c4eef4c71ace90d822a990e87',
        name,x,y,designator,rotation:0,mirror:false})).primitiveId
    } catch (error) {
      if (attempt >= 8 || !String(error).includes('库列表尚未初始化完成')) throw error
      await new Promise(resolve => setTimeout(resolve,500))
    }
  }
}
`

export const demonstrate = current + addComponent + `
const {designator,deviceName,x,y,nets} = __CLI__.args
async function findDesignator() {
  await ensurePage()
  return Object.values(JSON.parse(await eda.sch_Netlist.getNetlist()).components)
    .filter(p => p.props.Designator?.toUpperCase() === designator.toUpperCase())
}
async function persist() {
  unwrap(await eda.sch_SourceDocument.waitForPersistReady({projectId:ctx.projectId}))
}
let primitiveId
const wires = []
try {
  primitiveId = await addPart(designator,deviceName,x,y,async () => {
    const existing = await findDesignator()
    const pageParts = await eda.sch_PrimitiveComponent.getAll(undefined,false)
    if (existing.length || pageParts.some(p => p.getState_Designator()?.toUpperCase() === designator.toUpperCase()))
      throw Error('位号已存在')
  })
  if (!primitiveId) throw Error('新增元件缺少图元编号')
  const pins = unwrap(await eda.sch_SourcePin.getGeometry({...ctx,primitiveId}))
  if (pins.length !== 2) throw Error('器件引脚数量异常')
  for (const [i,net] of nets.entries()) {
    const pin = pins.find(p => String(p.pinNumber) === String(i+1))
    const [dx,dy] = {left:[-20,0],right:[20,0],top:[0,20],bottom:[0,-20]}[pin.side]
    const wire = unwrap(await eda.sch_SourcePrimitiveWire.add({...ctx,net,
      line:[pin.x,pin.y,pin.x+dx,pin.y+dy]}))
    if (!wire?.primitiveId) throw Error('新增导线缺少图元编号')
    wires.push(wire.primitiveId)
  }
  await persist()
  const parts = await findDesignator()
  if (parts.length !== 1 || nets.some((net,i) => parts[0].pinInfoMap[i+1]?.net !== net))
    throw Error('电阻连接回读不一致')
  return {primitiveId,nets}
} catch (error) {
  if (primitiveId) {
    const failures = []
    for (const id of wires.reverse()) {
      try { unwrap(await eda.sch_SourcePrimitiveWire.remove({...ctx,primitiveId:id})) }
      catch (e) { failures.push(String(e)) }
    }
    try { unwrap(await components.remove({...ctx,primitiveId,withWires:true})) }
    catch (e) { failures.push(String(e)) }
    try { await persist() } catch (e) { failures.push(String(e)) }
    if (failures.length) throw Error(String(error) + '；回滚异常：' + failures.join('、'))
  }
  throw error
}
`

export const saveSchematic = current + `
return await eda.sch_Document.save()
`

export const editAndSave = `
const {pcb,uuid} = __CLI__.args
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo()
if (doc?.uuid !== uuid || doc.documentType !== (pcb ? 3 : 1)) throw Error('保存目标已切换')
const created = pcb
  ? await eda.pcb_PrimitiveLine.create('',1,2000,2000,2300,2000,10)
  : await eda.sch_PrimitiveWire.create([1200,700,1250,700],'M0_SAVE')
if (!created) throw Error('未创建测试线')
const at = Date.now()
const saved = pcb ? await eda.pcb_Document.save(uuid) : await eda.sch_Document.save()
return {at,saved}
`

function timed(script:string) {
  return `
let last = performance.now(), stallMs = 0
const timer = setInterval(() => {
  const now = performance.now()
  stallMs = Math.max(stallMs,now-last-16)
  last = now
},16)
try {
  const start = performance.now()
  const result = await (async () => {
    ${script}
  })()
  if (!result) return null
  const editorMs = performance.now()-start
  await new Promise(resolve => setTimeout(resolve,20))
  return {editorMs,stallMs,...result}
} finally {
  clearInterval(timer)
}
`
}

export const timedRead = timed(netlists)
export const timedFingerprint = timed(fingerprint)

export const createFault = current + addComponent + `
const {kind} = __CLI__.args
if (kind === 'overlap') {
  const pitch = 40
  await addPart('R8','0603WAF6800T5E',900,700)
  await addPart('R9','0603WAF6800T5E',900+pitch,700)
} else if (kind === 'powerShort') {
  unwrap(await components.addNetFlag({...ctx,type:'Power',net:'3V3',x:100,y:400}))
  unwrap(await components.addNetFlag({...ctx,type:'Ground',net:'GND',x:100,y:340}))
  unwrap(await eda.sch_SourcePrimitiveWire.add({...ctx,line:[100,400,100,340]}))
} else {
  throw Error('未知故障类型')
}
await ensurePage()
return true
`

// 不用 getNetlist，它会替学生存盘。也不用画布接口，它们在 PCB 页读不到导线和引脚。
// 这里只取坐标，连通关系在 circuit.ts 里算。
const read = unwrap + `
async function readPages(projectId) {
  const region = {minX:-1e6,minY:-1e6,maxX:1e6,maxY:1e6}
  const pages = []
  const names = new Map()
  for (const info of await eda.dmt_Schematic.getAllSchematicPagesInfo() ?? []) {
    const block = info.titleBlockData ?? {}
    const id = info.parentSchematicUuid
    if (id && !names.has(id)) {
      const name = info.parentSchematicName || (await eda.dmt_Schematic.getSchematicInfo(id))?.name
      names.set(id,name)
    }
    const ctx = {projectId,schematicName:info.parentSchematicName || names.get(id) || block['@Schematic Name']?.value,
      pageName:info.name || block['@Page Name']?.value}
    const page = {id:info.uuid,parts:[],wires:[],ports:[]}
    for (const e of unwrap(await eda.sch_Document.getElementsInRegion({...ctx,region}))) {
      const {primitiveId} = e
      if (e.type === 'Wire') page.wires.push({primitiveId,net:e.net || null,points:e.line})
      else if (e.type === 'NetFlag' || e.type === 'NetPort') page.ports.push({primitiveId,net:e.net || null,x:e.x,y:e.y})
      else if (e.type === 'Component') {
        const c = unwrap(await eda.sch_SourcePrimitiveComponent.get({...ctx,primitiveId}))
        const p = c.properties ?? {}
        page.parts.push({primitiveId,designator:c.designator || null,lcsc:p['Supplier Part'] || undefined,
          name:p['Manufacturer Part'] || c.subPartName || null, value:p.Value || null,
          // LED 的型号名里常常没有 LED 字样，元件库的发光参数更可靠。
          led:!!p['Illumination Color'] || /发光|LED/i.test([p.Description,p['LCSC Part Name']].join(' ')),
          pins:c.pins.map(q => ({id:q.pinId,number:String(q.pinNumber),name:q.pinName ?? '',x:q.x,y:q.y}))})
      }
    }
    pages.push(page)
  }
  if ((await eda.dmt_Project.getCurrentProjectInfo())?.uuid !== projectId) throw Error('工程已切换')
  return {projectId,pages}
}
`
export const readCircuit = read + `
const projectId = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid
if (!projectId) return null
return await readPages(projectId)
`

// 只改画布。一次调用内完成切页、写入和回读，避免网表接口触发保存。
const pageControl = consistent + `
const projectId = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid
if (!projectId) return null
const components = eda.sch_PrimitiveComponent
const wires = eda.sch_PrimitiveWire
async function ensure(pageId,wait=true) {
  if (wait) await sync()
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo()
  if (doc?.uuid!==pageId || doc.documentType!==1 || doc.parentProjectUuid!==projectId ||
    (await eda.dmt_Project.getCurrentProjectInfo())?.uuid!==projectId) throw Error('工程或页面已切换')
}
async function selectPage(pageId,wait=true) {
  const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo()
  if (!pageId) pageId = (await eda.dmt_Schematic.getAllSchematicPagesInfo())?.[0]?.uuid
  if (!pageId) throw Error('找不到原理图页')
  if (doc?.uuid!==pageId || doc.documentType!==1) {
    const tab = await eda.dmt_EditorControl.openDocument(pageId)
    if (!tab || !(await eda.dmt_EditorControl.waitForDocumentReady(tab))) throw Error('打开原理图失败')
    await eda.dmt_EditorControl.activateDocument?.(tab)
  }
  await ensure(pageId,wait)
  return pageId
}
async function readComplete(readLists) {
  for (let retry=0; ; retry++) {
    const lists = await readLists()
    // findIndex 也会检查稀疏数组的空位。漏掉图元会影响位号查重和撤销。
    if (lists.every(list=>Array.isArray(list) && list.findIndex(item=>item==null)===-1)) return lists
    if (retry>=10) throw Error('嘉立创还没准备好，没读全图，请再试一次')
    await new Promise(resolve=>setTimeout(resolve,200))
  }
}
function readCanvas() {
  return readComplete(async()=>[await components.getAll(undefined,false),await wires.getAll()])
}
`

// 同一段几何计算也用于注入嘉立创的脚本，不能引用模块作用域。
export function region(points:number[][]) {
  let left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity
  for (const [x,y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    left=Math.min(left,x!)
    right=Math.max(right,x!)
    top=Math.max(top,y!)
    bottom=Math.min(bottom,y!)
  }
  if (!points.length) return
  const x=(left+right)/2,y=(top+bottom)/2
  const w=Math.max(right-left,180),h=Math.max(top-bottom,108)
  return {left:x-w,right:x+w,top:y+h,bottom:y-h}
}
const viewport = `
async function zoom(points) {
  try {
    const area = (${region})(points)
    if (!area) return false
    const {left,right,top,bottom} = area
    return await eda.dmt_EditorControl.zoomToRegion(left,right,top,bottom)!==false
  } catch { return false }
}
`
export const locate = pageControl + viewport + `
const {primitiveIds,pageId,all} = __CLI__.args
const active = await eda.dmt_SelectControl.getCurrentDocumentInfo()
const page = await selectPage(pageId ?? (active?.documentType===1 ? active.uuid : undefined))
const [pageParts,pageWires] = await readCanvas()
if (all) {
  const coords = []
  for (const p of pageParts) {
    coords.push([p.getState_X(),p.getState_Y()])
    for (const q of await components.getAllPinsByPrimitiveId(p.getState_PrimitiveId()))
      coords.push([q.getState_X(),q.getState_Y()])
  }
  for (const w of pageWires) {
    const line = w.getState_Line().flat()
    for (let i=0;i<line.length;i+=2) coords.push(line.slice(i,i+2))
  }
  await ensure(page,false)
  await eda.sch_SelectControl.clearSelected?.()
  return {located:await zoom(coords)}
}
// 选中列表里的导线会换编号、按拐角拆成几段，还带上网络名标签，所以导线按经过的坐标点核对。
const points = w=>{
  const line = w.getState_Line().flat()
  return line.flatMap((x,i)=>i%2 ? [] : [x+','+line[i+1]])
}
const lines = new Map(pageWires.map(w=>[w.getState_PrimitiveId(),points(w)]))
const live = new Set(pageParts.map(p=>p.getState_PrimitiveId()))
if (!primitiveIds.every(id=>live.has(id) || lines.has(id))) return {located:false,missing:true}
await ensure(page,false)
const selection = eda.sch_SelectControl
await selection.clearSelected?.()
await selection.doSelectPrimitives(primitiveIds)
const bounds = await eda.dmt_EditorControl.zoomToSelectedPrimitives()
const {left,right,top,bottom} = bounds ?? {}
await zoom([[left,top],[right,bottom]])
const [selectionItems] = await readComplete(async()=>[await selection.getAllSelectedPrimitives()])
const selected = selectionItems
  .filter(p=>p.getState_PrimitiveType()!=='Attribute')
  .flatMap(p=>p.getState_PrimitiveType()==='Wire' ? points(p) : p.getState_PrimitiveId())
const wanted = primitiveIds.flatMap(id=>lines.get(id) ?? id)
await ensure(page,false)
return {located:!!bounds && wanted.every(x=>selected.includes(x)) && selected.every(x=>wanted.includes(x))}
`

const canvas = pageControl + read + `
async function snapshot(pageId) {
  const [pageParts,pageWires] = await readCanvas()
  await ensure(pageId,false)
  const parts = pageParts.filter(p=>p.getState_ComponentType?.()!=='sheet').map(p=>{
    const device = p.getState_Device?.() ?? p.getState_Component?.()
    return {id:p.getState_PrimitiveId(),designator:p.getState_Designator(),x:p.getState_X(),y:p.getState_Y(),
      rotation:p.getState_Rotation(),mirror:p.getState_Mirror(),device:{uuid:device?.uuid,libraryUuid:device?.libraryUuid},
      value:p.getState_OtherProperty?.()?.Value ?? null}
  })
  const lines = pageWires.map(w=>({id:w.getState_PrimitiveId(),
    line:w.getState_Line().flat(),net:w.getState_Net() ?? null}))
  return {parts,lines}
}
// 命令行传回的 JSON 对象可能重排字段，按画布属性比较。
function same(a,b) {
  if (a.line) return a.net===b.net && a.line.length===b.line.length && a.line.every((n,i)=>n===b.line[i])
  return a.designator===b.designator && a.x===b.x && a.y===b.y && a.rotation===b.rotation &&
    a.mirror===b.mirror && a.device.uuid===b.device.uuid && a.device.libraryUuid===b.device.libraryUuid &&
    a.value===b.value
}
function changes(pageId,before,after) {
  const absent = (a,b)=>a.filter(x=>!b.some(y=>y.id===x.id))
  const changed = (a,b)=>a.filter(x=>!b.some(y=>y.id===x.id && same(x,y)))
  return {pageId,projectId,added:absent(after.parts,before.parts),removed:absent(before.parts,after.parts),
    before:changed(before.lines,after.lines),after:changed(after.lines,before.lines)}
}
async function remove(api,ids) {
  if (ids.length && await api.delete(ids)===false) throw Error('删除图元失败')
}
async function readPins(id) {
  const [pins] = await readComplete(async()=>[await components.getAllPinsByPrimitiveId(id)])
  return pins.map(q=>({
    number:String(q.getState_PinNumber() ?? ''),name:q.getState_PinName?.() ?? '',
    x:q.getState_X(),y:q.getState_Y()
  }))
}
function samePins(expected,actual,byNumber=false) {
  return expected.length===actual.length && expected.every(q=>actual.some(a=>
    a.number===q.number && (byNumber || a.name===q.name) && a.x===q.x && a.y===q.y))
}
async function put(p) {
  const {uuid,libraryUuid} = p.device
  const part = await components.create({libraryUuid,uuid},p.x,p.y,'',p.rotation,p.mirror,true,true)
  const id = part?.getState_PrimitiveId()
  if (!id) throw Error('放置 '+p.designator+' 失败')
  const props = {designator:p.designator}
  if (p.value!=null && part.getState_OtherProperty?.()?.Value!==p.value) props.otherProperty = {Value:p.value}
  if (await components.modify(id,props)===false) throw Error('设置位号失败')
  return id
}
async function line(points,net) {
  const w = await wires.create(points,net ?? '')
  if (!w) throw Error('画线失败')
  if (net && w.getState_Net?.()!==net && await wires.modify(w.getState_PrimitiveId(),{net})===false)
    throw Error('设置网络名失败')
  return w.getState_PrimitiveId()
}
// 撤销后重建的图元会换编号，更早回合的快照仍用原编号。
const restored = new Map()
const kept = new Set()
function overlaps(a,b) {
  for (let i=0;i<a.length;i+=2) for (let j=0;j<b.length;j+=2)
    if (a[i]===b[j] && a[i+1]===b[j+1]) return true
  return false
}
async function restore(item,now) {
  const {pageId,added,removed,before,after} = item
  const key = id=>pageId+':'+id
  const actual = id=>restored.get(key(id)) ?? id
  const changed = []
  function unchanged(expected,all) {
    const ids = []
    for (const x of expected) {
      const id = actual(x.id)
      const live = all.find(y=>y.id===id)
      if (live && !kept.has(key(id)) && same(x,live)) ids.push(id)
      else {
        // 学生续画后合线可能换号，同一图元跨回合只计一次。
        const edited = live ?? (x.line && all.find(y=>overlaps(y.line,x.line)))
        if (edited) kept.add(key(edited.id))
        if (x.line) changed.push(x)
      }
    }
    return ids
  }
  const wireIds = unchanged(after,now.lines)
  const partIds = unchanged(added,now.parts)
  await remove(wires,wireIds)
  await remove(components,partIds)
  const failures = []
  for (const p of removed) {
    // 替换件被学生改过且还在原处，不能把旧元件压在它上面。
    if (now.parts.some(a=>!partIds.includes(a.id) && (a.designator===p.designator ||
      kept.has(key(a.id)) && a.x===p.x && a.y===p.y))) continue
    try {
      const id = await put(p)
      if (p.pins && !samePins(p.pins,await readPins(id))) throw Error(p.designator+' 恢复后的引脚与原图不一致')
      restored.set(key(p.id),id)
    } catch (error) { failures.push(error) }
  }
  for (const w of before) {
    // 学生改过合并后的线，就不要在它上面再叠一根旧线。
    if (changed.some(x=>x.id===w.id || overlaps(x.line,w.line))) continue
    try {
      restored.set(key(w.id),await line(w.line,w.net))
    } catch (error) { failures.push(error) }
  }
  try { await ensure(pageId) } catch (error) { failures.push(error) }
  if (failures.length) throw failures[0]
}
`

export const draw = `
const startDeadline = Date.now() + __CLI__.args.startTimeoutMs
` + canvas + viewport + `
const {plan} = __CLI__.args
if (projectId!==__CLI__.args.projectId) throw Error('工程已切换')
const pageId = await selectPage(plan.pageId,false)
await zoom([...plan.parts.flatMap(p=>p.pins.map(q=>[q.x,q.y])),...plan.wires.flatMap(w=>w.points)])
const ids = [...new Set(plan.parts.map(p=>p.lcsc))]
const devices = ids.length ? await eda.lib_Device.getByLcscIds(ids) : []
const parts = plan.parts.map(p=>{
  const device = devices.find(d=>d.otherProperty?.['Supplier Part']===p.lcsc)
  if (!device?.uuid || !device.libraryUuid) throw Error('器件库找不到 '+p.lcsc)
  return {...p,device,rotation:0,mirror:false}
})
await ensure(pageId)
const before = await snapshot(pageId)
if (parts.some(p=>before.parts.some(a=>a.designator?.toUpperCase()===p.designator.toUpperCase() &&
  !plan.removeParts.includes(a.id)))) throw Error('位号已存在，请重新检查')
for (const id of plan.removeParts) {
  const p = before.parts.find(p=>p.id===id)
  if (!p?.device.uuid || !p.device.libraryUuid) throw Error('无法还原原元件，请检查后再试')
  // 同一个器件重新放置时也可能换了符号，恢复时必须与原图逐脚核对。
  p.pins = await readPins(id)
}
if (plan.removeParts.length) await ensure(pageId,false)
if (plan.removeWires.some(id=>!before.lines.some(w=>w.id===id))) throw Error('导线已变，请重新检查')
// 截止时间只管首次写入。尚未动图时直接退出，不能进入回滚。
if (Date.now()>=startDeadline) throw Error('嘉立创反应太慢，还没开始画，图没有变')
const layouts = {}
const mismatch = Error('引脚坐标或脚名与计划不一致')
try {
  await remove(wires,plan.removeWires)
  await remove(components,plan.removeParts)
  // 嘉立创并发创建元件会丢图元。逐个放置、设置属性并核对引脚，再放下一颗。
  for (const p of parts) {
    const id = await put(p)
    const pins = await readPins(id)
    if (!samePins(p.pins,pins,/^[RC]/.test(p.designator)))
      layouts[p.lcsc] = pins.map(({number,name,x,y})=>({number,name,dx:x-p.x,dy:y-p.y}))
  }
  if (Object.keys(layouts).length) throw mismatch
  // 只新增导线时还没有写入，无需再次等待同步。
  if (plan.removeWires.length || plan.removeParts.length || parts.length) await ensure(pageId)
  for (const w of plan.wires) await line(w.points.flat(),w.net)
  await ensure(pageId)
  const after = await snapshot(pageId)
  const undo = changes(pageId,before,after)
  if (undo.added.length!==parts.length || undo.removed.length!==plan.removeParts.length ||
      parts.some(p=>!undo.added.some(a=>a.designator===p.designator))) throw Error('元件回读不一致')
  if (plan.removeWires.some(id=>!undo.before.some(w=>w.id===id)) ||
      plan.wires.some(w=>!after.lines.some(a=>a.net===w.net && overlaps(a.line,w.points.flat()))))
    throw Error('导线回读不一致')
  const raw = await readPages(projectId)
  if (!raw.pages.some(p=>p.id===pageId)) throw Error('没有读到示范所在页')
  return {raw,undo}
} catch (error) {
  try {
    await ensure(pageId,false)
    const now = await snapshot(pageId)
    await restore(changes(pageId,before,now),now)
    const back = await snapshot(pageId)
    // 被替换元件的引脚已在 restore 中逐一核对。
    const states = rows=>JSON.stringify(rows.map(({id,pins,...s})=>JSON.stringify(s)).sort())
    if (states(before.parts)!==states(back.parts) || states(before.lines)!==states(back.lines))
      throw Error('画布与原图不一致')
  } catch (failure) {
    throw Error(String(error)+'；恢复不完整：'+String(failure))
  }
  // CLI 只传递异常的文本。恢复并核对成功后，才通过返回值传出布局。
  if (error===mismatch) return {code:'PIN_LAYOUT',layouts}
  throw error
}
`

export const undo = canvas + `
const {items} = __CLI__.args
if (items.some(item=>item.projectId!==projectId)) throw Error('工程已切换')
for (const item of items.reverse()) {
  await selectPage(item.pageId)
  await restore(item,await snapshot(item.pageId))
}
return {raw:await readPages(projectId),kept:kept.size}
`
