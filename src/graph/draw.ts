export interface LabelData {
  x: number
  y: number
  size: number
  label?: string
  hoverLabel?: string
  color: string
  isNewlyExpanded?: boolean
}

export interface EdgeLabelData {
  key?: string
  label?: string
  size: number
  forceLabel?: boolean
}

export interface EdgeLabelNodeData {
  x: number
  y: number
  size: number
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

export function drawLabel(
  context: CanvasRenderingContext2D,
  data: LabelData,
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

/** The hover/highlight ring's own geometry — the app's design choice, not a fork parity pin (this
 *  module ported nothing; it is the app's original canvas overlay). Named so a lever panel has a
 *  single authority to default against, the same relationship ANTIGRAVITY_LEVER_DEFAULTS has with
 *  mode.ts. Glow and ring are both drawn AT MOST ONCE PER FRAME (GraphView's drawHover — "a hovered
 *  node is one node"), so there is no per-node hot path here to protect. */
export const HIGHLIGHT_GLOW_RADIUS = 7
export const HIGHLIGHT_GLOW_COLOR = 'rgba(245, 158, 11, 0.22)'
export const HIGHLIGHT_RING_OFFSET = 2
export const HIGHLIGHT_RING_WIDTH = 3
export const HIGHLIGHT_RING_COLOR = '#f59e0b'

export interface HighlightGeometry {
  glowRadius: number
  ringOffset: number
  ringWidth: number
}

export const DEFAULT_HIGHLIGHT_GEOMETRY: HighlightGeometry = {
  glowRadius: HIGHLIGHT_GLOW_RADIUS,
  ringOffset: HIGHLIGHT_RING_OFFSET,
  ringWidth: HIGHLIGHT_RING_WIDTH,
}

export function drawNode(
  context: CanvasRenderingContext2D,
  data: LabelData,
  highlighted: boolean,
  highlight: HighlightGeometry = DEFAULT_HIGHLIGHT_GEOMETRY,
) {
  context.save()
  if (highlighted) {
    context.fillStyle = HIGHLIGHT_GLOW_COLOR
    context.beginPath()
    context.arc(data.x, data.y, data.size + highlight.glowRadius, 0, Math.PI * 2)
    context.fill()
  }

  context.fillStyle = data.color
  context.beginPath()
  context.arc(data.x, data.y, data.size, 0, Math.PI * 2)
  context.fill()

  if (highlighted) {
    context.strokeStyle = HIGHLIGHT_RING_COLOR
    context.lineWidth = highlight.ringWidth
    context.beginPath()
    context.arc(data.x, data.y, data.size + highlight.ringOffset, 0, Math.PI * 2)
    context.stroke()
  }
  context.restore()
}

export function drawEdgeLabel(
  context: CanvasRenderingContext2D,
  edgeData: EdgeLabelData,
  sourceData: EdgeLabelNodeData,
  targetData: EdgeLabelNodeData,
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
    drawEdgeLabelBox(context, edgeData.label, labelX, labelY, 96, textColor, backgroundColor)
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

export function drawEdgeLabelBox(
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
