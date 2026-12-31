import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import template from '../../content/practice.json' with {type:'json'}
import { closeSession, invoke, openProject } from './session.ts'
import { openCopyPage } from './scripts.ts'

export async function createPractice(parentDir:string,now=new Date()):Promise<string> {
  const [month,day,hour,minute,second] = [now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()]
    .map(n=>String(n).padStart(2,'0'))
  const stamp = `${now.getFullYear()}-${month}-${day} ${hour}:${minute}:${second}`
  const base = `芯动回路练习 ${month}${day}-${hour}${minute}`
  await mkdir(parentDir,{recursive:true})
  for (let i=1;;i++) {
    const name = i===1 ? base : base+'-'+i
    const dir = resolve(parentDir,name)
    try {
      await mkdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code==='EEXIST') continue
      throw error
    }
    for (const [file,data] of Object.entries(template)) {
      if (file==='project.eprj3') continue
      const path = join(dir,file)
      await mkdir(dirname(path),{recursive:true})
      await writeFile(path,data)
    }
    const path = join(dir,name+'.eprj3')
    const project = {...JSON.parse(template['project.eprj3']),name,created_at:stamp,updated_at:stamp}
    await writeFile(path,JSON.stringify(project,null,2))
    return path
  }
}

export async function openPractice(path:string):Promise<{projectId:string;pageId:string;sessionId:string}> {
  const open = () => openProject(path,{headless:false,timeoutMs:60000})
  const late = (error:unknown) => {
    if ((error as {code?:string})?.code!=='PROJECT_TIMEOUT') throw error
  }
  // 嘉立创冷启动或同时开着几个工程时，偶尔要开第二次才加载出来。
  const opened = await open().catch(e=>{late(e);return open()}).catch(e=>{
    late(e)
    throw Error('嘉立创一直没把新工程打开。请看看它有没有弹窗挡着，再重试一次。')
  })
  const {project,sessionId} = opened
  try {
    const pageId = await invoke<string>(sessionId,openCopyPage,{pcb:false})
    if (!pageId) throw Error('未打开原理图')
    return {projectId:project.uuid,pageId,sessionId}
  } catch (error) {
    await closeSession(sessionId,true)
    throw error
  }
}
