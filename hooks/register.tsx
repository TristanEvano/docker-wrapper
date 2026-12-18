import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ContainerStatus } from '../types'

const PERIOD_MS = 30_000
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
const WORKTREES = '/.claude/worktrees/'

// Options (plugin.json userConfig), set by register. No services listed: every service of the compose file.
let listedServices: string[] = []
let services: string[] = []
// Listed services the compose file does not declare (a service renamed): shown apart, never started.
let unknown: string[] = []
let fixedDir = ''
let fixedProject = ''
// The compose project the session watches; null outside a project with a compose file.
let projectDir: string | null = null
let project = ''

const OPTIONS = ['services', 'projectDir', 'composeProject']

const GIT_WRITE = /\bgit\b[^\n|;&]*\b(commit|push)\b/

const status = atom({ plugin: 'docker-wrapper', key: 'status' } as const, null, {
  shape: 'status-1',
})
// The action under way on a service (start, restart, stop), one at a time.
const busy = atom({ plugin: 'docker-wrapper', key: 'busy' } as const, null)

type Action = 'start' | 'restart' | 'stop' | 'update'
// The docker compose commands of each action, in turn; update recreates only the containers whose image changed.
const COMPOSE_ARGS: Record<Action, string[][]> = {
  start: [['up', '-d']],
  restart: [['restart']],
  stop: [['stop']],
  update: [['pull'], ['up', '-d']],
}
const BUSY_LABEL: Record<Action, string> = { start: 'démarrage', restart: 'redémarrage', stop: 'arrêt', update: 'mise à jour' }

// Control characters would make the band row refused.
function clean(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
}

async function check($: EngineInterface): Promise<ContainerStatus> {
  const checkedAt = await $.clock.now()
  try {
    const { exitCode, stdout, stderr } = await $.process.run(
      [
        'docker',
        'ps',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.Label "com.docker.compose.service"}}',
      ],
      { timeoutMs: 10_000 },
    )
    if (exitCode !== 0) {
      return { checkedAt, stopped: [], error: clean(stderr).trim().split('\n')[0] || 'docker ps a échoué' }
    }
    const running = new Set(stdout.split('\n').map(line => line.trim()))
    return { checkedAt, stopped: services.filter(name => !running.has(name)), error: null }
  } catch (error) {
    return { checkedAt, stopped: [], error: clean(String(error)) }
  }
}

// The folder holding the compose file: the option, else the main repository of the session's folder
// (a worktree under .claude/worktrees/ belongs to the repository above it).
async function findProject($: EngineInterface, cwd: string): Promise<string | null> {
  const candidates: string[] = []
  if (fixedDir !== '') {
    candidates.push(fixedDir)
  } else if (cwd.includes(WORKTREES)) {
    candidates.push(cwd.slice(0, cwd.indexOf(WORKTREES)))
  } else {
    const top = await $.process
      .run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5_000 })
      .catch(() => null)
    if (top?.exitCode === 0 && top.stdout.trim() !== '') candidates.push(top.stdout.trim())
  }
  for (const dir of candidates) {
    for (const file of COMPOSE_FILES) {
      if (await $.fs.exists(`${dir}/${file}`).catch(() => false)) return dir
    }
  }
  return null
}

// docker compose's default project name: the folder's name, lower-cased, letters, digits, - and _ only.
function composeName(dir: string): string {
  return (dir.split('/').filter(Boolean).pop() ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '')
}

// The services the compose file declares, for a session that lists none (one call at start).
async function composeServices($: EngineInterface, dir: string): Promise<string[]> {
  const run = await $.process
    .run(['docker', 'compose', '-p', project, 'config', '--services'], { cwd: dir, timeoutMs: 10_000 })
    .catch(() => null)
  if (run?.exitCode !== 0) return []
  return run.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(one => /^[\w.-]{1,60}$/.test(one))
}

async function refresh($: EngineInterface): Promise<ContainerStatus> {
  const next = await check($)
  await update($, status, () => next)
  return next
}

// Starts, restarts, stops or updates services of the project, then reads the state again.
async function act($: EngineInterface, action: Action, names: string[]): Promise<void> {
  const dir = projectDir
  if (dir === null || names.length === 0 || (await read($, busy)) !== null) return
  await update($, busy, () => ({ service: names.length === 1 && action !== 'update' ? names[0] : '', action }))
  for (const args of COMPOSE_ARGS[action]) {
    const run = await $.process
      .run(['docker', 'compose', '-p', project, ...args, ...names], { cwd: dir, timeoutMs: action === 'update' ? 600_000 : 180_000 })
      .catch(error => ({ exitCode: 1, stdout: '', stderr: String(error) }))
    if (run.exitCode !== 0) {
      $.ui.toast(`docker compose ${args[0]} a échoué : ${clean(run.stderr).trim().split(' ').slice(-12).join(' ')}`)
      break
    }
  }
  await update($, busy, () => null)
  await refresh($)
}

function useOptions(options: Readonly<Record<string, unknown>>): void {
  const listed = typeof options.services === 'string' ? options.services.split(',').map(one => one.trim()) : []
  listedServices = listed.filter(one => /^[\w.-]{1,60}$/.test(one))
  fixedDir = typeof options.projectDir === 'string' && options.projectDir.startsWith('/') ? options.projectDir.replace(/\/+$/, '') : ''
  fixedProject = typeof options.composeProject === 'string' && /^[a-z0-9_-]{1,60}$/.test(options.composeProject) ? options.composeProject : ''
}

