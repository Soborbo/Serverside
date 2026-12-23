/**
 * Per-site market config — makes the same skill work for HU and UK sites
 * (and any other market) by changing a few PUBLIC_ env vars.
 *
 *   PUBLIC_TRACKING_COUNTRY   GB | HU            (default GB)
 *   PUBLIC_TRACKING_CURRENCY  GBP | HUF | EUR…   (default GBP)
 *   PUBLIC_TRACKING_LOCALE    en | hu | fr | nl  (default en)
 *
 * `country` drives phone normalization for ambiguous numbers and PhoneLink
 * formatting; `currency` is the default conversion currency; `locale` is for
 * display strings. The gateway (server) uses the per-site KV `country_code` /
 * `currency` independently — keep them in sync with these.
 */

import { parseVendors } from './consent-vendors';

export type Market = 'GB' | 'HU';

/**
 * CMP Fázis 2: melyik CMP fut a site-on. A default MINDEN oldalon 'cookieyes' —
 * a `PUBLIC_TRACKING_CONSENT_PROVIDER=sbo` átállítása EMBERI, pilotonkénti
 * döntés (brief tiltólista #1). Bármely nem-'sbo' érték 'cookieyes'-ként
 * értelmeződik: egy elgépelt env-érték ne kapcsolhassa ki a futó CMP-t.
 */
export type ConsentProvider = 'cookieyes' | 'sbo';

/**
 * Consent Mode v2 működési mód az sbo CMP alatt (PUBLIC_TRACKING_CONSENT_MODE).
 *
 *  - 'basic' (DEFAULT): a GTM CSAK pozitív döntés után töltődik. Döntés előtt
 *    és elutasítás után a Google semmilyen jelet nem kap → nincs modellezett
 *    konverzió és nincs cookieless ping.
 *  - 'advanced': a GTM AZONNAL töltődik, minden tárolás denied defaulttal. A
 *    Google-tagek döntés előtt / elutasítás után süti nélküli pingeket küldenek
 *    (GA4 viselkedés-modellezés, Ads konverzió-modellezés). FELTÉTEL: a GTM
 *    konténerben minden NEM-Google tag (Meta, Clarity, Custom HTML) consent-
 *    kapus legyen (consentStatus: needed) — basic módban ezt a betöltés hiánya
 *    takarta, advanced módban semmi más nem védi.
 *
 * Bármely más érték 'basic' — egy elgépelés ne kapcsolhassa be a pre-consent
 * GTM-betöltést.
 */
export type ConsentModeKind = 'basic' | 'advanced';

export interface TrackingConfig {
  country: Market;
  currency: string;
  locale: 'en' | 'hu' | 'fr' | 'nl';
  consentProvider: ConsentProvider;
  /** Consent Mode v2 mód az sbo CMP alatt — lásd ConsentModeKind. */
  consentMode: ConsentModeKind;
  /**
   * Kiemelt Elfogadom gomb (PUBLIC_TRACKING_CONSENT_ACCEPT_EMPHASIS=1): eltérő
   * szín + kicsit nagyobb gomb, a CookieYes alapbannerének mintájára. Alapból
   * KI — bekapcsolva a gombparitás (NAIH-3195/2022 osztály) TUDATOSAN megszűnik,
   * ezért site-onkénti, emberi döntés. Az Elutasítom ugyanúgy első szintű,
   * látható gomb marad.
   */
  acceptEmphasis: boolean;
  /**
   * A site adatkezelési tájékoztatójának verziója (consent_log.policy_version).
   * A site állítja be (PUBLIC_TRACKING_POLICY_VERSION); a default szándékosan
   * kimondja, hogy NINCS beállítva — a pilot élesítési checklist része.
   */
  policyVersion: string;
  /** A consent-szabályrendszer címkéje (consent_log.ruleset). */
  ruleset: string;
  /**
   * INV-008 — szabad-e ISMERETLEN consent mellett engedni FEJLESZTŐI módban.
   *
   * Alapból NEM. A korábbi viselkedés az volt, hogy döntés hiányában a kapuk
   * `import.meta.env.DEV`-et adtak vissza, vagyis dev-buildben MINDENT
   * engedtek. Prodban ez deny volt, tehát nem szivárgott — de az implicit
   * „ismeretlen → engedd" szemantika pont az a hibaosztály, amit az egész
   * Fázis D vizsgált, és egy elrontott build-flag mellett csendben éles is
   * lehetne. Mostantól a dev-kényelem EXPLICIT opt-in:
   * `PUBLIC_TRACKING_DEV_CONSENT_ALLOW=1`, és minden bekapcsolása diagnosztikát
   * ír (TRK-4003) — nincs néma engedés.
   */
  devConsentAllow: boolean;
  /**
   * A site-on ténylegesen futó eszközök (PUBLIC_TRACKING_VENDORS, pl.
   * `ga4,clarity,google_ec`). EGY forrás a banner szövegéhez és a süti-
   * táblához — lásd lib/consent-vendors.ts. Üres = a 2026-08-a tartalmának
   * megfelelő alapkészlet (ga4, google_ads, meta).
   */
  vendors: string[];
  /**
   * A saját CMP consent-végpontjának ALAPJA (PUBLIC_TRACKING_CONSENT_ENDPOINT,
   * default `/api/consent`). Minden consent-URL ebből épül
   * (`lib/consent-sbo.ts` `consentEndpointUrl`): a döntés POST-ja maga az
   * alap, a banner-megjelenés pingje `<alap>/shown`.
   *
   * A ZÁRÓ PERJEL TISZTELETBEN TARTVA: egy `trailingSlash: 'always'` Astro-site
   * (skinlab) a `/api/consent/*`-ot perjellel proxyzza, ezért ott
   * `/api/consent/` → POST `/api/consent/`, shown `/api/consent/shown/`.
   * Perjel nélkül a mai URL-ek bájtra változatlanok.
   */
  consentEndpoint: string;
}

