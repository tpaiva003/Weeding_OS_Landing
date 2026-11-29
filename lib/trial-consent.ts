/**
 * What a visitor accepts when they tick «Criar já a minha conta de teste»,
 * and where those texts live. They live on the app (app.weddingos.pt), not
 * here: the app is the one that keeps the account and the data.
 *
 * Shared by the form (the links it shows) and by the server route (the
 * versions it sends to the app). Nothing secret in here.
 *
 * Change a version only together with the app's list of accepted versions:
 * the app refuses a version it does not know, and the visitor would then
 * always get «respondemos pessoalmente» instead of an account.
 */
export const APP_ORIGIN = "https://app.weddingos.pt";

export const TRIAL_TERMS_VERSION = "2026-12-v1";
export const TRIAL_PRIVACY_VERSION = "2026-12-v1";

export function trialTermsUrl(lang: "pt" | "en"): string {
  return `${APP_ORIGIN}/plataforma/termos?v=${TRIAL_TERMS_VERSION}&lang=${lang}`;
}

export const TRIAL_PRIVACY_URL = `${APP_ORIGIN}/plataforma/privacidade`;

// Same login the footer links to; ?lang= keeps the visitor's language.
export const APP_LOGIN_URL = `${APP_ORIGIN}/login`;
