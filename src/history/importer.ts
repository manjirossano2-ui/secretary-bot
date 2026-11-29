import fs from "fs";
import path from "path";

type TelegramMessage = {
  id?: number;
  type?: string;
  date?: string;
  from?: string;
  from_id?: string;
  text?: string | Array<{ type?: string; text?: string }>;
};

type TelegramChat = {
  name?: string;
  type?: string;
  id?: number;
  messages?: TelegramMessage[];
};

function textFromMessage(message: TelegramMessage): string {
  if (typeof message.text === "string") {
    return message.text;
  }

  if (Array.isArray(message.text)) {
    return message.text
      .map((part) => {
        if (typeof part === "string") return part;
        return part.text ?? "";
      })
      .join("");
  }

  return "";
}

function cleanText(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .trim();
}

export function importTelegramHistory(filePath: string) {
  const raw = fs.readFileSync(filePath, "utf8");
  const data = JSON.parse(raw);

  const chats: TelegramChat[] = data?.chats?.list ?? [];

  const result = {
    totalChats: 0,
    totalMessages: 0,
    chats: [] as Array<{
      name: string;
      type: string;
      id: number | undefined;
      messages: Array<{
        id: number | undefined;
        date: string | undefined;
        from: string;
        from_id: string;
        text: string;
      }>;
    }>,
  };

  for (const chat of chats) {
    const messages = (chat.messages ?? [])
      .filter((message) => message.type === "message")
      .map((message) => ({
        id: message.id,
        date: message.date,
        from: message.from ?? "",
        from_id: message.from_id ?? "",
        text: cleanText(textFromMessage(message)),
      }))
      .filter((message) => message.text.length > 0);

    if (messages.length === 0) {
      continue;
    }

    result.chats.push({
      name: chat.name ?? "Unknown",
      type: chat.type ?? "unknown",
      id: chat.id,
      messages,
    });
  }

  result.totalChats = result.chats.length;
  result.totalMessages = result.chats.reduce(
    (sum, chat) => sum + chat.messages.length,
    0
  );

  return result;
}
