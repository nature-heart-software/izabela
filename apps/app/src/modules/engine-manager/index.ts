import { registerEngineSecrets } from '../../features/session-errors/secrets'

export function createEngineManager<E>() {
  const engines = new Map()

  function registerEngine(id: string, speechEngine: E) {
    engines.set(id, speechEngine)
    // Session errors remove this engine's exact credentials from provider messages.
    const engine = speechEngine as { getCredentials?: () => unknown } | null
    if (typeof engine?.getCredentials === 'function')
      registerEngineSecrets(id, () => engine.getCredentials?.())
    return speechEngine
  }

  function getEngineById(id: string): E | undefined {
    return engines.get(id)
  }

  function getEngines(): E[] {
    return Array.from(engines.values())
  }

  return {
    registerEngine,
    getEngineById,
    getEngines,
  }
}
