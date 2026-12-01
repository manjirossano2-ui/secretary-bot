import { Bot, GrammyError, type Context } from "grammy";
import { generateReply, transcribeAudio } from "../ai";
import { buildSystemPrompt } from "../profile/voice";
import { getContactContext } from "../profile/contacts";
import { buildFactsContext } from "../profile/facts";
import {
  getStyleExamples,
  getStyleProfile,
} from "../history/style";
import {
  sessionKey,
  getHistory,
  getRecentHistory,
  addMessage,
  clearByConnection,
  type Message,
} from "../store/sessions";

const OWNER_USER_ID = Number(process.env.OWNER_USER_ID);
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";

const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ??
  "You are a helpful personal assistant replying on behalf of the account owner.";

const COMPOSED_SYSTEM_PROMPT = buildSystemPrompt(SYSTEM_PROMPT);
const OWNER_TIMEZONE = process.env.OWNER_TIMEZONE ?? "Asia/Tashkent";

const BATCH_WAIT_MS = 6000;

const NATURAL_TYPING =
  (process.env.NATURAL_TYPING ?? "true").toLowerCase() !== "false";

const PRESENT_GAP_MS: readonly [number, number] = [1000, 12000];
const AWAY_GAP_MS: readonly [number, number] = [30000, 120000];

const ACTIVE_WINDOW_MS = 60000;
const AWAY_CHANCE_ACTIVE = 0.08;
const AWAY_CHANCE_IDLE = 0.3;

const lastReplyAt = new Map<string, number>();

/**
 * How many recent messages are sent to the final reply-generation call.
 *
 * Older messages are still stored and analyzed separately.
 */
const RECENT_CONTEXT_MESSAGES = 80;

/**
 * Maximum number of messages that the conversation-analysis
 * pass is allowed to inspect.
 *
 * The sessions store itself keeps up to 1000 messages.
 */
const MAX_ANALYSIS_MESSAGES = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randRange([min, max]: readonly [number, number]): number {
  return min + Math.random() * (max - min);
}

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

function typingMs(reply: string): number {
  return Math.min(Math.max(reply.length * 45, 1500), 8000);
}

