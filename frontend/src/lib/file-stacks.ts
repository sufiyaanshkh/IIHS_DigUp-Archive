export type StackableResult = {
  id: string;
  name: string;
  folder?: string | null;
  kind: string;
  preview_url?: string | null;
};

export type ResultStack<T extends StackableResult> = {
  key: string;
  stem: string;
  primary: T;
  members: T[];
};

const RENDERED_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "heic"]);
const PLAYABLE_VIDEO_EXTENSIONS = new Set(["mp4", "webm", "m4v"]);
const RAW_IMAGE_EXTENSIONS = new Set([
  "cr2",
  "cr3",
  "nef",
  "arw",
  "dng",
  "raf",
  "orf",
  "rw2",
  "pef",
  "srw",
  "raw",
  "iiq",
  "3fr",
]);
const SIDECAR_EXTENSIONS = new Set(["xmp", "xml", "thm", "aae", "srt", "vtt", "lrv", "md5", "sha256"]);

function normalizeFolder(folder: string | null | undefined): string {
  return (folder ?? "").replace(/\\/g, "/").replace(/\/+$/, "").trim().toLowerCase();
}

function splitFilename(name: string): { baseStem: string; ext: string } {
  const trimmed = name.trim();
  const dotIndex = trimmed.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) {
    return { baseStem: trimmed, ext: "" };
  }
  return {
    baseStem: trimmed.slice(0, dotIndex),
    ext: trimmed.slice(dotIndex + 1).toLowerCase(),
  };
}

function stripCopySuffix(stem: string): string {
  return stem.replace(/(?:_\d+|\s+\(\d+\))$/, "");
}

function primaryScore(item: StackableResult): number {
  const { ext } = splitFilename(item.name);
  let score = 28;
  if (RENDERED_IMAGE_EXTENSIONS.has(ext)) {
    score = 40;
  } else if (PLAYABLE_VIDEO_EXTENSIONS.has(ext)) {
    score = 32;
  } else if (RAW_IMAGE_EXTENSIONS.has(ext)) {
    score = 15;
  } else if (SIDECAR_EXTENSIONS.has(ext)) {
    score = 5;
  }
  if (item.preview_url) {
    score += 10;
  }
  return score;
}

export function fileExtensionLabel(name: string): string {
  const { ext } = splitFilename(name);
  return ext ? ext.toUpperCase() : "FILE";
}

export function groupResultStacks<T extends StackableResult>(results: T[]): ResultStack<T>[] {
  if (!results.length) return [];

  const parsed = results.map((item, index) => {
    const normFolder = normalizeFolder(item.folder);
    const { baseStem, ext } = splitFilename(item.name);
    const lowerBase = baseStem.toLowerCase();
    const strippedStem = stripCopySuffix(baseStem);
    const lowerStripped = strippedStem.toLowerCase();
    return { item, index, normFolder, baseStem, lowerBase, strippedStem, lowerStripped, ext };
  });

  // Track which extensions exist under each (folder, strippedStem) so trailing
  // `_1` / ` (1)` copy suffixes only pair when companion extensions exist.
  const extensionsByStrippedKey = new Map<string, Set<string>>();
  for (const entry of parsed) {
    if (!entry.ext) continue;
    const strippedKey = `${entry.normFolder}::${entry.lowerStripped}`;
    let extSet = extensionsByStrippedKey.get(strippedKey);
    if (!extSet) {
      extSet = new Set<string>();
      extensionsByStrippedKey.set(strippedKey, extSet);
    }
    extSet.add(entry.ext);
  }

  const stackMap = new Map<string, { stem: string; members: T[] }>();
  const orderedKeys: string[] = [];

  for (const entry of parsed) {
    let key: string;
    let displayStem = entry.baseStem;

    if (!entry.ext) {
      key = `${entry.normFolder}::__noext__:${entry.index}:${entry.item.id}`;
    } else if (entry.lowerBase !== entry.lowerStripped) {
      const strippedKey = `${entry.normFolder}::${entry.lowerStripped}`;
      const siblingExts = extensionsByStrippedKey.get(strippedKey);
      const hasCompanionExtension = Boolean(siblingExts && siblingExts.size > 1);
      if (hasCompanionExtension) {
        key = strippedKey;
        displayStem = entry.strippedStem;
      } else {
        key = `${entry.normFolder}::${entry.lowerBase}`;
      }
    } else {
      key = `${entry.normFolder}::${entry.lowerBase}`;
    }

    let bucket = stackMap.get(key);
    if (!bucket) {
      bucket = { stem: displayStem, members: [] };
      stackMap.set(key, bucket);
      orderedKeys.push(key);
    }
    bucket.members.push(entry.item);
  }

  return orderedKeys.map((key) => {
    const bucket = stackMap.get(key)!;
    let primary = bucket.members[0];
    let bestScore = primaryScore(primary);
    for (let i = 1; i < bucket.members.length; i += 1) {
      const candidate = bucket.members[i];
      const score = primaryScore(candidate);
      if (score > bestScore) {
        primary = candidate;
        bestScore = score;
      }
    }
    return {
      key,
      stem: bucket.stem,
      primary,
      members: bucket.members,
    };
  });
}
