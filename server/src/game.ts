import type { Phase, PublicState } from "@scribble/shared";
import { config } from "./config";
import { casState, cmd, keys } from "./redis";
import { publish } from "./rooms";
import { DEFAULT_WORDS, maskWord, pick } from "./words";

export interface PlayerInfo {
  id: string;
  name: string;
  joinedAt: number;
  isBot: boolean;
}

export interface State {
  version: number;
  phase: Phase;
  hostId: string | null;
  drawerId: string | null;
  round: number;
  maxRounds: number;
  drawTime: number;
  word: string;
  wordChoices: string[];
  hint: string;
  revealed: number[];
  phaseEndsAt: number;
  turnOrder: string[];
  turnIndex: number;
  lastWord: string | null;
  theme: string | null;
}

export interface Room {
  id: string;
  state: State;
  players: Map<string, PlayerInfo>;
  scores: Record<string, number>;
  seen: Record<string, number>;
  guessed: Set<string>;
  customWords: string[];
}

export type Patch = Partial<Omit<State, "version">>;

export interface Transition {
  patch: Patch;
  /** Side effects that run only if the compare-and-set succeeded. */
  after?: (room: Room) => Promise<unknown> | void;
}

// ---------- reading ----------

function parseState(h: Record<string, string>): State {
  const json = <T>(v: string | undefined, d: T): T => (v ? (JSON.parse(v) as T) : d);
  return {
    version: Number(h.version ?? 0),
    phase: (h.phase as Phase) || "lobby",
    hostId: h.hostId || null,
    drawerId: h.drawerId || null,
    round: Number(h.round ?? 0),
    maxRounds: Number(h.maxRounds ?? config.maxRounds),
    drawTime: Number(h.drawTime ?? config.drawSeconds),
    word: h.word ?? "",
    wordChoices: json(h.wordChoices, []),
    hint: h.hint ?? "",
    revealed: json(h.revealed, []),
    phaseEndsAt: Number(h.phaseEndsAt ?? 0),
    turnOrder: json(h.turnOrder, []),
    turnIndex: Number(h.turnIndex ?? 0),
    lastWord: h.lastWord || null,
    theme: h.theme || null,
  };
}

function serializePatch(p: Patch): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(p)) {
    out.push(k, v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return out;
}

export async function readRoom(roomId: string): Promise<Room> {
  const res = await cmd
    .multi()
    .hgetall(keys.state(roomId))
    .hgetall(keys.players(roomId))
    .hgetall(keys.scores(roomId))
    .hgetall(keys.seen(roomId))
    .smembers(keys.guessed(roomId))
    .lrange(keys.words(roomId), 0, -1)
    .exec();
  if (!res) throw new Error("redis multi aborted");
  const [state, players, scores, seen, guessed, words] = res.map(([err, v]) => {
    if (err) throw err;
    return v;
  }) as [Record<string, string>, Record<string, string>, Record<string, string>, Record<string, string>, string[], string[]];

  const playerMap = new Map<string, PlayerInfo>();
  for (const [id, raw] of Object.entries(players)) playerMap.set(id, JSON.parse(raw));
  const num = (o: Record<string, string>) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number(v)]));
  return {
    id: roomId,
    state: parseState(state),
    players: playerMap,
    scores: num(scores),
    seen: num(seen),
    guessed: new Set(guessed),
    customWords: words,
  };
}

// ---------- writing ----------

/**
 * Optimistic concurrency: read the room, let `fn` compute a transition from it,
 * and write it only if nobody bumped `version` in between. Retries on conflict.
 */
export async function update(
  roomId: string,
  fn: (room: Room, now: number) => Transition | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await readRoom(roomId);
    const now = Date.now();
    const t = fn(room, now);
    if (!t) return false;
    const ok = await casState([keys.state(roomId)], [room.state.version, ...serializePatch(t.patch)]);
    if (ok === 1) {
      room.state = { ...room.state, ...t.patch, version: room.state.version + 1 };
      await t.after?.(room);
      await publishState(roomId);
      return true;
    }
  }
  console.warn(`[${roomId}] update gave up after 5 conflicts`);
  return false;
}

