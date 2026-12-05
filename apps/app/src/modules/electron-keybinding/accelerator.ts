// Electron accelerators cannot distinguish left/right modifier keys. Those
// bindings must stay with the native key listener to preserve their meaning.
//
// AltGr must stay there too: on Windows, Electron drops it when registering
// the hotkey, so `AltGr+.` is registered as a bare `.`. When that key is
// pressed, Electron cannot match the incoming hotkey to the registered
// accelerator and aborts the main process.
export function canRegisterElectronShortcut(accelerator: string): boolean {
  const keys = accelerator.split('+')
  const modifier =
    /^(Command|Cmd|Control|Ctrl|CommandOrControl|CmdOrCtrl|Alt|Option|Shift|Super|Meta)$/
  return (
    keys.every(
      (key) =>
        key &&
        key !== 'AltGr' &&
        !/^(Control|Shift|Alt|Meta)(Left|Right)$/.test(key),
    ) && keys.some((key) => !modifier.test(key))
  )
}