function startTyping(
  ctx: Context,
  chatId: number,
  bizConnId: string,
): { stop: () => void } {
  let active = true;

  void (async () => {
    while (active) {
      try {
        await ctx.api.sendChatAction(chatId, "typing", {
          business_connection_id: bizConnId,
        });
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

interface ConnectionInfo {
  id: string;
  userChatId: number;
  canReply: boolean;
  isEnabled: boolean;
}

const connections = new Map<string, ConnectionInfo>();

interface QueuedMessage {
  ctx: Context;
  text: string;
  username?: string;
}

interface PendingBatch {
  messages: QueuedMessage[];
  timer: ReturnType<typeof setTimeout> | null;
  processing: boolean;
}

const pendingBatches = new Map<string, PendingBatch>();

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

/**
 * Builds the style context from the owner's actual conversations.
 *
 * IMPORTANT:
 * This is intentionally separate from conversation understanding.
 *
 * Conversation history tells us WHAT is happening.
 * Style examples tell us HOW the owner normally writes.
 */
async function buildStyleContext(
  incomingMessage: string,
  history: Message[],
): Promise<string> {
  const profile = getStyleProfile();

  const recentIncoming = history
    .filter((message) => message.role === "user")
    .slice(-6)
    .map((message) => message.content.trim())
    .filter(Boolean);

  const contextualQuery = [
    ...recentIncoming,
    incomingMessage.trim(),
  ]
    .filter(Boolean)
    .join("\n");

  const examples = await getStyleExamples(
    contextualQuery,
    8,
  );

  console.log(
    `Style context prepared. Examples: ${examples.length}. ` +
      `Context messages: ${recentIncoming.length + 1}.`,
  );

  const sections: string[] = [];

  if (profile) {
    sections.push(profile);
  }

  if (examples.length > 0) {
    sections.push(
      [
        "REAL WRITING STYLE EXAMPLES:",
        "These examples come from the account owner's actual conversations.",
        "They demonstrate the owner's real communication habits.",
        "",
        "Study:",
        "- Natural vocabulary and habitual expressions.",
        "- Sentence construction and message rhythm.",
        "- Typical reply length.",
        "- Humor, teasing and playful reactions.",
        "- Flirting and emotional responses.",
        "- How the owner reacts without necessarily asking questions.",
        "- Punctuation, capitalization and emoji habits.",
        "- Differences between casual, serious and affectionate conversations.",
        "",
        "Do not mechanically copy examples.",
        "Learn the underlying writing habits and reproduce them naturally.",
        "Never transfer personal facts from examples into the current conversation.",
        "",
        ...examples.map(
          (example, index) =>
            `Example ${index + 1}:\n` +
            `Other person: ${example.incoming}\n` +
            `Owner: ${example.reply}`,
        ),
      ].join("\n"),
    );
  }

  sections.push(
    [
      "STYLE IMITATION PRIORITY:",
      "- Match the actual writing style demonstrated by the examples.",
      "- Prefer natural reactions over polished or carefully constructed responses.",
      "- Do not automatically compliment, praise or validate the other person.",
      "- Do not explain or paraphrase obvious statements.",
      "- Do not force a question at the end.",
      "- Do not turn every affectionate message into a romantic speech.",
      "- Use humor and teasing when they fit the situation.",
      "- Match the emotional intensity of the conversation.",
      "- Vary reply length naturally.",
      "- Sometimes a short reaction is the best reply.",
      "- Avoid repeating the same opening or response structure.",
      "- Do not invent personal experiences or facts.",
      "- Retrieved examples demonstrate style, not current facts.",
      "- Keep the current conversation's language unless a natural switch is appropriate.",
      "- Return one message, not several alternatives.",
    ].join("\n"),
  );

  return sections.join("\n\n");
}

/**
 * First stage:
 * analyze the conversation itself.
 *
 * This does NOT write the reply.
 *
 * It looks at the whole stored conversation so that the final
 * generation step knows what is actually going on between the
 * people instead of treating every incoming message as an isolated
 * prompt.
 */
async function buildConversationContext(
  history: Message[],
  incomingMessage: string,
): Promise<string> {
  if (history.length === 0) {
    return [
      "CONVERSATION CONTEXT:",
      "This is the beginning of the available conversation.",
      `Current incoming message: ${incomingMessage}`,
    ].join("\n");
  }

  const analysisHistory = history.slice(-MAX_ANALYSIS_MESSAGES);

  const analysisPrompt = [
    "You are a conversation-context analyzer.",
    "",
    "Your job is NOT to write the reply.",
    "Your job is to understand what is happening in the conversation so another model can write the reply naturally.",
    "",
    "Analyze the conversation as an actual ongoing chat between two people.",
    "",
    "Determine:",
    "- What the relationship and communication dynamic currently feels like.",
    "- The current topic or topics.",
    "- What the other person is actually saying or asking now.",
    "- Any unanswered questions or unresolved points from earlier messages.",
    "- Important references to earlier parts of the conversation.",
    "- What the other person appears to expect from the reply.",
    "- Emotional tone and intensity.",
    "- Whether the latest message is serious, casual, joking, teasing, affectionate, irritated, neutral, etc.",
    "- Whether a short reaction, normal reply, or longer response makes sense.",
    "- Things that should NOT be mentioned because they would feel random or unnatural.",
    "- Any important continuity that should be preserved.",
    "",
    "Do not invent facts.",
    "Do not psychoanalyze unnecessarily.",
    "Do not assume hidden intentions without evidence.",
    "Do not write a response.",
    "Do not give multiple possible responses.",
    "",
    "Keep this analysis concise and practical.",
    "",
    "CURRENT INCOMING MESSAGE:",
    incomingMessage,
    "",
    "FULL AVAILABLE CONVERSATION HISTORY:",
    ...analysisHistory.map(
      (message, index) =>
        `${index + 1}. ${
          message.role === "user" ? "OTHER PERSON" : "OWNER"
        }: ${message.content}`,
    ),
  ].join("\n");

  try {
    const analysis = await generateReply(
      analysisPrompt,
      [],
      "Analyze the conversation above. Return only the conversation context analysis.",
    );

    return [
      "CONVERSATION CONTEXT ANALYSIS:",
      "Use this analysis to understand the ongoing conversation.",
      "It describes context, not a script to copy.",
      analysis,
    ].join("\n");
  } catch (err) {
    console.error("Conversation context analysis failed:", err);

    return [
      "CONVERSATION CONTEXT ANALYSIS:",
      "Context analysis was unavailable. Use the recent conversation history directly.",
    ].join("\n");
  }
}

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

  return transcribeAudio(base64, mimeType ?? "audio/ogg");
}

async function notifyOwner(
  ctx: Context,
  text: string,
): Promise<void> {
  if (!Number.isFinite(OWNER_USER_ID)) return;

  try {
    await ctx.api.sendMessage(OWNER_USER_ID, text);
  } catch (err) {
    console.error("Failed to notify owner:", err);
  }
}

export function registerBusinessHandlers(bot: Bot): void {
  async function processBatch(key: string): Promise<void> {
    const state = pendingBatches.get(key);

    if (!state) return;

    state.timer = null;

    if (state.processing || state.messages.length === 0) {
      return;
    }

    state.processing = true;

    const batch = state.messages.splice(0);

    let typing: { stop: () => void } | null = null;

    const latest = batch[batch.length - 1];

    if (!latest) {
      state.processing = false;
      pendingBatches.delete(key);
      return;
    }

    const ctx = latest.ctx;
    const msg = ctx.update.business_message;

    try {
      if (!msg) return;

      const bizConnId = msg.business_connection_id;

      if (!bizConnId) {
        console.error("Missing business_connection_id");
        return;
      }

      const chatId = msg.chat.id;

      const combinedText = batch
        .map((item) => item.text)
        .join("\n");

      console.log(
        `Processing ${batch.length} message(s) together in chat ${chatId}.`,
      );

      /**
       * Complete stored conversation.
       *
       * This can now contain up to 1000 messages.
       */
      const fullHistory = getHistory(key);

      /**
       * Recent detailed context for the final reply.
       *
       * Older history is still analyzed by buildConversationContext().
       */
      const recentHistory = getRecentHistory(
        key,
        RECENT_CONTEXT_MESSAGES,
      );

      if (NATURAL_TYPING) {
        const gap = decideGapMs(key);

        if (gap > 0) {
          await sleep(gap);
        }
      }

      typing = NATURAL_TYPING
        ? startTyping(ctx, chatId, bizConnId)
        : null;

      /**
       * Run conversation understanding BEFORE writing the reply.
       *
       * This is the important new layer.
       */
      const conversationContext =
        await buildConversationContext(
          fullHistory,
          combinedText,
        );

      /**
       * Style retrieval is still based on the actual writing style
       * system that already exists in the project.
       */
      const styleContext = await buildStyleContext(
        combinedText,
        fullHistory,
      );

      const systemPrompt = [
        composeSystemPrompt(chatId, latest.username),

        conversationContext,

        styleContext,

        [
          "LATEST MESSAGE / BATCH:",
          "The latest user input may contain several consecutive messages.",
          "Analyze all of them together as one conversation sequence.",
          "Respond once to the complete sequence, not separately to each message.",
          "",
          "RESPONSE GENERATION:",
          "- Use the conversation context to understand what is actually happening.",
          "- Use the recent conversation history for exact wording and continuity.",
          "- Use the older conversation analysis for long-term context.",
          "- Use the style examples to reproduce the owner's natural writing habits.",
          "- The conversation context is guidance, not text to copy.",
          "- The style examples are guidance, not text to copy.",
          "",
          "CONVERSATION NATURALNESS:",
          "- Respond to what was actually said, not to an imagined deeper meaning.",
          "- Do not treat every statement as an invitation to give advice or emotional support.",
          "- Do not automatically praise or validate the other person's opinions.",
          "- Do not turn a simple statement into a long emotional response.",
          "- Do not add a question unless it genuinely belongs in the conversation.",
          "- Do not introduce an unrelated subject just to continue chatting.",
          "- Do not use the same response structure repeatedly.",
          "- Do not repeat the incoming message in different words.",
          "- If a natural short response is sufficient, stop there.",
          "- Maintain continuity with the existing conversation.",
          "- Never invent facts or personal experiences.",
          "- Keep the response proportional to the incoming messages.",
          "- Do not produce multiple alternative replies.",
          "- Write exactly one natural message.",
          "",
          "VERY IMPORTANT:",
          "Do not write like an AI assistant.",
          "Do not explain that you are analyzing the conversation.",
          "Do not mention prompts, instructions, context, style examples, memory or AI.",
          "Do not produce polished generic social-media language.",
          "Do not use filler such as 'that's sweet', 'I love that', 'here's a little one for you', or similar generic phrases unless that exact kind of reaction genuinely fits the conversation.",
          "A short, imperfect, casual human reaction is often better than a polished paragraph.",
          "Match the natural rhythm and approximate length of the message you are replying to.",
          "If the other person writes one short sentence, do not automatically answer with a long paragraph.",
          "If they send several substantial messages, address the important points without artificially making the response long.",
        ].join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n");

      const genStartedAt = Date.now();

      let reply: string;

      try {
        /**
         * Final response generation uses the recent detailed
         * conversation plus the long-term analysis.
         *
         * This prevents the final request from becoming huge
         * while still giving it awareness of the entire chat.
         */
        reply = await generateReply(
          systemPrompt,
          recentHistory,
          combinedText,
        );
      } catch (err) {
        console.error(`Model error for chat ${chatId}:`, err);

        await notifyOwner(
          ctx,
          `⚠️ The model failed to answer chat ${chatId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );

        return;
      }

      if (typing) {
        const remaining =
          typingMs(reply) - (Date.now() - genStartedAt);

        if (remaining > 0) {
          await sleep(remaining);
        }
      }

      try {
        await ctx.api.sendMessage(chatId, reply, {
          business_connection_id: bizConnId,
        });

        /**
         * Save the incoming batch and our reply only AFTER
         * Telegram successfully accepted the outgoing message.
         *
         * This preserves the existing behavior and prevents
         * failed sends from polluting the conversation history.
         */
        addMessage(key, "user", combinedText);
        addMessage(key, "model", reply);

        lastReplyAt.set(key, Date.now());

        console.log(
          `Sent one reply to chat ${chatId} for ${batch.length} message(s).`,
        );
      } catch (err) {
        if (isInactiveChatError(err)) {
          console.warn(
            `Chat ${chatId} outside 24h activity window — skipping.`,
          );
          return;
        }

        console.error(
          `Failed to send reply to chat ${chatId}:`,
          err,
        );

        await notifyOwner(
          ctx,
          `⚠️ Couldn't send reply to chat ${chatId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    } finally {
      typing?.stop();

      state.processing = false;

      if (state.messages.length > 0 && !state.timer) {
        state.timer = setTimeout(() => {
          void processBatch(key);
        }, BATCH_WAIT_MS);
      }

      if (state.messages.length === 0 && !state.timer) {
        pendingBatches.delete(key);
      }
    }
  }

  function scheduleBatch(key: string): void {
    let state = pendingBatches.get(key);

    if (!state) {
      state = {
        messages: [],
        timer: null,
        processing: false,
      };

      pendingBatches.set(key, state);
    }

    if (state.timer) {
      clearTimeout(state.timer);
    }

    state.timer = setTimeout(() => {
      void processBatch(key);
    }, BATCH_WAIT_MS);
  }

  // 1. Business connection lifecycle.
  bot.on("business_connection", async (ctx) => {
    const conn = ctx.businessConnection;
    const canReply = extractCanReply(conn);

    if (!conn.is_enabled) {
      connections.delete(conn.id);

      for (const [key, state] of pendingBatches) {
        if (key.startsWith(`${conn.id}:`)) {
          if (state.timer) clearTimeout(state.timer);
          pendingBatches.delete(key);
        }
      }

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
          "Enable 'Reply to messages' in Telegram → Chat Automation.",
      );
    }
  });

  // 2. Incoming business messages.
  bot.on("business_message", async (ctx) => {
    const msg = ctx.update.business_message;

    if (!msg) return;

    const bizConnId = msg.business_connection_id;
    const chatId = msg.chat.id;
    const fromId = msg.from?.id;

    if (!bizConnId) return;

    console.log(
      `business_message from id=${fromId}` +
        `${msg.from?.username ? ` @${msg.from.username}` : ""}` +
        ` in chat ${chatId}`,
    );

    if (
      fromId !== undefined &&
      fromId === OWNER_USER_ID
    ) {
      return;
    }

    const conn = connections.get(bizConnId);

    if (conn && !conn.canReply) {
      console.warn(
        `Connection ${bizConnId} lacks can_reply; skipping chat ${chatId}.`,
      );
      return;
    }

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
          `⚠️ Couldn't transcribe a voice message in chat ${chatId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );

        return;
      }
    }

    const finalText = text;

    if (!finalText) return;

    const key = sessionKey(
      bizConnId,
      chatId,
    );

    let state = pendingBatches.get(key);

    if (!state) {
      state = {
        messages: [],
        timer: null,
        processing: false,
      };

      pendingBatches.set(key, state);
    }

    state.messages.push({
      ctx,
      text: finalText,
      username: msg.from?.username,
    });

    console.log(
      `Queued message in chat ${chatId}. ` +
        `Pending messages: ${state.messages.length}`,
    );

    scheduleBatch(key);
  });

  // 3. Deleted business messages.
  bot.on("deleted_business_messages", (ctx) => {
    const del = ctx.update.deleted_business_messages;

    console.log(
      `Messages deleted in chat ${del.chat.id} ` +
        `(connection ${del.business_connection_id})`,
    );
  });
}
