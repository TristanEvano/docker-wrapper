import { expect, mock, test } from 'claude-code/testing'
import type { ProcessRunResult } from 'claude-code'

// Typed answers and inputs for the engine calls the tests stand in for.
function ran(stdout: string, exitCode = 0, stderr = ''): { value: ProcessRunResult } {
  return { value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } }
}

const BAND = { plugin: 'docker-wrapper', component: 'AbovePrompt', requestId: 'band', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 1 }, view: {} } } as const

test('in a worktree of a compose project, the band shows the stopped services of that project', async ($, on) => {
  const asked: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/projets/acme-app/docker-compose.yml' }))
  on('process.run', (_, e) => {
    asked.push(e.argv.join(' '))
    // The compose file declares three services; two run.
    return ran(e.argv.includes('config') ? 'web\nworker\ndb\n' : 'web\nworker\n', 0, '')
  })
  await $.session.start({ cwd: '/home/dev/projets/acme-app/.claude/worktrees/x', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /docker/ }))?.text).toBe('docker ✗ ')
  expect((await ui.find({ type: 'Button', key: 'start-db' }))?.props.label).toBe('Démarrer db')
  expect(await ui.find({ type: 'Button', key: 'restart-db' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'stop-web' }))?.props.label).toBe('Arrêter web')
  expect(asked.some(line => line.includes('label=com.docker.compose.project=acme-app'))).toBe(true)
  expect(asked).toContain('docker compose -p acme-app config --services')
  await ui.unmount()
})

test('a repository without compose file: docker is never asked and the band stays empty', async ($, on) => {
  const asked: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', () => ({ value: false }))
  on('process.run', (_, e) => {
    asked.push(e.argv.join(' '))
    return ran('/home/dev/other-project\n', 0, '')
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/home/dev/other-project', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  expect(asked).toEqual(['git rev-parse --path-format=absolute --git-common-dir', 'git rev-parse --show-toplevel'])
  await ui.unmount()
})

test('the options set the folder, the compose project and the services', { options: { projectDir: '/srv/app/', composeProject: 'monapp', services: 'web, db' } }, async ($, on) => {
  const asked: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/srv/app/compose.yaml' }))
  on('process.run', (_, e) => {
    asked.push(e.argv.join(' '))
    return ran('web\ndb\n', 0, '')
  })
  await $.session.start({ cwd: '/ailleurs', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /docker/ }))?.text).toBe('docker ✓ ')
  expect((await ui.findAll({ type: 'Text' })).map(one => one.text).filter(one => /^(web|db) $/.test(one))).toEqual(['web ', 'db '])
  expect(asked.some(line => line.includes('label=com.docker.compose.project=monapp'))).toBe(true)
  await ui.unmount()
})

test('before a git commit with a stopped service, a toast warns; the call itself is not wrapped', async ($, on) => {
  const toasts: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/acme-app/compose.yaml' }))
  on('process.run', (_, e) => ran(e.argv[0] === 'git' ? '/home/dev/acme-app\n' : e.argv.includes('config') ? 'web\ndb\n' : 'web\n', 0, ''))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.check', () => ({ decision: 'allow' as const }))
  await $.session.start({ cwd: '/home/dev/acme-app', surface: null, isInteractive: true })
  await $.tool.check({ tool: 'Bash', input: { command: 'ls -la' }, tool_use_id: 'call-1' } as never)
  expect(toasts).toEqual([])
  await $.tool.check({ tool: 'Bash', input: { command: 'git commit -m "x"' }, tool_use_id: 'call-2' } as never)
  expect(toasts).toEqual(['Conteneurs arrêtés (db) : les hooks git qui les utilisent vont échouer'])
})

