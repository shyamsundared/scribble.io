import { publishState } from "./game";
import { chatGuess, keys } from "./redis";
import { publish } from "./rooms";
import { normalize } from "./words";

export type ChatResult = "chat" | "correct" | "close" | "blocked" | "guessedOnly";

/**
 * One code path for every chat line, human or AI: the Lua script decides whether it is a
 * plain message, a correct guess (and scores it), a near miss, or a leak of the word.
 */
export async function handleChat(roomId: string, playerId: string, name: string, raw: string): Promise<ChatResult | null> {
  const text = raw.trim().slice(0, 100);
  if (!text) return null;
  const res = await chatGuess(
    [keys.state(roomId), keys.guessed(roomId), keys.scores(roomId)],
    [playerId, normalize(text), Date.now()],
  );
  switch (Number(res[0])) {
    case 1:
      await publish(roomId, { msg: { t: "chat", kind: "correct", name: "", text: `${name} guessed the word! (+${res[1]})` } });
      await publishState(roomId);
      return "correct";
    case 3:
      await publish(roomId, { msg: { t: "chat", kind: "chat", name, text } });
      await publish(roomId, { to: playerId, msg: { t: "chat", kind: "close", name: "", text: `"${text}" is close!` } });
      return "close";
    case -1:
      await publish(roomId, { to: playerId, msg: { t: "chat", kind: "system", name: "", text: "Don't give away the word!" } });
      return "blocked";
    case 2:
      // Drawer + players who already guessed can talk among themselves without spoiling it.
      await publish(roomId, { audience: res.slice(1).map(String), msg: { t: "chat", kind: "guessedOnly", name, text } });
      return "guessedOnly";
    default:
      await publish(roomId, { msg: { t: "chat", kind: "chat", name, text } });
      return "chat";
  }
}
