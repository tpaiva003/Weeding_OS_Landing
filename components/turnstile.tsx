"use client";

import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

/**
 * Cloudflare Turnstile: the "are you a person" check the app requires before
 * it creates a trial account. Mounted only while the trial box is ticked, so
 * a visitor who only sends a message never loads anything from Cloudflare.
 *
 * "interaction-only": invisible for almost everyone; a small box appears only
 * when Cloudflare needs a click. The token it hands back is tied to this form
 * (action "trial_signup") and to this one request (cData = requestId); the
 * app checks both.
 */

const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

// The "normal" widget is 300 px wide; a phone's form is narrower, so there
// we ask for "compact" (150 px). ("flexible" is no help: its minimum is
// also 300 px.)
const NORMAL_WIDTH = 300;
/** Error codes Turnstile retries on its own (generic client error, challenge
 *  failure, challenge timed out); any other code never brings a token. */
const RETRIED_ERROR = /^(300|600|1106)/;

type TurnstileApi = {
  render: (
    el: HTMLElement,
    options: Record<string, unknown>,
  ) => string | null | undefined;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

/*
 * The script is loaded once per page, however often the box is ticked and
 * unticked. Not with next/script: its cache counts a script as loaded while
 * it is still in flight, so a box unticked and ticked again during the load
 * never heard back (no widget, and the visitor waited the full 15 s).
 * A failed load is forgotten, so the next tick tries again.
 */
let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!loading) {
    loading = new Promise<TurnstileApi>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = SCRIPT_SRC;
      el.async = true;
      el.addEventListener("load", () => {
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error("turnstile: loaded but no API"));
      });
      el.addEventListener("error", () => {
        el.remove();
        reject(new Error("turnstile: script failed to load"));
      });
      document.head.appendChild(el);
    }).catch((e: unknown) => {
      loading = null;
      throw e;
    });
  }
  return loading;
}

export type TurnstileHandle = {
  /** Ask for a fresh token (each token can be used once). */
  reset: () => void;
};

export function Turnstile({
  siteKey,
  cData,
  onToken,
  onFail,
  ref,
}: {
  siteKey: string;
  cData: string;
  /** A token, or null when the last one expired, was used or errored. */
  onToken: (token: string | null) => void;
  /**
   * No token will come: the script did not load, the widget could not be
   * created, or Turnstile reported an error it never retries (a wrong
   * hostname or sitekey, an unsupported browser). An error it DOES retry is
   * not this: the token can still arrive, through onToken.
   */
  onFail: () => void;
  ref?: Ref<TurnstileHandle>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [api, setApi] = useState<TurnstileApi | null>(null);

  const token = useEffectEvent((t: string | null) => onToken(t));
  const fail = useEffectEvent(() => onFail());

  useEffect(() => {
    let live = true;
    loadTurnstile().then(
      (a) => {
        if (live) setApi(a);
      },
      () => {
        if (live) fail();
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!api || !el) return;
    let id: string | null = null;
    try {
      id =
        api.render(el, {
          sitekey: siteKey,
          action: "trial_signup",
          cData,
          appearance: "interaction-only",
          theme: "dark",
          size: el.clientWidth < NORMAL_WIDTH ? "compact" : "normal",
          // We send the token ourselves; no hidden input inside the form.
          "response-field": false,
          callback: (t: string) => token(t),
          "expired-callback": () => token(null),
          "timeout-callback": () => token(null),
          // Cloudflare's error-code table: 300xxx, 600xxx and 1106xx are
          // retried by Turnstile itself, so the token may still come. Every
          // other code (110200 wrong hostname, 1101xx sitekey, 110500
          // browser…) never sends one: say so now instead of making the
          // visitor wait out the 15 s (second review, 29/11). A later token
          // still clears it (Waitlist's onToken).
          "error-callback": (code?: string) => {
            token(null);
            if (!RETRIED_ERROR.test(String(code ?? ""))) fail();
          },
        }) ?? null;
    } catch {
      id = null;
    }
    if (!id) fail();
    widgetId.current = id;
    return () => {
      widgetId.current = null;
      if (id) {
        try {
          api.remove(id);
        } catch {
          // already gone
        }
      }
    };
  }, [api, siteKey, cData]);

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        const id = widgetId.current;
        if (!id) return;
        try {
          window.turnstile?.reset(id);
        } catch {
          // a reset that fails just means no new token: the form copes
        }
      },
    }),
    [],
  );

  // Holds the widget. Takes no room while Cloudflare shows nothing.
  return <div ref={box} className="flex justify-center [&>*]:mt-3" />;
}
