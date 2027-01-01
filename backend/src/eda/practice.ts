import {cp,mkdir,mkdtemp,readdir,rename,rm,stat,writeFile} from 'node:fs/promises'
import {basename,dirname,join,resolve} from 'node:path'
import template from '../../content/practice.json' with {type:'json'}
import {closeSession,invoke,listSessions,openProject} from './session.ts'
import {openCopyPage,projectInfo} from './scripts.ts'

export function projectName(text:string):string {
  let name=text.replace(/[\\/:*?"<>|\p{Cc}]/gu,'').replace(/\s+/g,' ').replace(/^[ .]+/,'')
  if(/^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(name)) name='_'+name
  return [...name].slice(0,40).join('').replace(/[ .]+$/,'')||'未命名电路'
}

function timestamp(now:Date){
  const [month,day,hour,minute,second] = [now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()]
    .map(n=>String(n).padStart(2,'0'))
  return `${String(now.getFullYear()).padStart(4,'0')}-${month}-${day} ${hour}:${minute}:${second}`
}

export async function createPractice(parentDir:string,name='',now=new Date()):Promise<string> {
  const base=[...projectName(name)],stamp=timestamp(now)
  await mkdir(parentDir,{recursive:true})
  for (let i=1;;i++) {
    const suffix=i===1?'':'-'+i
    const title=base.slice(0,40-suffix.length).join('')+suffix
    const dir=resolve(parentDir,title)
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
    const path=join(dir,title+'.eprj3')
    const project={...JSON.parse(template['project.eprj3']),name:title,created_at:stamp,updated_at:stamp}
    await writeFile(path,JSON.stringify(project,null,2))
    return path
  }
}

export async function backup(path:string,now=new Date(),keep=5):Promise<string>{
  if(!Number.isInteger(keep)||keep<1) throw Error('至少保留一份备份')
  const dir=resolve((await stat(path)).isDirectory()?path:dirname(path))
  const root=join(dirname(dir),'旧版本'),prefix=basename(dir)+' '
  if(root===dir) throw Error('工程目录和备份目录重名')
  await mkdir(root,{recursive:true})
  const name=prefix+timestamp(now).replaceAll(':','.'),target=join(root,name)
  const temp=await mkdtemp(join(root,'.copy-'))
  try{
    await cp(dir,temp,{recursive:true})
    await rename(temp,target)
  }catch(error){
    await rm(temp,{recursive:true,force:true})
    throw error
  }
  // 工程名可能含正则符号，只有紧跟在完整工程名后的时间戳才算本工程的备份。
  const versions=(await readdir(root,{withFileTypes:true})).filter(e=>{
    if(!e.isDirectory()||e.name===name||!e.name.startsWith(prefix)) return false
    const suffix=e.name.slice(prefix.length)
    if(!/^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/.test(suffix)) return false
    const stamp=suffix.replaceAll('.',':')
    return timestamp(new Date(stamp.replace(' ','T')))===stamp
  }).map(e=>e.name).sort().reverse()
  // 系统时钟回拨时也要留下刚复制的这一份。
  for(const old of versions.slice(keep-1)) await rm(join(root,old),{recursive:true,force:true})
  return target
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

// 回到以前画过的工程。窗口还开着就用那个，文件不在了返回空。
export async function reopenPractice(path:string):Promise<Awaited<ReturnType<typeof openPractice>>|null> {
  try{await stat(path)}catch{return null}
  const same=(other:string|null)=>!!other&&resolve(other).toLowerCase()===resolve(path).toLowerCase()
  for(const {sessionId} of (await listSessions()).filter(s=>s.status==='alive'&&!s.headless&&same(s.path))){
    try{
      const project=await invoke<{uuid:string}|null>(sessionId,projectInfo,{},10000)
      const pageId=project?.uuid&&await invoke<string>(sessionId,openCopyPage,{pcb:false})
      if(pageId) return {projectId:project.uuid,pageId,sessionId}
    }catch{
      // 窗口卡住或已经换了工程，重新打开一个。
    }
  }
  return openPractice(path)
}
