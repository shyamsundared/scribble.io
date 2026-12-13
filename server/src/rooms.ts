import type { WebSocket } from "ws";
import type { Phase, ServerMsg } from "@scribble/shared";
import { cmd, keys, sub } from "./redis";

/** One WebSocket connection on this node. */
export interface Conn {
  ws: WebSocket;
  connId: string;
  playerId: string | null;
  roomId: string | null;
  name: string;
  /** Token bucket for rate limiting. */
  tokens: number;
  lastRefill: number;
  alive: boolean;
}

/** What travels over a room's Redis channel. */
export interface Envelope {
  msg: ServerMsg;
  /** Deliver only to this player. */
  to?: string;
  /** Deliver only to these players. */
  audience?: string[];
  /** Don't echo back to this player (e.g. the drawer's own strokes). */
  exclude?: string;
}

/** roomId -> sockets on THIS node. */
const local = new Map<string, Set<Conn>>();

/** Per-room cache of the bits needed on the hot path, fed by state snapshots. */
export const roomCache = new Map<string, { phase: Phase; drawerId: string | null; hostId: string | null }>();

export function localRooms(): IterableIterator<string> {
  return local.keys();
}

export function localConns(roomId: string): Set<Conn> {
  return local.get(roomId) ?? new Set();
}

/**
 * Add a socket to a room. The first socket for a room on this node SUBSCRIBEs;
 * we await it so the caller can safely read the stroke stream afterwards (no gap).
 */
export async function attach(conn: Conn, roomId: string) {
  let set = local.get(roomId);
  if (!set) {
    set = new Set();
    local.set(roomId, set);
    const p = sub.subscribe(keys.channel(roomId)).finally(() => subscribing.delete(roomId));
    subscribing.set(roomId, p);
  }
  set.add(conn);
  conn.roomId = roomId;
  // A second join racing the first must also wait until the SUBSCRIBE is acknowledged.
  await subscribing.get(roomId);
}
const subscribing = new Map<string, Promise<unknown>>();

/** Remove a socket. The last socket for a room on this node UNSUBSCRIBEs. */
export async function detach(conn: Conn): Promise<{ roomEmptyHere: boolean }> {
  const roomId = conn.roomId;
  if (!roomId) return { roomEmptyHere: false };
  const set = local.get(roomId);
  set?.delete(conn);
  conn.roomId = null;
  if (set && set.size === 0) {
    local.delete(roomId);
    roomCache.delete(roomId);
    await sub.unsubscribe(keys.channel(roomId));
    return { roomEmptyHere: true };
  }
  return { roomEmptyHere: false };
}

export function hasLocalPlayer(roomId: string, playerId: string, except?: Conn): boolean {
  for (const c of localConns(roomId)) if (c !== except && c.playerId === playerId) return true;
  return false;
}

export function publish(roomId: string, env: Envelope) {
  return cmd.publish(keys.channel(roomId), JSON.stringify(env));
}

export function sendTo(conn: Conn, msg: ServerMsg) {
  if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(msg));
}

// Fan-out: every message for a room arrives here from Redis, on every subscribed node.
sub.on("message", (channel: string, raw: string) => {
  const roomId = channel.slice("room:".length);
  const set = local.get(roomId);
  if (!set) return;
  let env: Envelope;
  try {
    env = JSON.parse(raw);
  } catch {
    return;
  }
  if (env.msg.t === "state") {
    const s = env.msg.state;
    roomCache.set(roomId, { phase: s.phase, drawerId: s.drawerId, hostId: s.hostId });
  }
  const payload = JSON.stringify(env.msg); // serialize once, send to many
  const audience = env.audience ? new Set(env.audience) : null;
  for (const c of set) {
    if (!c.playerId) continue;
    if (env.to && c.playerId !== env.to) continue;
    if (audience && !audience.has(c.playerId)) continue;
    if (env.exclude && c.playerId === env.exclude) continue;
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(payload);
  }
});
