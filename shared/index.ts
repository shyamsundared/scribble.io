// Wire protocol shared by server and client. Every message is JSON with a `t` tag.

/** Board coordinates are normalized integers in [0, COORD_MAX] on both axes (4:3 board). */
export const COORD_MAX = 10000;

export type DrawOp =
  | { k: "begin"; sid: string; c: string; s: number; e?: 1; p: [number, number] }
  | { k: "pts"; sid: string; p: number[] }
  | { k: "end"; sid: string }
  | { k: "undo" }
  | { k: "clear" };

export type Phase = "lobby" | "choosing" | "drawing" | "turnEnd" | "gameOver";

export interface PublicPlayer {
  id: string;
  name: string;
  score: number;
  isBot: boolean;
  guessed: boolean;
  online: boolean;
}

export interface PublicState {
  roomId: string;
  version: number;
  phase: Phase;
  hostId: string | null;
  drawerId: string | null;
  round: number;
  maxRounds: number;
  /** Underscores with revealed letters, e.g. "_ a _ _". Empty outside drawing. */
  hint: string;
  /** Unix ms when the current phase ends (0 = no timer). */
  phaseEndsAt: number;
  /** Server clock when this snapshot was built, so clients can correct for clock skew. */
  now: number;
  /** Revealed only in turnEnd / gameOver. */
  lastWord: string | null;
  theme: string | null;
  players: PublicPlayer[];
}

// ---------- client -> server ----------
export type ClientMsg =
  | { t: "join"; roomId: string; name: string; playerId?: string; token?: string }
  | { t: "start" }
  | { t: "choose"; word: string }
  | { t: "chat"; text: string }
  | { t: "draw"; op: DrawOp }
  | { t: "addBot" }
  | { t: "setTheme"; theme: string };

// ---------- server -> client ----------
export type ChatKind = "chat" | "system" | "correct" | "close" | "guessedOnly";

export type ServerMsg =
  | { t: "welcome"; playerId: string; token: string; nodeId: string }
  | { t: "state"; state: PublicState }
  | { t: "draw"; id: string; from: string; op: DrawOp }
  | { t: "replay"; ops: { id: string; op: DrawOp }[] }
  | { t: "chat"; kind: ChatKind; name: string; text: string }
  | { t: "choices"; words: string[] }
  | { t: "word"; word: string }
  | { t: "error"; message: string };

/** Stream IDs look like "1734000000000-3". Compare numerically, part by part. */
export function streamIdGt(a: string, b: string): boolean {
  const [am, as] = a.split("-").map(Number);
  const [bm, bs] = b.split("-").map(Number);
  return am! > bm! || (am === bm && as! > bs!);
}
