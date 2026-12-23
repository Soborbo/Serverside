import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * A KÖZZÉTEENDŐ süti-tábla ↔ a VALÓDI purge-kód kétirányú paritása.
 *
 * A HIBAOSZTÁLY. Egy kézzel írt süti-tábla mindig elcsúszik a kódtól, és a
 * csúszás MINDKÉT iránya jogi hiba:
 *
 *  - **kód → tábla:** kiírunk (majd törlünk) egy azonosítót, amit soha nem
 *    írtunk le a tájékoztatóban → GDPR Art 13(1)(e) / PECR reg. 6 hiány.
 *  - **tábla → kód:** a tájékoztatóban megígérjük, hogy a visszavonás törli,
 *    de a kód nem törli → a CMP ígérete valótlan. Pont ezt találta a
 *    2026-08-25-i jogi átvilágítás: a `purgeMarketingStorage` akkor csak
 *    `_fbp`/`_fbc`-t vitt, a `_ga` (2 év) és a `_gcl_au` (90 nap) maradt.
 *
 * Ezért ez a teszt NEM egy táblát hasonlít egy másik táblához: a
 * `lib/persistence.ts` FORRÁSÁBÓL olvassa ki, mit purge-öl a kód ténylegesen.
 *
 * ⚠️ A PARSER HORGONYA A KÉT PURGE-BELÉPŐPONT, NEM A `VENDOR_COOKIES` LITERÁL.
 * Az első változatom a literálból gyűjtött, és emiatt VAK volt: mutációs
 * próbában kivettem a `matchingCookieNames(VENDOR_COOKIES.*)` sorokat a
 * purge-függvényekből — vagyis pontosan a 2026-08-25-i valódi hibát állítottam
 * elő —, és a teszt diadalmasan zöld maradt. A tábla ott volt, a kód nem
 * használta. Most a `purgeMarketingStorage()` / `purgeAnalyticsStorage()`
 * TÖRZSÉBŐL indulunk ki, és csak azt számoljuk, amit onnan tényleg elérünk.
 *
 * A táblában szerepelhet olyan bejegyzés, amit a visszavonás NEM töröl
 * (`purged_on_withdrawal: false`) — de akkor a `why_not_purged` KÖTELEZŐ.
 * Egy nem törölt süti lehet védhető; kimondatlan nem lehet.
 */

const PERSISTENCE = fileURLToPath(new URL('../soborbo-tracking/lib/persistence.ts', import.meta.url));
const CONSENT_STATE = fileURLToPath(new URL('../soborbo-tracking/lib/consent-sbo-state.ts', import.meta.url));
const INVENTORY = fileURLToPath(new URL('../soborbo-tracking/consent-texts/cookie-inventory.json', import.meta.url));

type Storage = 'cookie' | 'localStorage' | 'sessionStorage';
type Localized = Record<'hu' | 'en' | 'fr' | 'nl', string>;
const LANGS = ['hu', 'en', 'fr', 'nl'] as const;
type Entry = {
  name: string;
  match: 'exact' | 'prefix';
  storage: Storage;
  category: 'necessary' | 'analytics' | 'marketing';
  issuer: string | Localized;
  lifetime: Localized;
  transfer: string | Localized | null;
  purged_on_withdrawal: boolean;
  provider: 'any' | 'sbo' | 'cookieyes';
  why_not_purged?: Localized;
  purpose: Localized;
};

const inventory = JSON.parse(readFileSync(INVENTORY, 'utf8')) as { version: string; entries: Entry[] };
const persistenceSrc = readFileSync(PERSISTENCE, 'utf8');
const consentStateSrc = readFileSync(CONSENT_STATE, 'utf8');

/** `const X = 'value'` / `export const X = 'value'` → { X: 'value' } */
function stringConstants(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out[m[1]] = m[2];
  return out;
}

