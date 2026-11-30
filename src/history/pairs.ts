
import { importTelegramHistory } from "./importer";
import { USER_FROM_ID } from "./userIdentity";

type Message = {
  id: number | undefined;
  date: string | undefined;
  from: string;
  from_id: string;
  text: string;
};

type Chat = {
  name: string;
  type: string;
  id: number | undefined;
  messages: Message[];
};

export type StylePair = {
  chat: string;
  incoming: string;
  reply: string;
};

export function buildStylePairs(filePath: string): StylePair[] {
  const history = importTelegramHistory(filePath);
  const pairs: StylePair[] = [];

  for (const chat of history.chats as Chat[]) {
    const messages = chat.messages;

    for (let i = 0; i < messages.length - 1; i++) {
      const current = messages[i];
      const next = messages[i + 1];

      if (!current || !next) continue;

      const currentIsOtherPerson = current.from_id !== USER_FROM_ID;
      const nextIsUser = next.from_id === USER_FROM_ID;

      if (
        currentIsOtherPerson &&
        nextIsUser &&
        current.text.length > 0 &&
        next.text.length > 0
      ) {
        pairs.push({
          chat: chat.name,
          incoming: current.text,
          reply: next.text,
        });
      }
    }
  }

  return pairs;
}
