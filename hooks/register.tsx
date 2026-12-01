import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ContainerStatus } from '../types'

const PERIOD_MS = 30_000
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
const WORKTREES = '/.claude/worktrees/'

// Options (plugin.json userConfig), set by register. No services listed: every service of the compose file.
let listedServices: string[] = []
let services: string[] = []
let fixedDir = ''
let fixedProject = ''
// The compose project the session watches; null outside a project with a compose file.
let projectDir: string | null = null
let project = ''

const GIT_WRITE = /\bgit\b[^\n|;&]*\b(commit|push)\b/

const status = atom({ plugin: 'docker-band', key: 'status' } as const, null, {
  shape: 'status-1',
})
const isStarting = atom({ plugin: 'docker-band', key: 'isStarting' } as const, false)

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

export const register: Register = (on, options) => {
  const listed = typeof options.services === 'string' ? options.services.split(',').map(one => one.trim()) : []
  listedServices = listed.filter(one => /^[\w.-]{1,60}$/.test(one))
  fixedDir = typeof options.projectDir === 'string' && options.projectDir.startsWith('/') ? options.projectDir.replace(/\/+$/, '') : ''
  fixedProject = typeof options.composeProject === 'string' && /^[a-z0-9_-]{1,60}$/.test(options.composeProject) ? options.composeProject : ''

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    projectDir = await findProject($, e.cwd)
    if (projectDir === null) {
      return started
    }
    project = fixedProject || composeName(projectDir)
    services = listedServices.length > 0 ? listedServices : await composeServices($, projectDir)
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
    if (projectDir === null || services.length === 0 || e.props.hasSurvey || now === null) {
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
    if (now.stopped.length === 0) {
      return (
        <Box>
          <Text dimColor>docker ✓ {services.join(' · ')}</Text>
        </Box>
      )
    }

    const starting = await read($, isStarting)
    return (
      <Box>
        <Text color="error">docker ✗ arrêtés : {now.stopped.join(', ')} </Text>
        {starting ? (
          <Text dimColor>démarrage…</Text>
        ) : (
          <Button
            key="start"
            label="Démarrer"
            onPress={async () => {
              await update($, isStarting, () => true)
              const run = await $.process
                .run(['docker', 'compose', 'up', '-d', ...now.stopped], {
                  cwd: projectDir ?? undefined,
                  timeoutMs: 180_000,
                })
                .catch(error => ({ exitCode: 1, stdout: '', stderr: String(error) }))
              await update($, isStarting, () => false)
              if (run.exitCode !== 0) {
                $.ui.toast(`docker compose up a échoué : ${clean(run.stderr).trim().split(' ').slice(-12).join(' ')}`)
              }
              await refresh($)
            }}
          />
        )}
      </Box>
    )
  })
}
