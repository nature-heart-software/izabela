export interface WorkAreaInsets {
  top: number
  right: number
  bottom: number
  left: number
}

/** Window geometry Chromium exposes; availLeft/availTop are non-standard. */
export interface WorkAreaSource {
  screenX: number
  screenY: number
  outerWidth: number
  outerHeight: number
  innerWidth: number
  innerHeight: number
  screen: {
    availLeft?: number
    availTop?: number
    availWidth: number
    availHeight: number
  }
}

const noInsets: WorkAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 }

/**
 * CSS-pixel distance from each window edge to the work area (the part of the
 * window's screen the taskbar does not cover). Chromium reports the screen,
 * the window position and its outer size in DIPs but innerWidth/innerHeight in
 * zoomed CSS pixels, so the insets are measured in DIPs and divided by the zoom.
 */
export function getWorkAreaInsets(source: WorkAreaSource): WorkAreaInsets {
  const { screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight } =
    source
  const { availLeft, availTop, availWidth, availHeight } = source.screen ?? {}
  const values = [
    screenX,
    screenY,
    outerWidth,
    outerHeight,
    innerWidth,
    innerHeight,
    availLeft,
    availTop,
    availWidth,
    availHeight,
  ]
  if (!values.every((value) => Number.isFinite(value))) return noInsets
  if (
    outerWidth <= 0 ||
    outerHeight <= 0 ||
    innerWidth <= 0 ||
    innerHeight <= 0
  )
    return noInsets
  const zoomX = outerWidth / innerWidth
  const zoomY = outerHeight / innerHeight
  const inset = (dips: number, zoom: number) => Math.max(0, dips) / zoom
  return {
    top: inset(availTop! - screenY, zoomY),
    right: inset(screenX + outerWidth - (availLeft! + availWidth), zoomX),
    bottom: inset(screenY + outerHeight - (availTop! + availHeight), zoomY),
    left: inset(availLeft! - screenX, zoomX),
  }
}

export type ToastCorner =
  | 'top-start'
  | 'top-end'
  | 'bottom-start'
  | 'bottom-end'

export interface CornerRect {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * Toast corner on the taskbar's edge (the largest work-area inset, bottom when
 * there is none), on the side of the window away from the messenger: the
 * center of the union of `avoid` (the messenger and its open panel). The app
 * is LTR, so start is left and end is right. Without anything to avoid, the
 * toasts take the end of a horizontal taskbar or the bottom of a vertical one.
 */
export function getToastCorner(
  insets: WorkAreaInsets,
  viewport: { width: number; height: number },
  avoid: CornerRect[] = [],
): ToastCorner {
  const edges = (['bottom', 'top', 'right', 'left'] as const).filter(
    (edge) => insets[edge] > 0,
  )
  const edge = edges.reduce<typeof edges[number]>(
    (widest, next) => (insets[next] > insets[widest] ? next : widest),
    edges[0] ?? 'bottom',
  )
  const shown = avoid.filter(
    (rect) => rect.right > rect.left && rect.bottom > rect.top,
  )
  const center = shown.length
    ? {
        x:
          (Math.min(...shown.map((rect) => rect.left)) +
            Math.max(...shown.map((rect) => rect.right))) /
          2,
        y:
          (Math.min(...shown.map((rect) => rect.top)) +
            Math.max(...shown.map((rect) => rect.bottom))) /
          2,
      }
    : undefined
  if (edge === 'bottom' || edge === 'top') {
    const end = !center || center.x < viewport.width / 2
    return `${edge}-${end ? 'end' : 'start'}`
  }
  const bottom = !center || center.y < viewport.height / 2
  return `${bottom ? 'bottom' : 'top'}-${edge === 'right' ? 'end' : 'start'}`
}

/** Whether any non-empty rect of `a` comes within `margin` of any non-empty rect of `b`. */
export function rectsOverlap(a: CornerRect[], b: CornerRect[], margin = 0) {
  const shown = (rect: CornerRect) =>
    rect.right > rect.left && rect.bottom > rect.top
  return a
    .filter(shown)
    .some((first) =>
      b
        .filter(shown)
        .some(
          (second) =>
            first.left < second.right + margin &&
            second.left < first.right + margin &&
            first.top < second.bottom + margin &&
            second.top < first.bottom + margin,
        ),
    )
}
