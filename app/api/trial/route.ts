import { isIP } from "node:net";
import { postSignedToApp, trialAppConfig } from "@/lib/trial-sign";
import {
  TRIAL_PRIVACY_VERSION,
  TRIAL_TERMS_VERSION,
} from "@/lib/trial-consent";

/**
 * POST /api/trial: the form asks for a trial account (app PRD §16.3).
 *
 * Called by the browser only AFTER the visitor's message already went
 * through Web3Forms, and only when they ticked the box. It checks what it
 * can, signs the request and passes it to the app, which decides everything
 * else (whether an account is created, sent, or left for the owner to look
 * at). The visitor sees one of two answers:
 *   {result:"accepted"}    the app took the request (202). Same answer
 *                          whether or not the email already had an account.
 *   {result:"unavailable"} anything else. The form then says «respondemos
 *                          pessoalmente»; the owner already has the message.
 * The app's own answer body is never passed on.
 *
 * GET /api/trial: the connection test linked from the owner's panel in the
 * app. It signs {"probe":true}, and answers only {ligacao:"ok"|"falhou"}.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// The same switch the form reads. Unset → this route refuses too, so a
// direct POST cannot reach the app while the box is not on the site.
const TRIAL_SIGNUP = process.env.NEXT_PUBLIC_TRIAL_SIGNUP === "1";

// The landing's own domains in Vercel. Anything else (another site, a
// preview URL, a script with no Origin) is refused.
const LANDING_ORIGINS = new Set([
  "https://weddingos.pt",
  "https://www.weddingos.pt",
  "https://weeding-os.online",
]);

const MAX_BODY_BYTES = 8 * 1024;
// A person takes longer than this to fill the form; a bot often does not.
const MIN_FILL_MS = 2_000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const AUDIENCES = new Set(["noivos", "planner", "quinta"]);

const NO_STORE = { "Cache-Control": "no-store" };

type Result = "accepted" | "unavailable";

function answer(result: Result, status = 200): Response {
  return Response.json({ result }, { status, headers: NO_STORE });
}

/** Trimmed string, cut to `max` characters (never mid-character). */
function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const s = value.trim();
  if (s.length <= max) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trim();
}

/** "YYYY-MM-DD" when it is a real calendar date, otherwise undefined. */
function calendarDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = DATE_RE.exec(value.trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const real =
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d;
  return real ? m[0] : undefined;
}

function clientIp(req: Request): string | undefined {
  const real = req.headers.get("x-real-ip")?.trim();
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = real || forwarded;
  return ip && ip.length <= 64 && isIP(ip) ? ip : undefined;
}

export async function POST(req: Request): Promise<Response> {
  // 1. Switched off → nothing goes to the app.
  if (!TRIAL_SIGNUP) return answer("unavailable");

  // 2. Only our own pages may ask.
  if (!LANDING_ORIGINS.has(req.headers.get("origin") ?? "")) {
    return answer("unavailable", 403);
  }

  // 3. No address or no secret → cannot sign; the visitor is answered
  //    personally.
  const config = trialAppConfig();
  if (!config) return answer("unavailable");

  // 4. Only the fields we know, trimmed and capped.
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return answer("unavailable", 413);
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return answer("unavailable", 400);
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return answer("unavailable", 413);
  }
  let input: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return answer("unavailable", 400);
    }
    input = parsed as Record<string, unknown>;
  } catch {
    return answer("unavailable", 400);
  }

  const requestId = text(input.requestId, 36).toLowerCase();
  const audience = text(input.audience, 20);
  const name = text(input.name, 120);
  const email = text(input.email, 300);
  const weddingDate = calendarDate(input.weddingDate);
  const weddingsPerYear = text(input.weddingsPerYear, 40);
  const problems = Array.isArray(input.problems)
    ? input.problems
        .map((p) => text(p, 120))
        .filter(Boolean)
        .slice(0, 12)
    : [];
  const locale = input.locale === "en" ? "en" : "pt";
  const captchaToken = text(input.captchaToken, 2049);

  if (
    !UUID_RE.test(requestId) ||
    name.length < 2 ||
    email.length > 254 ||
    !EMAIL_RE.test(email) ||
    !captchaToken ||
    captchaToken.length > 2048
  ) {
    return answer("unavailable", 400);
  }

  // 5. «Outro» never gets an account, and the box must really be ticked.
  if (!AUDIENCES.has(audience) || input.acceptedTerms !== true) {
    return answer("unavailable", 400);
  }

  // 6. A filled hidden field, or a form sent in under 2 s: a bot. It gets
  //    the same honest fallback as anyone else.
  const honeypot = text(input.website, 200);
  const elapsed =
    typeof input.elapsedMs === "number" && Number.isFinite(input.elapsedMs)
      ? input.elapsedMs
      : 0;
  if (honeypot || elapsed < MIN_FILL_MS) return answer("unavailable");

  // 7. The visitor's IP travels inside the signed body (the app's per-IP
  //    limit and Cloudflare's check need it; the app keeps only a hash).
  const ip = clientIp(req);
  const userAgent = text(req.headers.get("user-agent"), 400);

  // 8. Exactly the app's contract: no other key, or the app refuses it.
  const body = {
    requestId,
    audience,
    name,
    email,
    ...(weddingDate ? { weddingDate } : {}),
    ...(weddingsPerYear ? { weddingsPerYear } : {}),
    ...(problems.length ? { problems } : {}),
    locale,
    consent: {
      terms: true,
      privacy: true,
      termsVersion: TRIAL_TERMS_VERSION,
      privacyVersion: TRIAL_PRIVACY_VERSION,
    },
    captchaToken,
    client: {
      ...(ip ? { ip } : {}),
      ...(userAgent ? { userAgent } : {}),
    },
  };

  const status = await postSignedToApp(config, JSON.stringify(body));

  // 9. 202 is the app's single "taken" answer. Anything else, including no
  //    answer, is «unavailable». Logged by status only: never the email.
  if (status === 202) return answer("accepted");
  console.warn(`[trial] app answered ${status ?? "nothing"} (${requestId})`);
  return answer("unavailable");
}

export async function GET(): Promise<Response> {
  const config = trialAppConfig();
  const status = config
    ? await postSignedToApp(config, JSON.stringify({ probe: true }))
    : null;
  const ok = status === 204;
  if (!ok) console.warn(`[trial] probe answered ${status ?? "nothing"}`);
  return Response.json(
    { ligacao: ok ? "ok" : "falhou" },
    { status: ok ? 200 : 503, headers: NO_STORE },
  );
}