function readEnv(key: string): string | undefined {
  try {
    return (import.meta.env as Record<string, string | undefined> | undefined)?.[key];
  } catch {
    return undefined;
  }
}

/**
 * A csomag verziója, ahogy MINDEN kimenő payload jelenti (`consent_sources
 * .client_lib_version`). A gateway ebből tudja megmondani, MELYIK kliens-verzió
 * fordítja rosszul a consentet — enélkül a Fázis D diagnosztikája nem tudja
 * szétválasztani a „CookieYes küld rosszat" és a „mi fordítjuk rosszul" eseteket.
 *
 * KÉZZEL tartandó szinkronban a package.json `version` mezőjével (a lib
 * böngészőbe másolódik, nincs bundler-injektálás). A gateway minimuma:
 * Serverside `src/lib/consent.ts` MIN_CLIENT_LIB_VERSION.
 */
export const CLIENT_LIB_VERSION = '6.23.0';

export const trackingConfig: TrackingConfig = {
  country: (readEnv('PUBLIC_TRACKING_COUNTRY') as Market) || 'GB',
  currency: readEnv('PUBLIC_TRACKING_CURRENCY') || 'GBP',
  locale: (readEnv('PUBLIC_TRACKING_LOCALE') as TrackingConfig['locale']) || 'en',
  consentProvider: readEnv('PUBLIC_TRACKING_CONSENT_PROVIDER') === 'sbo' ? 'sbo' : 'cookieyes',
  consentMode: readEnv('PUBLIC_TRACKING_CONSENT_MODE') === 'advanced' ? 'advanced' : 'basic',
  acceptEmphasis: readEnv('PUBLIC_TRACKING_CONSENT_ACCEPT_EMPHASIS') === '1',
  policyVersion: readEnv('PUBLIC_TRACKING_POLICY_VERSION') || 'policy-unset',
  ruleset: readEnv('PUBLIC_TRACKING_RULESET') || 'eea_uk',
  devConsentAllow: readEnv('PUBLIC_TRACKING_DEV_CONSENT_ALLOW') === '1',
  vendors: parseVendors(readEnv('PUBLIC_TRACKING_VENDORS')),
  consentEndpoint: readEnv('PUBLIC_TRACKING_CONSENT_ENDPOINT')?.trim() || '/api/consent',
};

/**
 * Az advanced mód kapuja EEA/UK szabályrendszer alatt (döntés: 2026-11-03).
 *
 * Az advanced mód döntés előtt és elutasítás után is küld süti nélküli pingeket a
 * Google-nek; az EDPB 2/2023 iránymutatása szerint az ePrivacy 5(3) erre is
 * kiterjedhet. Ezért az `eea_uk` rulesetben az advanced CSAK dokumentált jogi
 * jóváhagyással buildelhető: `PUBLIC_TRACKING_ADVANCED_APPROVAL=<YYYY-MM-DD>:<hivatkozás>`
 * (a jóváhagyás napja és a jóváhagyó dokumentum azonosítója). Enélkül a build
 * hangosan bukik — egy env-sorral senki nem „próbálhatja ki" élesben.
 *
 * Visszatérés: a hibaüzenet, vagy `null`, ha a konfiguráció megengedett.
 */
export const ADVANCED_APPROVAL_RE = /^\d{4}-\d{2}-\d{2}:[A-Za-z0-9._/-]{3,}$/;
export function advancedModeBlocker(
  mode: ConsentModeKind,
  ruleset: string,
  approval: string | undefined
): string | null {
  if (mode !== 'advanced' || ruleset !== 'eea_uk') return null;
  if (approval && ADVANCED_APPROVAL_RE.test(approval.trim())) return null;
  return (
    'PUBLIC_TRACKING_CONSENT_MODE=advanced az eea_uk rulesetben jogi jóváhagyás nélkül nem buildelhető. ' +
    'Maradj basic módban, vagy add meg: PUBLIC_TRACKING_ADVANCED_APPROVAL=<YYYY-MM-DD>:<jóváhagyó dokumentum>.'
  );
}

/** EGY helyen definiált provider-kérdés — ne szóródjon `=== 'sbo'` összehasonlítás. */
export function isSboConsentProvider(): boolean {
  return trackingConfig.consentProvider === 'sbo';
}
