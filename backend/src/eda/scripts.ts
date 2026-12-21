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

// 仅供探针新开的副本使用。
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

export const drc = current + `
const rows = await eda.sch_Drc.check(true,false,true)
const parts = await eda.sch_PrimitiveComponent.getAll(undefined,true)
const names = new Map(parts.map(p => [p.getState_PrimitiveId(),p.getState_Designator()]))
return rows.map(row => ({...row, primitives:row.primitives.map(p => ({
  ...p, designator:p.designator || names.get(p.primitiveId) || null
}))}))
`
export const locate = current + `
const {designator} = __CLI__.args
const {primitiveId} = unwrap(await eda.sch_SourcePrimitiveComponent.get({...ctx,designator}))
if (!primitiveId) return false
await ensurePage()
await eda.sch_SelectControl.doSelectPrimitives([primitiveId])
const bounds = await eda.dmt_EditorControl.zoomToSelectedPrimitives()
const ids = await eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId()
return !!bounds && ids.includes(primitiveId)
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
export const readCircuit = `
const projectId = (await eda.dmt_Project.getCurrentProjectInfo())?.uuid
if (!projectId) return null
${unwrap}const region = {minX:-1e6,minY:-1e6,maxX:1e6,maxY:1e6}
const pages = []
for (const info of await eda.dmt_Schematic.getAllSchematicPagesInfo() ?? []) {
  const block = info.titleBlockData ?? {}
  const ctx = {projectId,schematicName:block['@Schematic Name']?.value,pageName:block['@Page Name']?.value}
  const page = {parts:[],wires:[],ports:[]}
  for (const e of unwrap(await eda.sch_Document.getElementsInRegion({...ctx,region}))) {
    const {primitiveId} = e
    if (e.type === 'Wire') page.wires.push({primitiveId,net:e.net || null,points:e.line})
    else if (e.type === 'NetFlag' || e.type === 'NetPort') page.ports.push({primitiveId,net:e.net || null,x:e.x,y:e.y})
    else if (e.type === 'Component') {
      const c = unwrap(await eda.sch_SourcePrimitiveComponent.get({...ctx,primitiveId}))
      const p = c.properties ?? {}
      page.parts.push({primitiveId,designator:c.designator || null,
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
`