/** Egy függvény törzse név szerint (egyszintű, elég a mi kódunkhoz). */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`nincs ilyen függvény a forrásban: ${name}`);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  throw new Error(`nem záródik a törzse: ${name}`);
}

/** A `VENDOR_COOKIES` literál egyik ágának exact/prefix listái. */
function vendorCookies(group: string): string[] {
  const body = persistenceSrc.match(new RegExp(`${group}:\\s*\\{([^}]*)\\}`))?.[1];
  if (!body) throw new Error(`nincs VENDOR_COOKIES.${group} a forrásban`);
  const list = (key: string) => {
    const raw = body.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`))?.[1] ?? '';
    return [...raw.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  };
  return [...list('exact'), ...list('prefixes')];
}

const CONSTS = stringConstants(persistenceSrc);

function resolveConst(name: string): string {
  const value = CONSTS[name];
  if (!value) throw new Error(`a(z) ${name} konstans nem oldható fel a persistence.ts-ből`);
  return value;
}

/**
 * Egy purge-belépőpont törzsét bejárva összegyűjti, mit töröl TÉNYLEGESEN.
 * A `depth` a segédfüggvény-hívásokat követi (`removeMarketingLocalStorage()`,
 * `resetSession()`), de körkörös hívásba nem esik bele.
 */
function purgedBy(entry: string, seen = new Set<string>()): { name: string; storage: Storage }[] {
  if (seen.has(entry)) return [];
  seen.add(entry);
  const body = functionBody(persistenceSrc, entry);
  const out: { name: string; storage: Storage }[] = [];

  // Fix nevű süti: `expireCookie('_fbp')`
  for (const m of body.matchAll(/expireCookie\('([^']+)'\)/g)) out.push({ name: m[1], storage: 'cookie' });

  // Vendor-süti csoport: `matchingCookieNames(VENDOR_COOKIES.marketing)`
  for (const m of body.matchAll(/matchingCookieNames\(VENDOR_COOKIES\.([A-Za-z]+)\)/g)) {
    for (const n of vendorCookies(m[1])) out.push({ name: n, storage: 'cookie' });
  }

  // localStorage / sessionStorage kulcsok
  for (const m of body.matchAll(/lsRm\(([A-Za-z_][A-Za-z0-9_]*)\)/g)) {
    out.push({ name: resolveConst(m[1]), storage: 'localStorage' });
  }
  for (const m of body.matchAll(/ssRm\(([A-Za-z_][A-Za-z0-9_]*)\)/g)) {
    out.push({ name: resolveConst(m[1]), storage: 'sessionStorage' });
  }

  // Segédfüggvény-hívások követése (a purge több lépcsőben takarít).
  for (const m of body.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\(\);\s*$/gm)) {
    if (persistenceSrc.includes(`function ${m[1]}(`)) out.push(...purgedBy(m[1], seen));
  }

  return out;
}

/** Amit a visszavonás TÉNYLEGESEN kitöröl — a két belépőpontból kiindulva. */
function purgedByCode(): { name: string; storage: Storage }[] {
  return [...purgedBy('purgeMarketingStorage'), ...purgedBy('purgeAnalyticsStorage')];
}

const byName = new Map(inventory.entries.map((e) => [`${e.storage}:${e.name}`, e]));

describe('süti-tábla ↔ purge-kód paritás', () => {
  it('a mérés maga nem néma: a purge-belépőpontokból tényleges célokat olvasunk ki', () => {
    // Ha a `persistence.ts` átalakul és a parser semmit nem talál, ez a teszt
    // szól — különben a többi állítás ÜRES halmazon lenne diadalmasan zöld.
    const purged = purgedByCode();
    expect(purged.length).toBeGreaterThanOrEqual(7);
    expect(purged.some((p) => p.storage === 'cookie')).toBe(true);
    expect(purged.some((p) => p.storage === 'localStorage')).toBe(true);
    expect(purged.some((p) => p.storage === 'sessionStorage')).toBe(true);
    // Mindkét kategóriának el kell érnie a vendor-sütikig: pontosan ez volt a
    // 2026-08-25-i hiba (a purge megvolt, a Google-sütiket nem érte el).
    expect(purged.map((p) => p.name)).toContain('_gcl_');
    expect(purged.map((p) => p.name)).toContain('_ga');
  });

  it('kód → tábla: amit a visszavonás töröl, azt a tájékoztató is leírja', () => {
    const missing = purgedByCode().filter((p) => !byName.has(`${p.storage}:${p.name}`));
    expect(
      missing.map((m) => `${m.storage}:${m.name}`),
      'a kód törli, de a közzéteendő táblában nincs benne — GDPR Art 13(1)(e) hiány'
    ).toEqual([]);
  });

  it('tábla → kód: amit a tájékoztató töröltnek ígér, azt a kód tényleg törli', () => {
    const purged = new Set(purgedByCode().map((p) => `${p.storage}:${p.name}`));
    const broken = inventory.entries
      .filter((e) => e.purged_on_withdrawal)
      .filter((e) => !purged.has(`${e.storage}:${e.name}`))
      .map((e) => `${e.storage}:${e.name}`);
    expect(broken, 'a tábla törlést ígér, a kód nem törli — a CMP ígérete valótlan').toEqual([]);
  });

  it('a NEM törölt bejegyzések indoklása kötelező és nem lehet üres', () => {
    const unexplained = inventory.entries
      .filter((e) => !e.purged_on_withdrawal)
      .filter((e) => LANGS.some((l) => (e.why_not_purged?.[l] ?? '').trim().length < 20))
      .map((e) => e.name);
    expect(unexplained, 'egy nem törölt süti lehet védhető, de nem lehet kimondatlan').toEqual([]);
  });

  it('a SAJÁT CMP-sütink neve a kódból jön, és benne van a táblában', () => {
    // Harmadik forrás: ha a `sbo_consent` nevet valaha átnevezzük, a tájékoztató
    // ne maradjon csendben a régi néven.
    const name = stringConstants(consentStateSrc)['SBO_CONSENT_COOKIE'];
    expect(name, 'SBO_CONSENT_COOKIE nem olvasható ki a consent-sbo-state.ts-ből').toBeTruthy();
    expect(byName.has(`cookie:${name}`), `a ${name} süti nincs a közzéteendő táblában`).toBe(true);
  });

  it('minden bejegyzés kitölti a kötelező mezőket, MIND A NÉGY nyelven', () => {
    for (const e of inventory.entries) {
      expect(e.name, 'név').toBeTruthy();
      expect(['exact', 'prefix']).toContain(e.match);
      expect(['cookie', 'localStorage', 'sessionStorage']).toContain(e.storage);
      expect(['necessary', 'analytics', 'marketing']).toContain(e.category);
      expect(e.issuer, `${e.name}: kiállító`).toBeTruthy();
      for (const l of LANGS) {
        expect(e.lifetime?.[l], `${e.name}: élettartam (${l})`).toBeTruthy();
        expect(e.purpose?.[l]?.length ?? 0, `${e.name}: cél (${l})`).toBeGreaterThan(20);
      }
      // A `transfer` LEHET null (nincs továbbítás) — de a mezőnek léteznie kell,
      // különben nem tudjuk, hogy „nincs" vagy „nem néztük meg".
      expect(e, `${e.name}: transfer mező`).toHaveProperty('transfer');
    }
  });

  it('a nem magyar szövegekbe nem szivárog magyar (6.22-ig a why_not_purged belső jegyzet volt)', () => {
    // Az angol, francia és holland táblában is a magyar, ékezet nélküli indoklás jelent meg.
    const HU = /[őűŐŰ]|\b(hogy|nem|vagy|egy|dontes|döntés|torol|töröl|visszavonas|visszavonás|süti|suti|csak)\b/i;
    for (const e of inventory.entries) {
      for (const v of [e.issuer, e.transfer, e.why_not_purged, e.lifetime, e.purpose]) {
        if (!v) continue;
        for (const l of ['en', 'fr', 'nl'] as const) {
          expect(typeof v === 'string' ? v : v[l], `${e.name} (${l})`).not.toMatch(HU);
        }
      }
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // A SAJÁT KULCSOK ÉLETTARTAMA A KÓDBÓL JÖN, NEM A SZERZŐ EMLÉKEZETÉBŐL.
  //
  // MIÉRT KELLETT: a fájl saját fejléce azt állította, hogy „a tábla így nem tud
  // elcsúszni a kódtól" — a lejárati IDŐ mégis elcsúszott, mert egyik teszt sem
  // mérte. A `sb_tracking`/`sb_first_touch`/`__sb_attribution` bejegyzésekben
  // „24 óra" állt, miközben a `persistence.ts` `EXPIRY_DAYS = 90`, a másik két
  // kulcsnak pedig egyáltalán NINCS idő-alapú lejárata. Egy közzétett
  // tájékoztató, ami a megőrzési időt kilencvenszeresen alábecsüli, pontosan az
  // a jogi hiba, ami ellen ez a fájl készült.
  //
  // Ez a blokk tehát nem szöveget hasonlít szöveghez: a `persistence.ts`
  // FORRÁSÁBÓL olvassa ki a tényleges lejárati logikát.
  // ─────────────────────────────────────────────────────────────────────────
  describe('a saját kulcsok élettartama ↔ a kód lejárati logikája', () => {
    const byName = new Map(inventory.entries.map((e) => [e.name, e]));

    /** `const X = 90` / `export const X = 90` → { X: 90 } */
    function numberConstants(src: string): Record<string, number> {
      const out: Record<string, number> = {};
      const re = /(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)\s*;/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) out[m[1]] = Number(m[2]);
      return out;
    }

    const nums = numberConstants(persistenceSrc);

    it('a mérés nem néma: az EXPIRY_DAYS tényleg kiolvasható a kódból', () => {
      expect(
        nums.EXPIRY_DAYS,
        'EXPIRY_DAYS nem olvasható ki a persistence.ts-ből — a lenti állítások vakok lennének'
      ).toBeGreaterThan(0);
    });

    it('sb_tracking: a táblában ugyanaz a nap-szám áll, mint az EXPIRY_DAYS', () => {
      // A kód: `Date.now() - d.timestamp > EXPIRY_DAYS * 86_400_000` → lejár.
      expect(persistenceSrc).toMatch(/EXPIRY_DAYS\s*\*\s*86_?400_?000/);
      const hu = byName.get('sb_tracking')?.lifetime.hu ?? '';
      const en = byName.get('sb_tracking')?.lifetime.en ?? '';
      expect(hu, 'sb_tracking magyar élettartam').toContain(`${nums.EXPIRY_DAYS} nap`);
      expect(en, 'sb_tracking angol élettartam').toContain(`${nums.EXPIRY_DAYS} day`);
      expect(byName.get('sb_tracking')?.lifetime.fr).toContain(`${nums.EXPIRY_DAYS} jours`);
      expect(byName.get('sb_tracking')?.lifetime.nl).toContain(`${nums.EXPIRY_DAYS} dagen`);
    });

    // A `sb_first_touch` EGYSZER íródik ki (`if (lsGet(FIRST_TOUCH_KEY)) return;`),
    // és a `getAttribution()` olvasásakor NINCS TTL-ellenőrzés; a `__sb_attribution`
    // írása (`gateway.ts`) timestampet sem tesz bele. Vagyis mindkettő a
    // visszavonásig él. Amíg ez így van, a táblának EZT kell mondania — ha valaki
    // lejáratot épít be, ez a teszt bukik, és a szöveget is javítani KELL.
    for (const key of ['sb_first_touch', '__sb_attribution', 'sb_uid'] as const) {
      it(`${key}: a tábla a valóságot mondja (nincs idő-alapú lejárat)`, () => {
        const e = byName.get(key);
        expect(e, `${key} hiányzik a táblából`).toBeDefined();
        expect(e?.lifetime.hu).toMatch(/nincs id/i);
        expect(e?.lifetime.en).toMatch(/no time-based expiry/i);
        expect(e?.lifetime.fr).toMatch(/pas d’expiration/i);
        expect(e?.lifetime.nl).toMatch(/geen vervaltermijn/i);
        // …és a visszavonás tényleg törli — különben a fenti mondat féligazság.
        expect(e?.purged_on_withdrawal, `${key}: a visszavonásnak törölnie kell`).toBe(true);
      });
    }

    it('a sb_first_touch olvasásán tényleg NINCS lejárat-ellenőrzés', () => {
      // Mutációs horgony: ha valaki TTL-t tesz a first touch olvasására, ez bukik
      // — és a fenti szöveget is javítani kell. A teszt így nem konzerválja a
      // hiányt, csak összeköti a kódot a közzétett állítással.
      const read = persistenceSrc.slice(persistenceSrc.indexOf('export function getAttribution'));
      const body = read.slice(0, read.indexOf('\n}'));
      expect(body).not.toMatch(/EXPIRY_DAYS/);
    });

    it('a sb_uid olvasásán/létrehozásán sincs lejárat-ellenőrzés (6.16.0)', () => {
      // Ugyanaz a horgony, mint a first touch-nál: ha a `getExternalId` TTL-t kap,
      // a tábla „nincs időalapú lejárat" mondata hamis lesz — akkor a szöveget is
      // javítani KELL.
      const read = persistenceSrc.slice(persistenceSrc.indexOf('export function getExternalId'));
      const body = read.slice(0, read.indexOf('\n}'));
      expect(body.length, 'getExternalId nem található a persistence.ts-ben').toBeGreaterThan(50);
      expect(body).not.toMatch(/EXPIRY_DAYS|timestamp/);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // A CMP SAJÁT SÜTIJE PROVIDER-SPECIFIKUS.
  //
  // 2026-09-13, ÉLES MÉRÉS a flotta nyolc hosztján: `data-sb-consent-open` = 0
  // MINDENHOL — vagyis az sbo CMP ma egyetlen site-on sem fut, minden élő site
  // CookieYes-en van. A tábla viszont CSAK az `sbo_consent`-et ismerte. Egy
  // olcsokontenerhaz.hu-ra kitett tábla tehát egyszerre hirdetett volna egy NEM
  // LÉTEZŐ sütit, és hallgatta volna el a valóban kiírt `cookieyes-consent`-et.
  // Mindkettő GDPR Art 13(1)(e) hiba, és a korábbi őr egyiket sem látta, mert
  // nem ismerte a provider fogalmát.
  // ─────────────────────────────────────────────────────────────────────────
  describe('provider-dimenzió', () => {
    const PROVIDERS = ['sbo', 'cookieyes'] as const;
    const visibleFor = (p: (typeof PROVIDERS)[number]) =>
      inventory.entries.filter((e) => e.provider === 'any' || e.provider === p);

    it('minden bejegyzés deklarálja a providerét', () => {
      for (const e of inventory.entries) {
        expect(['any', 'sbo', 'cookieyes'], `${e.name}: provider`).toContain(e.provider);
      }
    });

    for (const p of PROVIDERS) {
      it(`${p}: PONTOSAN EGY hozzájárulás-kezelő süti látszik`, () => {
        // Se nulla (a látogató nem tudja meg, mi tárolja a döntését), se kettő
        // (az egyik nem létezik az ő böngészőjében).
        // A `sbo_consent_key` (2026-10-18 R7) NEM második döntés-süti, hanem a
        // döntés-süti hitelességi párja (HttpOnly, csak a consent-végpontra megy):
        // döntést nem tárol, ezért ebből a számlálásból kimarad.
        const cmpCookies = visibleFor(p).filter(
          (e) => e.category === 'necessary' && e.storage === 'cookie' && e.name !== 'sbo_consent_key'
        );
        expect(
          cmpCookies.map((e) => e.name),
          `${p} alatt pontosan egy CMP-sütinek kell látszania`
        ).toHaveLength(1);
      });

      it(`${p}: a MÁSIK provider sütije NEM látszik`, () => {
        const other = p === 'sbo' ? 'cookieyes' : 'sbo';
        expect(visibleFor(p).map((e) => e.provider)).not.toContain(other);
      });

      it(`${p}: mind a három kategória kap sort`, () => {
        const cats = new Set(visibleFor(p).map((e) => e.category));
        for (const c of ['necessary', 'analytics', 'marketing']) {
          expect(cats, `${p}: hiányzó kategória: ${c}`).toContain(c);
        }
      });
    }

    it('a `sbo_consent` neve TOVÁBBRA IS a kódból jön', () => {
      // A provider-szűrés nem lazíthat a meglévő állításon: a saját CMP-nk
      // süti-neve a `consent-sbo-state.ts`-ből olvasva kerül a táblába.
      const name = stringConstants(consentStateSrc).SBO_CONSENT_COOKIE;
      expect(name).toBeTruthy();
      const e = inventory.entries.find((x) => x.name === name);
      expect(e, `a ${name} süti nincs a táblában`).toBeDefined();
      expect(e?.provider, `a ${name} CSAK sbo alatt létezik`).toBe('sbo');
    });

    it('a `cookieyes-consent` nem ígér olyan törlést, amit nem teljesítünk', () => {
      // A CookieYes sütijét MI nem töröljük (nem is szabad: a visszavont
      // állapotot maga tárolja). Ilyenkor a `why_not_purged` kötelező — ezt a
      // fenti általános teszt is méri, itt csak a provider-hez kötjük.
      const e = inventory.entries.find((x) => x.name === 'cookieyes-consent');
      expect(e?.provider).toBe('cookieyes');
      expect(e?.purged_on_withdrawal).toBe(false);
      for (const l of LANGS) expect((e?.why_not_purged?.[l] ?? '').length).toBeGreaterThan(20);
    });
  });

  it('nincs duplikált bejegyzés', () => {
    const keys = inventory.entries.map((e) => `${e.storage}:${e.name}`);
    expect(keys.length).toBe(new Set(keys).size);
  });
});

describe('site-onként választott eszközök (vendor) a süti-táblában', () => {
  const ALLOWED_VENDORS = ['clarity', 'hotjar'];

  it('a vendor mező — ha van — csak ismert eszközt nevezhet meg', () => {
    const bad = inventory.entries
      .filter((e) => 'vendor' in e)
      .filter((e) => !ALLOWED_VENDORS.includes((e as Entry & { vendor: string }).vendor))
      .map((e) => e.name);
    expect(bad).toEqual([]);
  });

  it('a Clarity és a Hotjar sorai vendor-kapusak (nem jelennek meg minden site-on)', () => {
    for (const name of ['_clck', '_clsk', '_hj']) {
      const e = inventory.entries.find((x) => x.name === name) as (Entry & { vendor?: string }) | undefined;
      expect(e, `${name} hiányzik a táblából`).toBeDefined();
      expect(e?.vendor, `${name}: vendor nélkül MINDEN site táblájában megjelenne`).toBeTruthy();
    }
  });

  it('a <CookiePolicy /> a vendor mezőt a `vendors` prop alapján szűri', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../soborbo-tracking/components/CookiePolicy.astro', import.meta.url)),
      'utf8'
    );
    // Az alapérték UGYANABBÓL a listából jön, amiből a banner szövege épül.
    expect(src).toMatch(/vendors\s*=\s*inventoryVendorsFor\(trackingConfig\.vendors\)/);
    expect(src).toMatch(/vendors\.includes\(/);
  });
});
