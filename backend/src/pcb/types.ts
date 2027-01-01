export const pcbSteps = ['board','place','route','pour','check','order'] as const
export type PcbStep = typeof pcbSteps[number]
export const pcbActions = ['run','check','next','undo','export','folder','orderCn','orderGlobal'] as const
export type PcbAction = typeof pcbActions[number]
export type BoardView = {
  width:number; height:number; layers:number; outline:boolean
  parts:{ref:string; role:'mcu'|'cap'|'swd'|'key'|'keycap'|'led'|'res'|'boot'|'other'; x:number; y:number; rot:number
    box:[number,number,number,number]
    pads:{number:string; net:string|null; x:number; y:number; w:number; h:number; hole:number|null}[]}[]
  tracks:{net:string; layer:number; x1:number; y1:number; x2:number; y2:number; width:number}[]
  vias:{net:string; x:number; y:number}[]
  pours:{net:string; layer:number}[]
  holes:{x:number; y:number; d:number}[]
  rats:{net:string; x1:number; y1:number; x2:number; y2:number}[]
}
export type PcbIssue = {id:string; title:string; message:string; refs:string[]; soft?:true}
export type PcbState = {
  step:PcbStep; steps:{id:PcbStep; done:boolean}[]
  board:BoardView|null
  working:{step:PcbStep; group:string|null; refs:string[]; index:number; total:number}|null
  issues:PcbIssue[]; message:string; failed:boolean
  measures:{decoupling:{ref:string; mm:number}[]; power:number|null; signal:number|null; tracks:number; vias:number; rats:number}|null
  canRun:boolean; undo:{step:PcbStep}|null
  files:{dir:string; names:string[]; missing:string[]}|null
  ordered:'cn'|'global'|null
}
