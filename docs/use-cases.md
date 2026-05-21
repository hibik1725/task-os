# Use Cases

## 1. Start a New Research Session

Use this when starting a fresh AI-assisted investigation.

```bash
task-os register
task-os start "Compare AI Gateway OSS" --type research
```

Result:

- Creates a local session.
- Creates a Linear issue if Linear is configured.
- Marks the task as `active`.

End the session for review:

```bash
task-os session-end --summary "Comparison table drafted"
task-os sync
```

Linear moves to `In Review`.

## 2. Finish a Task

Use this when the task is actually complete, not merely when an AI session stops.

```bash
task-os finish
task-os sync
```

Result:

- Local `task_status` becomes `done`.
- Linear moves to Done.
- A final task-os comment is posted.

## 3. Fork a Session

Use this when a session branches into a parallel investigation or implementation path.

```bash
task-os fork --note "Try a separate implementation approach"
```

Result:

- Creates a new local session.
- Reuses the same Linear issue.
- Adds a `fork_started` comment on sync.

This avoids creating many Linear issues for one human-facing task.

## 4. Attach to an Existing Linear Issue

Use this when a Linear issue already exists but you want local session tracking.

```bash
task-os start "Continue ENG-123" --linear-issue ENG-123
task-os sync
```

Result:

- No new Linear issue is created.
- Local session mirrors updates to `ENG-123`.

## 5. Blocked Session

Use this when the session cannot proceed.

```bash
task-os session-end --task-status blocked --summary "Waiting for API key"
task-os sync
```

Result:

- Local `session_status` becomes `ended`.
- Local `task_status` becomes `blocked`.
- Linear moves to Blocked.

## 6. Claude Code SessionEnd Hook

Claude Code can call:

```bash
task-os session-end --task-status needs_review --summary "Session ended"
```

This records that the AI session ended without assuming the task is done.

## 7. Codex or Other Agents Without Hooks

Use an explicit command or wrapper:

```bash
task-os start "Implement feature" --type coding
# run Codex / agent
task-os session-end --task-status needs_review
```

The important invariant is that all agents write the same local state model.

## 8. Handoff Between Agents

Use this when Claude Code, Codex, Cursor, or another agent should continue the same work.

```bash
task-os handoff --to codex --note "実装は完了。E2Eだけ見て"
task-os sync
```

Result:

- Local session records `handoff_to`, `handoff_note`, and `handoff_at`.
- `events.jsonl` gets a `handoff_created` event.
- Linear gets a handoff comment under the same issue.
- Linear status does not change unless `--task-status` is provided.

For review handoff:

```bash
task-os handoff --to claude-code --task-status needs_review --note "仕様とのズレだけ確認して"
```

## 9. Diagnose Linear Not Showing Issues

Use this when `task-os start` prints `pending-linear` or Linear does not show a new issue.

```bash
task-os doctor
```

Common fixes:

- Set `TASK_OS_LINEAR_API_KEY`.
- Add `linear.teamId` to `~/.task-os/config.yaml`.
- Correct workflow status names or set `statusIds`.
- Run `task-os register` and `task-os start` before expecting Linear issues.
