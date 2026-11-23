/** Tests for scripts/dsh-superagent-watch with a stubbed service script and a stubbed osascript. */
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

let root: string
const write = (name: string, body: string, mode = 0o644) => writeFileSync(join(root, name), body, { mode })
const read = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : ''
const json = (name: string, value: unknown) => write(name, JSON.stringify(value))
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'watch script '))
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'bin'))
  copyFileSync(join(import.meta.dirname, '..', 'scripts', 'dsh-superagent-watch'), join(root, 'scripts', 'dsh-superagent-watch'))
  // The watchdog runs the service script through the Python interpreter, so the stub is Python too.
  write('scripts/dsh-superagent', `import os, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(root, 'calls.log'), 'a') as handle: handle.write(' '.join(sys.argv[1:]) + '\\n')
which = 'restart' if 'restart' in sys.argv else 'status'
path = os.path.join(root, which + '.json')
sys.stdout.write(open(path).read() if os.path.exists(path) else '{}')
sys.exit(int(open(os.path.join(root, which + '.code')).read().strip()))
`)
  write('bin/osascript', `#!/bin/sh\nprintf '%s\\n' "$@" >> '${root}/notify.log'\n`, 0o755)
  json('status.json', {})
  write('status.code', '0')
  json('restart.json', {})
  write('restart.code', '0')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
function run(): Promise<number> {
  return new Promise(resolve => execFile('python3', [join(root, 'scripts', 'dsh-superagent-watch'), '--profile', 'superagent'],
    { env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, DSH_SUPERAGENT_STATE: join(root, 'state'),
      DSH_SUPERAGENT_WATCH_LOG: join(root, 'watch.log') }, timeout: 20_000 },
    error => resolve(typeof error?.code === 'number' ? error.code : 0)))
}

it('does nothing while the service is healthy', async () => {
  expect(await run()).toBe(0)
  expect(read('calls.log')).toBe('--profile superagent status\n')
  expect(read('notify.log')).toBe('')
})

it('leaves an intentionally stopped service stopped', async () => {
  write('status.code', '1')
  json('status.json', { pids: [], manually_stopped: true })
  expect(await run()).toBe(0)
  expect(read('calls.log')).toBe('--profile superagent status\n')
  expect(read('notify.log')).toBe('')
})

it('restarts a stopped service and stays quiet when the restart succeeds', async () => {
  write('status.code', '1')
  json('status.json', { pids: [], manually_stopped: false })
  expect(await run()).toBe(0)
  expect(read('calls.log')).toBe('--profile superagent status\n--profile superagent --respect-stop restart\n')
  expect(read('notify.log')).toBe('')
  expect(read('watch.log')).toContain('restarted')
})

it('notifies about an error a restart cannot fix, without restarting', async () => {
  write('status.code', '2')
  json('status.json', { errors: { 'github-acme-widgets': 'poll failed' }, manually_stopped: false })
  expect(await run()).toBe(0)
  expect(read('calls.log')).toBe('--profile superagent status\n')
  expect(read('notify.log')).toContain('github-acme-widgets: poll failed')
})

it('notifies when the restart does not recover the service', async () => {
  write('status.code', '1')
  json('status.json', { pids: [], manually_stopped: false })
  write('restart.code', '2')
  json('restart.json', { errors: { 'reply': 'waiting' } })
  expect(await run()).toBe(0)
  expect(read('notify.log')).toContain('restart exited 2: reply: waiting')
})

it('does not repeat the same notification within six hours', async () => {
  write('status.code', '2')
  json('status.json', { errors: { 'github-acme-widgets': 'poll failed' } })
  await run()
  await run()
  expect(read('notify.log').trim().split('\n')).toHaveLength(2)
})
