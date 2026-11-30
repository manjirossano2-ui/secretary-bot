
import { buildStylePairs, type StylePair } from "./pairs";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const EMBEDDING_MODEL = "text-embedding-3-small";
const EMBEDDING_DIMENSIONS = 1536;
const EMBEDDING_BATCH_SIZE = 100;
const HEADER_SIZE = 48;
const INDEX_MAGIC = "STYLV001";

let cachedPairs: StylePair[] | null = null;
let cachedDocumentFrequency: Map<string, number> | null = null;

type SemanticIndex = {
  vectors: Float32Array;
  dimensions: number;
  fingerprint: string;
};

let cachedIndex: SemanticIndex | null = null;
let indexPromise: Promise<SemanticIndex> | null = null;

type EmbeddingItem = {
  index: number;
  embedding: number[];
};

type EmbeddingResponse = {
  data?: EmbeddingItem[];
  error?: {
    message?: string;
  };
};

function loadPairs(): StylePair[] {
  if (cachedPairs !== null) return cachedPairs;

  const historyPath =
    process.env.TELEGRAM_HISTORY_PATH ?? "/app/data/result.json";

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
  if (cachedDocumentFrequency !== null) {
    return cachedDocumentFrequency;
  }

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

function getIdf(
  word: string,
  total: number,
  df: Map<string, number>,
): number {
  const count = df.get(word) ?? 0;
  return Math.log(1 + (total + 1) / (count + 1));
}

function scorePair(
  pair: StylePair,
  queryWords: Set<string>,
  total: number,
  df: Map<string, number>,
): number {
  const pairWords = new Set(tokenize(pair.incoming));

  if (!queryWords.size || !pairWords.size) return 0;

  let totalWeight = 0;
  let matchedWeight = 0;

  for (const word of queryWords) {
    const weight = getIdf(word, total, df);
    totalWeight += weight;

    if (pairWords.has(word)) {
      matchedWeight += weight;
    }
  }

  if (totalWeight === 0 || matchedWeight === 0) return 0;

  const coverage = matchedWeight / totalWeight;

  const intersection = [...queryWords].filter(
    (word) => pairWords.has(word),
  ).length;

  const union = new Set([...queryWords, ...pairWords]).size;
  const jaccard = union ? intersection / union : 0;

  return coverage * 0.75 + jaccard * 0.25;
}

function selectDiverse(
  ranked: Array<{ pair: StylePair; score: number }>,
  limit: number,
): StylePair[] {
  const selected: StylePair[] = [];
  const seenReplies = new Set<string>();
  const chatCounts = new Map<string, number>();

  for (const item of ranked) {
    const replyKey = item.pair.reply.toLowerCase().trim();

    if (!replyKey || seenReplies.has(replyKey)) continue;

    const chatCount = chatCounts.get(item.pair.chat) ?? 0;

    // Avoid filling the result with examples from one conversation.
    if (chatCount >= 2) continue;

    selected.push(item.pair);
    seenReplies.add(replyKey);
    chatCounts.set(item.pair.chat, chatCount + 1);

    if (selected.length >= limit) break;
  }

  return selected;
}

function getLexicalExamples(
  pairs: StylePair[],
  incomingMessage: string,
  limit: number,
): StylePair[] {
  if (!pairs.length) return [];

  const df = getDocumentFrequency(pairs);
  const queryWords = new Set(tokenize(incomingMessage));

  if (!queryWords.size) return [];

  const ranked = pairs
    .map((pair) => ({
      pair,
      score: scorePair(pair, queryWords, pairs.length, df),
    }))
    .filter((item) => item.score >= 0.10)
    .sort((a, b) => b.score - a.score);

  return selectDiverse(ranked, limit);
}

function median(values: number[]): number {
  if (!values.length) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;

  return sorted.length % 2 === 0
    ? (left + right) / 2
    : right;
}

function percentage(value: number, total: number): number {
  return total ? Math.round((value / total) * 100) : 0;
}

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

    return firstLetter
      ? firstLetter === firstLetter.toLowerCase()
      : false;
  }).length;

  const questionReplies = replies.filter((reply) =>
    reply.includes("?"),
  ).length;

  const exclamationReplies = replies.filter((reply) =>
    reply.includes("!"),
  ).length;

  const emojiReplies = replies.filter((reply) =>
    /\p{Extended_Pictographic}/u.test(reply),
  ).length;

  const shortReplies = replies.filter(
    (reply) => reply.length <= 80,
  ).length;

  const multilineReplies = replies.filter(
    (reply) => reply.includes("\n"),
  ).length;

  const ellipsisReplies = replies.filter((reply) =>
    /(?:\.\.\.|…)/u.test(reply),
  ).length;

  const laughterReplies = replies.filter((reply) =>
    /\b(?:haha+|hehe+|lol+|lmao+)\b|ахах+|хах+|хех+/iu.test(reply),
  ).length;

  const emojiCounts = new Map<string, number>();

  for (const reply of replies) {
    const emojis = reply.match(/\p{Extended_Pictographic}/gu) ?? [];

    for (const emoji of new Set(emojis)) {
      emojiCounts.set(
        emoji,
        (emojiCounts.get(emoji) ?? 0) + 1,
      );
    }
  }

  const commonEmojis = [...emojiCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([emoji]) => emoji);

  const lines = [
    "REAL WRITING STYLE PROFILE — calculated from actual Telegram replies:",
    `- Median reply length: ${Math.round(median(lengths))} characters.`,
    `- Median word count: ${Math.round(median(wordCounts))} words.`,
    `- Lowercase beginnings: ${percentage(lowercaseStarts, replies.length)}%.`,
    `- Replies containing questions: ${percentage(questionReplies, replies.length)}%.`,
    `- Replies containing exclamation marks: ${percentage(exclamationReplies, replies.length)}%.`,
    `- Replies containing emoji: ${percentage(emojiReplies, replies.length)}%.`,
    `- Short replies (up to 80 characters): ${percentage(shortReplies, replies.length)}%.`,
    `- Multiline replies: ${percentage(multilineReplies, replies.length)}%.`,
    `- Replies using ellipses: ${percentage(ellipsisReplies, replies.length)}%.`,
    `- Replies containing laughter: ${percentage(laughterReplies, replies.length)}%.`,
  ];

  if (commonEmojis.length) {
    lines.push(`- Frequently used emoji: ${commonEmojis.join(" ")}`);
  }

  lines.push(
    "",
    "IMPORTANT:",
    "- These are statistical tendencies, not mandatory rules.",
    "- Do not force the same length, punctuation or emoji into every reply.",
    "- Use the examples retrieved for the current situation to understand how the owner actually responds.",
    "- Prefer the owner's natural wording and rhythm over generic assistant language.",
    "- Do not copy entire example replies mechanically.",
    "- Do not invent personal facts or experiences just to imitate the writing style.",
  );

  return lines.join("\n");
}

