/**
 * Persistent conversation store.
 *
 * Keyed by `${business_connection_id}:${chat_id}`.
 *
 * Roles:
 * - "user"  = incoming message from the other person
 * - "model" = our bot reply
 *
 * Railway:
 *   /app/data/sessions.json
 *
 * Local development:
 *   ./data/sessions/sessions.json
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

export type Role = "user" | "model";

export interface Message {
  role: Role;
  content: string;
}

/**
 * Maximum amount of messages we keep for ONE conversation.
 *
 * 1000 messages = roughly 500 user/model exchanges.
 *
 * IMPORTANT:
 * This is the storage limit, not necessarily the amount
 * we will send to OpenAI on every request.
 *
 * Later business.ts will select the useful context from
 * this history so we don't blindly send all 1000 messages
 * on every API call.
 */
const MAX_MESSAGES = 1000;

const DATA_DIR =
  process.env.DATA_DIR ||
  (existsSync("/app/data") ? "/app/data" : join(process.cwd(), "data"));

const DATA_FILE = join(DATA_DIR, "sessions.json");

type PersistedStore = Record<string, Message[]>;

const store = new Map<string, Message[]>();

/**
 * Make sure the data directory exists.
 */
function ensureDataDir(): void {
  mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * Validate a single message loaded from disk.
 */
function isValidMessage(value: unknown): value is Message {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Record<string, unknown>;

  return (
    (item.role === "user" || item.role === "model") &&
    typeof item.content === "string" &&
    item.content.trim().length > 0
  );
}

/**
 * Load persistent history from disk.
 *
 * If the file doesn't exist or is corrupted,
 * we start with an empty store instead of crashing the bot.
 */
function loadStore(): void {
  try {
    ensureDataDir();

    if (!existsSync(DATA_FILE)) {
      return;
    }

    const raw = readFileSync(DATA_FILE, "utf8");

    if (!raw.trim()) {
      return;
    }

    const parsed = JSON.parse(raw) as PersistedStore;

    for (const [key, messages] of Object.entries(parsed)) {
      if (!Array.isArray(messages)) {
        continue;
      }

      const validMessages = messages
        .filter(isValidMessage)
        .map((message) => ({
          role: message.role,
          content: message.content.trim(),
        }))
        .slice(-MAX_MESSAGES);

      if (validMessages.length > 0) {
        store.set(key, validMessages);
      }
    }
  } catch (error) {
    console.error("[sessions] Failed to load persistent history:", error);
  }
}

/**
 * Persist the entire store atomically.
 *
 * We write to a temporary file first and then replace
 * the real file. This reduces the chance of corrupting
 * sessions.json if the process is interrupted during write.
 */
function saveStore(): void {
  try {
    ensureDataDir();

    const persisted: PersistedStore = {};

    for (const [key, messages] of store.entries()) {
      persisted[key] = messages.slice(-MAX_MESSAGES);
    }

    const tempFile = `${DATA_FILE}.tmp`;

    writeFileSync(
      tempFile,
      JSON.stringify(persisted, null, 2),
      "utf8",
    );

    renameSync(tempFile, DATA_FILE);
  } catch (error) {
    console.error("[sessions] Failed to save persistent history:", error);
  }
}

/**
 * Load existing history when the module starts.
 */
loadStore();

/**
 * Build a unique session key for a Telegram business chat.
 */
export function sessionKey(
  businessConnectionId: string,
  chatId: number | string,
): string {
  return `${businessConnectionId}:${chatId}`;
}

/**
 * Get the complete stored history for a conversation.
 *
 * Returns a copy so callers cannot accidentally mutate
 * the internal store directly.
 */
export function getHistory(key: string): Message[] {
  return [...(store.get(key) ?? [])];
}

/**
 * Get only the most recent messages.
 *
 * This will be useful when constructing the OpenAI context:
 * we can keep 1000 messages on disk while only sending
 * the most relevant/recent part to the model.
 */
export function getRecentHistory(
  key: string,
  limit = 80,
): Message[] {
  const history = store.get(key) ?? [];

  if (limit <= 0) {
    return [];
  }

  return history.slice(-limit);
}

/**
 * Get older messages that are outside the recent window.
 *
 * Example:
 *
 *   getOlderHistory(key, 80)
 *
 * returns everything except the last 80 messages.
 *
 * This will later be useful for long-term conversation
 * context / summarization.
 */
export function getOlderHistory(
  key: string,
  recentLimit = 80,
): Message[] {
  const history = store.get(key) ?? [];

  if (recentLimit <= 0) {
    return [...history];
  }

  if (history.length <= recentLimit) {
    return [];
  }

  return history.slice(0, -recentLimit);
}

/**
 * Add one message to the conversation.
 *
 * The newest 1000 messages are retained.
 */
export function addMessage(
  key: string,
  role: Role,
  content: string,
): void {
  const normalized = content.trim();

  if (!normalized) {
    return;
  }

  const history = store.get(key) ?? [];

  history.push({
    role,
    content: normalized,
  });

  /**
   * Keep only the newest MAX_MESSAGES messages.
   */
  if (history.length > MAX_MESSAGES) {
    history.splice(0, history.length - MAX_MESSAGES);
  }

  store.set(key, history);

  saveStore();
}

/**
 * Add several messages at once.
 *
 * Useful when a batch of incoming Telegram messages
 * needs to be saved together.
 */
export function addMessages(
  key: string,
  messages: Message[],
): void {
  const history = store.get(key) ?? [];

  for (const message of messages) {
    const content = message.content.trim();

    if (!content) {
      continue;
    }

    history.push({
      role: message.role,
      content,
    });
  }

  if (history.length > MAX_MESSAGES) {
    history.splice(0, history.length - MAX_MESSAGES);
  }

  store.set(key, history);

  saveStore();
}

/**
 * Clear one conversation completely.
 */
export function clearHistory(key: string): void {
  store.delete(key);
  saveStore();
}

/**
 * Clear all conversations belonging to one
 * Telegram Business Connection.
 *
 * Useful if the connection changes or is re-authorized.
 */
export function clearByConnection(
  businessConnectionId: string,
): void {
  const prefix = `${businessConnectionId}:`;

  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }

  saveStore();
}

/**
 * Return the number of stored messages in a conversation.
 */
export function getHistoryLength(key: string): number {
  return store.get(key)?.length ?? 0;
}

/**
 * Return the number of stored conversations.
 */
export function getConversationCount(): number {
  return store.size;
}
