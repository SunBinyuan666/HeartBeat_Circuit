import { dirname, join } from 'node:path'
import { statSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { watchSaves, type SaveEvent } from '../src/eda/save-watcher.ts'
import { invoke } from '../src/eda/session.ts'
import { editAndSave, openCopyPage } from '../src/eda/scripts.ts'
import { option, probe, withCopy } from './lib.ts'

async function manual(dir:string) {
  const seconds = Number(option('seconds') ?? 60)
  if (!Number.isFinite(seconds) || seconds <= 0) throw Error('监听时长无效')
  const events:Array<SaveEvent & {mtimeDelayMs:number|null}> = []
  const watcher = watchSaves(dir,event=>{
    const modified = statSync(join(dir,event.file),{throwIfNoEntry:false})?.mtimeMs
    events.push({...event,mtimeDelayMs:modified ? event.at-Math.floor(modified) : null})
  })
  try {
    await delay(seconds*1000)
    const pass = ['schematic','pcb'].every(kind=>events.some(e=>e.kind===kind &&
      e.mtimeDelayMs !== null && e.mtimeDelayMs >= 0 && e.mtimeDelayMs <= 3000))
    return {pass,details:{mode:'manual',seconds,events}}
  } finally {
    watcher.close()
  }
}

await probe('m0-3','原理图和 PCB 保存监听',async()=>{
  const dir = option('watch')
  if (dir) return manual(dir)
  return withCopy(async (_,id,file)=>{
    const events:SaveEvent[] = []
    const watcher = watchSaves(dirname(file),e=>events.push(e))
    const measurements = []
    try {
      for (const kind of ['schematic','pcb'] as const) {
        const pcb = kind==='pcb'
        const uuid = await invoke<string>(id,openCopyPage,{pcb})
        const {at,saved} = await invoke<{at:number;saved:boolean}>(id,editAndSave,{pcb,uuid})
        const find = ()=>events.find(e=>e.kind===kind && e.contentChanged && e.at>=at)
        while (!find() && Date.now()-at < 3500) await delay(50)
        const event = find()
        measurements.push({kind,saved,at,delayMs:event ? event.at-at : null})
      }
      const pass = measurements.every(m=>m.saved && m.delayMs !== null && m.delayMs<=3000)
      return {pass,details:{measurements,events}}
    } finally {
      watcher.close()
    }
  })
})
