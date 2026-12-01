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

const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ??
  "You are a helpful personal assistant replying on behalf of the account owner.";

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
  [min, max]: readonly [number, number],
): number {
  return min + Math.random() * (max - min);
}
