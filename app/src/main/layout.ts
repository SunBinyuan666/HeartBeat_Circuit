import type { Rectangle } from 'electron'

export function parseTitle(title: string) {
  const match = /^(?:(.+) \| )?嘉立创EDA\(专业版\) - V(\d+\.\d+\.\d+)$/.exec(title)
  return match ? { project: match[1] ?? null, version: match[2] } : null
}

export type EdaWindow = { id: number; title: string; minimized: boolean; exe: string }
// 窗口最小化后会沉到 z 序底部，全都最小化时要留在原来那个，否则会跳到别的嘉立创窗口。
export function pickWindow(windows: EdaWindow[], current?: number): EdaWindow | null {
  return windows.find((w) => !w.minimized) ?? windows.find((w) => w.id === current) ?? windows[0] ?? null
}

export function dock(eda: Rectangle, area: Rectangle, width = 400) {
  const right = eda.x + eda.width
  const limit = area.x + area.width - width
  // 缩放屏上像素和 DIP 互转会差一两个单位，不留余量时腾好位置也会被判为放不下。
  const outside = right <= limit + 4
  const height = Math.min(eda.height, area.height)
  return {
    mode: outside ? 'outside' : 'overlap',
    bounds: {
      x: Math.max(area.x, Math.min(limit, outside ? right : right - width)),
      y: Math.max(area.y, Math.min(eda.y, area.y + area.height - height)),
      width,
      height,
    },
  }
}

export function roomBounds(target: Rectangle, frame: Rectangle, outer: Rectangle) {
  return {
    x: target.x + outer.x - frame.x,
    y: target.y + outer.y - frame.y,
    width: target.width + outer.width - frame.width,
    height: target.height + outer.height - frame.height,
  }
}