function getFingerprint(pairs: StylePair[]): string {
  const hash = createHash("sha256");

  for (const pair of pairs) {
    hash.update(pair.incoming);
    hash.update("\0");
  }

  return hash.digest("hex");
}

function getIndexPath(): string {
  return (
    process.env.STYLE_EMBEDDINGS_PATH ??
    "/app/data/style-embeddings.bin"
  );
}

async function requestEmbeddings(
  texts: string[],
  apiKey: string,
): Promise<EmbeddingItem[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(
        "https://api.openai.com/v1/embeddings",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(60000),
          body: JSON.stringify({
            model: EMBEDDING_MODEL,
            input: texts.map(
              (text) => text.trim().slice(0, 6000) || "unknown",
            ),
          }),
        },
      );

      const body = await response.text();

      if (!response.ok) {
        throw new Error(
          `OpenAI embeddings API ${response.status}: ${body.slice(0, 500)}`,
        );
      }

      const data = JSON.parse(body) as EmbeddingResponse;

      if (!data.data || data.data.length !== texts.length) {
        throw new Error(
          data.error?.message ?? "Invalid embeddings response",
        );
      }

      return data.data.sort((a, b) => a.index - b.index);
    } catch (error) {
      if (attempt === 2) throw error;

      await new Promise((resolve) =>
        setTimeout(resolve, 1000 * (attempt + 1)),
      );
    }
  }

  throw new Error("Embedding request failed");
}

