
/**
 * Persistent conversation store.
 * Keyed by `${business_connection_id}:${chat_id}`.
 * Roles use Gemini's convention: "user" (incoming) and "model" (our reply).
 *
 * Railway: /app/data/sessions.json
 * Local development: ./data/sessions.json
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type Role = "user" | "model";

export interface Message {
  role: Role;
  content: string;
}

// 20 message pairs -> 40 entries per conversation.
const MAX_MESSAGES = 40;

const DATA_DIR =
  process.env.DATA_DIR ||
  (existsSync("/app/data") ? "/app/data" : join(process.cwd(), "data"));

const DATA_FILE = join(DATA_DIR, "sessions.json");
const TEMP_FILE = `${DATA_FILE}.tmp`;

const store = new Map<string, Message[]>();

function isValidMessage(value: unknown): value is Message {
  if (!value || typeof value !== "object") return false;

  const message = value as Record<string, unknown>;

  return (
    (message.role === "user" || message.role === "model") &&
    typeof message.content === "string"
  );
}

function loadStore(): void {
  try {
    if (!existsSync(DATA_FILE)) {
      console.log(`[Sessions] No saved history found at ${DATA_FILE}`);
      return;
    }

    const raw = readFileSync(DATA_FILE, "utf8");
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid sessions file format");
    }

    let loaded = 0;

    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;

      const messages = value.filter(isValidMessage).slice(-MAX_MESSAGES);

      if (messages.length > 0) {
        store.set(key, messages);
        loaded++;
      }
    }

    console.log(`[Sessions] Restored ${loaded} conversations from disk.`);
  } catch (error) {
    console.error("[Sessions] Failed to load saved history:", error);
  }
}

function saveStore(): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true });

    const data = Object.fromEntries(store.entries());

    writeFileSync(TEMP_FILE, JSON.stringify(data), "utf8");
    renameSync(TEMP_FILE, DATA_FILE);
  } catch (error) {
    console.error("[Sessions] Failed to save history:", error);
  }
}

// Restore conversations as soon as this module is loaded.
loadStore();

export function sessionKey(
  businessConnectionId: string,
  chatId: number
): string {
  return `${businessConnectionId}:${chatId}`;
}

export function getHistory(key: string): Message[] {
  return store.get(key) ?? [];
}

export function addMessage(
  key: string,
  role: Role,
  content: string
): void {
  const history = store.get(key) ?? [];

  history.push({ role, content });

  if (history.length > MAX_MESSAGES) {
    history.splice(0, history.length - MAX_MESSAGES);
  }

  store.set(key, history);
  saveStore();
}

export function clearHistory(key: string): void {
  store.delete(key);
  saveStore();
}

/** Drop every chat tied to a business connection (e.g. on disconnect). */
export function clearByConnection(businessConnectionId: string): void {
  const prefix = `${businessConnectionId}:`;

  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }

  saveStore();
}
