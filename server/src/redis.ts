import Redis from "ioredis";
import { config } from "./config";

/** Normal commands + PUBLISH. */
export const cmd = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
/** Subscriber-mode connection (can only (un)subscribe while subscribed). */
export const sub = new Redis(config.redisUrl);

export const keys = {
  channel: (r: string) => `room:${r}`,
  state: (r: string) => `room:${r}:state`,
  players: (r: string) => `room:${r}:players`,
  scores: (r: string) => `room:${r}:scores`,
  seen: (r: string) => `room:${r}:seen`,
  tokens: (r: string) => `room:${r}:tokens`,
  guessed: (r: string) => `room:${r}:guessed`,
  strokes: (r: string) => `room:${r}:strokes`,
  words: (r: string) => `room:${r}:words`,
  lock: (r: string) => `room:${r}:lock`,
};

export const allRoomKeys = (r: string) => [
  keys.state(r), keys.players(r), keys.scores(r), keys.seen(r), keys.tokens(r),
  keys.guessed(r), keys.strokes(r), keys.words(r),
];

type Arg = string | number;

/** Registers a Lua script (EVALSHA with automatic fallback) and returns a typed caller. */
function script<T>(name: string, numberOfKeys: number, lua: string) {
  cmd.defineCommand(name, { numberOfKeys, lua });
  return (keyList: string[], args: Arg[]): Promise<T> =>
    (cmd as unknown as Record<string, (...a: Arg[]) => Promise<T>>)[name]!(...keyList, ...args);
}

/**
 * Compare-and-set on the state hash's `version` field.
 * KEYS[1]=state  ARGV[1]=expected version  ARGV[2..]=field,value pairs
 */
export const casState = script<number>("casState", 1, `
local v = redis.call('HGET', KEYS[1], 'version') or '0'
if v ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'version', tostring(tonumber(v) + 1), unpack(ARGV, 2))
return 1
`);

/**
 * Append a draw op to the turn's stream and publish it in ONE round trip.
 * The stream id is embedded so clients can dedupe live ops against a replay.
 * KEYS[1]=stream KEYS[2]=channel  ARGV[1]=op json  ARGV[2]=player id  ARGV[3]='1' if clear
 */
export const appendDraw = script<string>("appendDraw", 2, `
if ARGV[3] == '1' then redis.call('DEL', KEYS[1]) end
local id = redis.call('XADD', KEYS[1], 'MAXLEN', '~', '20000', '*', 'op', ARGV[1])
redis.call('PUBLISH', KEYS[2],
  '{"exclude":"' .. ARGV[2] .. '","msg":{"t":"draw","id":"' .. id .. '","from":"' .. ARGV[2] .. '","op":' .. ARGV[1] .. '}}')
return id
`);

/**
 * Atomic guess / chat check. The secret word never leaves Redis.
 * KEYS[1]=state KEYS[2]=guessed KEYS[3]=scores  ARGV[1]=player  ARGV[2]=normalized text  ARGV[3]=now ms
 * Returns: {0} plain chat | {1, points} correct | {3} close | {-1} blocked (leaks word)
 *          {2, ...audience} chat visible only to drawer + players who already guessed
 */
export const chatGuess = script<(number | string)[]>("chatGuess", 3, `
local function close(a, b)
  local la, lb = #a, #b
  if math.abs(la - lb) > 1 or la < 4 then return false end
  local i, j, edits = 1, 1, 0
  while i <= la and j <= lb do
    if a:sub(i, i) ~= b:sub(j, j) then
      edits = edits + 1
      if edits > 1 then return false end
      if la > lb then i = i + 1 elseif lb > la then j = j + 1 else i = i + 1; j = j + 1 end
    else i = i + 1; j = j + 1 end
  end
  return edits + (la - i + 1) + (lb - j + 1) <= 1
end

local st = redis.call('HMGET', KEYS[1], 'phase', 'word', 'drawerId', 'phaseEndsAt', 'drawTime')
local word = st[2]
if st[1] ~= 'drawing' or not word or word == '' then return {0} end
local me = ARGV[1]
local text = ARGV[2]
if st[3] == me or redis.call('SISMEMBER', KEYS[2], me) == 1 then
  if string.find(text, word, 1, true) then return {-1} end
  local aud = redis.call('SMEMBERS', KEYS[2])
  table.insert(aud, st[3])
  return {2, unpack(aud)}
end
if text == word then
  redis.call('SADD', KEYS[2], me)
  local total = ((st[5] and tonumber(st[5])) or 80) * 1000
  local remaining = tonumber(st[4]) - tonumber(ARGV[3])
  if remaining < 0 then remaining = 0 end
  local pts = math.floor(50 + 450 * remaining / total)
  redis.call('HINCRBY', KEYS[3], me, pts)
  redis.call('HINCRBY', KEYS[3], st[3], 25)
  return {1, pts}
end
if close(text, word) then return {3} end
return {0}
`);

/**
 * Leader lease: take it if free, extend it if ours.
 * KEYS[1]=lock  ARGV[1]=node id  ARGV[2]=ttl ms
 */
export const acquireLease = script<number>("acquireLease", 1, `
local cur = redis.call('GET', KEYS[1])
if cur == ARGV[1] then redis.call('PEXPIRE', KEYS[1], ARGV[2]) return 1 end
if not cur then redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1 end
return 0
`);

/** KEYS[1]=lock ARGV[1]=node id */
export const releaseLease = script<number>("releaseLease", 1, `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`);