async function loadSavedIndex(
  pairs: StylePair[],
  fingerprint: string,
): Promise<SemanticIndex | null> {
  try {
    const buffer = await readFile(getIndexPath());

    if (buffer.toString("ascii", 0, 8) !== INDEX_MAGIC) {
      return null;
    }

    const count = buffer.readUInt32LE(8);
    const dimensions = buffer.readUInt32LE(12);
    const savedFingerprint = buffer.toString("hex", 16, 48);

    const expectedSize =
      HEADER_SIZE +
      count * dimensions * Float32Array.BYTES_PER_ELEMENT;

    if (
      count !== pairs.length ||
      dimensions !== EMBEDDING_DIMENSIONS ||
      savedFingerprint !== fingerprint ||
      buffer.length !== expectedSize
    ) {
      console.log("Saved semantic index is outdated.");
      return null;
    }

    const raw = buffer.subarray(HEADER_SIZE);
    const aligned = new Uint8Array(raw.length);
    aligned.set(raw);

    const vectors = new Float32Array(aligned.buffer);

    console.log(`Loaded saved semantic index: ${count} pairs.`);

    return {
      vectors,
      dimensions,
      fingerprint,
    };
  } catch {
    console.log("No usable saved semantic index found.");
    return null;
  }
}

async function saveIndex(
  index: SemanticIndex,
  count: number,
): Promise<void> {
  const indexPath = getIndexPath();

  await mkdir(dirname(indexPath), { recursive: true });

  const header = Buffer.alloc(HEADER_SIZE);

  header.write(INDEX_MAGIC, 0, "ascii");
  header.writeUInt32LE(count, 8);
  header.writeUInt32LE(index.dimensions, 12);

  Buffer.from(index.fingerprint, "hex").copy(header, 16);

  const vectorBuffer = Buffer.from(
    index.vectors.buffer,
    index.vectors.byteOffset,
    index.vectors.byteLength,
  );

  await writeFile(
    indexPath,
    Buffer.concat([header, vectorBuffer]),
  );

  console.log(`Saved semantic index to ${indexPath}.`);
}

async function buildSemanticIndex(
  pairs: StylePair[],
  fingerprint: string,
  apiKey: string,
): Promise<SemanticIndex> {
  let vectors: Float32Array | null = null;
  let dimensions = 0;

  console.log(
    `Building semantic index for ${pairs.length} Telegram pairs...`,
  );

  for (
    let start = 0;
    start < pairs.length;
    start += EMBEDDING_BATCH_SIZE
  ) {
    const batch = pairs.slice(
      start,
      start + EMBEDDING_BATCH_SIZE,
    );

    const embeddings = await requestEmbeddings(
      batch.map((pair) => pair.incoming),
      apiKey,
    );

    if (!embeddings.length) {
      throw new Error("Empty embedding batch");
    }

    if (!vectors) {
      const firstEmbedding = embeddings[0];

      if (!firstEmbedding) {
        throw new Error("OpenAI returned an empty embeddings batch");
      }

      dimensions = firstEmbedding.embedding.length;

      if (dimensions !== EMBEDDING_DIMENSIONS) {
        throw new Error(
          `Unexpected embedding dimensions: ${dimensions}`,
        );
      }

      vectors = new Float32Array(
        pairs.length * dimensions,
      );
    }

    for (const item of embeddings) {
      if (item.embedding.length !== dimensions) {
        throw new Error("Embedding dimensions changed");
      }

      const targetIndex = start + item.index;

      vectors.set(
        item.embedding,
        targetIndex * dimensions,
      );
    }

    console.log(
      `Semantic index progress: ${Math.min(
        start + batch.length,
        pairs.length,
      )}/${pairs.length}`,
    );
  }

  if (!vectors) {
    throw new Error("Could not create semantic vectors");
  }

  const index: SemanticIndex = {
    vectors,
    dimensions,
    fingerprint,
  };

  await saveIndex(index, pairs.length);

  return index;
}