// The options of the session's repository: the global ones, each given as text by its .git/claude-mods/docker-wrapper.json
// (shared by the clone and its worktrees) replaced. No repository, no file, or not a JSON object: the global options.
async function repoOptions($: EngineInterface, cwd: string, options: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>> {
  const common = await $.process
    .run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, timeoutMs: 5_000 })
    .catch(() => null)
  if (common?.exitCode !== 0 || common.stdout.trim() === '') return options
  const file = await $.fs.read(`${common.stdout.trim()}/claude-mods/docker-wrapper.json`).catch(() => null)
  try {
    const parsed: unknown = typeof file === 'string' ? JSON.parse(file) : null
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return options
    const own = Object.entries(parsed).filter(([key, value]) => OPTIONS.includes(key) && typeof value === 'string')
    return { ...options, ...Object.fromEntries(own) }
  } catch {
    return options
  }
}

export const register: Register = (on, options) => {
  useOptions(options)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    useOptions(await repoOptions($, e.cwd, options))
    projectDir = await findProject($, e.cwd)
    if (projectDir === null) {
      return started
    }
    project = fixedProject || composeName(projectDir)
    const declared = await composeServices($, projectDir)
    // Compose file unreadable: the listed services all kept, as before.
    const isKnown = (name: string) => declared.length === 0 || declared.includes(name)
    services = listedServices.length > 0 ? listedServices.filter(isKnown) : declared
    unknown = listedServices.filter(name => !isKnown(name))
    // Awaited: the band is right from the first prompt (docker ps answers in well under a second).
    await refresh($)
    $.clock.every(PERIOD_MS, () => void refresh($))
    return started
  })

  // Before a git commit or push of the session: a check, never a wrap of the call (tool.call or tool.run would turn
  // off the command's live output and its move to the background). Only a real call (tool_use_id), not a query.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const command = (e.input as { command?: unknown } | null)?.command
    if (projectDir !== null && e.tool_use_id !== undefined && typeof command === 'string' && GIT_WRITE.test(command)) {
      const now = await refresh($)
      if (now.stopped.length > 0) {
        $.ui.toast(`Conteneurs arrêtés (${now.stopped.join(', ')}) : les hooks git qui les utilisent vont échouer`)
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, status)
    if (projectDir === null || services.length + unknown.length === 0 || e.props.hasSurvey || now === null) {
      return next(e)
    }
    const { Box, Button, Text } = $.ui.resolve(e)

    if (now.error !== null) {
      return (
        <Box>
          <Text color="warning">docker ? {now.error}</Text>
        </Box>
      )
    }
    const working = await read($, busy)
    const isAllUp = now.stopped.length === 0 && unknown.length === 0
    // A one-glyph control: the glyph drawn, the action and the service named for the pointer and screen readers.
    const control = (key: string, glyph: string, name: string, color: string | undefined, onPress: () => unknown) => (
      <Button key={key} plain dimColor={color === undefined} label={name} onPress={onPress}>
        <Text color={color}>{glyph}</Text>
      </Button>
    )
    return (
      <Box>
        <Text color={isAllUp ? undefined : 'error'} dimColor={isAllUp}>
          {isAllUp ? 'docker ✓ ' : 'docker ✗ '}
        </Text>
        {services.map((service, index) => {
          const isStopped = now.stopped.includes(service)
          const isBusy = working?.service === service
          return (
            <Box key={`service-${service}`}>
              {index > 0 && <Text dimColor>{'  ·  '}</Text>}
              <Text color={isStopped ? 'error' : undefined} dimColor={!isStopped}>
                {service}{' '}
              </Text>
              {isBusy ? (
                <Text dimColor>{BUSY_LABEL[working.action]}…</Text>
              ) : isStopped ? (
                control(`start-${service}`, '▶', `Démarrer ${service}`, 'success', () => act($, 'start', [service]))
              ) : (
                <Box>
                  {control(`restart-${service}`, '↻', `Redémarrer ${service}`, undefined, () => act($, 'restart', [service]))}
                  <Text> </Text>
                  {control(`stop-${service}`, '■', `Arrêter ${service}`, undefined, () => act($, 'stop', [service]))}
                </Box>
              )}
            </Box>
          )
        })}
        {unknown.length > 0 && (
          <Text color="warning">
            {services.length > 0 ? '  ·  ' : ''}
            {unknown.join(', ')} : absent du fichier compose
          </Text>
        )}
        {now.stopped.length > 1 && working === null && (
          <Box marginLeft={2}>
            <Button key="start" label="Démarrer" onPress={() => act($, 'start', now.stopped)} />
          </Box>
        )}
        {working?.action === 'update' ? (
          <Box marginLeft={2}>
            <Text dimColor>{BUSY_LABEL.update}…</Text>
          </Box>
        ) : (
          working === null && (
            <Box marginLeft={2}>
              <Button key="update" label="Mettre à jour" onPress={() => act($, 'update', services)} />
            </Box>
          )
        )}
      </Box>
    )
  })
}
