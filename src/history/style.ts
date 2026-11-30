import fs from "fs";
import path from "path";
import { buildStylePairs, StylePair } from "./pairs";

let cachedPairs: StylePair[] | null = null;

function loadPairs(): StylePair[] {
  if (cachedPairs) {
    return cachedPairs;
  }

  const historyPath =
    process.env.TELEGRAM_HISTORY_PATH ??
    path.resolve(process.cwd(), "data", "result.json");

  if (!fs.existsSync(historyPath)) {
    console.warn(`Telegram history not found: ${historyPath}`);
    cachedPairs = [];
    return cachedPairs;
  }

  console.log(`Loading Telegram history from: ${historyPath}`);

  cachedPairs = buildStylePairs(historyPath);

  console.log(
    `Loaded ${cachedPairs.length} Telegram style pairs.`,
  );

  return cachedPairs;
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scorePair(pair: StylePair, incoming: string): number {
  const a = normalize(pair.incoming);
  const b = normalize(incoming);

  if (!a || !b) {
    return 0;
  }

  const wordsA = new Set(a.split(" "));
  const wordsB = new Set(b.split(" "));

  let common = 0;

  for (const word of wordsB) {
    if (word.length >= 3 && wordsA.has(word)) {
      common++;
    }
  }

  return common;
}

export function getStyleExamples(
  incomingMessage: string,
  limit = 5,
): StylePair[] {
  const pairs = loadPairs();

  return pairs
    .map((pair) => ({
      pair,
      score: scorePair(pair, incomingMessage),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.pair);
}
