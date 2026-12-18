export type ContainerStatus = {
  checkedAt: number
  stopped: string[]
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'docker-wrapper': { status: Shaped<ContainerStatus | null>; busy: { service: string; action: 'start' | 'restart' | 'stop' | 'update' } | null }
  }
}
