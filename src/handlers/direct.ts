import { Bot } from "grammy";
import { handleOwnerMessage } from "./admin";
import {
  addMedia,
  type MediaType,
} from "../media/library";

const OWNER_USER_ID = Number(process.env.OWNER_USER_ID);

const DIRECT_REPLY =
  "This bot is Doston's personal secretary. You can reach him by messaging him directly.";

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
 * /save_media ID TYPE DESCRIPTION
 *
 * Examples:
 *
 * /save_media laugh sticker смешной смех
 * /save_media love sticker милый
 * /save_media laugh_gif gif смешной GIF
 */
async function handleSaveMediaCommand(
  ctx: any,
  text: string,
): Promise<boolean> {
  const args = text.trim().split(/\s+/);

  if (args.length < 3) {
    await ctx.reply(
      [
        "Формат:",
        "/save_media ID TYPE DESCRIPTION",
        "",
        "Примеры:",
        "/save_media laugh sticker смешной смех",
        "/save_media love sticker милый",
        "/save_media laugh_gif gif смешной GIF",
      ].join("\n"),
    );

    return true;
  }

  const id = args[0];
  const type = args[1] as MediaType;
  const description = args.slice(2).join(" ");

  if (type !== "sticker" && type !== "gif") {
    await ctx.reply(
      'TYPE должен быть "sticker" или "gif".',
    );

    return true;
  }

  pendingMedia.set(ctx.from.id, {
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

  return true;
}

/**
 * Handles normal (non-business) messages sent directly to the bot.
 *
 * Owner:
 * - /save_media starts media collection
 * - next sticker/GIF is saved to media library
 * - other text goes to admin.ts
 *
 * Everyone else:
 * - receives the normal canned reply
 */
export function registerDirectHandlers(bot: Bot): void {
  // Start media saving mode.
  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private") return;

    if (!isOwner(ctx.from?.id)) {
      return;
    }

    const text = ctx.message.text;

    if (!text) {
      return;
    }

    if (text.startsWith("/save_media")) {
      await handleSaveMediaCommand(ctx, text);
      return;
    }

    await handleOwnerMessage(
      ctx,
      OWNER_USER_ID,
      text,
    );
  });

  // Receive sticker selected by owner.
  bot.on("message:sticker", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    if (!isOwner(ctx.from?.id)) return;

    const pending = pendingMedia.get(ctx.from.id);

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

    pendingMedia.delete(ctx.from.id);

    await ctx.reply(
      [
        "Стикер сохранён ✅",
        "",
        `ID: ${pending.id}`,
        `Описание: ${pending.description}`,
      ].join("\n"),
    );
  });

  // Receive GIF selected by owner.
  bot.on("message:animation", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    if (!isOwner(ctx.from?.id)) return;

    const pending = pendingMedia.get(ctx.from.id);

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

    pendingMedia.delete(ctx.from.id);

    await ctx.reply(
      [
        "GIF сохранён ✅",
        "",
        `ID: ${pending.id}`,
        `Описание: ${pending.description}`,
      ].join("\n"),
    );
  });

  // Non-owner private messages.
  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private") return;
    if (isOwner(ctx.from?.id)) return;

    await ctx.reply(DIRECT_REPLY);
  });
}
