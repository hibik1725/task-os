import path from "node:path";
import chokidar from "chokidar";
import { loadConfig, readRepos } from "./config.js";
import { syncAll } from "./sync.js";

export async function watchRepos(): Promise<void> {
  const config = await loadConfig();
  const repos = await readRepos();
  const patterns = repos.repos.map((repoPath) =>
    path.join(repoPath, ".agent", "sessions", "**", "{TASK.md,session.json,events.jsonl,sync_state.json}"),
  );

  if (patterns.length === 0) {
    console.log("No repos registered. Run task-os register in a repo first.");
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let pending = false;

  const runSync = async () => {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      const result = await syncAll();
      console.log(
        `sync: sessions=${result.sessionsScanned} issues=${result.issuesCreated} comments=${result.commentsPosted} statuses=${result.statusesUpdated} outbox=${result.outboxRemaining}`,
      );
      for (const warning of result.warnings) console.warn(warning);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    } finally {
      running = false;
      if (pending) {
        pending = false;
        void runSync();
      }
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void runSync(), config.sync.debounceMs);
  };

  const watcher = chokidar.watch(patterns, {
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: 250,
      pollInterval: 100,
    },
  });

  watcher.on("add", schedule);
  watcher.on("change", schedule);
  watcher.on("unlink", schedule);

  console.log(`Watching ${repos.repos.length} repo(s). Press Ctrl-C to stop.`);
  await runSync();

  const interval = setInterval(() => void runSync(), config.sync.intervalMs);
  await new Promise<void>((resolve) => {
    const shutdown = async () => {
      clearInterval(interval);
      if (timer) clearTimeout(timer);
      await watcher.close();
      resolve();
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
  });
}
