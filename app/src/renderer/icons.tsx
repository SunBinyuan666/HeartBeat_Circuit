const paths = {
  settings:
    'M4 8h8M18 8h2M4 16h2M12 16h8M15 5.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5M9 13.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5',
  expand: 'M14 5h5v5M19 5l-6 6M10 19H5v-5M5 19l6-6',
  shrink: 'M19 10h-5V5M14 10l6-6M5 14h5v5M10 14l-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  minimize: 'M5 12h14',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5.500v13l10.500-6.500z',
  stop: 'M7 7h10v10H7z',
  undo: 'M8 7L4 11l4 4M4 11h10a5 5 0 0 1 0 10h-3',
  send: 'M5 12h13M12 6l6 6-6 6',
  next: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  why: 'M9.500 9.500a2.500 2.500 0 1 1 3.600 2.200c-.8.4-1.100.9-1.100 1.800M12 16.800v.2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  auto: 'M12 4l1.800 5.200L19 11l-5.200 1.800L12 18l-1.800-5.200L5 11l5.200-1.800zM19 17v4M17 19h4',
  together:
    'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M3 19c.5-3 2.400-4.500 5-4.500s4.500 1.500 5 4.500M14 14.700c.6-.2 1.300-.2 2-.2 2.600 0 4.500 1.500 5 4.500',
  self: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  done: 'M5 12.500l4.500 4.500L19 7.500',
  alert: 'M12 7v6M12 16.800v.2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18',
  book: 'M5 5h6a1 1 0 0 1 1 1v13a2 2 0 0 0-1-1H5zM19 5h-6a1 1 0 0 0-1 1v13a2 2 0 0 1 1-1h6z',
  hint: 'M9.500 18h5M10.500 21h3M12 3a6 6 0 0 0-3.500 10.900c.7.5 1 1.300 1 2.100h5c0-.8.3-1.600 1-2.100A6 6 0 0 0 12 3',
  look: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M15.500 15.500L20 20',
  retry: 'M19 12a7 7 0 1 1-2.100-5M19 4v4h-4',
  words: 'M4 6h16v10H11l-4 3.500V16H4zM8 11h8',
}
export type IconName = keyof typeof paths

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
