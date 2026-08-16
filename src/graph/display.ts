import type { GraphNode } from '../types/graph.ts'
import { isClusterNode, isExpanderNode } from './clusters.ts'

export const AUTO_DISPLAY_COLUMN = '__auto__'

export function getNodeDisplayName(node: GraphNode, displayColumns: Record<string, string>) {
  if (isExpanderNode(node) || isClusterNode(node)) return node.name || node.id

  const selectedColumn = displayColumns[node.label]
  if (selectedColumn && selectedColumn !== AUTO_DISPLAY_COLUMN) {
    const selectedValue = node.properties?.[selectedColumn]
    if (selectedValue?.trim()) return selectedValue
  }

  return node.name || node.id
}

export function getNodeClusterLabel(node: GraphNode, displayColumns: Record<string, string>) {
  const label = node.label.trim()
  const name = getNodeDisplayName(node, displayColumns).trim()
  return !name || name === label ? label : `${label}: ${name}`
}

export function sampleLabels(labels: string[], sampleSize: number) {
  const unique = [...new Set(labels)].filter(Boolean)
  for (let index = unique.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1))
    const value = unique[index]
    unique[index] = unique[swapIndex]
    unique[swapIndex] = value
  }
  return unique.slice(0, sampleSize)
}
