import { Bot, GrammyError, type Context } from "grammy";
import { generateReply, transcribeAudio } from "../ai";
import { buildSystemPrompt } from "../profile/voice";
import { getContactContext } from "../profile/contacts";
import { buildFactsContext } from "../profile/facts";
import { getStyleExamples } from "../history/style";
import {
  sessionKey,
  getHistory,
  addMessage,
  clearByConnection,
} from "../store/sessions";

const OWNER_USER_ID = Number(process.env.OWNER_USER_ID);
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ??
  "You are a helpful personal assistant replying on behalf of the account owner.";

// Base persona + voice examples + style hints, composed once at startup.
// (Facts are composed per message via buildFactsContext() so chat edits apply live.)
const COMPOSED_SYSTEM_PROMPT = buildSystemPrompt(SYSTEM_PROMPT);

// Owner's timezone — used to ground "what time/day is it" questions.
const OWNER_TIMEZONE = process.env.OWNER_TIMEZONE ?? "Asia/Tashkent";

/** Fresh real-world context injected per message so replies aren't time-blind. */
function ownerContext(): string {
  const now = new Intl.DateTimeFormat("en-GB", {
    timeZone: OWNER_TIMEZONE,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());

  return `Current date and time (${OWNER_TIMEZONE}): ${now}. Use this if asked about the time or date — do not guess.`;
}

/**
 * The full per-message system prompt.
 * Order matters: static persona/voice first,
 * then facts, then the freshly-computed date/time and per-contact context.
 */
export function composeSystemPrompt(
  chatId: number,
  username?: string,
): string {
  return [
    COMPOSED_SYSTEM_PROMPT,
    buildFactsContext(),
    ownerContext(),
    getContactContext(chatId, username),
  ]
    .filter(Boolean)
    .join("\n\n");
}

// Natural reply pacing.
const NATURAL_TYPING =
  (process.env.NATURAL_TYPING ?? "true").toLowerCase() !== "false";

const PRESENT_GAP_MS: readonly [number, number] = [1000, 12000];
const AWAY_GAP_MS: readonly [number, number] = [30000, 120000];

const ACTIVE_WINDOW_MS = 60000;
const AWAY_CHANCE_ACTIVE = 0.08;
const AWAY_CHANCE_IDLE = 0.3;

// Per-chat timestamp of our last reply.
const lastReplyAt = new Map<string, number>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randRange([min, max]: readonly [number, number]): number {
  return min + Math.random() * (max - min);
}

/** Pick the silent "before I start typing" gap. */
function decideGapMs(key: string): number {
  const sinceLast = Date.now() - (lastReplyAt.get(key) ?? 0);

  const awayChance =
    sinceLast < ACTIVE_WINDOW_MS
      ? AWAY_CHANCE_ACTIVE
      : AWAY_CHANCE_IDLE;

  return randRange(
    Math.random() < awayChance ? AWAY_GAP_MS : PRESENT_GAP_MS,
  );
}

/** How long the actual "typing…" burst lasts. */
function typingMs(reply: string): number {
  return Math.min(Math.max(reply.length * 45, 1500), 8000);
}

/**
 * Start the "typing…" indicator and keep it alive until stopped.
 */
function startTyping(
  ctx: Context,
  chatId: number,
  bizConnId: string,
): { stop: () => void } {
  let active = true;

  void (async () => {
    while (active) {
      try {
        await ctx.api.sendChatAction(
          chatId,
          "typing",
          {
            business_connection_id: bizConnId,
          },
        );
      } catch {
        // Best effort.
      }

      await sleep(4000);
    }
  })();

  return {
    stop: () => {
      active = false;
    },
  };
}

/** What we remember about an active business connection. */
interface ConnectionInfo {
  id: string;
  userChatId: number;
  canReply: boolean;
  isEnabled: boolean;
}

const connections = new Map<string, ConnectionInfo>();

/**
 * Bot API 9.0 moved `can_reply` from the connection root into `rights`.
 * Read both so we survive either Bot API / @grammyjs/types version.
 */
function extractCanReply(conn: unknown): boolean {
  const c = conn as {
    rights?: { can_reply?: boolean };
    can_reply?: boolean;
  };

  return c.rights?.can_reply ?? c.can_reply ?? false;
}

function isInactiveChatError(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.description.includes("BUSINESS_CHAT_INACTIVE")
  );
}

/** Download a Telegram voice note and transcribe it to text. */
async function transcribeVoice(
  ctx: Context,
  fileId: string,
  mimeType?: string,
): Promise<string> {
  const file = await ctx.api.getFile(fileId);

  if (!file.file_path) {
    throw new Error("Telegram returned no file_path");
  }

  const url =
    `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${file.file_path}`;

  const res = await fetch(url);

  if (!res.ok) {
    throw new Error(`voice download failed: ${res.status}`);
  }

  const base64 = Buffer.from(
    await res.arrayBuffer(),
  ).toString("base64");

  return transcribeAudio(
    base64,
    mimeType ?? "audio/ogg",
  );
}

async function notifyOwner(
  ctx: Context,
  text: string,
): Promise<void> {
  if (!Number.isFinite(OWNER_USER_ID)) {
    return;
  }

  try {
    await ctx.api.sendMessage(
      OWNER_USER_ID,
      text,
    );
  } catch (err) {
    console.error(
      "Failed to notify owner:",
      err,
    );
  }
}

