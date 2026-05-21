# Linear Setup

## 1. Initialize task-os

```bash
pnpm build
pnpm task init
```

This creates:

```txt
~/.task-os/config.yaml
```

## 2. Set API Key

Set the Linear API key as an environment variable.

```bash
export TASK_OS_LINEAR_API_KEY="lin_api_..."
```

Do not store the API key in `config.yaml`.

## 3. Configure Linear

Edit `~/.task-os/config.yaml`.

Minimum:

```yaml
linear:
  apiUrl: "https://api.linear.app/graphql"
  teamId: "YOUR_LINEAR_TEAM_ID"
  projectId: null
  labels:
    - task-os
    - agent-session
  labelIds: []
  status:
    active: "In Progress"
    blocked: "Blocked"
    needs_review: "In Review"
    done: "Done"
  statusIds: {}
```

`teamId` is required when creating new Linear issues.

## Status IDs

If `statusIds` are empty, task-os looks up workflow states by name under `teamId`.

For the most stable setup, set IDs directly:

```yaml
statusIds:
  active: "state-id-for-in-progress"
  blocked: "state-id-for-blocked"
  needs_review: "state-id-for-in-review"
  done: "state-id-for-done"
```

## Existing Issue Mode

You can link to an existing issue without creating a new one:

```bash
task-os start "Continue existing work" --linear-issue ENG-123
```

## Verify

```bash
task doctor
task register
task start "Linear connection test" --type ops
task sync
task status
```

`task-os` is also available as an alias:

```bash
task-os doctor
task-os register
task-os start "Linear connection test" --type ops
task-os sync
task-os status
```

Expected:

- A Linear issue exists or an existing issue is linked.
- `session.json` contains `linear_issue_id` and `linear_issue_key`.
- `task-os status` displays the issue key.

If `task-os doctor` reports `linear.teamId is missing`, copy one of the printed team IDs into `~/.task-os/config.yaml`.

## launchd Environment

Interactive shell exports are not automatically available to launchd jobs.

Before loading the daemon:

```bash
launchctl setenv TASK_OS_LINEAR_API_KEY "lin_api_..."
task-os install-launchd --load
```
