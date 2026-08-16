import type { GraphNode } from '../types/graph.ts'

export interface SigmaLabelData {
  x: number
  y: number
  size: number
  label?: string
  hoverLabel?: string
  color: string
  isNewlyExpanded?: boolean
}

export interface SigmaEdgeLabelData {
  key?: string
  label?: string
  size: number
  forceLabel?: boolean
}

export interface SigmaEdgeLabelNodeData {
  x: number
  y: number
  size: number
}

// Structural stand-ins for the react-force-graph-2d node/link objects, so this module
// does not depend on that package. They mirror App.tsx's ForceGraph* adapter types.
type ForceGraphNodeObject = GraphNode & {
  x?: number
  y?: number
}

type ForceGraphPosition = ForceGraphNodeObject & {
  x: number
  y: number
}

type ForceGraphLinkObject = {
  label: string
  source?: string | number | ForceGraphNodeObject
  target?: string | number | ForceGraphNodeObject
}

export function drawRoundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  context.beginPath()
  context.moveTo(x + radius, y)
  context.lineTo(x + width - radius, y)
  context.quadraticCurveTo(x + width, y, x + width, y + radius)
  context.lineTo(x + width, y + height - radius)
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height)
  context.lineTo(x + radius, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - radius)
  context.lineTo(x, y + radius)
  context.quadraticCurveTo(x, y, x + radius, y)
  context.closePath()
}

export function drawSigmaLabel(
  context: CanvasRenderingContext2D,
  data: SigmaLabelData,
  textColor: string,
  backgroundColor: string,
  strongBackground: boolean,
) {
  if (!data.label) return

  const fontSize = 13
  const paddingX = strongBackground ? 7 : 4
  const paddingY = strongBackground ? 4 : 2

  context.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  context.textBaseline = 'middle'

  const textWidth = context.measureText(data.label).width
  const boxWidth = textWidth + paddingX * 2
  const boxHeight = fontSize + paddingY * 2
  const canvasWidth = context.canvas.width
  const canvasHeight = context.canvas.height
  const margin = 6
  const preferredX = data.x + data.size + 5 - paddingX
  const preferredY = data.y - fontSize / 2 - paddingY
  const boxX = Math.min(Math.max(preferredX, margin), Math.max(margin, canvasWidth - boxWidth - margin))
  const boxY = Math.min(Math.max(preferredY, margin), Math.max(margin, canvasHeight - boxHeight - margin))
  const textX = boxX + paddingX
  const textY = boxY + boxHeight / 2

  context.save()
  context.fillStyle = backgroundColor
  drawRoundedRect(context, boxX, boxY, boxWidth, boxHeight, strongBackground ? 6 : 4)
  context.fill()

  context.fillStyle = textColor
  context.shadowColor = strongBackground ? 'transparent' : backgroundColor
  context.shadowBlur = strongBackground ? 0 : 3
  context.fillText(data.label, textX, textY)
  context.restore()
}

export function drawSigmaNode(
  context: CanvasRenderingContext2D,
  data: SigmaLabelData,
  highlighted: boolean,
) {
  context.save()
  if (highlighted) {
    context.fillStyle = 'rgba(245, 158, 11, 0.22)'
    context.beginPath()
    context.arc(data.x, data.y, data.size + 7, 0, Math.PI * 2)
    context.fill()
  }

  context.fillStyle = data.color
  context.beginPath()
  context.arc(data.x, data.y, data.size, 0, Math.PI * 2)
  context.fill()

  if (highlighted) {
    context.strokeStyle = '#f59e0b'
    context.lineWidth = 3
    context.beginPath()
    context.arc(data.x, data.y, data.size + 2, 0, Math.PI * 2)
    context.stroke()
  }
  context.restore()
}

