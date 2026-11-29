"use client";

import Script from "next/script";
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
  /** A token, or null when the last one expired or was used. */
  onToken: (token: string | null) => void;
  /** The script or the check failed: there will be no token. */
  onFail: () => void;
  ref?: Ref<TurnstileHandle>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const token = useEffectEvent((t: string | null) => onToken(t));
  const fail = useEffectEvent(() => onFail());

  useEffect(() => {
    const api = window.turnstile;
    if (!loaded || !api || !box.current) return;
    let id: string | null = null;
    try {
      id =
        api.render(box.current, {
          sitekey: siteKey,
          action: "trial_signup",
          cData,
          appearance: "interaction-only",
          theme: "dark",
          // We send the token ourselves; no hidden input inside the form.
          "response-field": false,
          callback: (t: string) => token(t),
          "expired-callback": () => token(null),
          "timeout-callback": () => token(null),
          "error-callback": () => {
            token(null);
            fail();
          },
        }) ?? null;
    } catch {
      fail();
    }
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
  }, [loaded, siteKey, cData]);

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

  return (
    <>
      <Script
        src={SCRIPT_SRC}
        strategy="afterInteractive"
        onReady={() => setLoaded(true)}
        onError={onFail}
      />
      {/* Holds the widget. Takes no room while Cloudflare shows nothing. */}
      <div ref={box} className="flex justify-center [&>*]:mt-3" />
    </>
  );
}
