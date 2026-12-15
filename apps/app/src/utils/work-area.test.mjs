import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import loadTypescript from '../../../../tests/load-typescript.cjs'

const workAreaModule = loadTypescript(
  fileURLToPath(new URL('./work-area.ts', import.meta.url)),
)
// The loader runs in its own realm; copy results so deepEqual compares values.
const getWorkAreaInsets = (source) => ({
  ...workAreaModule.getWorkAreaInsets(source),
})

// A frameless window covering a display's full bounds, as the messenger does.
function windowOn(bounds, workArea, zoom = 1) {
  return {
    screenX: bounds.x,
    screenY: bounds.y,
    outerWidth: bounds.width,
    outerHeight: bounds.height,
    innerWidth: Math.round(bounds.width / zoom),
    innerHeight: Math.round(bounds.height / zoom),
    screen: {
      availLeft: workArea.x,
      availTop: workArea.y,
      availWidth: workArea.width,
      availHeight: workArea.height,
    },
  }
}
const primary = { x: 0, y: 0, width: 1920, height: 1080 }

test('measures the taskbar on any edge of the primary display', () => {
  const cases = [
    [{ x: 0, y: 0, width: 1920, height: 1032 }, { bottom: 48 }],
    [{ x: 0, y: 48, width: 1920, height: 1032 }, { top: 48 }],
    [{ x: 62, y: 0, width: 1858, height: 1080 }, { left: 62 }],
    [{ x: 0, y: 0, width: 1858, height: 1080 }, { right: 62 }],
    [primary, {}],
  ]
  for (const [workArea, expected] of cases)
    assert.deepEqual(getWorkAreaInsets(windowOn(primary, workArea)), {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      ...expected,
    })
})

test('measures relative to a secondary display at a non-zero, negative origin', () => {
  const bounds = { x: 1920, y: -768, width: 3440, height: 1440 }
  assert.deepEqual(
    getWorkAreaInsets(
      windowOn(bounds, { x: 1920, y: -768, width: 3440, height: 1392 }),
    ),
    { top: 0, right: 0, bottom: 48, left: 0 },
  )
  assert.deepEqual(
    getWorkAreaInsets(
      windowOn(bounds, { x: 1982, y: -768, width: 3378, height: 1440 }),
    ),
    { top: 0, right: 0, bottom: 0, left: 62 },
  )
})

test('converts DIP insets to CSS pixels when the page is zoomed', () => {
  // Chromium keeps screen.* and outer sizes in DIPs; inner sizes shrink with zoom.
  assert.deepEqual(
    getWorkAreaInsets(
      windowOn(primary, { x: 0, y: 0, width: 1920, height: 1032 }, 1.5),
    ),
    { top: 0, right: 0, bottom: 32, left: 0 },
  )
})

test('never returns negative insets when the work area extends past the window', () => {
  assert.deepEqual(
    getWorkAreaInsets(
      windowOn(primary, { x: -100, y: -100, width: 2120, height: 1280 }),
    ),
    { top: 0, right: 0, bottom: 0, left: 0 },
  )
})

test('ignores disjoint stale cross-monitor geometry while a hidden window moves displays', () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 }
  // Stale screenX/outer* from 1920x1080 display 0 mixed with 3440x1440 display 1 avail*.
  assert.deepEqual(
    getWorkAreaInsets({
      screenX: 0,
      screenY: 0,
      outerWidth: 1920,
      outerHeight: 1080,
      innerWidth: 3440,
      innerHeight: 1440,
      screen: { availLeft: 1920, availTop: -768, availWidth: 3440, availHeight: 1440 },
    }),
    none,
  )
  // Reverse: stale display 1 screenX/outer* mixed with display 0 avail*.
  assert.deepEqual(
    getWorkAreaInsets({
      screenX: 1920,
      screenY: -768,
      outerWidth: 3440,
      outerHeight: 1440,
      innerWidth: 1920,
      innerHeight: 1080,
      screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1032 },
    }),
    none,
  )
})

