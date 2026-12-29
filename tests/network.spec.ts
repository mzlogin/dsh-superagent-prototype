import { expect, it } from 'vitest'
import { CliError, commandError } from '../src/infra/commands.ts'
import { gitNetworkOperation, networkFailure, retryableNetworkFailure, timedOut } from '../src/infra/network.ts'

it('separates transport failures and structured timeouts from deterministic command failures', () => {
  const timedOutByWrapper = commandError({ killed: true, signal: 'SIGTERM', code: null, stderr: '', message: 'hidden argv' }, '/path/gh')
  expect(timedOutByWrapper).toBeInstanceOf(CliError)
  expect(timedOut(timedOutByWrapper)).toBe(true)
  expect(retryableNetworkFailure(timedOutByWrapper)).toBe(true)
  expect((timedOutByWrapper as CliError).message).toBe('gh timed out after 90 s')
  // The wrapper's generic timeout wording is not itself a transport message; the structured flag is what makes it retryable.
  expect(networkFailure('git timed out after 90 s')).toBe(false)
  expect(networkFailure(new CliError('fatal: Failed to connect to github.com port 443', 128))).toBe(true)
  expect(retryableNetworkFailure(new CliError('gh: HTTP 403: Forbidden\n', 403, 1))).toBe(false)
})

it('recognizes network-capable git commands after global options, but not local commands', () => {
  expect(gitNetworkOperation(['clone', 'https://github.com/acme/widgets.git'])).toBe(true)
  expect(gitNetworkOperation(['-C', 'repo', '-c', 'http.lowSpeedLimit=1000', 'fetch', 'origin'])).toBe(true)
  expect(gitNetworkOperation(['-Crepo', 'push', 'origin', 'HEAD'])).toBe(true)
  expect(gitNetworkOperation(['remote', 'update'])).toBe(true)
  expect(gitNetworkOperation(['remote', '-v'])).toBe(false)
  expect(gitNetworkOperation(['archive', '--remote=origin', 'HEAD'])).toBe(true)
  expect(gitNetworkOperation(['archive', 'HEAD'])).toBe(false)
  expect(gitNetworkOperation(['submodule', 'update', '--init'])).toBe(true)
  expect(gitNetworkOperation(['submodule', 'status'])).toBe(false)
  expect(gitNetworkOperation(['lfs', 'pull'])).toBe(true)
  expect(gitNetworkOperation(['lfs', 'ls-files'])).toBe(false)
  expect(gitNetworkOperation(['status'])).toBe(false)
  expect(gitNetworkOperation(['commit', '-m', 'fetch docs'])).toBe(false)
})
