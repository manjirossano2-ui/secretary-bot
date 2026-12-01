import { Bot, type Context } from "grammy";
import { handleOwnerMessage } from "./admin";
import {
  addMedia,
  type MediaType,
} from "../media/library";

const OWNER_USER_ID = Number(
  process.env.OWNER_USER_ID,
);

const DIRECT_REPLY =
  "This bot is Doston's personal secretary. You can reach him by messaging him directly.";

interface PendingMedia {
  id: string;
  type: MediaType;
  description: string;
}

const pendingMedia = new Map<number, PendingMedia>();

function isOwner(userId: number | undefined): boolean {
  return (
    Number.isFinite(OWNER_USER_ID) &&
    userId !== undefined &&
    userId === OWNER_USER_ID
  );
}

async function handleSaveMediaCommand(
  ctx: Context,
  text: string,
): Promise<void> {
  const userId = ctx.from?.id;

  if (userId === undefined) {
    return;
  }

  // /save_media laugh sticker смешной смех
  // -> ["laugh", "sticker", "смешной", "смех"]
  const args = text.trim().split(/\s+/).slice(1);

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

    return;
  }

  const id = args[0] ?? "";
  const type = args[1] as MediaType;
  const description = args.slice(2).join(" ");

  if (!id) {
    await ctx.reply("Не указан ID медиа.");
    return;
  }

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
      `Теперь отправь ${
        type === "sticker" ? "стикер" : "GIF"
      }.`,
    ].join("\n"),
  );
}

export function registerDirectHandlers(
  bot: Bot,
): void {
  /**
   * ALL private messages from the owner.
   *
   * Text:
   *   /save_media ...
   *   other commands -> admin.ts
   *
   * Sticker:
   *   saved to media library
   *
   * GIF:
   *   saved to media library
   */
  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private") {
      return;
    }

    const userId = ctx.from?.id;

    // Owner handling
    if (isOwner(userId)) {
      if (userId === undefined) {
        return;
      }

      // -----------------------------------------
      // STICKER
      // -----------------------------------------

      if (ctx.message.sticker) {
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

        return;
      }

      // -----------------------------------------
      // GIF / ANIMATION
      // -----------------------------------------

      if (ctx.message.animation) {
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

        return;
      }

      // -----------------------------------------
      // TEXT
      // -----------------------------------------

      const text = ctx.message.text;

      if (!text) {
        return;
      }

      if (
        text === "/save_media" ||
        text.startsWith("/save_media ")
      ) {
        await handleSaveMediaCommand(
          ctx,
          text,
        );

        return;
      }

      // Everything else goes to existing admin logic.
      await handleOwnerMessage(
        ctx,
        OWNER_USER_ID,
        text,
      );

      return;
    }

    // -----------------------------------------
    // NON-OWNER PRIVATE CHAT
    // -----------------------------------------

    await ctx.reply(DIRECT_REPLY);
  });
}
