import { globalPaths } from "./paths.js";
import { outboxItemSchema, type OutboxItem } from "./schemas.js";
import { readJsonl, writeJsonlAtomic } from "./fs-json.js";
import { nowIso } from "./time.js";

export async function readOutbox(): Promise<OutboxItem[]> {
  return readJsonl(globalPaths().outbox, outboxItemSchema);
}

export async function writeOutbox(items: OutboxItem[]): Promise<void> {
  await writeJsonlAtomic(globalPaths().outbox, items.map((item) => outboxItemSchema.parse(item)));
}

export async function enqueueOutbox(item: Omit<OutboxItem, "created_at" | "updated_at" | "attempts">): Promise<void> {
  const items = await readOutbox();
  if (items.some((existing) => existing.id === item.id)) return;
  const now = nowIso();
  items.push({
    ...item,
    created_at: now,
    updated_at: now,
    attempts: 0,
  });
  await writeOutbox(items);
}
