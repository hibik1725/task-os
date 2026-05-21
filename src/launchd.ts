import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ensureDir, writeTextAtomic } from "./fs-json.js";

const execFileAsync = promisify(execFile);

export async function installLaunchd(options: { load?: boolean } = {}): Promise<string> {
  const launchAgents = path.join(os.homedir(), "Library", "LaunchAgents");
  await ensureDir(launchAgents);
  const plistPath = path.join(launchAgents, "com.task-os.daemon.plist");
  const cliPath = resolveCliPath();
  const logDir = path.join(os.homedir(), ".task-os", "logs");
  await ensureDir(logDir);

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.task-os.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(process.execPath)}</string>
    <string>${escapeXml(cliPath)}</string>
    <string>watch</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(path.join(logDir, "launchd.out.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(path.join(logDir, "launchd.err.log"))}</string>
</dict>
</plist>
`;

  await writeTextAtomic(plistPath, plist);
  if (options.load) {
    await unloadIfLoaded(plistPath);
    await execFileAsync("launchctl", ["bootstrap", `gui/${process.getuid?.() ?? ""}`, plistPath]);
  }
  return plistPath;
}

function resolveCliPath(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const adjacentCli = path.join(moduleDir, "cli.js");
  // In the built package, launchd.js and cli.js are emitted side-by-side.
  if (existsSync(adjacentCli)) {
    return adjacentCli;
  }
  const argvPath = process.argv[1];
  if (argvPath) return path.resolve(argvPath);
  return path.resolve("dist", "cli.js");
}

async function unloadIfLoaded(plistPath: string): Promise<void> {
  try {
    await fs.access(plistPath);
    await execFileAsync("launchctl", ["bootout", `gui/${process.getuid?.() ?? ""}`, plistPath]);
  } catch {
    // Not loaded, or launchctl refused. bootstrap will report actionable errors if needed.
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
