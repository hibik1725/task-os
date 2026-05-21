import { readRepos, readSessionIndex } from "./config.js";
import { listRepoSessions } from "./session.js";

export async function printStatus(): Promise<void> {
  const repos = await readRepos();
  const index = await readSessionIndex();
  console.log(`Registered repos: ${repos.repos.length}`);
  console.log(`Indexed sessions: ${index.sessions.length}`);
  for (const repo of repos.repos) {
    const sessions = await listRepoSessions(repo);
    console.log("");
    console.log(repo);
    if (sessions.length === 0) {
      console.log("  no sessions");
      continue;
    }
    for (const session of sessions) {
      const linear = session.linear_issue_key ? ` ${session.linear_issue_key}` : " pending-linear";
      const parent = session.parent_session_id ? ` parent=${session.parent_session_id}` : "";
      console.log(
        `  ${session.session_id} [${session.task_status}/${session.session_status}]${linear}${parent} ${session.title}`,
      );
    }
  }
}
