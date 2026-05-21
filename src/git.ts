import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function currentBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["branch", "--show-current"], { cwd });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function gitStatusShort(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--short"], { cwd });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}
