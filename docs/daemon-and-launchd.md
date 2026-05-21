# Daemon and launchd

## Foreground Daemon

Run:

```bash
task-os watch
```

Behavior:

- Reads registered repos from `~/.task-os/repos.json`.
- Watches `.agent/sessions/**/{TASK.md,session.json,events.jsonl,sync_state.json}`.
- Debounces file changes.
- Runs sync immediately and then at the configured interval.

Config:

```yaml
sync:
  intervalMs: 30000
  debounceMs: 1500
```

## launchd Install

Install:

```bash
task-os install-launchd
```

Install and load:

```bash
task-os install-launchd --load
```

Creates:

```txt
~/Library/LaunchAgents/com.task-os.daemon.plist
```

Logs:

```txt
~/.task-os/logs/launchd.out.log
~/.task-os/logs/launchd.err.log
```

## Environment Variables

Recommended: store the Linear API key in `~/.task-os/.env`, which `task-os` reads when launchd runs the CLI.

```bash
printf '%s' 'lin_api_...' | task-os setup linear --api-key-stdin
```

If you prefer launchd-managed environment variables, this also works:

```bash
launchctl setenv TASK_OS_LINEAR_API_KEY "lin_api_..."
```

Then reload the job if needed.

## Manual Sync vs Watch

Use `task-os sync` when:

- You want one explicit update.
- You are debugging.
- You do not want a daemon running.

Use `task-os watch` or launchd when:

- You want session state changes mirrored continuously.
- You use multiple repos and agents throughout the day.

## Failure Handling

If Linear API calls fail:

- Local state remains valid.
- Failed actions are written to `~/.task-os/outbox.jsonl`.
- The next `sync` or `watch` run retries them.
