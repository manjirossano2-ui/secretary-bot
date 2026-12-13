import {
  Bot,
  GrammyError,
  type Context,
} from "grammy";

import {
  generateReply,
  transcribeAudio,
} from "../ai";

import {
  generateReplyWithImages,
  type OpenAIImage,
} from "../ai/openai";

import {
  buildSystemPrompt,
} from "../profile/voice";

import {
  getContactContext,
} from "../profile/contacts";

import {
  buildFactsContext,
} from "../profile/facts";

import {
  getStyleExamples,
  getStyleProfile,
} from "../history/style";

import {
  sessionKey,
  getHistory,
  addMessage,
  clearByConnection,
  type Message,
} from "../store/sessions";

import {
  buildMediaContext,
  getMedia,
} from "../media/library";


const OWNER_USER_ID = Number(
  process.env.OWNER_USER_ID,
);

const TELEGRAM_BOT_TOKEN =
  process.env.TELEGRAM_BOT_TOKEN ?? "";

const SYSTEM_PROMPT = process.env.SYSTEM_PROMPT ??
  "You are Ye. Reply naturally in the first person, using the configured personal profile, conversation history and writing style. Write concise, casual private messages. Do not introduce yourself as an assistant or discuss AI even if directly asked.";

const COMPOSED_SYSTEM_PROMPT =
  buildSystemPrompt(SYSTEM_PROMPT);

const OWNER_TIMEZONE =
  process.env.OWNER_TIMEZONE ??
  "Asia/Tashkent";

const BATCH_WAIT_MS = 6000;

const NATURAL_TYPING =
  (process.env.NATURAL_TYPING ?? "true")
    .toLowerCase() !== "false";

const PRESENT_GAP_MS:
  readonly [number, number] = [1000, 12000];

const AWAY_GAP_MS:
  readonly [number, number] = [30000, 120000];

const ACTIVE_WINDOW_MS = 60000;

const AWAY_CHANCE_ACTIVE = 0.08;
const AWAY_CHANCE_IDLE = 0.3;

const lastReplyAt =
  new Map<string, number>();


function sleep(
  ms: number,
): Promise<void> {
  return new Promise(
    (resolve) => setTimeout(resolve, ms),
  );
}


function randRange(
  [min, max]:
    readonly [number, number],
): number {
  return (
    min +
    Math.random() *
      (max - min)
  );
}


function decideGapMs(
  key: string,
): number {
  const sinceLast =
    Date.now() -
    (lastReplyAt.get(key) ?? 0);

  const awayChance =
    sinceLast < ACTIVE_WINDOW_MS
      ? AWAY_CHANCE_ACTIVE
      : AWAY_CHANCE_IDLE;

  return randRange(
    Math.random() < awayChance
      ? AWAY_GAP_MS
      : PRESENT_GAP_MS,
  );
}


function typingMs(
  reply: string,
): number {
  return Math.min(
    Math.max(
      reply.length * 45,
      1500,
    ),
    8000,
  );
}



