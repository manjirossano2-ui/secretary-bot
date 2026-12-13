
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
    let incomingMessages: string[] = [];
    let outgoingMessages: string[] = [];

    const savePair = () => {
      if (incomingMessages.length && outgoingMessages.length) {
        pairs.push({
          chat: chat.name,
          incoming: incomingMessages.join("\n"),
          reply: outgoingMessages.join("\n"),
        });
      }

      incomingMessages = [];
      outgoingMessages = [];
    };

    for (const message of chat.messages) {
      if (!message.text.trim() || !message.from_id) continue;

      const isYe = message.from_id === USER_FROM_ID;

      if (!isYe) {
        // A new incoming turn after Ye replied starts a new pair.
        if (outgoingMessages.length) {
          savePair();
        }

        incomingMessages.push(message.text);
      } else {
        // Collect all consecutive messages sent by Ye.
        if (incomingMessages.length) {
          outgoingMessages.push(message.text);
        }
      }
    }

    // Save the final completed exchange in this chat.
    savePair();
  }

  return pairs;
}
