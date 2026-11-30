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
  addMessage,
  clearByConnection,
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

async function buildStyleContext(
  incomingMessage: string,
): Promise<string> {
  const profile = getStyleProfile();
  const examples = await getStyleExamples(incomingMessage, 5);

  console.log(`Style context prepared. Examples: ${examples.length}`);

  const sections: string[] = [];

  if (profile) {
    sections.push(profile);
  }

  if (examples.length > 0) {
    sections.push(
      [
        "REAL CONVERSATION EXAMPLES FROM THE OWNER'S TELEGRAM HISTORY:",
        "These are authentic examples of how the owner has replied to other people.",
        "Study these examples very carefully before writing the reply.",
        "Use them as evidence of the owner's real conversational habits.",
        "Pay attention to vocabulary, sentence structure, message length, punctuation, language mixing, emotional intensity and level of English.",
        "Adapt the owner's actual writing behavior instead of producing generic chatbot language.",
        "Do not copy exact phrases unless they naturally occur as ordinary language.",
        "Never reuse personal details from these examples as facts about the current conversation.",
        "",
        ...examples.map(
          (example, index) =>
            `Example ${index + 1}:\n` +
            `Incoming message: ${example.incoming}\n` +
            `Owner's actual reply: ${example.reply}`,
        ),
      ].join("\n\n"),
    );
  }

  sections.push(
    [
      "STYLE IMITATION RULES:",
      "- Prioritize the owner's demonstrated writing habits over generic chatbot language.",
      "- Do not sound like a customer support agent, interviewer or enthusiastic assistant.",
      "- Avoid generic reactions such as 'That's interesting!', 'Great!', 'Tell me more!' unless they genuinely fit.",
      "- Do not automatically end every reply with a question.",
      "- Do not turn one simple message into several questions.",
      "- Do not overexplain obvious things.",
      "- Do not artificially compliment the other person.",
      "- Avoid repetitive openings, predictable reactions and forced friendliness.",
      "- Use natural variations in reply length. Sometimes a short sentence is enough.",
      "- Do not force slang, emojis, lowercase writing or mistakes into every message.",
      "- Respond to the actual meaning and emotional tone of the message.",
      "- If the other person is joking, respond naturally instead of explaining the joke.",
      "- If the other person gives a short answer, do not automatically produce a long response.",
      "- Never invent personal experiences, memories, interests or facts to make a reply sound convincing.",
      "- Examples are style references, not a source of biographical information.",
      "- Reproduce the owner's underlying writing habits as closely as appropriate, without copying exact phrases from the examples.",
      "- Naturalness is more important than following every style statistic mechanically.",
      "- Match the owner's actual level of English and natural imperfections when the conversation is in English.",
      "- Do not automatically rewrite the owner's style into fluent, polished or textbook English.",
      "- If the owner's real examples contain mixed languages, preserve that kind of natural language mixing when it fits the conversation.",
      "- Prefer the owner's demonstrated conversational simplicity over elegant or emotionally polished wording.",
      "- Do not add romantic, emotional or supportive phrases just because they sound appropriate; only use them when they naturally fit the current conversation.",
      "- Do not turn a simple emotional exchange into a motivational speech or relationship summary.",
      "- When the other person expresses affection, respond naturally and proportionally rather than escalating the emotion.",
      "- Use the retrieved examples as evidence of how the owner actually writes, not merely as inspiration for the topic.",
      "- Do not make every response emotionally intense just because the conversation is romantic.",
      "- Do not use polished phrases like 'I feel like we can overcome anything together' unless this kind of wording is actually supported by the owner's examples.",
      "- When a short, simple reply fits the owner's style, prefer the short reply.",
      "- It is acceptable for the reply to be grammatically imperfect if that matches the owner's demonstrated writing style.",
      "- Do not intentionally add random mistakes just to imitate the owner.",
    ].join("\n"),
  );

  return sections.join("\n\n");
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

      const history = getHistory(key);

      // Start typing before semantic search.
      // The first semantic-index build can take some time.
      if (NATURAL_TYPING) {
        const gap = decideGapMs(key);

        if (gap > 0) {
          await sleep(gap);
        }
      }

      typing = NATURAL_TYPING
        ? startTyping(ctx, chatId, bizConnId)
        : null;

      // Semantic style search.
      // On the first run this may build the embedding index.
      const styleContext = await buildStyleContext(combinedText);

      const systemPrompt = [
        composeSystemPrompt(chatId, latest.username),
        styleContext,
        [
          "MESSAGE BATCH ANALYSIS:",
          "The latest user input may contain several consecutive messages.",
          "Analyze all of them together as one conversation sequence.",
          "Consider the full available conversation history.",
          "Identify the main point, questions, emotions and intentions.",
          "Respond once to the complete sequence, not separately to each message.",
          "Address all important unanswered questions naturally.",
          "Do not repeat answers.",
          "Use previous context to understand references and maintain continuity.",
          "",
          "CONVERSATION NATURALNESS:",
          "Do not ask a question just to keep the conversation going.",
          "Do not force a new topic when the current topic has naturally ended.",
          "Do not respond to every detail individually if one natural response covers the message.",
          "Avoid generic chatbot phrases and repetitive conversation patterns.",
          "Do not invent information when you do not know the answer.",
          "Prefer a believable, contextually appropriate response over an overly polished one.",
          "Match the natural level of effort of the conversation.",
          "A short incoming message can deserve a short reply.",
          "Do not add emotional intensity that is not already present.",
        ].join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n");

      const genStartedAt = Date.now();

      let reply: string;

      try {
        reply = await generateReply(
          systemPrompt,
          history,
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

        console.error(`Failed to send reply to chat ${chatId}:`, err);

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

      console.log(`Business connection disabled: ${conn.id}`);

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

    if (fromId !== undefined && fromId === OWNER_USER_ID) {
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

    const key = sessionKey(bizConnId, chatId);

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