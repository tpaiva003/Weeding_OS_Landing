import "server-only";
import { createHmac } from "node:crypto";

/**
 * Talking to the app (app.weddingos.pt) on the visitor's behalf.
 *
 * The app only creates a trial account for a request signed with the secret
 * both projects share (TRIAL_SIGNUP_SECRET, a Vercel team-level shared
 * variable linked to both). The secret never leaves this server: it is not
 * sent, only used to sign.
 *
 * The contract, which the app checks byte for byte:
 *   X-WOS-Timestamp: <unix seconds>
 *   X-WOS-Signature: v1=<lowercase hex HMAC-SHA256(secret.trim(), timestamp + "." + rawBody)>
 * The app accepts a timestamp within ±300 s of its own clock.
 *
 * server-only: importing this from a browser component fails the build, so
 * the secret can never be bundled into the page.
 */

export type TrialAppConfig = { url: string; secret: string };

/**
 * The app's address and the shared secret, or null when either is missing
 * (then the route answers «unavailable» and the visitor reads «respondemos
 * pessoalmente»). The address must be https; a trailing "/" is dropped.
 */
export function trialAppConfig(): TrialAppConfig | null {
  const url = (process.env.TRIAL_SIGNUP_URL ?? "").trim().replace(/\/+$/, "");
  const secret = (process.env.TRIAL_SIGNUP_SECRET ?? "").trim();
  if (!url || !secret) return null;
  try {
    if (new URL(url).protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { url, secret };
}

export function signTrialBody(
  rawBody: string,
  secret: string,
  nowMs: number = Date.now(),
): { timestamp: string; signature: string } {
  const timestamp = String(Math.floor(nowMs / 1000));
  const hex = createHmac("sha256", secret.trim())
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  return { timestamp, signature: `v1=${hex}` };
}

/**
 * POSTs a signed body to the app and returns only its status code (null when
 * it could not be reached in 10 s). The app's body is never read or passed
 * on: what the visitor sees depends on the status alone.
 */
export async function postSignedToApp(
  config: TrialAppConfig,
  rawBody: string,
): Promise<number | null> {
  const { timestamp, signature } = signTrialBody(rawBody, config.secret);
  try {
    const res = await fetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-WOS-Timestamp": timestamp,
        "X-WOS-Signature": signature,
      },
      body: rawBody,
      cache: "no-store",
      // A redirect would mean the address is wrong; never follow it with a
      // signed body.
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => {});
    return res.status;
  } catch {
    return null;
  }
}
