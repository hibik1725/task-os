import crypto from "node:crypto";
import { compactTimestamp } from "./time.js";

export function newSessionId(prefix = "sess"): string {
  return `${prefix}_${compactTimestamp()}_${crypto.randomBytes(4).toString("hex")}`;
}

export function newEventId(prefix = "evt"): string {
  return `${prefix}_${compactTimestamp()}_${crypto.randomBytes(6).toString("hex")}`;
}
