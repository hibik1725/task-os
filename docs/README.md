# task-os Docs

`task-os` is a local-first session tracker for AI-assisted work. It stores the source of truth in files under each repository and mirrors important state changes to Linear.

## Documents

- [CLI Reference](./cli-reference.md)
- [State Model](./state-model.md)
- [Use Cases](./use-cases.md)
- [Linear Setup](./linear-setup.md)
- [Daemon and launchd](./daemon-and-launchd.md)

Start with `task-os doctor` if Linear issues are not appearing.

## Core Idea

```txt
Local files are the source of truth.
Linear is the visibility layer.
```

The CLI creates and updates local session files. `task-os sync` or `task-os watch` reads those files and updates Linear issue status/comments.
