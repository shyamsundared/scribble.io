export const DEFAULT_WORDS = [
  "apple", "banana", "guitar", "elephant", "rocket", "bicycle", "umbrella", "castle", "dragon", "pizza",
  "volcano", "lighthouse", "penguin", "giraffe", "computer", "rainbow", "snowman", "octopus", "butterfly", "camera",
  "helicopter", "pineapple", "sandwich", "tornado", "mermaid", "robot", "skateboard", "telescope", "waterfall", "cactus",
  "anchor", "backpack", "balloon", "candle", "dinosaur", "envelope", "fireworks", "ghost", "hamburger", "igloo",
  "jellyfish", "kangaroo", "ladder", "mushroom", "necklace", "owl", "parachute", "pyramid", "scissors", "spider",
  "sunflower", "toothbrush", "unicorn", "vampire", "windmill", "zebra", "bridge", "clock", "crown", "diamond",
  "football", "hammer", "island", "key", "lamp", "moon", "nose", "piano", "rain", "shark",
  "tent", "tree", "train", "whale", "car", "cat", "dog", "fish", "house", "star",
];

export function normalize(text: string): string {
  return text.toLowerCase().trim().replace(/\s+/g, " ");
}

export function pick<T>(arr: T[], n: number): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, n);
}

/** "ice cream", revealed=[0] -> "i _ _   _ _ _ _ _" (letters spaced, word gaps wider). */
export function maskWord(word: string, revealed: number[]): string {
  const shown = new Set(revealed);
  return [...word].map((ch, i) => (ch === " " ? " " : shown.has(i) ? ch : "_")).join(" ");
}
