import type { State } from '../shared/types'

export type Slot = keyof State['lesson']['sketch']['parts']
export type SymbolName =
  'chip' | 'resistor' | 'capacitor' | 'led' | 'button' | 'header' | 'wire' | 'supply'

// 真实原理图符号，中心在原点。电路图、器件卡片和飞入动画共用。
export function PartSymbol({ name }: { name: SymbolName }) {
  switch (name) {
    case 'chip':
      return (
        <>
          <rect className="body" x="-20" y="-20" width="40" height="40" rx="4" />
          <path d="M-20-10h-7M-20 0h-7M-20 10h-7M20-10h7M20 0h7M20 10h7" />
        </>
      )
    case 'resistor':
      return (
        <>
          <path d="M-28 0h10M18 0h10" />
          <rect className="body" x="-18" y="-7" width="36" height="14" rx="2" />
        </>
      )
    case 'capacitor':
      return <path d="M0-22V-3M0 3V22M-10-3h20M-10 3h20" />
    case 'led':
      return (
        <>
          <path d="M0-20V-9M0 9V20M-10 9h20M15-8l7-5M15 0l7-5" />
          <path className="body bulb" d="M-10-9h20L0 9z" />
        </>
      )
    case 'button':
      return (
        <>
          <path d="M0-22V-10M0 10V22" />
          <path className="lever" d="M0 10L11-9" />
          <circle className="dot" cy="-10" r="2" />
          <circle className="dot" cy="10" r="2" />
        </>
      )
    case 'header':
      return (
        <>
          <rect className="body" x="-22" y="-36" width="44" height="72" rx="4" />
          <circle className="dot" cx="-14" cy="-8" r="2.500" />
          <circle className="dot" cx="-14" cy="8" r="2.500" />
          <circle className="dot" cx="14" cy="-24" r="2.500" />
          <circle className="dot" cx="14" cy="24" r="2.500" />
        </>
      )
    case 'wire':
      return <path d="M-26 10H0V-10H26" />
    case 'supply':
      return <path d="M0 18V-12M-12-12h24" />
  }
}

export function Ground({ x, y }: { x: number; y: number }) {
  return <path d={`M${x - 8} ${y}h16M${x - 5} ${y + 4}h10M${x - 2} ${y + 8}h4`} />
}
