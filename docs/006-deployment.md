# 006 Deployment

Use this guide to install, configure and operate dsh-superagent. It covers accounts, startup checks, upgrades and troubleshooting, building on [001 Domain model](001-domain.md) through [005 Panel](005-panel.md).

## What runs

- **A dedicated DeepSeek Harness profile**, called `superagent` in this guide. Create it from the Web profile template. It loads the bundle and serves its panel on `127.0.0.1`. Keep it separate from the profile you work in: the plugin changes process-wide `PATH` and git settings, and its process needs independent restarts and upgrades.
- **An agent GitHub account.** The agent comments, pushes branches and opens pull requests as this account, through a GitHub CLI signed in only as that account.
- **Optional:** a Feishu bot for chat requests.

Plugin configuration holds the state directory and machine limits. Use the panel for everything else: Sources for the repositories and accounts, Policy for allowed lists, and Execution for worker directories and commands. A deployment watches one or more GitHub repositories; each is its own Source instance (see [Several repositories](#several-repositories)).

### Permissions and isolation

The bundle defines `dsh-superagent-worker` for Executors and `dsh-superagent-router` for the main Session. They appear in the DeepSeek Harness preset list but are intended only for dsh-superagent. Do not select them for personal Sessions or disable their configuration rows. The application needs them to create and resume its Sessions.

Opening a blank managed Session in the Web UI can select the profile's default preset. dsh-superagent restores its role-specific preset before the first turn.

Both presets run with `danger-full-access` as the operator's OS user and read messages from subscribed Threads. Account wrappers choose the agent's credentials by default; they do not isolate the process. A worker can execute programs by path and read the operator's home directory. For isolation, use a dedicated OS account containing only the agent's credentials.

## Prerequisites

- Node.js 24.22.3 or a newer 24.x release, or 26.13.1 or newer; pnpm, git 2.32+, Python 3.8+ and tmux
- GitHub CLI (`gh`) 2.48 or later; 2.99 or later to attach images with `--attach` as the prompts instruct. Source CLI fields must point to `gh` or `lark-cli` wrappers; the host relies on their subcommands and output formats.
- One or more repositories on github.com; GitHub Enterprise Server is not supported. The default prepare command clones each repository to `~/src/<name>` on its first Ticket and adds a worktree per Ticket; a custom command must keep one local clone per repository to add worktrees from. Install `git-lfs` if a repository uses Git LFS.
- A model provider configured for DeepSeek Harness. dsh-superagent uses the profile's default model unless the Eval or Execution settings name another.
- For Feishu: `lark-cli` (tested with 1.0.90) and a Feishu or Lark app with a bot

## Accounts

### Agent GitHub account

1. Create a GitHub user account for the agent and give it write access to every repository it watches. A GitHub App cannot be the agent, because dsh-superagent reads the account's notifications.
2. Give it a GitHub CLI that uses only its own credentials:

   ```sh
   mkdir -p ~/.local/bin
   cat > ~/.local/bin/gh-agent <<'EOF'
   #!/bin/sh
   GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
   EOF
   chmod +x ~/.local/bin/gh-agent
   gh-agent auth login
   gh-agent api user --jq .login
   ```

   Sign in as the agent account; the last command prints its login. dsh-superagent reads the login the same way.

### Feishu bot (optional)

1. Create a self-built app with the bot capability. Grant it the permissions to receive message events, read and send chat messages, and read chat members, then publish the app version.
2. Give the bot its own `lark-cli` configuration, restricted to the bot identity, and a wrapper:

   ```sh
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config init --app-id <cli_…> --app-secret-stdin
   LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" lark-cli config strict-mode bot --global
   cat > ~/.local/bin/lark-bot <<'EOF'
   #!/bin/sh
   export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent"
   exec lark-cli "$@"
   EOF
   chmod +x ~/.local/bin/lark-bot
   ```

   The first command reads the app secret from standard input. Use a separate configuration directory: `lark-cli` allows one profile per app id, and your personal configuration may already contain a user login for that app.

   The host refuses a CLI that can act as a user. It reads the app id, Feishu/Lark brand and bot `open_id` from the bot configuration.

   Both configurations share the keychain entry for the app secret. To remove only the bot configuration, delete its directory; do not run `lark-cli config remove`, which would affect the shared secret.

## Install

Run this block once, on a machine that has no `superagent` profile yet:

```sh
npm install -g @deepseek-ai/dsh@0.4.0-rc.1
git clone <this repository> dsh-superagent && cd dsh-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:$PWD"
```

The pinned version above is public; other versions must satisfy `engines.dsh` in `package.json`.

The fourth command creates `~/.dsh/profiles/superagent` from the DeepSeek Harness Web template. The fifth installs this bundle. Set `DSH_HOME` to relocate the default `~/.dsh` directory.


DSH 0.4.0-rc.1 turns Computer Use on by default on macOS and Windows. dsh-superagent does not expose the CUA tools; keep the native provider and its window previews off in a superagent profile by adding this to its `cordis.patch.yml` (or turn off **Computer use** under **Plugins → Built-in plugin settings**):

```yaml
- id: ui-cua
  config:
    enabled: false
```

Run the profile-creation command only for a new installation. If the profile already exists, that command replaces it and deletes its `cordis.patch.yml`, including machine configuration. Do not use it for upgrades.

A profile installed by an earlier, single-repository build is upgraded in place: on its first start the schema 12 migration renames the `github` Source instance to `github-<owner>-<repo>`, and schema 13 replaces the earlier default prepare command with the single-attempt version below while leaving custom commands unchanged. Back up the state directory first (see Upgrade). The panel then lists that repository like any other and can add more.

## Machine configuration

Copy [examples/profile.cordis.patch.yml](../examples/profile.cordis.patch.yml) to `~/.dsh/profiles/superagent/cordis.patch.yml`, replacing that file, and replace every `<placeholder>`. For Feishu, also enable the `dsh-superagent-feishu` entry there. The `webserver` entry sets the panel's port.

| Key | Required | Meaning |
| --- | --- | --- |
| `stateDir` | yes | Absolute path: the database, the lock, the command shims in `worker-bin`, the agent's git configuration and, by default, the Ticket directories in `work`. Back it up before upgrades |
| `promptMaxChars`, `admissionContextMaxPages`, `admissionContextTimeoutMs` | no | The largest saved prompt configuration, and how many Thread pages one assessment reads within what time |
| `backupProxy` | no | One proxy URL (`http(s)://` or `socks5(h)://`) for every repository, tried once when a direct GitHub connection fails; empty means always direct (see [Backup proxy](#backup-proxy)) |

After the first start, edit machine limits in **Settings → Deployment** or the DeepSeek Harness Plugin Manager. Changes apply without restart. `stateDir` cannot be changed there. Invalid values or unknown configuration keys prevent startup; the log identifies the key.

## Start and stop

```sh
scripts/dsh-superagent start
scripts/dsh-superagent status
scripts/dsh-superagent open
scripts/dsh-superagent url
```

`open` prints the running service's launch-token URL and opens it in the default browser, which gives the browser DSH's Web Cookie; `url` only prints the URL. Both read the token from the newest service log, so they stay correct after a restart. Use `--profile` or `--url` for another profile or port.

`start` runs `dsh --profile superagent` in tmux session `dsh-superagent`, or `dsh-<profile>` for another profile. It waits up to one minute for the runtime to become ready or report a setup requirement. On a first run it prints the missing setup information. It refuses duplicate instances, including ones started outside this script.

`stop` and `restart` request graceful shutdown and wait up to five minutes for Executors. They never force-kill the process or touch other tmux sessions.

`status` prints process ids, health and setup problems. For a different profile or port, use `--profile` and `--url`, or set `DSH_SUPERAGENT_PROFILE` and `DSH_SUPERAGENT_URL`.

`status`, `start` and `restart` exit with one of four codes:

| Code | Meaning |
| --- | --- |
| 0 | The service runs normally |
| 1 | It does not run, runs twice, does not answer, or its runtime reports an error; a restart may fix it |
| 2 | It runs, but a part other than the runtime, such as a Source or a Policy sync (`sync:<source id>`), reports an error; a restart does not fix it |
| 3 | It runs and waits for setup; a restart does not fix it |

A Source that is still starting counts as normal operation. So does a Feishu bot that setup could not check.

`status` returns failed parts and their details under `errors`, and setup requirements under `setup`. `start` and `restart` print those problems as lines; they exit 1 if the service never comes up. Only an intentional `stop` pauses automatic recovery.

Each profile stores logs and control files under `.artifacts/`:

- Startup logs: `dsh-superagent-<profile>-<date>-<time>-<pid>.log`, where the pid belongs to the script. The newest 20 are kept.
- Control files: `control/profiles/<profile>/`, containing the stop marker, lock and process id.

Open the URL printed in the log, then choose **Superagent** in the sidebar.

### Health watch

Do not create a scheduled LLM check for the service. Every scheduled delivery starts a model turn that re-reads its
conversation, which costs tokens even when the answer is "nothing to do", and almost every check finds nothing.
Run the local watchdog instead; it makes no model calls.

```sh
scripts/dsh-superagent-watch-install
```

This writes a `launchd` job (`~/Library/LaunchAgents/com.dsh-superagent.watch.<profile>.plist`) that runs
`scripts/dsh-superagent-watch` every five minutes (`--interval` changes that, `--profile` picks another profile).
Each run:

- stays silent when `status` exits 0;
- runs `--respect-stop restart` when `status` exits 1, so a service that was never started comes back, while an
  intentional `stop` (the marker `manually_stopped`) stays stopped;
- leaves a service that exits 2 or 3 alone and posts a macOS notification with the failing parts or the setup
  requirement (`osascript`), because a restart does not fix those.

The same message is not repeated within six hours. The log is `~/Library/Logs/dsh-superagent-watch.log`, and
`.artifacts/` still holds the service's own startup logs. Remove the job with
`scripts/dsh-superagent-watch-install --uninstall`.

On a system without `launchd`, call the same script from `cron`:

```cron
*/5 * * * * cd <checkout> && python3 scripts/dsh-superagent-watch --profile superagent
```

## Settings

Setup must succeed before polling or work starts. Overview lists missing requirements and links to their settings. A settings change runs setup again. If you fix something outside the application, such as CLI authentication, choose **Check again**.

1. **Sources.** Set the GitHub repository (`owner/name`) and agent CLI, for example `/home/me/.local/bin/gh-agent`. Requests normally arrive through the agent account's notifications. A new Issue or comment mentioning the account arrives on the next poll; adding a mention by editing an existing Issue body does not. Post a new comment instead. For Feishu, set the bot CLI, chats, each chat's receive-all or mentions-only mode, and whether to receive direct messages.
2. **Policy.** The two example rules can be edited or removed. Under **On each Source**, add the GitHub accounts and Feishu users who may ask for work; until a list has someone, no request can become a Ticket. With Feishu, a chat can be chosen to sync the list from, at startup and on **Sync now**.
3. **Execution.** The directory root and a prepare command. The default command checks each repository out to the Ticket's directory from a clone at `~/src/<name>`, cloning each one on the first Ticket that needs it:

   ```sh
   repo="$HOME/src/${DSH_SUPERAGENT_GITHUB_REPOSITORY#*/}"
   if [ ! -d "$repo/.git" ]; then
     mkdir -p "$(dirname "$repo")"
     lock="$repo.clone"; partial="$repo.dsh-clone"; n=0
     while ! mkdir "$lock" 2>/dev/null; do
       n=$((n + 1))
       [ "$n" -lt 60 ] || { echo "Another clone of $DSH_SUPERAGENT_GITHUB_REPOSITORY is still running" >&2; exit 1; }
       sleep 2
     done
     cleanup() { rm -rf "$partial"; rmdir "$lock" 2>/dev/null; }
     trap cleanup EXIT; trap 'exit 1' HUP INT TERM
     if [ -e "$repo" ]; then echo "$repo exists but is not a complete git clone; move it or choose another path" >&2; exit 1; fi
     rm -rf "$partial"
     git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 clone "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" "$partial" || exit 1
     mv "$partial" "$repo"
     rmdir "$lock"; trap - EXIT
   fi
   git -C "$repo" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 fetch --no-tags "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" "${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET" || exit 1
   git -C "$repo" worktree add -b "agent/$DSH_SUPERAGENT_NAME" "$DSH_SUPERAGENT_DIR" "refs/dsh-superagent/$DSH_SUPERAGENT_TICKET"
   ```

   The command makes one clone and one fetch attempt. The Executor owns retries, so it can switch the whole command to the backup proxy once without multiplying retries outside it. A clone lock still keeps two Tickets for a new repository from cloning it twice; the clone goes to a partial directory and is moved into place only on success.

   It names no repository, so adding a Source needs no edit here. A team whose clones live elsewhere writes its own command that picks the clone by `DSH_SUPERAGENT_GITHUB_REPOSITORY`, such as a `case` with one branch per repository; the panel marks the repositories the text does not name. An empty command gives each Ticket an empty directory. List personal CLIs, such as one signed in to your own account, as blocked commands.

4. **Prompts.** Set the team sections: the GitHub disclosure line, review bots, the commit author and the auto-merge condition.

### Verification in each repository

The Delivery requirements decide which evidence a change needs. A repository adds its app-specific commands, representative states and exceptions in a `## Verification` section of its `AGENTS.md`, which Executors already read:

```md
## Verification
App type: iOS
Default: behavior-first (after-only for new behavior; before/after for a visual regression)
Build/test: `xcodebuild …`; `…`
UI capture: simulator or device commands; representative states, viewport and theme
Visual acceptance: before/after only for a visual regression or when the issue asks
```

Keep it short: how to build and test, how to capture the app, which states matter, and what counts as UI for this repository.

### Backup proxy

Set one backup proxy for the whole deployment in **Settings → Deployment → Network**, such as
`http://127.0.0.1:7890` or `socks5h://127.0.0.1:1080`; the plugin configuration key is `backupProxy`. Direct
connections stay the default: when an operation fails on the network, the same operation is retried once through the proxy.
Setup probes and superagent's own commands also retry a timeout. This covers the setup probes, superagent's own `gh` calls
(polling, replies, assessments), the prepare command of any Ticket, and the worker shims for `gh` and network-capable `git`
commands. Deterministic failures such as HTTP 401/403/404 or a missing repository are not retried. Leave the proxy empty to always connect directly.

The prepare command has a 10-minute overall budget. While a backup proxy is configured, its direct attempt gets at most 4 minutes,
leaving the rest for the proxy retry; without a proxy it may use the full budget and retry once directly after a transport failure.
Worker `gh` calls and network git commands such as clone, fetch, pull, push, ls-remote, remote update, submodule update, and lfs
fetch/pull/push retry once through the proxy after a transport failure. Local git commands skip that wrapper.

The prepare command receives the address as `DSH_SUPERAGENT_GITHUB_PROXY`, so a command that talks to GitHub through
something else than git or gh can use it too (`https_proxy="$DSH_SUPERAGENT_GITHUB_PROXY"`); the automatic retry
already sets the standard `https_proxy`, `http_proxy` and `all_proxy` variables for its second attempt.

### Several repositories

Every GitHub repository is a Source instance with its own instance id, `github-<owner>-<repo>` (lowercase; anything else becomes `-`, at most 64 characters). A profile that watched one repository before the multi-repository build migrates that instance on its first start: its settings, Policy, Threads, Triggers, Tickets, Outbox and read cursors are renamed in one transaction. Stored settings versions keep the old id. Back up the state directory before upgrading.

- **Add** a repository with **Add repository** at the bottom of Sources: enter `owner/name`. The agent CLI is copied from the first GitHub instance. The id is derived from the name; adding the same repository twice is refused.
- **Remove** one with **Remove** on its card. Its settings and Policy part go away; its Threads, Tickets and Sessions stay, and it stops polling.
- Each instance has its own allowed list, read cursors, Threads (`<instance id>:<number>`) and health entry (`<instance id>`), so two repositories never share an id.
- Setup checks every repository on its own. A repository the agent cannot push to records a problem on that instance only: its Source pauses while the others keep polling (`setup.problems` in `GET state`).

### Management API

The panel uses a local HTTP API that agents can also call. `SETUP.md` uses it to save settings, and the service script reads `GET state`.

Send requests to `http://127.0.0.1:<port>/orchestrator/api/` with `x-orchestrator-request: 1`. The host must be `127.0.0.1:<port>` or `localhost:<port>`. Missing headers or an `Origin` from another site receive 403.

API saves have the panel's permissions. They can change execution environment and setup account fields, unlike saves made through the main Session's tools.

Agents may rely on these routes and fields. The other routes in `src/app/api.ts` serve the panel and change with it.

| Request | Answer |
| --- | --- |
| `GET state` | What every page reads: `setup`, with `problem` and `feishuProblem`, each `null` or a setup problem with `place`, `code`, `values` and `detail`, and `accounts` once setup resolved them; `health`, an entry per part, below, with `state` (`starting`, `ready`, `paused` or `error`), `detail` and `at`; `load`, the Executor Sessions `running`, the Tickets `queued` and `maxWorkers`; `paused`; and `masterId` |
| `GET settings` | `blocks`: `policy`, `eval` and `executor`, each with its `value` and its `revision`; `sources`: the Source instances, each with `id`, `kind`, `installed`, its block's `value`, `{"enabled": …, "config": {…}}`, and `revision`, its kind's form, and its setup `problem` when it has one; `policyVersion`; and `environment`, the execution environment's `root` and `variables` |
| `GET sources` | Each Source's status: `state` (`missing`, `off`, `error`, `setup`, `starting`, `paused` or `ready`), the `health` of its parts, its setup `problem`, the last day's `stats`, the Triggers it `filtered` in that day, and the messages it `dropped` in that day, newest drop first, each with its `channel`, `preview`, `ticket` (`id` and `title`) when it was for one, its `thread` when the store has it, and `dropped.at` and `dropped.reason`, `channelGone` or `channelIgnored` |
| `PUT settings/<block>` with `{"value": …, "revision": n}` | Saves one block: `saved`, the block's new `revision`, `policy_changed` and `restarting`. `value` is the whole block, as `GET settings` holds it; a missing key takes its default |
| `POST executor/pause` with `{"paused": true}` or `false` | Pauses or resumes processing: `paused` |
| `POST setup/check` | Runs setup again by restarting dsh-superagent: `restarting: true`. Refused when setup has nothing to fix |
| `POST policy-sync/<source id>` | Syncs that Source's allowed list now: `policy`, the Source's part as saved |
| `GET prompts`, `PUT prompts` with `{"config", "baseRevision"}` | Reads the prompt configuration: `current`, with its `revision` and `config`, `defaults`, `sections`, the team sections in the order Sessions read them, `skillName`, the pattern of a team skill's name, `builtin`, the names a team skill cannot take, and `skillPrefix`, which Sessions load a skill's name under. Or saves it: the new `revision` |
| `POST tickets/<id>/retry`, `POST tickets/<id>/stop` | Retries or stops a Ticket, as the panel does |

Health entries are grouped by responsibility:

| Entry | Reports |
| --- | --- |
| `runtime` | The application itself |
| `models` | Sessions waiting on a model-budget retry |
| `evals` | Unavailable Evals from the last hour with no later judgement or dismissal |
| `assessment`, `launch`, `delivery`, `relay`, `notice`, `reply` | Stored work described in [003 Execution](003-execution.md); delivery counts waiting work, while reply covers Channel messages |
| `worker` | Executor Session event handling; appears after its first failure |
| `github`, `feishu`, `history` | Source polling, events and history recovery |
| `sync:<source id>` | Allowed-list synchronization |

A refusal has a status and `error`, its English text:

- 400: an invalid value (`issues`, each with its `path`), a failed account check (`setup`), a fixed refusal (`code` and `values`), or a body that is not JSON or is too large.
- 404: something that does not exist.
- 409: a stale revision.
- 500: anything else.

The blocks:

- `source:github-<owner>-<repo>`, `source:feishu` (and `source:github` on a profile that never migrated): `{"enabled": true, "config": {…}}`. GitHub's config has `repository` and `cli`, and the switches `observeIssues`, `observePulls`, `observeComments` and `observeCi`, off by default, which receive every new Issue, new pull request and comment in that repository and the default branch's CI; Feishu's has `cli`, `chats` as `[{"chatId": "oc_…", "name": "…", "listen": "mentions"}]` (or `"all"`), `directMessages`, and `otherChats` as `"none"` or `"mentions"`.
- `policy`: `{"rules": […], "sources": {"github-<owner>-<repo>": {"allowed": [{"id": "<login>"}], "bots": [{"id": "dependabot[bot]"}]}, "feishu": {"allowed": [{"id": "ou_…", "name": "…"}], "syncChat": "oc_…", "admission": {"oc_…": {"unlistedAddressed": "explicit"}}}}}`. `bots` lists the bots whose messages may become inferred candidates. An `admission` row is keyed by chat id, `other` or `direct` for Feishu, and by `issues`, `pulls`, `comments` or `ci` for GitHub; an unset cell takes its default (see [002 Authorization](002-authorization.md)).
- `eval`: `mode`, `timeoutSeconds` and `model`.
- `executor`: `model`, `maxWorkers`, `directory`, `prepare` and `blockedCommands`. The processing pause is a setting of its own, `paused`, which `POST executor/pause` sets.

`PUT settings/source:<id>` also creates a Source instance that does not exist yet (revision `0`), and `DELETE settings/source:<id>` removes one with its Policy part.

Changing a repository or CLI runs the corresponding setup check first. A failed check returns 400 with details in `setup`. A successful account change, or any save while setup is pending, returns `restarting: true`. The API is temporarily unavailable while the application restarts.

```sh
api=http://127.0.0.1:3082/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' $api/settings | jq '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' $api/settings/source:github \
  -d "{\"value\": {\"enabled\": true, \"config\": {\"repository\": \"acme/widgets\", \"cli\": \"$HOME/.local/bin/gh-agent\"}}, \"revision\": $rev}"
```

## Setup checks

Setup uses the DeepSeek Harness subprocess service, as worker shells do. It removes environment variables whose names contain KEY, PASSWORD, SECRET or TOKEN.

Setup verifies the GitHub repository and the agent's push access, writes the worker environment, and checks that git uses only the agent credentials for github.com. A Feishu setup failure disables only the Feishu Source.

The process environment that setup writes:

- **Command shims** in `<stateDir>/worker-bin`, first on `PATH`: `gh` runs the agent's CLI; `git` intercepts network-capable subcommands and otherwise runs git directly; `lark-cli` runs the bot's CLI; blocked commands fail. A shim removes its own directory from `PATH` before it runs its target. `gh` and intercepted git commands use `<stateDir>/worker-network-proxy.mjs` to retry a transport failure once through the proxy address in `<stateDir>/worker-backup-proxy`. When `DSH_SESSION_ID` starts with `orchestrator-`, the `gh` shim also refuses GitHub writes (Issue and pull request writes, and `gh api` posts): the main Session delivers to a Source only through `orchestrator_reply`, and a direct write would duplicate that comment. Workers keep their ticket-PR writes.
- **git configuration** in `<stateDir>/worker-gitconfig`: replaces the operator's global and system git configuration. It selects the agent CLI as the github.com credential helper, rewrites GitHub SSH addresses to HTTPS and defines Git LFS filters. Personal git settings such as an HTTP proxy do not apply. No commit identity is set here, git never prompts for credentials, and `GH_TOKEN` and `GITHUB_TOKEN` are removed.

A file in `worker-bin` or `worker-gitconfig` that dsh-superagent did not write stops setup. A Ticket directory inside a git repository whose own configuration adds credentials fails the Ticket.

## Try it

From an allowed GitHub account, open an Issue or post a comment containing `@<agent login> <request>` in any repository the deployment watches. Within a polling interval (one minute by default), Overview should show a Ticket. The agent acknowledges the request, works in its own Session and directory, and delivers in the original conversation. For Feishu, mention the bot in a configured chat.

## Upgrade

1. Wait until no Executor is in the middle of a turn.
2. Back up `<stateDir>/orchestrator.sqlite` (copy it, or the whole state directory, together with the profile's `package.json` and `cordis.patch.yml`).
3. Run `git pull && pnpm install && pnpm build`.
4. Run `scripts/dsh-superagent restart` and inspect its status. A release that changes the database schema migrates it on start, so the backup is the only rollback for the data.

A restart ends running Assignments and starts replacements with recovery notes. Team text and overridden prompt parts are retained; parts without overrides follow the new defaults. Review parts marked **Default updated** after upgrading.

A database migrated by a newer version cannot be opened by an older one. Rollback therefore requires the pre-upgrade backup. After upgrading DeepSeek Harness itself, restart the running instance so the panel loads matching artifacts.

### Agent presets

The worker and router presets move shell commands to the background after 5 seconds. A Session cannot load without its preset. Keep the `dsh-superagent-worker` and `dsh-superagent-router` rows in `cordis.patch.yml` while their Sessions are in use; otherwise resume fails with `agent-preset/not-found`.

## Troubleshooting

Setup problems appear on the overview with a link to the fix, in the panel's language; the log and the API show the English text below.

| Symptom | Cause and fix |
| --- | --- |
| `The agent GitHub CLI is not set.` | Set the agent's CLI on the GitHub card |
| `The agent GitHub CLI was not found.` | Set the wrapper's absolute path, or a command name on `PATH` |
| `The agent GitHub CLI cannot read its account` | Sign the wrapper in with `auth login` |
| `@… cannot read …` or `@… cannot push to …` | Give the agent account write access to that repository |
| `The GitHub Source names no repository.` | Set the repository, `owner/name`, on the GitHub card |
| A setup problem names one repository (`GET state` → `setup.problems`) | Fix that repository (write access, CLI) on its card; the other Sources keep polling |
| `dsh: warning: 1 entry did not activate` with `schedule (…): StorageError: unit 'schedule': stored version 2 != expected 1` | The home's schedule storage was upgraded by a newer DSH than this profile runs. Disable the `schedule` and `ui-schedule` entries in the profile's `cordis.patch.yml`, or run the profile on the same DSH version as the GUI that wrote the storage. The profile's Panels then have no schedule page; other profiles' schedules are unaffected. |
| A Ticket fails with `The prepare command failed: …` | The output names the cause, such as a wrong clone path; fix the command, then retry the Ticket |
| A mention starts no work although GitHub shows it | The agent account's **Settings → Notifications → Participating, @mentions, and custom → on GitHub** must be on; with it off GitHub records no notification at all and the Source never sees the mention. Also verify the account's email and check GitHub's notification rollout or latency incidents |
| Executor event handling shows `AggregateError: Stopping the background work of …` | A Ticket ended while its worker's shell job or subagent was already ending. Current builds ignore work that vanished and name any work that still runs. If it stays, stop the named job in the worker Session; the next worker event clears the entry |
| `git does not read the github.com credential configuration dsh-superagent writes` | Install git 2.32 or later |
| A Ticket fails with `The git configuration of the repository in … sets …` | Remove the named credential or `http.*.extraheader` settings from the clone's `.git/config` |
| `… was not written by dsh-superagent` | Move the named file out of `<stateDir>/worker-bin` or `<stateDir>/worker-gitconfig`, or choose another `stateDir` |
| `The bot lark-cli allows user identities` | Point the Feishu Source at a bot-only configuration, as in Feishu bot above |
| `The bot lark-cli does not work.` or `The bot identity of app … is …` | Check the configuration's app id and secret |
| `The Feishu bot is not a member of the chat.` | Add the bot to the chat in the chat's settings; the next attempt succeeds |
| `status` exits 2 | A part reports an error, which a restart does not fix: `errors` names each part, as listed under Management API, with its detail; each part clears its own entry once it works again |
| `status` exits 3 | Setup waits: `setup` says what is missing, and the overview links to the setting that fixes it |
| `status` exits 1 | The service does not run, runs twice, does not answer, or its runtime reports an error; the output and the newest log say which |
| `… timed out after 90 s`, `… was stopped by …`, `… exited with code …` or `… could not run: …` | A CLI failed without printing why; run the named program by hand as the operator's user to see its own message |
| The panel says dsh-superagent is not answering | It is restarting, or did not start because of its configuration; the DeepSeek Harness log names the cause |
| `dsh-superagent configuration has keys it does not use` (log) | Remove the named keys; the message says where each value lives now |
| The log says the plugin is incompatible with the running dsh | Install a DeepSeek Harness version within the `engines.dsh` range |
| The panel shows "Failed to load plugins" after a DeepSeek Harness upgrade | Restart the running instance |
| Nothing happens after a mention | Check that the author is on the Source's allowed list, the Source is on, and processing is not paused. On GitHub, a mention added by editing an Issue's body is not received; mention the agent in a comment |