async function getSemanticIndex(
  pairs: StylePair[],
  apiKey: string,
): Promise<SemanticIndex> {
  const fingerprint = getFingerprint(pairs);

  if (
    cachedIndex &&
    cachedIndex.fingerprint === fingerprint
  ) {
    return cachedIndex;
  }

  if (indexPromise) {
    return indexPromise;
  }

  indexPromise = (async () => {
    const saved = await loadSavedIndex(pairs, fingerprint);

    if (saved) return saved;

    return buildSemanticIndex(
      pairs,
      fingerprint,
      apiKey,
    );
  })();

  try {
    cachedIndex = await indexPromise;
    return cachedIndex;
  } finally {
    indexPromise = null;
  }
}

function cosineSimilarity(
  query: number[],
  vectors: Float32Array,
  offset: number,
): number {
  let dot = 0;
  let queryNorm = 0;
  let vectorNorm = 0;

  for (let i = 0; i < query.length; i++) {
    const q = query[i] ?? 0;
    const v = vectors[offset + i] ?? 0;

    dot += q * v;
    queryNorm += q * q;
    vectorNorm += v * v;
  }

  if (queryNorm === 0 || vectorNorm === 0) return 0;

  return dot / Math.sqrt(queryNorm * vectorNorm);
}

function normalizeSemanticScore(score: number): number {
  // Convert cosine similarity into a convenient 0–1 ranking range.
  return Math.max(0, Math.min(1, (score - 0.15) / 0.65));
}

async function getSemanticExamples(
  pairs: StylePair[],
  incomingMessage: string,
  limit: number,
  apiKey: string,
): Promise<StylePair[]> {
  const index = await getSemanticIndex(pairs, apiKey);

  const queryEmbeddings = await requestEmbeddings(
    [incomingMessage.slice(0, 6000)],
    apiKey,
  );

  const query = queryEmbeddings[0]?.embedding;

  if (!query) {
    throw new Error("Could not create query embedding");
  }

  const df = getDocumentFrequency(pairs);
  const queryWords = new Set(tokenize(incomingMessage));

  const ranked = pairs
    .map((pair, i) => {
      const semantic = cosineSimilarity(
        query,
        index.vectors,
        i * index.dimensions,
      );

      const lexical = scorePair(
        pair,
        queryWords,
        pairs.length,
        df,
      );

      const semanticNormalized = normalizeSemanticScore(semantic);

      // Meaning is the main signal; word overlap helps distinguish
      // messages that are about the same specific subject.
      const combinedScore =
        semanticNormalized * 0.78 + lexical * 0.22;

      return {
        pair,
        score: combinedScore,
        semantic,
        lexical,
      };
    })
    .filter(
      (item) =>
        item.semantic >= 0.20 || item.lexical >= 0.12,
    )
    .sort((a, b) => b.score - a.score);

  return selectDiverse(ranked, limit);
}

/**
 * Finds examples using contextual semantic search and lexical fallback.
 */
export async function getStyleExamples(
  incomingMessage: string,
  limit = 5,
): Promise<StylePair[]> {
  const pairs = loadPairs();

  if (!pairs.length || !incomingMessage.trim()) {
    return [];
  }

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    console.warn(
      "OPENAI_API_KEY missing. Using lexical style search.",
    );

    return getLexicalExamples(
      pairs,
      incomingMessage,
      limit,
    );
  }

  try {
    return await getSemanticExamples(
      pairs,
      incomingMessage,
      limit,
      apiKey,
    );
  } catch (error) {
    console.error(
      "Semantic style search failed. Using lexical fallback:",
      error,
    );

    return getLexicalExamples(
      pairs,
      incomingMessage,
      limit,
    );
  }
}
