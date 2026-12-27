// 录下练习窗口和面板所在的区域，不录桌面上的其他窗口。单位是物理像素，和 ffmpeg 一致。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import type { ElectronApplication } from 'playwright-core'
import { bounds, topWindow } from '../src/main/windows.ts'

export async function record(app: ElectronApplication, name: string, video: string) {
  const eda = topWindow()
  assert.ok(eda, '找不到练习窗口')
  assert.ok(eda.title.startsWith(`${name} | `), '练习窗口不在最前面')
  const a = bounds(eda.id)
  const b = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return screen.dipToScreenRect(win, win.getBounds())
  })
  assert.ok(a)
  const x = Math.max(0, Math.min(a.x, b.x))
  const y = Math.max(0, Math.min(a.y, b.y))
  const w = (Math.max(a.x + a.width, b.x + b.width) - x) & ~1
  const h = (Math.max(a.y + a.height, b.y + b.height) - y) & ~1
  const recorder = spawn(
    'ffmpeg',
    [
      ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'gdigrab', '-framerate', '12'],
      ...['-offset_x', `${x}`, '-offset_y', `${y}`, '-video_size', `${w}x${h}`, '-i', 'desktop'],
      ...['-vf', 'scale=trunc(iw/4)*2:trunc(ih/4)*2', '-c:v', 'libx264', '-preset', 'ultrafast'],
      ...['-crf', '28', '-pix_fmt', 'yuv420p', video],
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  )
  // 关窗口之前要先停，免得录到桌面。
  return async () => {
    if (recorder.exitCode !== null) return
    const done = new Promise((resolve) => recorder.once('exit', resolve))
    recorder.stdin.end('q')
    await Promise.race([done, delay(10000)])
    if (recorder.exitCode === null) recorder.kill()
  }
}