test('each running service restarts or stops with its own button; a stopped one starts', async ($, on) => {
  const asked: string[] = []
  let running = 'web\ndb\n'
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/acme-app/compose.yaml' }))
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    asked.push(line)
    if (line.includes(' stop db')) running = 'web\n'
    if (line.includes(' up -d db')) running = 'web\ndb\n'
    return ran(e.argv[0] === 'git' ? '/home/dev/acme-app\n' : e.argv.includes('config') ? 'web\ndb\n' : running, 0, '')
  })
  await $.session.start({ cwd: '/home/dev/acme-app', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'restart-web' })
  expect(asked).toContain('docker compose -p acme-app restart web')
  await ui.press({ key: 'stop-db' })
  expect(asked).toContain('docker compose -p acme-app stop db')
  expect((await ui.find({ type: 'Button', key: 'start-db' }))?.props.label).toBe('Démarrer db')
  await ui.press({ key: 'start-db' })
  expect(asked).toContain('docker compose -p acme-app up -d db')
  expect((await ui.find({ type: 'Text', text: /docker/ }))?.text).toBe('docker ✓ ')
  await ui.unmount()
})

test('a listed service the compose file does not declare is told apart, with no button', { options: { services: 'php, build' } }, async ($, on) => {
  const asked: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/acme-app/compose.yaml' }))
  on('process.run', (_, e) => {
    asked.push(e.argv.join(' '))
    if (e.argv[0] === 'git') return ran('/home/dev/acme-app\n')
    // php was renamed frankenphp in the compose file.
    return ran(e.argv.includes('config') ? 'frankenphp\nbuild\n' : 'frankenphp\nbuild\n')
  })
  await $.session.start({ cwd: '/home/dev/acme-app', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /docker/ }))?.text).toBe('docker ✗ ')
  expect((await ui.find({ type: 'Text', text: /absent/ }))?.text).toBe('  ·  php : absent du fichier compose')
  expect(await ui.find({ type: 'Button', key: 'start-php' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'stop-build' }))?.props.label).toBe('Arrêter build')
  await ui.unmount()
})

test("the repository's .git/claude-mods/docker-wrapper.json replaces the options it gives", { options: { services: 'frankenphp, build' } }, async ($, on) => {
  const read: string[] = []
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/acme-app/compose.yaml' }))
  on('fs.read', (_, e) => {
    read.push(e.path)
    return { value: '{"services": "php, build", "other": "x", "composeProject": 3}' }
  })
  on('process.run', (_, e) => {
    if (e.argv.includes('--git-common-dir')) return ran('/home/dev/acme-app/.git\n')
    if (e.argv[0] === 'git') return ran('/home/dev/acme-app\n')
    return ran(e.argv.includes('config') ? 'php\nbuild\n' : 'php\nbuild\n')
  })
  await $.session.start({ cwd: '/home/dev/acme-app', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(read).toEqual(['/home/dev/acme-app/.git/claude-mods/docker-wrapper.json'])
  expect((await ui.find({ type: 'Text', text: /docker/ }))?.text).toBe('docker ✓ ')
  expect(await ui.find({ type: 'Text', text: /absent/ })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'stop-php' }))?.props.label).toBe('Arrêter php')
  await ui.unmount()
})

test('Mettre à jour pulls the watched services, then recreates those whose image changed', async ($, on) => {
  const asked: string[] = []
  const toasts: string[] = []
  let isPullDown = false
  mock.clock(on, { now: 0 })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: e.path === '/home/dev/acme-app/compose.yaml' }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    asked.push(line)
    if (line.includes(' pull ') && isPullDown) return ran('', 1, 'Error response from daemon: unauthorized')
    return ran(e.argv[0] === 'git' ? '/home/dev/acme-app\n' : 'web\ndb\n')
  })
  await $.session.start({ cwd: '/home/dev/acme-app', surface: null, isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'update' }))?.props.label).toBe('Mettre à jour')
  await ui.press({ key: 'update' })
  const compose = () => asked.filter(line => / (pull|up -d) /.test(line))
  expect(compose()).toEqual(['docker compose -p acme-app pull web db', 'docker compose -p acme-app up -d web db'])
  isPullDown = true
  await ui.press({ key: 'update' })
  expect(compose()).toHaveLength(3)
  expect(toasts).toEqual(['docker compose pull a échoué : Error response from daemon: unauthorized'])
  await ui.unmount()
})