export function toPublic(room: Room, now = Date.now()): PublicState {
  const s = room.state;
  return {
    roomId: room.id,
    version: s.version,
    phase: s.phase,
    hostId: s.hostId,
    drawerId: s.drawerId,
    round: s.round,
    maxRounds: s.maxRounds,
    hint: s.phase === "drawing" ? s.hint : "",
    phaseEndsAt: s.phaseEndsAt,
    now,
    lastWord: s.phase === "turnEnd" || s.phase === "gameOver" ? s.lastWord : null,
    theme: s.theme,
    players: [...room.players.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((p) => ({
        id: p.id,
        name: p.name,
        isBot: p.isBot,
        score: room.scores[p.id] ?? 0,
        guessed: room.guessed.has(p.id),
        online: p.isBot || now - (room.seen[p.id] ?? 0) < config.onlineMs,
      })),
  };
}

export async function publishState(roomId: string) {
  const room = await readRoom(roomId);
  await publish(roomId, { msg: { t: "state", state: toPublic(room) } });
}

export function systemMsg(roomId: string, text: string) {
  return publish(roomId, { msg: { t: "chat", kind: "system", name: "", text } });
}

// ---------- transitions (pure: compute a patch from the current room) ----------

const humansByJoin = (room: Room) =>
  [...room.players.values()].filter((p) => !p.isBot).sort((a, b) => a.joinedAt - b.joinedAt);

const nameOf = (room: Room, id: string | null) => (id && room.players.get(id)?.name) || "someone";

export function nextTurn(room: Room, now: number, newGame = false): Transition {
  const s = room.state;
  let round = s.round;
  let order = s.turnOrder;
  let idx = s.turnIndex;

  if (newGame) {
    round = 1;
    order = humansByJoin(room).map((p) => p.id);
    idx = 0;
  } else {
    idx++;
    while (idx < order.length && !room.players.has(order[idx]!)) idx++;
    if (idx >= order.length) {
      round++;
      order = humansByJoin(room).map((p) => p.id);
      idx = 0;
    }
  }
  if (round > s.maxRounds || order.length === 0) return gameOver(room, now);

  const drawerId = order[idx]!;
  const pool = room.customWords.length >= 3 ? room.customWords : DEFAULT_WORDS;
  const choices = pick(pool, 3);
  return {
    patch: {
      phase: "choosing",
      round,
      turnOrder: order,
      turnIndex: idx,
      drawerId,
      wordChoices: choices,
      word: "",
      hint: "",
      revealed: [],
      lastWord: null,
      phaseEndsAt: now + config.chooseSeconds * 1000,
    },
    after: async (r) => {
      const m = cmd.multi().del(keys.guessed(room.id)).del(keys.strokes(room.id));
      if (newGame) for (const id of r.players.keys()) m.hset(keys.scores(room.id), id, 0);
      await m.exec();
      await publish(room.id, { to: drawerId, msg: { t: "choices", words: choices } });
      await systemMsg(room.id, `${nameOf(r, drawerId)} is choosing a word…`);
    },
  };
}

export function startDrawing(room: Room, now: number, word: string): Transition {
  const drawerId = room.state.drawerId!;
  return {
    patch: {
      phase: "drawing",
      word,
      wordChoices: [],
      hint: maskWord(word, []),
      revealed: [],
      phaseEndsAt: now + room.state.drawTime * 1000,
    },
    after: async (r) => {
      await publish(room.id, { to: drawerId, msg: { t: "word", word } });
      await systemMsg(room.id, `${nameOf(r, drawerId)} is drawing now!`);
    },
  };
}

export function endTurn(room: Room, now: number, why: string): Transition {
  const word = room.state.word;
  return {
    patch: { phase: "turnEnd", lastWord: word, word: "", hint: "", phaseEndsAt: now + config.turnEndSeconds * 1000 },
    after: () => systemMsg(room.id, `${why} The word was "${word}".`),
  };
}

export function gameOver(room: Room, now: number): Transition {
  return {
    patch: { phase: "gameOver", drawerId: null, word: "", hint: "", phaseEndsAt: now + config.gameOverSeconds * 1000 },
    after: (r) => {
      const best = [...r.players.values()].sort((a, b) => (r.scores[b.id] ?? 0) - (r.scores[a.id] ?? 0))[0];
      return systemMsg(room.id, best ? `Game over! ${best.name} wins 🏆` : "Game over!");
    },
  };
}

export function toLobby(): Transition {
  return {
    patch: { phase: "lobby", round: 0, drawerId: null, phaseEndsAt: 0, turnOrder: [], turnIndex: 0, lastWord: null, word: "", hint: "" },
  };
}

/** Reveal up to 1 letter at 50% of the time and another at 75% (keeping at least 2 hidden). */
export function hintTransition(room: Room, now: number): Transition | null {
  const s = room.state;
  const total = s.drawTime * 1000;
  const elapsed = total - (s.phaseEndsAt - now);
  const want = elapsed >= total * 0.75 ? 2 : elapsed >= total * 0.5 ? 1 : 0;
  const letters = [...s.word].map((c, i) => (c === " " ? -1 : i)).filter((i) => i >= 0);
  const hidden = letters.filter((i) => !s.revealed.includes(i));
  if (s.revealed.length >= want || hidden.length <= 2) return null;
  const revealed = [...s.revealed, hidden[Math.floor(Math.random() * hidden.length)]!];
  return { patch: { revealed, hint: maskWord(s.word, revealed) } };
}
