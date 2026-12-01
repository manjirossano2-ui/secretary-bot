import "dotenv/config";
import { Bot } from "grammy";

import { registerBusinessHandlers } from "./handlers/business";
import { registerDirectHandlers } from "./handlers/direct";
import { reportProviders } from "./ai";

import {
  addMedia,
  type MediaType,
} from "./media/library";

const token = process.env.TELEGRAM_BOT_TOKEN;

if (!token) {
  throw new Error(
    "TELEGRAM_BOT_TOKEN is not set in the environment",
  );
}

const OWNER_USER_ID = Number(
  process.env.OWNER_USER_ID,
);

if (!Number.isFinite(OWNER_USER_ID)) {
  console.warn(
    "OWNER_USER_ID is not set or not numeric — owner notifications and self-filtering are disabled.",
  );
}

const bot = new Bot(token);

/**
 * Temporary state used while the owner is adding
 * a sticker or GIF to the media library.
 *
 * Example:
 *
 * /save_media laugh sticker смешной
 * -> send sticker
 *
 * or:
 *
 * /save_media laugh_gif gif смешной GIF
 * -> send GIF
 */
interface PendingMedia {
  id: string;
  type: MediaType;
  description: string;
}

const pendingMedia = new Map<number, PendingMedia>();

function isOwner(userId?: number): boolean {
  return (
    Number.isFinite(OWNER_USER_ID) &&
    userId === OWNER_USER_ID
  );
}

/**
 * Start saving a media item.
 *
 * Usage:
 *
 * /save_media laugh sticker смешной
 * /save_media love sticker милый
 * /save_media laugh_gif gif смешной GIF
 */
bot.command("save_media", async (ctx) => {
  const userId = ctx.from?.id;

  if (!isOwner(userId)) {
    return;
  }

  const args = ctx.match
    .trim()
    .split(/\s+/);

  if (args.length < 3) {
    await ctx.reply(
      [
        "Формат:",
        "/save_media ID TYPE DESCRIPTION",
        "",
        "Примеры:",
        "/save_media laugh sticker смешной",
        "/save_media love sticker милый",
        "/save_media laugh_gif gif смешной GIF",
        "",
        "После команды отправь сам стикер или GIF.",
      ].join("\n"),
    );

    return;
  }

  const id = args[0];
  const type = args[1] as MediaType;
  const description = args
    .slice(2)
    .join(" ");

  if (type !== "sticker" && type !== "gif") {
    await ctx.reply(
      'TYPE должен быть "sticker" или "gif".',
    );

    return;
  }

  pendingMedia.set(userId, {
    id,
    type,
    description,
  });

  await ctx.reply(
    [
      `Готово: ${id}`,
      `Тип: ${type}`,
      `Описание: ${description}`,
      "",
      `Теперь отправь ${type === "sticker" ? "стикер" : "GIF"}.`,
    ].join("\n"),
  );
});

/**
 * Receive the sticker that the owner wants to save.
 */
bot.on("message:sticker", async (ctx) => {
  const userId = ctx.from?.id;

  if (!isOwner(userId)) {
    return;
  }

  const pending = pendingMedia.get(userId);

  if (!pending) {
    return;
  }

  if (pending.type !== "sticker") {
    await ctx.reply(
      "Сейчас ожидается GIF, а не стикер.",
    );

    return;
  }

  addMedia(
    pending.id,
    "sticker",
    ctx.message.sticker.file_id,
    pending.description,
  );

  pendingMedia.delete(userId);

  await ctx.reply(
    [
      "Стикер сохранён ✅",
      "",
      `ID: ${pending.id}`,
      `Описание: ${pending.description}`,
    ].join("\n"),
  );
});

/**
 * Receive the GIF that the owner wants to save.
 *
 * Telegram sends GIFs through the "animation" field.
 */
bot.on("message:animation", async (ctx) => {
  const userId = ctx.from?.id;

  if (!isOwner(userId)) {
    return;
  }

  const pending = pendingMedia.get(userId);

  if (!pending) {
    return;
  }

  if (pending.type !== "gif") {
    await ctx.reply(
      "Сейчас ожидается стикер, а не GIF.",
    );

    return;
  }

  addMedia(
    pending.id,
    "gif",
    ctx.message.animation.file_id,
    pending.description,
  );

  pendingMedia.delete(userId);

  await ctx.reply(
    [
      "GIF сохранён ✅",
      "",
      `ID: ${pending.id}`,
      `Описание: ${pending.description}`,
    ].join("\n"),
  );
});

// Business Mode handlers.
registerBusinessHandlers(bot);

// Normal/direct bot handlers.
registerDirectHandlers(bot);

// Global error boundary — never let a handler crash the process.
bot.catch((err) => {
  console.error(
    `Error while handling update ${err.ctx.update.update_id}:`,
    err.error,
  );
});

async function main(): Promise<void> {
  // Long polling and webhooks are mutually exclusive.
  await bot.api
    .deleteWebhook({
      drop_pending_updates: false,
    })
    .catch(() => undefined);

  // Resolve and validate AI provider routing.
  await reportProviders();

  console.log(
    "Starting Secretary Mode bot…",
  );

  await bot.start({
    allowed_updates: [
      "message",
      "business_connection",
      "business_message",
      "edited_business_message",
      "deleted_business_messages",
    ],

    onStart: (info) =>
      console.log(
        `@${info.username} is live in Secretary Mode.`,
      ),
  });
}

// Graceful shutdown.
process.once("SIGINT", () => bot.stop());
process.once("SIGTERM", () => bot.stop());

main().catch((err) => {
  console.error(
    "Fatal startup error:",
    err,
  );

  process.exit(1);
});
