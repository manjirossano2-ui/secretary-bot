import { Bot, type Context } from "grammy";
import { handleOwnerMessage } from "./admin";
import {
  addMedia,
  listMedia,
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

  console.log(
    `[MEDIA] Waiting for ${type} from owner ${userId}: ${id}`,
  );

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

async function handleMediaListCommand(
  ctx: Context,
): Promise<void> {
  const media = listMedia();

  if (media.length === 0) {
    await ctx.reply("Медиатека пустая.");
    return;
  }

  const lines: string[] = [
    `MEDIA LIBRARY (${media.length}):`,
    "",
  ];

  for (const item of media) {
    lines.push(
      `${item.type.toUpperCase()} | ${item.id} | ${item.description}`,
    );
  }

  await ctx.reply(lines.join("\n"));
}

export function registerDirectHandlers(
  bot: Bot,
): void {
  /**
   * ALL private messages.
   *
   * Owner:
   * - /save_media
   * - /media_list
   * - sticker
   * - GIF
   * - other text -> admin
   *
   * Other users:
   * - canned reply
   */
  bot.on("message", async (ctx) => {
    if (ctx.chat.type !== "private") {
      return;
    }

    const userId = ctx.from?.id;

    // ==================================================
    // OWNER
    // ==================================================

    if (isOwner(userId)) {
      if (userId === undefined) {
        return;
      }

      console.log(
        `[MESSAGE] owner=${userId} type=${getMessageType(ctx)}`,
      );

      // -----------------------------------------------
      // STICKER
      // -----------------------------------------------

      if (ctx.message.sticker) {
        console.log(
          `[MEDIA] Sticker received. file_id=${ctx.message.sticker.file_id}`,
        );

        const pending = pendingMedia.get(userId);

        if (!pending) {
          console.log(
            "[MEDIA] Sticker received but no pending media command.",
          );

          await ctx.reply(
            "Стикер получил, но нет активной команды /save_media.",
          );

          return;
        }

        if (pending.type !== "sticker") {
          console.log(
            `[MEDIA] Wrong media type. Expected ${pending.type}, received sticker.`,
          );

          await ctx.reply(
            "Сейчас ожидается GIF, а не стикер.",
          );

          return;
        }

        try {
          addMedia(
            pending.id,
            "sticker",
            ctx.message.sticker.file_id,
            pending.description,
          );

          pendingMedia.delete(userId);

          console.log(
            `[MEDIA] Sticker saved successfully: ${pending.id}`,
          );

          await ctx.reply(
            [
              "Стикер сохранён ✅",
              "",
              `ID: ${pending.id}`,
              `Описание: ${pending.description}`,
            ].join("\n"),
          );
        } catch (error) {
          console.error(
            "[MEDIA] Failed to save sticker:",
            error,
          );

          await ctx.reply(
            "Стикер получил, но не смог сохранить его. Смотри лог Railway.",
          );
        }

        return;
      }

      // -----------------------------------------------
      // GIF / ANIMATION
      // -----------------------------------------------

      if (ctx.message.animation) {
        console.log(
          `[MEDIA] GIF received. file_id=${ctx.message.animation.file_id}`,
        );

        const pending = pendingMedia.get(userId);

        if (!pending) {
          await ctx.reply(
            "GIF получил, но нет активной команды /save_media.",
          );

          return;
        }

        if (pending.type !== "gif") {
          await ctx.reply(
            "Сейчас ожидается стикер, а не GIF.",
          );

          return;
        }

        try {
          addMedia(
            pending.id,
            "gif",
            ctx.message.animation.file_id,
            pending.description,
          );

          pendingMedia.delete(userId);

          console.log(
            `[MEDIA] GIF saved successfully: ${pending.id}`,
          );

          await ctx.reply(
            [
              "GIF сохранён ✅",
              "",
              `ID: ${pending.id}`,
              `Описание: ${pending.description}`,
            ].join("\n"),
          );
        } catch (error) {
          console.error(
            "[MEDIA] Failed to save GIF:",
            error,
          );

          await ctx.reply(
            "GIF получил, но не смог сохранить его. Смотри лог Railway.",
          );
        }

        return;
      }

      // -----------------------------------------------
      // TEXT
      // -----------------------------------------------

      const text = ctx.message.text;

      if (!text) {
        return;
      }

      // -----------------------------------------------
      // /save_media
      // -----------------------------------------------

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

      // -----------------------------------------------
      // /media_list
      // -----------------------------------------------

      if (
        text === "/media_list"
      ) {
        await handleMediaListCommand(ctx);

        return;
      }

      // -----------------------------------------------
      // OTHER OWNER TEXT
      // -----------------------------------------------

      await handleOwnerMessage(
        ctx,
        OWNER_USER_ID,
        text,
      );

      return;
    }

    // ==================================================
    // NON-OWNER
    // ==================================================

    await ctx.reply(DIRECT_REPLY);
  });
}

/**
 * Detect what kind of Telegram message we received.
 * Only used for Railway diagnostics.
 */
function getMessageType(ctx: Context): string {
  const message = ctx.message;

  if (!message) {
    return "unknown";
  }

  if (message.text) {
    return "text";
  }

  if (message.sticker) {
    return "sticker";
  }

  if (message.animation) {
    return "animation";
  }

  if (message.photo) {
    return "photo";
  }

  if (message.video) {
    return "video";
  }

  if (message.voice) {
    return "voice";
  }

  if (message.audio) {
    return "audio";
  }

  if (message.document) {
    return "document";
  }

  return "other";
}
