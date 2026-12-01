export type ContainerStatus = {
  checkedAt: number
  stopped: string[]
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'docker-band': { status: Shaped<ContainerStatus | null>; isStarting: boolean }
  }
}
