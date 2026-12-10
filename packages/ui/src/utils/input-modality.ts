// Tracks whether the user's latest input was a pointer press or a key press.
// Focus that follows a pointer press (directly, or moved by script, e.g. a
// panel focusing its Close button or restoring its trigger on close) should
// not announce itself the way keyboard navigation does.
let lastInput: 'keyboard' | 'pointer' = 'keyboard'
let installed = false

export function installInputModality() {
  if (installed || typeof document === 'undefined') return
  installed = true
  const options = { capture: true, passive: true }
  document.addEventListener(
    'keydown',
    (event) => {
      // Modifier presses alone (e.g. Ctrl-click) do not navigate.
      if (!['Alt', 'Control', 'Meta', 'Shift'].includes(event.key))
        lastInput = 'keyboard'
    },
    options,
  )
  document.addEventListener(
    'pointerdown',
    () => {
      lastInput = 'pointer'
    },
    options,
  )
}

export function isKeyboardModality() {
  return lastInput === 'keyboard'
}
