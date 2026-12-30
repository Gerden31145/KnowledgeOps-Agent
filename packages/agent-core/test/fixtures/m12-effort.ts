import { bodyTasks, reservedTasks } from './m12-generation-inputs.js'

export const effortTasks = [
  ...reservedTasks.map((task, i) => ({ ...task, label: 'T' + (i + 1) })),
  ...[5, 14, 20, 25, 30].map((n) => ({ ...bodyTasks[n - 1]!, label: 'N' + n })),
]

export const strategies = {
  AL: ['AL'],
  AH: ['AH'],
  E: ['JL', 'CLL'],
  F: ['JH', 'CHL'],
  G: ['JL', 'CLH'],
  H: ['JH', 'CHH'],
} as const

// The first suffix selects body effort. The last selects the current call's effort.
export type Call = (typeof strategies)[keyof typeof strategies][number]
export function effortJob(call: Call) {
  return {
    step: call[0] as 'J' | 'A' | 'C',
    effort: call.endsWith('H') ? ('high' as const) : ('low' as const),
    parent: call.startsWith('C')
      ? call[1] === 'H'
        ? ('JH' as const)
        : ('JL' as const)
      : undefined,
  }
}

export function effortOrder(index: number): Call[] {
  const first: Call[] = ['AL', 'AH', 'JL', 'JH']
  const second: Call[] = ['CLL', 'CLH', 'CHH', 'CHL']
  const rotate = (arr: Call[]) => [...arr.slice(index % 4), ...arr.slice(0, index % 4)]
  return [...rotate(first), ...rotate(second)]
}
