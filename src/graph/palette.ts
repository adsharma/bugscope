/**
 * First-encounter color assignment.
 *
 * A palette function hands out a stable color per key: the first time a key is
 * seen it is assigned `colors[<number of keys seen so far> % colors.length]`,
 * and every later call for that key returns the same color. Assignments are
 * never cleared, so the color of a key depends on the order keys were first
 * requested. That order-dependence is deliberate (it matches the behavior the
 * app has always had) and is not a bug to be fixed here.
 */

export const NODE_COLOR_PALETTE: readonly string[] = [
  '#4e79a7',
  '#f28e2c',
  '#e15759',
  '#76b7b2',
  '#59a14f',
  '#edc949',
  '#af7aa1',
  '#ff9da7',
  '#9c755f',
  '#bab0ab',
]

export const EDGE_COLOR_PALETTE: readonly string[] = [
  '#5a9bd5',
  '#e07b39',
  '#d94452',
  '#6cc4a4',
  '#8cc63f',
  '#f0c040',
  '#c47ab6',
  '#ff7f7f',
  '#b8860b',
  '#7b9ea8',
]

export function createFirstEncounterPalette(colors: readonly string[]): (key: string) => string {
  const assigned: Record<string, string> = {}

  return (key: string) => {
    if (!assigned[key]) {
      assigned[key] = colors[Object.keys(assigned).length % colors.length]
    }
    return assigned[key]
  }
}