function detectLanguage(
  text: string,
): "english" | "russian" | "ukrainian" | "other" {
  const value = text.trim().toLowerCase();
  if (!value) return "other";

  const cyrillic = value.match(/[а-яёіїєґ]/g)?.length ?? 0;
  const latin = value.match(/[a-z]/g)?.length ?? 0;

  const ukrainianMarkers =
    (value.match(/[іїєґ]/g)?.length ?? 0) +
    (value.match(/\\b(це|що|як|ти|ви|я|не|так|мені|тебе|вас|зараз|дуже|ще|де|звідки|граю|граєш)\\b/g)?.length ?? 0) * 2;

  const russianMarkers =
    (value.match(/[ё]/g)?.length ?? 0) +
    (value.match(/\\b(это|что|как|ты|вы|я|не|так|мне|тебя|вас|сейчас|очень|ещё|где|откуда|играю|играешь)\\b/g)?.length ?? 0) * 2;

  const englishMarkers =
    (value.match(/\\b(i|im|i'm|you|your|what|where|why|how|are|is|am|do|does|did|from|about|with|and|the|a|an|to|of|in|on|my|me|remember|playing|play|like|lol|hey|sup|yeah|nah|not|much|just|really|still|here|there|now)\\b/g)?.length ?? 0) * 2 +
    (value.match(/\\b(what's|where's|how's|don't|can't|won't|isn't|aren't|didn't)\\b/g)?.length ?? 0) * 2;

  if (ukrainianMarkers > russianMarkers && ukrainianMarkers > 0) return "ukrainian";
  if (russianMarkers > ukrainianMarkers && russianMarkers > 0) return "russian";
  if (englishMarkers > 0 && latin >= cyrillic) return "english";
  if (cyrillic > latin) return "russian";
  if (latin > 0) return "english";
  return "other";
}

function languageGuardFailed(
  reply: string,
  expectedLanguage: "english" | "russian" | "ukrainian" | "other",
): boolean {
  const value = reply.trim().toLowerCase();
  if (!value || expectedLanguage === "other") return false;

  const cyrillic = value.match(/[а-яёіїєґ]/g)?.length ?? 0;
  const latin = value.match(/[a-z]/g)?.length ?? 0;

  if (expectedLanguage === "english") return cyrillic >= 2;

  if (expectedLanguage === "russian") {
    const russianMarkers =
      (value.match(/[а-яё]/g)?.length ?? 0) +
      (value.match(/\\b(это|что|как|ты|вы|я|не|так|мне|тебя|вас|сейчас|очень|ещё|где|откуда|играю|играешь)\\b/g)?.length ?? 0) * 2;
    return latin > 4 && russianMarkers < 2;
  }

  if (expectedLanguage === "ukrainian") {
    const ukrainianMarkers =
      (value.match(/[іїєґ]/g)?.length ?? 0) +
      (value.match(/\\b(це|що|як|ти|ви|я|не|так|мені|тебе|вас|зараз|дуже|ще|де|звідки|граю|граєш)\\b/g)?.length ?? 0) * 2;
    return latin > 4 && ukrainianMarkers < 2;
  }

  return false;
}

function buildLanguageGuard(
  language: "english" | "russian" | "ukrainian" | "other",
): string {
  if (language === "english") {
    return [
      "HARD LANGUAGE GUARD:",
      "The latest incoming message is ENGLISH.",
      "Your reply MUST be entirely in English.",
      "Do not use Russian or Ukrainian words, Cyrillic text, or Russian/Ukrainian phrases.",
      "Do not follow the language of older messages if it conflicts with the latest message.",
      "Reply to the latest message specifically.",
    ].join("\
");
  }

  if (language === "russian") {
    return [
      "HARD LANGUAGE GUARD:",
      "The latest incoming message is RUSSIAN.",
      "Your reply MUST be entirely in Russian.",
      "Do not switch to English or Ukrainian because older messages use another language.",
      "Reply to the latest message specifically.",
    ].join("\
");
  }

  if (language === "ukrainian") {
    return [
      "HARD LANGUAGE GUARD:",
      "The latest incoming message is UKRAINIAN.",
      "Your reply MUST be entirely in Ukrainian.",
      "Do not switch to English or Russian because older messages use another language.",
      "Reply to the latest message specifically.",
    ].join("\
");
  }

  return [
    "HARD LANGUAGE GUARD:",
    "The latest message has no reliable language signal.",
    "Use the language of the immediately preceding user message.",
    "Reply to the latest message specifically.",
  ].join("\
");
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
        await ctx.api.sendChatAction(
          chatId,
          "typing",
          {
            business_connection_id:
              bizConnId,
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


interface ConnectionInfo {
  id: string;
  userChatId: number;
  canReply: boolean;
  isEnabled: boolean;
}


const connections =
  new Map<string, ConnectionInfo>();


interface QueuedMessage {
  ctx: Context;
  text: string;
  username?: string;
  images?: OpenAIImage[];
}


interface PendingBatch {
  messages: QueuedMessage[];
  timer:
    ReturnType<typeof setTimeout>
    | null;
  processing: boolean;
}


/*
 * Pending message batches by
 * business connection + chat.
 */
const pendingBatches =
  new Map<string, PendingBatch>();


/*
 * Telegram can echo messages sent by the Business account back as
 * business_message updates. We already save bot replies ourselves, so
 * those echoed updates must not be saved a second time.
 *
 * Manual messages sent by the owner are NOT put into this cache and are
 * therefore saved into the same conversation history as model messages.
 */
const recentBotOutgoing =
  new Map<string, Array<{ text: string; at: number }>>();

function markBotOutgoing(
  key: string,
  text: string,
): void {
  const now = Date.now();
  const items = recentBotOutgoing.get(key) ?? [];

  items.push({
    text: text.trim(),
    at: now,
  });

  recentBotOutgoing.set(
    key,
    items.filter((item) => now - item.at < 30_000),
  );
}

function consumeBotOutgoing(
  key: string,
  text: string,
): boolean {
  const now = Date.now();
  const items = recentBotOutgoing.get(key) ?? [];
  const normalized = text.trim();

  const index = items.findIndex(
    (item) =>
      now - item.at < 30_000 &&
      item.text === normalized,
  );

  if (index < 0) {
    recentBotOutgoing.set(
      key,
      items.filter((item) => now - item.at < 30_000),
    );

    return false;
  }

  items.splice(index, 1);

  if (items.length > 0) {
    recentBotOutgoing.set(key, items);
  } else {
    recentBotOutgoing.delete(key);
  }

  return true;
}


function extractCanReply(
  conn: unknown,
): boolean {
  const c = conn as {
    rights?: {
      can_reply?: boolean;
    };
    can_reply?: boolean;
  };

  return (
    c.rights?.can_reply ??
    c.can_reply ??
    false
  );
}


function isInactiveChatError(
  err: unknown,
): boolean {
  return (
    err instanceof GrammyError &&
    err.description.includes(
      "BUSINESS_CHAT_INACTIVE",
    )
  );
}


function ownerContext(): string {
  const now =
    new Intl.DateTimeFormat(
      "en-GB",
      {
        timeZone:
          OWNER_TIMEZONE,
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      },
    ).format(new Date());

  return (
    `Current date and time (${OWNER_TIMEZONE}): ${now}. ` +
    `Use this if asked about the time or date — do not guess.`
  );
}


export function composeSystemPrompt(
  chatId: number,
  username?: string,
): string {
  return [
    COMPOSED_SYSTEM_PROMPT,
    buildFactsContext(),
    ownerContext(),
    getContactContext(
      chatId,
      username,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
}


async function buildStyleContext(
  incomingMessage: string,
  history: Message[],
): Promise<string> {
  const profile =
    getStyleProfile();

  const recentIncoming =
    history
      .filter(
        (message) =>
          message.role === "user",
      )
      .slice(-6)
      .map(
        (message) =>
          message.content.trim(),
      )
      .filter(Boolean);

  const contextualQuery = [
    ...recentIncoming,
    incomingMessage.trim(),
  ]
    .filter(Boolean)
    .join("\n");

  const examples =
    await getStyleExamples(
      contextualQuery,
      8,
    );

  console.log(
    `Style context prepared. Examples: ${examples.length}. ` +
    `Context messages: ${
      recentIncoming.length + 1
    }.`,
  );

  const sections: string[] =
    [];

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

      "ANTI-TEMPLATE CONVERSATION RULES:",
      "- Do not default to stock replies such as 'just chilling', 'not much', 'what about you?', 'what's up?', 'how about you?', 'that's nice' or similar filler.",
      "- Do not use a generic follow-up question just because the other person gave a casual message.",
      "- If the incoming message is casual and does not contain a real question, a natural reaction without a question is often better.",
      "- React to the specific wording, joke, topic or emotion instead of using a generic conversation starter.",
      "- Do not automatically mirror the other person's wording with a formulaic answer.",
      "- Avoid making every reply follow the same pattern: reaction + 'lol' + question.",
      "- Avoid repeating the same phrases across nearby replies, even if they are common in casual speech.",
      "- If there is nothing meaningful to add, a short natural reaction is preferable to inventing a topic.",
      "- Questions should come from genuine curiosity about what was actually said, not from a rule to keep the conversation going.",
      "- Natural conversation can end a turn without asking anything back.",

      "LANGUAGE MATCHING:",
      "- Reply in the same language as the latest incoming message.",
      "- If the latest incoming message is in English, reply in English.",
      "- If the latest incoming message is in Russian, reply in Russian.",
      "- If the latest incoming message is in Ukrainian, reply in Ukrainian.",
      "- Do not switch languages merely because previous messages or system instructions use another language.",
      "- Conversation history may contain multiple languages. Use the language of the latest incoming message as the default language for the reply.",
      "- If the latest message mixes languages, use the dominant language of that message.",
      "- If the latest message contains only emojis, a sticker, or a GIF with no clear language, continue using the language of the immediately preceding user message.",

      "- Return one message, not several alternatives.",
    ].join("\n"),
  );

  return sections.join(
    "\n\n",
  );
}


async function transcribeVoice(
  ctx: Context,
  fileId: string,
  mimeType?: string,
): Promise<string> {
  const file =
    await ctx.api.getFile(
      fileId,
    );

  if (!file.file_path) {
    throw new Error(
      "Telegram returned no file_path",
    );
  }

  const url =
    `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${file.file_path}`;

  const res =
    await fetch(url);

  if (!res.ok) {
    throw new Error(
      `voice download failed: ${res.status}`,
    );
  }

  const base64 =
    Buffer.from(
      await res.arrayBuffer(),
    ).toString("base64");

  return transcribeAudio(
    base64,
    mimeType ?? "audio/ogg",
  );
}


async function downloadTelegramPhoto(
  ctx: Context,
  fileId: string,
): Promise<OpenAIImage> {
  const file = await ctx.api.getFile(fileId);

  if (!file.file_path) {
    throw new Error("Telegram returned no photo file_path");
  }

  const url =
    `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${file.file_path}`;

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Photo download failed: ${response.status}`);
  }

  const bytes = Buffer.from(await response.arrayBuffer());

  if (bytes.length === 0) {
    throw new Error("Telegram returned an empty photo file");
  }

  // Telegram photo sizes are JPEG images.
  return {
    base64: bytes.toString("base64"),
    mimeType: "image/jpeg",
  };
}


async function notifyOwner(
  ctx: Context,
  text: string,
): Promise<void> {
  if (
    !Number.isFinite(
      OWNER_USER_ID,
    )
  ) {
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


/**
 * Finds media commands generated by the model.
 *
 * Expected format:
 *
 * [[MEDIA:sticker:laugh]]
 * [[MEDIA:gif:laugh_gif]]
 *
 * The command is removed from the visible text.
 */
function extractMediaCommand(
  text: string,
): {
  text: string;
  mediaId?: string;
  mediaType?: "sticker" | "gif";
} {
  const match =
    text.match(
      /\[\[MEDIA:(sticker|gif):([a-zA-Z0-9_-]+)\]\]/i,
    );

  if (!match) {
    return {
      text: text.trim(),
    };
  }

  const mediaType =
    match[1]?.toLowerCase() as
      | "sticker"
      | "gif";

  const mediaId =
    match[2];

  const cleanText =
    text
      .replace(
        match[0],
        "",
      )
      .trim();

  return {
    text: cleanText,
    mediaId,
    mediaType,
  };
}


/**
 * Sends selected media through the Business connection.
 */
async function sendMedia(
  ctx: Context,
  chatId: number,
  bizConnId: string,
  mediaId: string,
  mediaType: "sticker" | "gif",
): Promise<void> {
  const media =
    getMedia(mediaId);

  if (!media) {
    console.warn(
      `Media "${mediaId}" not found in library.`,
    );

    return;
  }

  if (
    media.type !== mediaType
  ) {
    console.warn(
      `Media "${mediaId}" type mismatch. ` +
      `Expected ${mediaType}, got ${media.type}.`,
    );

    return;
  }

  if (mediaType === "sticker") {
    await ctx.api.sendSticker(
      chatId,
      media.fileId,
      {
        business_connection_id:
          bizConnId,
      },
    );

    return;
  }

  await ctx.api.sendAnimation(
    chatId,
    media.fileId,
    {
      business_connection_id:
        bizConnId,
    },
  );
}


export function registerBusinessHandlers(
  bot: Bot,
): void {

  async function processBatch(
    key: string,
  ): Promise<void> {
    const state =
      pendingBatches.get(key);

    if (!state) {
      return;
    }

    state.timer = null;

    if (
      state.processing ||
      state.messages.length === 0
    ) {
      return;
    }

    state.processing = true;

    const batch =
      state.messages.splice(0);

    let typing:
      { stop: () => void }
      | null = null;

    const latest =
      batch[
        batch.length - 1
      ];

    if (!latest) {
      state.processing =
        false;

      pendingBatches.delete(
        key,
      );

      return;
    }

    const ctx =
      latest.ctx;

    const msg =
      ctx.update
        .business_message;

    try {
      if (!msg) {
        return;
      }

      const bizConnId =
        msg.business_connection_id;

      if (!bizConnId) {
        console.error(
          "Missing business_connection_id",
        );

        return;
      }

      const chatId =
        msg.chat.id;

      const combinedText =
        batch
          .map(
            (item) =>
              item.text,
          )
          .join("\n");

      const images = batch.flatMap(
        (item) => item.images ?? [],
      );

      console.log(
        `Collected ${images.length} photo(s) across ${batch.length} message(s) for chat ${chatId}.`,
      );

      const generate = (
        prompt: string,
        past: Message[],
        message: string,
      ): Promise<string> => {
        if (images.length > 0) {
          return generateReplyWithImages(
            prompt,
            past,
            message,
            images,
          );
        }

        return generateReply(prompt, past, message);
      };

      console.log(
        `Processing ${batch.length} message(s) together in chat ${chatId}.`,
      );

      /*
       * Full stored conversation history.
       */
      const history =
        getHistory(key);

      console.log(
        `Loaded ${history.length} stored conversation messages for chat ${chatId}.`,
      );

      if (NATURAL_TYPING) {
        const gap =
          decideGapMs(key);

        if (gap > 0) {
          await sleep(gap);
        }
      }

      typing =
        NATURAL_TYPING
          ? startTyping(
              ctx,
              chatId,
              bizConnId,
            )
          : null;

      const latestLanguage =
        detectLanguage(latest.text);

      console.log(
        `Detected latest message language: ${latestLanguage} for chat ${chatId}.`,
      );

      const styleContext =
        await buildStyleContext(
          combinedText,
          history,
        );

      /*
       * Media library.
       *
       * This tells the model which stickers/GIFs
       * actually exist and what they mean.
       */
      const mediaContext =
        buildMediaContext();

      const systemPrompt =
        [
          composeSystemPrompt(
            chatId,
            latest.username,
          ),

          styleContext,

          mediaContext,

          [
            "MEDIA USAGE:",
            "",
            "You have access to a library of real Telegram stickers and GIFs from the account owner's personal collection.",
            "Only use media IDs that appear in MEDIA LIBRARY.",
            "",
            "MEDIA IS PART OF THE OWNER'S NATURAL WAY OF TALKING.",
            "Use it as a natural emotional reaction when the conversation calls for it.",
            "",
            "IMPORTANT MEDIA DECISION:",
            "When the incoming message clearly expresses a strong recognizable emotion that matches an available media item, you SHOULD use media.",
            "Do not unnecessarily avoid media when there is an obvious matching reaction.",
            "Media should feel like something a real person would naturally send in this exact situation.",
            "",
            "EMOTION → MEDIA SELECTION:",
            "",
            "LAUGHTER / FUNNY / ROFL:",
            "- If the message is genuinely funny, ridiculous, absurd, or invites a laughing reaction, strongly prefer laugh or laugh_gif.",
            "",
            "SHOCK / SURPRISE / DISBELIEF:",
            "- If the message is unexpected, unbelievable, shocking, or strongly surprising, strongly prefer shock or shock_gif.",
            "",
            "ANGER / ANNOYANCE / 'НУ БЛЯ':",
            "- If the emotional reaction is irritation, anger, frustration, or 'ну бля', strongly prefer angry or angry_gif.",
            "",
            "CUTE / AFFECTION / SOFTNESS / FLIRT:",
            "- If the message is clearly cute, sweet, affectionate, tender, flirty, or expresses genuine fondness, strongly prefer cute or love_gif.",
            "- Examples include phrases like: 'ой какой милый', 'какой ты милый', 'ой какой лапочка', 'это так мило', '🥺', '😍', 'какой хороший'.",
            "- A message like 'ой какой милый 🥺' is a clear cute/affection reaction and SHOULD normally include cute or love_gif.",
            "",
            "SADNESS / SYMPATHY:",
            "- If the person expresses real sadness, disappointment, emotional pain, or something deserving sympathy, strongly prefer sad or sad_gif.",
            "",
            "CRINGE / AWKWARDNESS:",
            "- If something is awkward, embarrassing, ridiculous in an uncomfortable way, or genuinely cringe, strongly prefer cringe or cringe_gif.",
            "",
            "CONFUSION / 'ЧТО ЗА ХУЙНЯ':",
            "- If the reaction is confusion, incomprehension, or 'я вообще не понял', strongly prefer confused_gif.",
            "",
            "FACEPALM / 'НУ ЕБАТЬ':",
            "- If the situation calls for a facepalm, exasperation, or reaction to someone's obvious mistake or absurd behavior, strongly prefer facepalm_gif.",
            "",
            "MEDIA STRENGTH:",
            "- Clear emotional reaction → media is preferred.",
            "- Strong emotional reaction → media should usually be used.",
            "- Weak or ambiguous emotion → media may be omitted.",
            "- Neutral/informational message → normally no media.",
            "",
            "CONTEXT:",
            "- Choose media based on the incoming message AND the whole conversation context.",
            "- Understand the emotion first, then choose the closest available media.",
            "- Do not choose media solely because an isolated keyword appears.",
            "- Do not use a strong emotional reaction for a mild message.",
            "- Do not use cute/flirty media when the conversation does not support affection.",
            "- Do not use sad media just because the word 'грустно' appears in an unrelated context.",
            "",
            "STICKER VS GIF:",
            "- Both stickers and GIFs can represent the same emotion.",
            "- Choose whichever feels more natural for the specific situation.",
            "- If both are equally suitable, freely choose one.",
            "- Do not send both.",
            "- Use at most ONE media item per reply.",
            "",
            "WHEN TO USE NO MEDIA:",
            "- Ordinary questions.",
            "- Factual or informational messages.",
            "- Neutral statements.",
            "- Serious conversations where a sticker/GIF would feel inappropriate.",
            "- Weak or ambiguous emotional signals.",
            "",
            "MEDIA FREQUENCY:",
            "- Do not use media in every reply.",
            "- Do not force media into neutral conversations.",
            "- But do not artificially avoid media when the emotional reaction is obvious.",
            "- Several consecutive media replies should still be avoided unless the conversation naturally calls for them.",
            "",
            "To attach media, put exactly ONE command at the VERY END of your reply:",
            "[[MEDIA:sticker:ID]]",
            "or:",
            "[[MEDIA:gif:ID]]",
            "",
            "Examples:",
            "ахах ну ты даёшь [[MEDIA:sticker:laugh]]",
            "бля, ну это уже пиздец [[MEDIA:gif:angry_gif]]",
            "ты серьёзно сейчас? [[MEDIA:sticker:shock]]",
            "ой какой милый 🥺 [[MEDIA:gif:love_gif]]",
            "ну ебать 🤦 [[MEDIA:gif:facepalm_gif]]",
            "",
            "The MEDIA command is technical and will be removed before the message is sent.",
            "Never explain the MEDIA command to the other person.",
            "Never mention the media library.",
            "Never mention that you are an AI.",
            "Never invent an ID.",
            "The ID must exactly match an ID from MEDIA LIBRARY.",
            "If no media genuinely fits, answer normally without a MEDIA command.",
          ].join("\n"),

          [
            "CURRENT CONVERSATION CONTEXT:",
            `You have access to the full available stored conversation history for this chat.`,
            `The history contains ${history.length} previous message entries.`,
            "",
            "Read the conversation history before deciding how to reply.",
            "Do not treat the latest message as an isolated conversation.",
            "Use earlier messages whenever they are relevant to the current situation.",
            "Remember previous topics, promises, preferences, jokes, disagreements, plans, names, references and conversational context.",
            "If an earlier topic is no longer relevant, do not force it into the reply.",
            "Do not mention that you were given conversation history.",
            "Do not summarize the history to the other person.",
            "",
            "MESSAGE BATCH ANALYSIS:",
            "The latest user input may contain several consecutive messages.",
            "Analyze all of them together as one conversation sequence.",
            "Identify the main point, questions, emotions and intentions.",
            "Respond once to the complete sequence, not separately to each message.",
            "Address important unanswered questions naturally.",
            "Do not repeat answers.",
            "Use previous context to understand references and maintain continuity.",
            "",
            "RESPONSE RHYTHM:",
            "- Match the natural rhythm of the current conversation.",
            "- Match the approximate length and energy of the incoming message when appropriate.",
            "- A short incoming message often deserves a short response.",
            "- A long or emotionally involved message can deserve a longer response.",
            "- Do not make a response longer just because you can.",
            "- Do not make every reply look equally polished or complete.",
            "- Natural conversation can contain short reactions, fragments, jokes, teasing and casual wording.",
            "- Do not turn every message into a carefully written paragraph.",
            "- Do not add a question just to keep the conversation alive.",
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
            "- Do not produce multiple alternative replies. Write one natural response.",
            "",
            "IMPORTANT HUMAN-LIKE BEHAVIOR:",
            "- Do not sound like a customer support agent.",
            "- Do not sound like an assistant explaining things unless the conversation actually calls for an explanation.",
            "- Do not use generic phrases such as 'that's interesting', 'I understand', 'that sounds nice', 'aww, that's sweet' unless they genuinely fit the owner's demonstrated style.",
            "- Do not manufacture enthusiasm.",
            "- Do not manufacture romance.",
            "- Do not manufacture empathy.",
            "- Do not add compliments simply because the other person said something personal.",
            "- React naturally first; elaborate only when the conversation requires it.",
            "- It is completely acceptable for the best reply to be very short.",
            "- It is completely acceptable for the best reply to contain no question.",
            "- Do not force the conversation forward.",
            "",
            "OUTPUT:",
            "Write exactly one reply that could naturally be sent as the account owner's next message.",
            "If media naturally fits the reply and a suitable item exists, include one MEDIA command exactly as instructed.",
            "Return only the reply and optional MEDIA command.",
          ].join("\n"),

          buildLanguageGuard(
            latestLanguage,
          ),
        ]
          .filter(Boolean)
          .join("\n\n");

      const genStartedAt =
        Date.now();

      let rawReply: string;

      try {
        rawReply =
          await generate(
            systemPrompt,
            history,
            combinedText,
          );

        let guardReply =
          extractMediaCommand(rawReply).text;

        if (
          languageGuardFailed(
            guardReply,
            latestLanguage,
          )
        ) {
          console.warn(
            `Language guard failed for chat ${chatId}. ` +
            `Expected ${latestLanguage}. Retrying generation.`,
          );

          const retryPrompt =
            [
              systemPrompt,
              "",
              "FINAL LANGUAGE OVERRIDE:",
              buildLanguageGuard(latestLanguage),
              "The previous draft violated the language requirement.",
              "Generate a completely new reply.",
              "Do not reuse the previous wording.",
              "Reply specifically to the latest incoming message.",
            ].join("\n");

          rawReply =
            await generate(
              retryPrompt,
              history,
              combinedText,
            );

          guardReply =
            extractMediaCommand(rawReply).text;

          if (
            languageGuardFailed(
              guardReply,
              latestLanguage,
            )
          ) {
            console.error(
              `Language guard still failed for chat ${chatId} after retry. ` +
              `Expected ${latestLanguage}.`,
            );

            /*
             * Final deterministic repair attempt.
             * If the full-history generation keeps copying another language,
             * remove the history from this final rewrite request and give the
             * model only the latest incoming message plus the hard language
             * requirement. This prevents old Russian/Ukrainian turns from
             * overriding the language of the current English message.
             */
            const repairPrompt =
              [
                "FINAL RESPONSE REPAIR:",
                buildLanguageGuard(latestLanguage),
                "The draft above was invalid because it used the wrong language.",
                "Generate only one short, natural reply to the latest incoming message.",
                "Do not mention the language correction.",
                "Do not use Cyrillic characters when English is required.",
                "Do not copy wording from older conversation messages.",
              ].join("\n");

            rawReply =
              await generate(
                repairPrompt,
                [],
                latest.text,
              );

            guardReply =
              extractMediaCommand(rawReply).text;

            if (
              languageGuardFailed(
                guardReply,
                latestLanguage,
              )
            ) {
              console.error(
                `Final language repair also failed for chat ${chatId}. ` +
                `Expected ${latestLanguage}.`,
              );
            } else {
              console.log(
                `Final language repair succeeded for chat ${chatId}.`,
              );
            }
          }
        }
      } catch (err) {
        console.error(
          `Model error for chat ${chatId}:`,
          err,
        );

        await notifyOwner(
          ctx,
          `⚠️ The model failed to answer chat ${chatId}: ${
            err instanceof Error
              ? err.message
              : String(err)
          }`,
        );

        return;
      }

      /*
       * Extract optional media command.
       */
      const {
        text: reply,
        mediaId,
        mediaType,
      } =
        extractMediaCommand(
          rawReply,
        );

      if (
        typing
      ) {
        const remaining =
          typingMs(
            reply,
          ) -
          (Date.now() -
            genStartedAt);

        if (
          remaining > 0
        ) {
          await sleep(
            remaining,
          );
        }
      }

      try {
        /*
         * Send text first.
         */
        if (reply) {
          markBotOutgoing(
            key,
            reply,
          );

          await ctx.api.sendMessage(
            chatId,
            reply,
            {
              business_connection_id:
                bizConnId,
            },
          );
        }

        /*
         * Then send the selected sticker/GIF.
         */
        if (
          mediaId &&
          mediaType
        ) {
          await sendMedia(
            ctx,
            chatId,
            bizConnId,
            mediaId,
            mediaType,
          );
        }

        /*
         * Save the conversation only after
         * Telegram successfully accepted
         * the outgoing message.
         */
        addMessage(
          key,
          "user",
          combinedText,
        );

        const historyReply =
          mediaId &&
          mediaType
            ? reply
              ? `${reply} [sent ${mediaType}: ${mediaId}]`
              : `[sent ${mediaType}: ${mediaId}]`
            : reply;

        addMessage(
          key,
          "model",
          historyReply,
        );

        lastReplyAt.set(
          key,
          Date.now(),
        );

        console.log(
          `Sent reply to chat ${chatId}` +
          (mediaId
            ? ` with ${mediaType} "${mediaId}".`
            : "."),
        );

      } catch (err) {
        if (
          isInactiveChatError(
            err,
          )
        ) {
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
            err instanceof Error
              ? err.message
              : String(err)
          }`,
        );
      }

    } finally {
      typing?.stop();

      state.processing =
        false;

      if (
        state.messages.length >
          0 &&
        !state.timer
      ) {
        state.timer =
          setTimeout(
            () =>
              void processBatch(
                key,
              ),
            BATCH_WAIT_MS,
          );
      }

      if (
        state.messages.length ===
          0 &&
        !state.timer
      ) {
        pendingBatches.delete(
          key,
        );
      }
    }
  }


  function scheduleBatch(
    key: string,
  ): void {
    let state =
      pendingBatches.get(
        key,
      );

    if (!state) {
      state = {
        messages: [],
        timer: null,
        processing: false,
      };

      pendingBatches.set(
        key,
        state,
      );
    }

    if (state.timer) {
      clearTimeout(
        state.timer,
      );
    }

    state.timer =
      setTimeout(
        () =>
          void processBatch(
            key,
          ),
        BATCH_WAIT_MS,
      );
  }


  /*
   * 1. Business connection lifecycle.
   */
  bot.on(
    "business_connection",
    async (ctx) => {
      const conn =
        ctx.businessConnection;

      const canReply =
        extractCanReply(
          conn,
        );

      if (
        !conn.is_enabled
      ) {
        connections.delete(
          conn.id,
        );

        for (
          const [
            key,
            state,
          ] of pendingBatches
        ) {
          if (
            key.startsWith(
              `${conn.id}:`,
            )
          ) {
            if (
              state.timer
            ) {
              clearTimeout(
                state.timer,
              );
            }

            pendingBatches.delete(
              key,
            );
          }
        }

        clearByConnection(
          conn.id,
        );

        console.log(
          `Business connection disabled: ${conn.id}`,
        );

        await notifyOwner(
          ctx,
          `🔌 Secretary Mode disconnected (connection ${conn.id}).`,
        );

        return;
      }

      connections.set(
        conn.id,
        {
          id: conn.id,
          userChatId:
            conn.user_chat_id,
          canReply,
          isEnabled:
            conn.is_enabled,
        },
      );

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

      if (
        !canReply
      ) {
        await notifyOwner(
          ctx,
          "⚠️ This connection does NOT grant reply permission. " +
          "Enable 'Reply to messages' in Telegram → Chat Automation.",
        );
      }
    },
  );


  /*
   * 2. Incoming business messages.
   */
  bot.on(
    "business_message",
    async (ctx) => {
      const msg =
        ctx.update
          .business_message;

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
        `${
          msg.from?.username
            ? ` @${msg.from.username}`
            : ""
        } in chat ${chatId}`,
      );

      if (
        fromId !== undefined &&
        fromId ===
          OWNER_USER_ID
      ) {
        /*
         * Owner messages are part of the real conversation too.
         * Save manual owner text as a model message so the AI sees the
         * complete 1000-message conversation, not only contact + bot turns.
         *
         * Telegram may also echo the bot's own sent message through this
         * handler. Those are already saved in processBatch, so consume the
         * matching outgoing marker and ignore the echo.
         */
        const ownerText =
          msg.text?.trim();

        const ownerKey =
          sessionKey(
            bizConnId,
            chatId,
          );

        if (
          ownerText &&
          consumeBotOutgoing(
            ownerKey,
            ownerText,
          )
        ) {
          console.log(
            `Ignored echoed bot message in chat ${chatId}.`,
          );

          return;
        }

        if (ownerText) {
          addMessage(
            ownerKey,
            "model",
            ownerText,
          );

          console.log(
            `Saved manual owner message in chat ${chatId}.`,
          );
        }

        return;
      }

      const conn =
        connections.get(
          bizConnId,
        );

      if (
        conn &&
        !conn.canReply
      ) {
        console.warn(
          `Connection ${bizConnId} lacks can_reply; skipping chat ${chatId}.`,
        );

        return;
      }

      let text =
        msg.text;

      if (
        !text &&
        msg.voice
      ) {
        try {
          text =
            await transcribeVoice(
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
              err instanceof Error
                ? err.message
                : String(err)
            }`,
          );

          return;
        }
      }

      const images: OpenAIImage[] = [];

      if (msg.photo?.length) {
        try {
          // Telegram provides several sizes of the same photo.
          // Use the largest available variant.
          const largestPhoto = msg.photo[msg.photo.length - 1];

          if (!largestPhoto) {
            throw new Error("Telegram photo is empty");
          }

          images.push(
            await downloadTelegramPhoto(
              ctx,
              largestPhoto.file_id,
            ),
          );

          if (!text) {
            text = msg.caption?.trim() || "[📷]";
          }

          console.log(
            `Downloaded ${images.length} photo(s) from chat ${chatId}.`,
          );
        } catch (err) {
          console.error(
            `Photo download failed for chat ${chatId}:`,
            err,
          );

          await notifyOwner(
            ctx,
            `⚠️ Couldn't download a photo from chat ${chatId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );

          return;
        }
      }

      const finalText =
        text;

      if (!finalText && images.length === 0) {
        return;
      }

      const key =
        sessionKey(
          bizConnId,
          chatId,
        );

      let state =
        pendingBatches.get(
          key,
        );

      if (!state) {
        state = {
          messages: [],
          timer: null,
          processing: false,
        };

        pendingBatches.set(
          key,
          state,
        );
      }

      state.messages.push({
        ctx,
        text: finalText || "[📷]",
        username: msg.from?.username,
        images,
      });

      console.log(
        `Queued message in chat ${chatId}. ` +
        `Pending messages: ${state.messages.length}`,
      );

      scheduleBatch(
        key,
      );
    },
  );


  /*
   * 3. Deleted business messages.
   */
  bot.on(
    "deleted_business_messages",
    (ctx) => {
      const del =
        ctx.update
          .deleted_business_messages;

      console.log(
        `Messages deleted in chat ${del.chat.id} ` +
        `(connection ${del.business_connection_id})`,
      );
    },
  );
}
