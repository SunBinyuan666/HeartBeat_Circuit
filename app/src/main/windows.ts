import type { Rectangle } from 'electron'
import koffi from 'koffi'
import { type EdaWindow, parseTitle, pickWindow, roomBounds } from './layout.ts'

const user = koffi.load('user32.dll')
const kernel = koffi.load('kernel32.dll')
const callback = koffi.proto('int __stdcall WindowProc(intptr_t, intptr_t)')
const enumerate = user.func('__stdcall', 'EnumWindows', 'int', [koffi.pointer(callback), 'intptr_t'])
const text = user.func('int __stdcall GetWindowTextW(intptr_t, void *, int)')
const visible = user.func('int __stdcall IsWindowVisible(intptr_t)')
const pidOf = user.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t, void *)')
const open = kernel.func('intptr_t __stdcall OpenProcess(uint32_t, int, uint32_t)')
const query = kernel.func('int __stdcall QueryFullProcessImageNameW(intptr_t, uint32_t, void *, void *)')
const close = kernel.func('int __stdcall CloseHandle(intptr_t)')
const frame = koffi
  .load('dwmapi.dll')
  .func('int __stdcall DwmGetWindowAttribute(intptr_t, uint32_t, void *, uint32_t)')
const rect = user.func('int __stdcall GetWindowRect(intptr_t, void *)')
const restore = user.func('int __stdcall ShowWindow(intptr_t, int)')
const position = user.func(
  'int __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32_t)',
)
export const minimized = user.func('int __stdcall IsIconic(intptr_t)')
const maximized = user.func('int __stdcall IsZoomed(intptr_t)')
export const foreground = user.func('intptr_t __stdcall GetForegroundWindow()')

function edaPath(pid: number) {
  const handle = open(0x1000, 0, pid)
  if (!handle) return
  try {
    const path = Buffer.alloc(65536)
    const length = new Uint32Array([32768])
    if (!query(handle, 0, path, length)) return
    const exe = path.toString('utf16le', 0, length[0] * 2)
    if (/\\lceda-pro\.exe$/i.test(exe)) return exe
  } finally {
    close(handle)
  }
}
let cache = new Map<number, string>()
export function topWindow(current?: number) {
  const found: EdaWindow[] = []
  const seen = new Map<number, string>()
  const buf = Buffer.alloc(4096)
  enumerate((id: number) => {
    if (!visible(id)) return 1
    const len = text(id, buf, 2048)
    if (!len) return 1
    const title = buf.toString('utf16le', 0, len * 2)
    if (!parseTitle(title)) return 1
    const pid = new Uint32Array(1)
    pidOf(id, pid)
    const exe = cache.get(pid[0]) ?? edaPath(pid[0])
    if (exe) {
      seen.set(pid[0], exe)
      found.push({ id, title, exe, minimized: !!minimized(id) })
    }
    return 1
  }, 0)
  cache = seen
  return pickWindow(found, current)
}

export function bounds(id: number, outer = false): Rectangle | null {
  const r = new Int32Array(4)
  if (outer ? !rect(id, r) : frame(id, 9, r, 16) !== 0) return null
  return { x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1] }
}

export function makeRoom(id: number, target: Rectangle) {
  if (topWindow(id)?.id !== id || minimized(id)) return
  if (maximized(id)) restore(id, 9)
  const visibleFrame = bounds(id),
    outer = bounds(id, true)
  if (!visibleFrame || !outer) return
  const r = roomBounds(target, visibleFrame, outer)
  position(id, 0, r.x, r.y, r.width, r.height, 0x14)
}
