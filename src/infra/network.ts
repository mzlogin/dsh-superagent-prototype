/** Shared classification and transport settings for commands that can fall back to the backup proxy. */

/** Errors from a command's own stderr that name a transport failure a proxy retry may get past. */
export const NETWORK_FAILURE_PATTERN =
  /could not resolve host|failed to connect|connection (timed out|reset|refused)|network is unreachable|operation too slow|tls handshake timeout|proxyconnect|dial tcp|i\/o timeout|no route to host|temporary failure in name resolution|early eof|unexpected disconnect|remote end hung up/i

/** True when an error's text names a transport failure. */
export function networkFailure(error: unknown): boolean {
  return NETWORK_FAILURE_PATTERN.test(error instanceof Error ? error.message : String(error))
}

/** True when a subprocess was stopped by its own time limit or an explicit timeout. */
export function timedOut(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { timedOut?: unknown; code?: unknown; killed?: unknown; signal?: unknown }
  return value.timedOut === true || value.code === 'ETIMEDOUT' || (value.killed === true && value.signal === 'SIGTERM')
}

/** A proxy can help with transport failures and command timeouts; deterministic command errors stay direct. */
export function retryableNetworkFailure(error: unknown): boolean {
  return timedOut(error) || networkFailure(error)
}

/** Environment for one retry through `proxy`; git, gh, curl and most CLIs honour these names. */
export function proxyEnvironment<T extends Record<string, string | undefined>>(environment: T, proxy: string): T {
  return { ...environment, https_proxy: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, HTTP_PROXY: proxy, all_proxy: proxy, ALL_PROXY: proxy }
}

/** Git options that consume the following argument, so the subcommand is found after them. */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source'])
/** Git subcommands that talk to a remote. */
const GIT_NETWORK_COMMANDS = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote', 'send-pack', 'fetch-pack'])

/** True when git arguments name a command that may use the network, skipping global options such as `-C` and `-c`. */
export function gitNetworkOperation(args: readonly string[]): boolean {
  let index = 0
  while (index < args.length && args[index]!.startsWith('-')) {
    const option = args[index]!
    index += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  const command = args[index]
  if (!command) return false
  if (GIT_NETWORK_COMMANDS.has(command)) return true
  const rest = args.slice(index + 1)
  if (command === 'archive') return rest.some(arg => arg === '--remote' || arg.startsWith('--remote='))
  if (command === 'remote') return rest.some(arg => ['update', 'prune', 'show'].includes(arg))
  if (command === 'submodule') return rest.some(arg => ['update', 'add'].includes(arg))
  if (command === 'lfs') return rest.some(arg => ['fetch', 'pull', 'push'].includes(arg))
  return false
}
