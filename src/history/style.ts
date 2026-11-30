
import { buildStylePairs, type StylePair } from "./pairs";

let cachedPairs: StylePair[] | null = null;
let cachedDocumentFrequency: Map<string, number> | null = null;

function loadPairs(): StylePair[] {
  if (cachedPairs !== null) return cachedPairs;

  const historyPath =
    process.env.TELEGRAM_HISTORY_PATH ??
    "/app/data/result.json";

  try {
    const pairs = buildStylePairs(historyPath);

    cachedPairs = pairs;
    console.log(`Loaded ${pairs.length} Telegram style pairs.`);

    return cachedPairs;
  } catch (error) {
    console.error("Could not load Telegram style history:", error);
    cachedPairs = [];
    return cachedPairs;
  }
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/gu, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length >= 2);
}

function getDocumentFrequency(
  pairs: StylePair[],
): Map<string, number> {
  if (cachedDocumentFrequency) return cachedDocumentFrequency;

  const frequency = new Map<string, number>();

  for (const pair of pairs) {
    const uniqueWords = new Set(tokenize(pair.incoming));

    for (const word of uniqueWords) {
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
    }
  }

  cachedDocumentFrequency = frequency;
  return frequency;
}

function getIdf(word: string, total: number, df: Map<string, number>) {
  const count = df.get(word) ?? 0;
  return Math.log(1 + (total + 1) / (count + 1));
}

function scorePair(
  pair: StylePair,
  incoming: string,
  total: number,
  df: Map<string, number>,
): number {
  const queryWords = tokenize(incoming);
  const pairWords = tokenize(pair.incoming);

  if (!queryWords.length || !pairWords.length) return 0;

  const querySet = new Set(queryWords);
  const pairSet = new Set(pairWords);

  let totalWeight = 0;
  let matchedWeight = 0;

  for (const word of querySet) {
    const weight = getIdf(word, total, df);
    totalWeight += weight;

    if (pairSet.has(word)) {
      matchedWeight += weight;
    }
  }

  if (totalWeight === 0 || matchedWeight === 0) return 0;

  const coverage = matchedWeight / totalWeight;

  const intersection = [...querySet].filter((word) => pairSet.has(word)).length;
  const union = new Set([...querySet, ...pairSet]).size;
  const jaccard = union ? intersection / union : 0;

  // Coverage matters more than exact message length.
  return coverage * 0.75 + jaccard * 0.25;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;

  if (sorted.length % 2 === 0) {
    return (left + right) / 2;
  }

  return right;
}


/**
 * Builds a compact writing-style profile from all imported replies.
 * This describes tendencies, not facts or personality.
 */
export function getStyleProfile(): string {
  const pairs = loadPairs();
  const replies = pairs
    .map((pair) => pair.reply.trim())
    .filter((reply) => reply.length > 0);

  if (!replies.length) return "";

  const lengths = replies.map((reply) => reply.length);
  const wordCounts = replies.map((reply) => tokenize(reply).length);

  const lowercaseStarts = replies.filter((reply) => {
    const firstLetter = reply.match(/\p{L}/u)?.[0];
    return firstLetter ? firstLetter === firstLetter.toLowerCase() : false;
  }).length;

  const questionReplies = replies.filter((reply) => reply.includes("?")).length;
  const exclamationReplies = replies.filter((reply) => reply.includes("!")).length;
  const emojiReplies = replies.filter((reply) =>
    /\p{Extended_Pictographic}/u.test(reply),
  ).length;

  const percentage = (value: number) =>
    Math.round((value / replies.length) * 100);

  return [
    "REAL WRITING STYLE PROFILE вЂ” calculated from the owner's actual Telegram conversations:",
    `- Typical reply length: median ${Math.round(median(lengths))} characters.`,
    `- Typical word count: median ${Math.round(median(wordCounts))} words.`,
    `- Replies beginning with lowercase letters: ${percentage(lowercaseStarts)}%.`,
    `- Replies containing a question: ${percentage(questionReplies)}%.`,
    `- Replies containing an exclamation mark: ${percentage(exclamationReplies)}%.`,
    `- Replies containing emoji: ${percentage(emojiReplies)}%.`,
    "",
    "Use these as tendencies, not rigid rules. Adapt naturally to the current conversation.",
    "Do not force questions, emojis, lowercase writing or any other feature into every reply.",
  ].join("\n");
}

/**
 * Finds examples that are textually relevant to the incoming message.
 */
export function getStyleExamples(
  incomingMessage: string,
  limit = 5,
): StylePair[] {
  const pairs = loadPairs();
  if (!pairs.length) return [];

  const df = getDocumentFrequency(pairs);

  const ranked = pairs
    .map((pair) => ({
      pair,
      score: scorePair(pair, incomingMessage, pairs.length, df),
    }))
    .filter((item) => item.score >= 0.12)
    .sort((a, b) => b.score - a.score);

  const selected: StylePair[] = [];
  const seenReplies = new Set<string>();
  const chatCounts = new Map<string, number>();

  for (const item of ranked) {
    const replyKey = item.pair.reply.toLowerCase().trim();
    if (seenReplies.has(replyKey)) continue;

    const chatCount = chatCounts.get(item.pair.chat) ?? 0;

    // Avoid filling the examples with messages from one conversation.
    if (chatCount >= 2) continue;

    selected.push(item.pair);
    seenReplies.add(replyKey);
    chatCounts.set(item.pair.chat, chatCount + 1);

    if (selected.length >= limit) break;
  }

  return selected;
}