export function registerBusinessHandlers(
  bot: Bot,
): void {
  // 1. Connection lifecycle: connect / disconnect.
  bot.on(
    "business_connection",
    async (ctx) => {
      const conn = ctx.businessConnection;
      const canReply = extractCanReply(conn);

      if (!conn.is_enabled) {
        connections.delete(conn.id);
        clearByConnection(conn.id);

        console.log(
          `Business connection disabled: ${conn.id}`,
        );

        await notifyOwner(
          ctx,
          `🔌 Secretary Mode disconnected (connection ${conn.id}).`,
        );

        return;
      }

      connections.set(conn.id, {
        id: conn.id,
        userChatId: conn.user_chat_id,
        canReply,
        isEnabled: conn.is_enabled,
      });

      console.log(
        `Business connection active: ${conn.id} ` +
          `(user_chat_id=${conn.user_chat_id}, can_reply=${canReply})`,
      );

      await notifyOwner(
        ctx,
        `✅ Secretary Mode active.\n` +
          `Connection ID: ${conn.id}\n` +
          `can_reply: ${canReply}`,
      );

      if (!canReply) {
        await notifyOwner(
          ctx,
          "⚠️ This connection does NOT grant reply permission. " +
            "Enable 'Reply to messages' in Telegram → Chat Automation " +
            "so I can respond.",
        );
      }
    },
  );

  // 2. Incoming message in a managed chat — the core auto-responder.
  bot.on(
    "business_message",
    async (ctx) => {
      const msg = ctx.update.business_message;

      if (!msg) {
        return;
      }

      const bizConnId =
        msg.business_connection_id;

      const chatId =
        msg.chat.id;

      const fromId =
        msg.from?.id;

      if (!bizConnId) {
        return;
      }

      console.log(
        `business_message from id=${fromId}` +
          `${msg.from?.username ? ` @${msg.from.username}` : ""}` +
          ` in chat ${chatId}`,
      );

      // Never reply to the owner's own outgoing messages.
      if (
        fromId !== undefined &&
        fromId === OWNER_USER_ID
      ) {
        return;
      }

      // Respect reply rights.
      const conn =
        connections.get(bizConnId);

      if (
        conn &&
        !conn.canReply
      ) {
        console.warn(
          `Connection ${bizConnId} lacks can_reply; skipping chat ${chatId}.`,
        );

        return;
      }

      // Resolve incoming text.
      let text = msg.text;

      if (!text && msg.voice) {
        try {
          text = await transcribeVoice(
            ctx,
            msg.voice.file_id,
            msg.voice.mime_type,
          );

          console.log(
            `Transcribed voice in chat ${chatId}: "${text}"`,
          );
        } catch (err) {
          console.error(
            `Voice transcription failed for chat ${chatId}:`,
            err,
          );

          await notifyOwner(
            ctx,
            `⚠️ Couldn't transcribe a voice message in chat ${chatId}: ` +
              `${(err as Error).message}`,
          );

          return;
        }
      }

      if (!text) {
        return;
      }

      const key =
        sessionKey(
          bizConnId,
          chatId,
        );

      const history =
        getHistory(key);

      // ==========================================================
      // STYLE LEARNING FROM TELEGRAM HISTORY
      // ==========================================================

      const styleExamples =
        getStyleExamples(text, 5);

      const styleContext =
        styleExamples.length > 0
          ? [
              "Here are examples of how the account owner has actually replied to similar messages in past conversations.",
              "Use these examples as style guidance only.",
              "Do not copy them verbatim unless it naturally fits the current conversation.",
              "",
              ...styleExamples.map(
                (example, index) =>
                  `Example ${index + 1}:\n` +
                  `Incoming: ${example.incoming}\n` +
                  `Owner reply: ${example.reply}`,
              ),
            ].join("\n\n")
          : "";

      const systemPrompt = [
        composeSystemPrompt(
          chatId,
          msg.from?.username,
        ),
        styleContext,
      ]
        .filter(Boolean)
        .join("\n\n");

      // Human pacing.
      if (NATURAL_TYPING) {
        const gap =
          decideGapMs(key);

        if (gap > 0) {
          await sleep(gap);
        }
      }

      const typing =
        NATURAL_TYPING
          ? startTyping(
              ctx,
              chatId,
              bizConnId,
            )
          : null;

      const genStartedAt =
        Date.now();

      let reply: string;

      try {
        reply =
          await generateReply(
            systemPrompt,
            history,
            text,
          );
      } catch (err) {
        typing?.stop();

        console.error(
          `Model error for chat ${chatId}:`,
          err,
        );

        await notifyOwner(
          ctx,
          `⚠️ The model failed to answer chat ${chatId}: ` +
            `${(err as Error).message}`,
        );

        return;
      }

      // Hold typing indicator until the message has been
      // "typed" for a length-proportional time.
      if (typing) {
        const remaining =
          typingMs(reply) -
          (Date.now() - genStartedAt);

        if (remaining > 0) {
          await sleep(remaining);
        }

        typing.stop();
      }

      try {
        await ctx.api.sendMessage(
          chatId,
          reply,
          {
            business_connection_id:
              bizConnId,
          },
        );

        // Only persist once the send succeeds.
        addMessage(
          key,
          "user",
          text,
        );

        addMessage(
          key,
          "model",
          reply,
        );

        lastReplyAt.set(
          key,
          Date.now(),
        );

      } catch (err) {
        if (isInactiveChatError(err)) {
          console.warn(
            `Chat ${chatId} outside 24h activity window — skipping silently.`,
          );

          return;
        }

        console.error(
          `Failed to send business reply to chat ${chatId}:`,
          err,
        );

        await notifyOwner(
          ctx,
          `⚠️ Couldn't send reply to chat ${chatId}: ` +
            `${(err as Error).message}`,
        );
      }
    },
  );

  // 3. Cleanup when managed messages are deleted.
  bot.on(
    "deleted_business_messages",
    (ctx) => {
      const del =
        ctx.update.deleted_business_messages;

      console.log(
        `Messages deleted in chat ${del.chat.id} ` +
          `(connection ${del.business_connection_id})`,
      );
    },
  );
}
