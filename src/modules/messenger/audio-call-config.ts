import { createHmac } from "node:crypto";
import { env } from "../../config/env.js";

const stunUrls = (process.env.CALL_STUN_URLS || "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => /^stuns?:[^\s]+$/.test(url));
const turnUrls = (process.env.CALL_TURN_URLS || "")
  .split(",")
  .map((url) => url.trim())
  .filter((url) => /^turns?:[^\s]+$/.test(url));
const turnSecret = process.env.CALL_TURN_SECRET;

export const audioCallsEnabled =
  process.env.CALLS_ENABLED !== "false" &&
  (env.NODE_ENV !== "production" || Boolean(turnUrls.length && turnSecret));

export function callIceServers(userId: string) {
  const servers: { urls: string[]; username?: string; credential?: string }[] =
    [];
  if (stunUrls.length) servers.push({ urls: stunUrls });
  if (turnUrls.length && turnSecret) {
    // TURN REST credentials expire and the shared secret stays on the server.
    const username = `${Math.floor(Date.now() / 1000) + 3600}:${userId}`;
    servers.push({
      urls: turnUrls,
      username,
      credential: createHmac("sha1", turnSecret)
        .update(username)
        .digest("base64"),
    });
  }
  return servers;
}