export function drawSigmaEdgeLabel(
  context: CanvasRenderingContext2D,
  edgeData: SigmaEdgeLabelData,
  sourceData: SigmaEdgeLabelNodeData,
  targetData: SigmaEdgeLabelNodeData,
  hoveredEdgeId: string | null,
  alwaysShow: boolean,
  textColor: string,
  backgroundColor: string,
) {
  if (!alwaysShow && edgeData.key !== hoveredEdgeId) return
  if (!edgeData.label) return

  const dx = targetData.x - sourceData.x
  const dy = targetData.y - sourceData.y
  const distance = Math.hypot(dx, dy)

  if (distance < 1) {
    const loopRadius = sourceData.size + 18
    const labelX = sourceData.x
    const labelY = sourceData.y - loopRadius - 8
    drawSigmaEdgeLabelBox(context, edgeData.label, labelX, labelY, 96, textColor, backgroundColor)
    return
  }

  if (distance < sourceData.size + targetData.size + 18) return

  const fontSize = 11
  const paddingX = 5
  const paddingY = 3
  const unitX = dx / distance
  const unitY = dy / distance
  const startX = sourceData.x + unitX * sourceData.size
  const startY = sourceData.y + unitY * sourceData.size
  const endX = targetData.x - unitX * targetData.size
  const endY = targetData.y - unitY * targetData.size
  const midX = (startX + endX) / 2
  const midY = (startY + endY) / 2
  const availableWidth = Math.max(12, Math.hypot(endX - startX, endY - startY) - 8)

  context.save()
  context.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  context.textBaseline = 'middle'

  let label = edgeData.label
  let textWidth = context.measureText(label).width
  if (textWidth > availableWidth) {
    while (label.length > 1 && context.measureText(`${label}...`).width > availableWidth) {
      label = label.slice(0, -1)
    }
    label = `${label}...`
    textWidth = context.measureText(label).width
  }

  const boxWidth = textWidth + paddingX * 2
  const boxHeight = fontSize + paddingY * 2
  const boxX = midX - boxWidth / 2
  const boxY = midY - boxHeight / 2

  context.fillStyle = backgroundColor
  drawRoundedRect(context, boxX, boxY, boxWidth, boxHeight, 4)
  context.fill()
  context.fillStyle = textColor
  context.fillText(label, boxX + paddingX, midY)
  context.restore()
}

export function drawSigmaEdgeLabelBox(
  context: CanvasRenderingContext2D,
  text: string,
  centerX: number,
  centerY: number,
  maxWidth: number,
  textColor: string,
  backgroundColor: string,
) {
  const fontSize = 11
  const paddingX = 5
  const paddingY = 3

  context.save()
  context.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  context.textBaseline = 'middle'

  let label = text
  let textWidth = context.measureText(label).width
  if (textWidth > maxWidth) {
    while (label.length > 1 && context.measureText(`${label}...`).width > maxWidth) {
      label = label.slice(0, -1)
    }
    label = `${label}...`
    textWidth = context.measureText(label).width
  }

  const boxWidth = textWidth + paddingX * 2
  const boxHeight = fontSize + paddingY * 2
  const boxX = centerX - boxWidth / 2
  const boxY = centerY - boxHeight / 2

  context.fillStyle = backgroundColor
  drawRoundedRect(context, boxX, boxY, boxWidth, boxHeight, 4)
  context.fill()
  context.fillStyle = textColor
  context.fillText(label, boxX + paddingX, centerY)
  context.restore()
}

export function getForceEndpointPosition(endpoint: ForceGraphLinkObject['source']): ForceGraphPosition | null {
  if (!endpoint || typeof endpoint !== 'object') return null
  if (typeof endpoint.x !== 'number' || typeof endpoint.y !== 'number') return null
  return endpoint as ForceGraphPosition
}

export function drawForceSchemaLinkLabel(
  link: ForceGraphLinkObject,
  context: CanvasRenderingContext2D,
  globalScale: number,
  textColor: string,
  backgroundColor: string,
) {
  if (!link.label) return
  const source = getForceEndpointPosition(link.source)
  const target = getForceEndpointPosition(link.target)
  if (!source || !target) return

  const midX = (source.x + target.x) / 2
  const midY = (source.y + target.y) / 2
  const fontSize = Math.max(2.5, 12 / globalScale)
  const paddingX = 5 / globalScale
  const paddingY = 3 / globalScale

  context.save()
  context.font = `600 ${fontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'

  const textWidth = context.measureText(link.label).width
  const boxWidth = textWidth + paddingX * 2
  const boxHeight = fontSize + paddingY * 2
  const boxX = midX - boxWidth / 2
  const boxY = midY - boxHeight / 2

  context.fillStyle = backgroundColor
  drawRoundedRect(context, boxX, boxY, boxWidth, boxHeight, 4 / globalScale)
  context.fill()
  context.fillStyle = textColor
  context.fillText(link.label, midX, midY)
  context.restore()
}
