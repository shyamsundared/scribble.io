import { randomUUID } from "node:crypto";

export const config = {
  port: Number(process.env.PORT ?? 8081),
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  /** Unique per process; shows up in logs and the welcome message. */
  nodeId: process.env.NODE_ID ?? `node-${randomUUID().slice(0, 6)}`,

  maxPlayersPerRoom: 10,
  maxBotsPerRoom: 2,
  maxRounds: 3,
  drawSeconds: 80,
  chooseSeconds: 15,
  turnEndSeconds: 5,
  gameOverSeconds: 10,

  tickMs: 1000,
  leaseMs: 3000,
  /** A player is "online" if heartbeated within this window... */
  onlineMs: 5000,
  /** ...and removed from the room after this long without one. */
  staleMs: 15000,
  roomTtlSec: 3600,

  ai: {
    model: process.env.AI_MODEL ?? "claude-opus-5-5",
    enabled: process.env.AI_DISABLED !== "1",
    guessEveryMs: 7000,
    maxGuessesPerTurn: 6,
  },
};
