import fs from "node:fs";
import path from "node:path";

export type MediaType = "sticker" | "gif";

export interface MediaItem {
  id: string;
  type: MediaType;
  fileId: string;
  description: string;
}

const DATA_DIR = "/app/data";
const FILE_PATH = path.join(DATA_DIR, "media.json");

function ensureFile(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (!fs.existsSync(FILE_PATH)) {
    fs.writeFileSync(FILE_PATH, "[]", "utf8");
  }
}

function load(): MediaItem[] {
  try {
    ensureFile();

    const raw = fs.readFileSync(FILE_PATH, "utf8");
    const parsed = JSON.parse(raw);

    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error("Failed to load media library:", err);
    return [];
  }
}

function save(items: MediaItem[]): void {
  ensureFile();

  fs.writeFileSync(
    FILE_PATH,
    JSON.stringify(items, null, 2),
    "utf8",
  );
}

export function addMedia(
  id: string,
  type: MediaType,
  fileId: string,
  description: string,
): void {
  const items = load();

  const existingIndex = items.findIndex(
    (item) => item.id === id,
  );

  const item: MediaItem = {
    id,
    type,
    fileId,
    description,
  };

  if (existingIndex >= 0) {
    items[existingIndex] = item;
  } else {
    items.push(item);
  }

  save(items);

  console.log(
    `Saved media: ${type} "${id}"`,
  );
}

export function getMedia(id: string): MediaItem | undefined {
  return load().find((item) => item.id === id);
}

export function listMedia(): MediaItem[] {
  return load();
}

export function buildMediaContext(): string {
  const items = listMedia();

  if (items.length === 0) {
    return [
      "MEDIA LIBRARY:",
      "No stickers or GIFs are currently available.",
      "Do not request or invent media.",
    ].join("\n");
  }

  const stickers = items.filter(
    (item) => item.type === "sticker",
  );

  const gifs = items.filter(
    (item) => item.type === "gif",
  );

  const lines: string[] = [
    "MEDIA LIBRARY:",
    "You may use these media items when they genuinely fit the conversation.",
    "Do not use media in every reply.",
    "Do not invent media IDs.",
    "",
  ];

  if (stickers.length > 0) {
    lines.push("AVAILABLE STICKERS:");

    for (const item of stickers) {
      lines.push(
        `- ${item.id}: ${item.description}`,
      );
    }

    lines.push("");
  }

  if (gifs.length > 0) {
    lines.push("AVAILABLE GIFS:");

    for (const item of gifs) {
      lines.push(
        `- ${item.id}: ${item.description}`,
      );
    }
  }

  return lines.join("\n");
}