test('falls back to no insets when the geometry is unavailable', () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 }
  const base = windowOn(primary, { x: 0, y: 0, width: 1920, height: 1032 })
  for (const source of [
    { ...base, screen: { ...base.screen, availLeft: undefined } },
    { ...base, screen: { ...base.screen, availHeight: Number.NaN } },
    { ...base, screen: undefined },
    { ...base, innerWidth: 0 },
    { ...base, outerHeight: 0 },
    { ...base, screenX: undefined },
  ])
    assert.deepEqual(getWorkAreaInsets(source), none)
})

test('puts toasts on the taskbar edge, away from the messenger', () => {
  const viewport = { width: 1920, height: 1080 }
  const none = { top: 0, right: 0, bottom: 0, left: 0 }
  const taskbar = (edge) => ({ ...none, [edge]: 48 })
  const leftHalf = { left: 100, top: 700, right: 868, bottom: 900 }
  const rightHalf = { left: 1100, top: 700, right: 1868, bottom: 900 }
  const topHalf = { left: 576, top: 40, right: 1344, bottom: 240 }
  const bottomHalf = { left: 576, top: 800, right: 1344, bottom: 1000 }
  const cases = [
    [taskbar('bottom'), leftHalf, 'bottom-end'],
    [taskbar('bottom'), rightHalf, 'bottom-start'],
    [taskbar('top'), leftHalf, 'top-end'],
    [taskbar('top'), rightHalf, 'top-start'],
    [taskbar('right'), topHalf, 'bottom-end'],
    [taskbar('right'), bottomHalf, 'top-end'],
    [taskbar('left'), topHalf, 'bottom-start'],
    [taskbar('left'), bottomHalf, 'top-start'],
    // Auto-hidden or no taskbar on this display: the bottom edge.
    [none, leftHalf, 'bottom-end'],
    [none, rightHalf, 'bottom-start'],
  ]
  for (const [insets, messenger, corner] of cases)
    assert.equal(
      workAreaModule.getToastCorner(insets, viewport, [messenger]),
      corner,
      JSON.stringify({ insets, messenger }),
    )
})

test('judges the messenger by the center of its union with the open panel', () => {
  const viewport = { width: 1920, height: 1080 }
  const bottom = { top: 0, right: 0, bottom: 48, left: 0 }
  const right = { top: 0, right: 62, bottom: 0, left: 0 }
  // The messenger alone sits left of the midpoint...
  const messenger = { left: 400, top: 800, right: 950, bottom: 1000 }
  assert.equal(
    workAreaModule.getToastCorner(bottom, viewport, [messenger]),
    'bottom-end',
  )
  // ...but its panel opening to the right moves the union's center past it.
  const panel = { left: 950, top: 200, right: 1700, bottom: 800 }
  assert.equal(
    workAreaModule.getToastCorner(bottom, viewport, [messenger, panel]),
    'bottom-start',
  )
  // A panel opening above a low messenger moves the center into the top half.
  const tall = { left: 600, top: 40, right: 1300, bottom: 800 }
  assert.equal(
    workAreaModule.getToastCorner(right, viewport, [messenger]),
    'top-end',
  )
  assert.equal(
    workAreaModule.getToastCorner(right, viewport, [messenger, tall]),
    'bottom-end',
  )
  // A hidden panel (display: none) measures as an empty rect and is ignored.
  const hidden = { left: 0, top: 0, right: 0, bottom: 0 }
  assert.equal(
    workAreaModule.getToastCorner(bottom, viewport, [messenger, hidden]),
    'bottom-end',
  )
})

test('uses the largest inset as the taskbar edge and defaults without a messenger', () => {
  const viewport = { width: 1920, height: 1080 }
  assert.equal(
    workAreaModule.getToastCorner(
      { top: 4, right: 0, bottom: 0, left: 62 },
      viewport,
      [],
    ),
    'bottom-start',
  )
  assert.equal(
    workAreaModule.getToastCorner(
      { top: 0, right: 0, bottom: 0, left: 0 },
      viewport,
    ),
    'bottom-end',
  )
  assert.equal(
    workAreaModule.getToastCorner(
      { top: 48, right: 0, bottom: 0, left: 0 },
      viewport,
    ),
    'top-end',
  )
})

