import {find,read} from '../pcb/scripts.ts'
import type {RawBoard} from '../pcb/board.ts'

export type EditorStatus = {
  projectId:string|null; projectName:string|null; documentType:number|null
  pageName:string|null; unsaved:boolean; unsavedTabs:string[]
  // 电路板上元件位置和图元编号的摘要，跟随电路板时才有。
  board?:string
}
// board：电路板一有变化就把整块板读回来。wait：没有变化时最多等多久。
export type Watch = {board?:boolean;wait?:number}

// 摘要可能超过 Windows 命令行长度，随代码通过 stdin 传入。
// 用户可能正在拖元件，所以只读当前页，不切换页面，也不动选中的东西。
export const watch = (previous?:EditorStatus,{board=false,wait=10000}:Watch={}) => `
const previous = ${JSON.stringify(previous ?? null)}
const deadline = Date.now()+${wait}
async function look(projectId,docId) {
  ${find}
  if (!pcb?.uuid || pcb.uuid !== docId) return
  const D = eda.pcb_Document
  async function ensure() {
    const now = await eda.dmt_SelectControl.getCurrentDocumentInfo()
    if (now?.uuid !== docId || now.parentProjectUuid !== projectId) throw Error('PCB 页已切换')
  }
  ${read}
  const parts = (await all('Component')).map(p => [id(p),p.getState_X(),p.getState_Y(),p.getState_Rotation(),p.getState_Layer()])
  const ids = []
  for (const key of ['Line','Via','Pour','Polyline']) ids.push(...await eda['pcb_Primitive'+key].getAllPrimitiveId())
  return {mark:JSON.stringify([docId,parts,ids.sort()]),read}
}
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
  let raw
  if (${board} && state.documentType === 3) {
    try {
      const now = await look(project.uuid,doc.uuid)
      if (now && now.mark !== previous?.board) raw = await now.read()
      if (now) state.board = now.mark
    } catch {
      // 正在拖动或切换页面时可能读不全，保留旧摘要，下一轮再读。
      if (previous?.board) state.board = previous.board
    }
  }
  const remaining = deadline-Date.now()
  if (JSON.stringify(state) !== JSON.stringify(previous) || remaining <= 0) return {state,raw}
  await new Promise(resolve => setTimeout(resolve,Math.min(state.board ? 150 : 300,remaining)))
}
`