test('detects when the messenger comes within the margin of the toast stack', () => {
  const stack = [{ left: 1524, top: 900, right: 1908, bottom: 1020 }]
  const near = { left: 1000, top: 700, right: 1515, bottom: 950 }
  assert.equal(workAreaModule.rectsOverlap([near], stack), false)
  assert.equal(workAreaModule.rectsOverlap([near], stack, 12), true)
  const over = { left: 1400, top: 800, right: 1800, bottom: 1000 }
  assert.equal(workAreaModule.rectsOverlap([over], stack), true)
  const elsewhere = { left: 100, top: 100, right: 868, bottom: 300 }
  assert.equal(workAreaModule.rectsOverlap([elsewhere], stack, 12), false)
  // Hidden elements and an empty stack never overlap.
  const hidden = { left: 0, top: 0, right: 0, bottom: 0 }
  assert.equal(workAreaModule.rectsOverlap([hidden], [hidden], 12), false)
  assert.equal(workAreaModule.rectsOverlap([over], [], 12), false)
})

test('computes draggable bounds inside the work area by default and full viewport when allowed over taskbar', () => {
  const viewport = { width: 1920, height: 1080 }
  const bottomTaskbar = { top: 0, right: 0, bottom: 48, left: 0 }
  const leftTaskbar = { top: 0, right: 0, bottom: 0, left: 62 }
  const topTaskbar = { top: 48, right: 0, bottom: 0, left: 0 }
  const rightTaskbar = { top: 0, right: 62, bottom: 0, left: 0 }

  assert.deepEqual(
    { ...workAreaModule.getDraggableBounds(viewport, bottomTaskbar, 12) },
    { left: 12, right: 1908, top: 12, bottom: 1020 },
  )
  assert.deepEqual(
    { ...workAreaModule.getDraggableBounds(viewport, bottomTaskbar, 12, true) },
    { left: 12, right: 1908, top: 12, bottom: 1068 },
  )
  assert.deepEqual(
    { ...workAreaModule.getDraggableBounds(viewport, leftTaskbar, 12, false) },
    { left: 74, right: 1908, top: 12, bottom: 1068 },
  )
  assert.deepEqual(
    { ...workAreaModule.getDraggableBounds(viewport, topTaskbar, 12, false) },
    { left: 12, right: 1908, top: 60, bottom: 1068 },
  )
  assert.deepEqual(
    { ...workAreaModule.getDraggableBounds(viewport, rightTaskbar, 12, false) },
    { left: 12, right: 1846, top: 12, bottom: 1068 },
  )
  // Degenerate zero viewport never produces inverted bounds.
  assert.deepEqual(
    {
      ...workAreaModule.getDraggableBounds(
        { width: 0, height: 0 },
        bottomTaskbar,
        12,
        false,
      ),
    },
    { left: 0, right: 0, top: 0, bottom: 0 },
  )
})

test('clamps messenger positions back into draggable bounds without moving valid positions', () => {
  const bounds = { left: 12, right: 1908, top: 12, bottom: 1020 }
  const size = { width: 768, height: 160 }

  assert.deepEqual(
    {
      ...workAreaModule.clampPositionToBounds(
        { x: 576, y: 700 },
        size,
        bounds,
      ),
    },
    { x: 576, y: 700 },
  )
  // Sitting over the taskbar (bottom = 1060 > 1020) clamps up to 1020 - 160 = 860.
  assert.deepEqual(
    {
      ...workAreaModule.clampPositionToBounds(
        { x: 576, y: 900 },
        size,
        bounds,
      ),
    },
    { x: 576, y: 860 },
  )
  // Beyond left/top edges clamps to left/top bounds.
  assert.deepEqual(
    {
      ...workAreaModule.clampPositionToBounds({ x: -20, y: 0 }, size, bounds),
    },
    { x: 12, y: 12 },
  )
  // Beyond right edge clamps to right - width.
  assert.deepEqual(
    {
      ...workAreaModule.clampPositionToBounds(
        { x: 1400, y: 500 },
        size,
        bounds,
      ),
    },
    { x: 1140, y: 500 },
  )
})
