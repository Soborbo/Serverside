/**
 * A site-onkénti banner-szöveg (2026-09-a) gépi garanciái.
 *
 * A kockázat kétirányú, ugyanúgy, mint a süti-táblánál: a banner NE nevezzen
 * meg olyan eszközt, ami a site-on nem fut (pontatlan, ijesztőbb szöveg), és
 * MINDEN futó eszközt nevezzen meg (Art 13(1)(e), ICO/NAIH: harmadik fél
 * NÉVVEL). A 2026-09-17-i Befilo-bannert pont ez a hiba érte: Meta-hirdetésekre
 * kért engedélyt Meta pixel nélkül, a futó Clarity-t pedig nem nevezte meg.
 */
import { describe, it, expect } from 'vitest';
import {
  VENDORS,
  DEFAULT_VENDORS,
  parseVendors,
  composedTextVersion,
  composeBannerTexts,
  inventoryVendorsFor,
  visibleInventoryEntries,
  type InventoryFilterFields,
  type VendorTextTemplate,
} from '../lib/consent-vendors';
import { renderConsentBannerHtml } from '../lib/consent-banner-ui';
import hu from '../consent-texts/2026-09-a/hu.json';
import en from '../consent-texts/2026-09-a/en.json';
import huCanonical from '../../consent-texts/2026-09-a/hu.json';
import enCanonical from '../../consent-texts/2026-09-a/en.json';
import inventory from '../consent-texts/cookie-inventory.json';

const TEMPLATES: Array<[string, VendorTextTemplate]> = [
  ['hu', hu as VendorTextTemplate],
  ['en', en as VendorTextTemplate],
];

/** Csak a látogatónak megjelenő szöveg (a _comment/_copy_rules meta nem UI). */
function visible(t: ReturnType<typeof composeBannerTexts>): string {
  return JSON.stringify({ banner: t.banner, panel: t.panel, footer: t.footer_link });
}

describe('parseVendors', () => {
  it('rendez, egyedít, szóközt tűr', () => {
    expect(parseVendors(' clarity, ga4 ,ga4')).toEqual(['clarity', 'ga4']);
  });
  it('üres env = a 2026-08-a tartalmának megfelelő alapkészlet', () => {
    expect(parseVendors(undefined)).toEqual([...DEFAULT_VENDORS].sort());
    expect(parseVendors('')).toEqual([...DEFAULT_VENDORS].sort());
  });
  it('build-időben (strict) az ismeretlen azonosító HANGOS hiba', () => {
    expect(() => parseVendors('ga4,clarty', { strict: true })).toThrow(/clarty/);
  });
  it('böngészőben (nem strict) az ismeretlen kimarad, de a mérés nem dől le', () => {
    expect(parseVendors('ga4,clarty')).toEqual(['ga4']);
  });
});

describe('verzió-azonosító (consent_log.consent_text_version)', () => {
  it('determinisztikus a sorrendtől függetlenül, és átmegy a gateway VERSION_RE-jén', () => {
    const a = composedTextVersion('2026-09-a', ['google_ec', 'ga4', 'clarity']);
    const b = composedTextVersion('2026-09-a', ['clarity', 'google_ec', 'ga4']);
    expect(a).toBe(b);
    expect(a).toBe('2026-09-a.clarity_ga4_google_ec');
    expect(a).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
  });
  it('a leghosszabb lehetséges lista is belefér a 64 karakterbe', () => {
    expect(composedTextVersion('2026-09-a', Object.keys(VENDORS)).length).toBeLessThanOrEqual(64);
  });
});

describe.each(TEMPLATES)('%s: összeállított szöveg', (_lang, tpl) => {
  it('minden listázott eszközt MEGNEVEZ, és csak azokat', () => {
    const vendors = parseVendors('ga4,clarity,google_ec', { strict: true });
    const text = visible(composeBannerTexts(tpl, vendors));
    expect(text).toContain('Google Analytics');
    expect(text).toContain('Microsoft Clarity');
    expect(text).not.toMatch(/Meta|Facebook|Hotjar|Google Ads/);
  });

  it('Befilo-eset: Meta nélkül a banner nem kér Meta-engedélyt', () => {
    const t = composeBannerTexts(tpl, ['ga4', 'google_ec']);
    expect(t.banner.body).not.toMatch(/Meta/);
  });

  it('USA-transzfer mondat a cégnévvel, ha van ilyen eszköz; nincs, ha nincs', () => {
    expect(composeBannerTexts(tpl, ['ga4']).banner.body).toMatch(/Google/);
    const noUs = composeBannerTexts(tpl, ['hotjar']).banner.body;
    expect(noUs).not.toMatch(/United States|Egyesült Államok/);
  });

  it('nincs kitöltetlen helyőrző és nincs tiltott ígéret', () => {
    for (const v of [[], ['ga4'], Object.keys(VENDORS)]) {
      const text = visible(composeBannerTexts(tpl, v));
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text).not.toMatch(/semmilyen adat nem kerül/i);
      expect(text).not.toMatch(/irreleváns hirdetést/i);
      expect(text).not.toMatch(/no data (is|will be) (shared|passed)/i);
    }
  });

  it('marketing-eszköz nélkül a marketing kategória kimondja, hogy nincs', () => {
    const t = composeBannerTexts(tpl, ['ga4']);
    expect(t.panel.categories.marketing.body).toBe(tpl.panel.categories.marketing.none);
  });

  it('a banner rövid marad (a legteljesebb listával is)', () => {
    // A rövidség az elfogadás egyik fő tényezője; a részletes magyarázat a panelé.
    const t = composeBannerTexts(tpl, ['ga4', 'clarity', 'google_ec']);
    expect(t.banner.body.length).toBeLessThan(400);
  });

  it('a gombparitás a b2 markupban is áll: azonos tag és class-lista', () => {
    document.body.innerHTML = renderConsentBannerHtml(composeBannerTexts(tpl, ['ga4']), '/p');
    const accept = document.querySelector('[data-sb-action="accept"]')!;
    const reject = document.querySelector('[data-sb-action="reject"]')!;
    expect(accept.tagName).toBe(reject.tagName);
    expect(accept.className).toBe(reject.className);
    expect(document.getElementById('sb-consent')!.dataset.textVersion).toBe('2026-09-a.ga4');
  });
});

describe('forrás-szinkron', () => {
  it('a package töredékei BITRE azonosak a repo kanonikus consent-texts-ével', () => {
    expect(hu).toEqual(huCanonical);
    expect(en).toEqual(enCanonical);
  });

  it('minden inventoryVendor-kulcshoz van süti-sor a táblában', () => {
    const tableVendors = new Set(
      inventory.entries.map((e) => (e as { vendor?: string }).vendor).filter(Boolean)
    );
    for (const v of inventoryVendorsFor(Object.keys(VENDORS))) {
      expect(tableVendors.has(v), `${v}: nincs süti-sor a cookie-inventory.json-ban`).toBe(true);
    }
  });
});

describe('b2 márkázás', () => {
  it('a színváltozók tartalékértékkel olvasódnak — a site :root-beállítása felülírhatja őket', async () => {
    const { consentBannerCss } = await import('../lib/consent-banner-ui');
    const css = consentBannerCss();
    // Ha a #sb-consent maga deklarálná a változót, az elnyomná a :root-ot.
    expect(css).not.toMatch(/#sb-consent\s*\{[^}]*--sb-consent-/);
    expect(css).toMatch(/var\(--sb-consent-choice-bg, #[0-9a-f]{6}\)/i);
    expect(css).not.toMatch(/var\(--sb-consent-[a-z-]+\)/);
  });
});

describe('visibleInventoryEntries — a süti-tábla csak a futó eszközöket sorolja fel', () => {
  const entries = inventory.entries as Array<InventoryFilterFields & { name: string }>;
  const names = (raw: string | undefined, vendors?: string[]) => {
    const tools = parseVendors(raw);
    return visibleInventoryEntries(entries, {
      provider: 'sbo',
      vendors: vendors ?? inventoryVendorsFor(tools),
      tools,
    }).map((e) => e.name);
  };

  it('ga4,clarity: nincs Meta- és Google Ads-süti, van GA4 és Clarity', () => {
    const n = names('ga4,clarity');
    for (const ad of ['_fbp', '_fbc', '_gcl_', '_hj']) expect(n).not.toContain(ad);
    for (const on of ['_ga', '_ga_', '_clck', '_clsk']) expect(n).toContain(on);
  });

  it('a kit saját kulcsai eszköztől függetlenül látszanak', () => {
    expect(names('clarity')).toEqual(
      expect.arrayContaining(['sbo_consent', 'sb_session', 'sb_tracking', 'sb_first_touch', '__sb_attribution', 'sb_uid'])
    );
  });

  it('lista nélkül (alapkészlet) minden GA4/Meta/Ads sor marad', () => {
    expect(names(undefined)).toEqual(expect.arrayContaining(['_ga', '_ga_', '_fbp', '_fbc', '_gcl_']));
  });

  it('a kézzel átadott vendors prop nem rejti el a GA4/Meta sorokat', () => {
    expect(names(undefined, ['clarity'])).toEqual(expect.arrayContaining(['_clck', '_ga', '_fbp', '_gcl_']));
  });

  it('a bővített konverzió is kiírja a _gcl_ sort, a Meta-t nem', () => {
    const n = names('ga4,google_ec');
    expect(n).toContain('_gcl_');
    expect(n).not.toContain('_fbp');
  });

  it('minden `tools` azonosító létező eszköz', () => {
    for (const e of entries) for (const t of e.tools ?? []) expect(Object.keys(VENDORS), e.name).toContain(t);
  });

  it('minden, nem saját kiállítású mérősüti eszközhöz van kötve', () => {
    const loose = (inventory.entries as Array<InventoryFilterFields & { name: string; issuer: string; category: string }>)
      .filter((e) => e.category !== 'necessary' && e.issuer !== 'first_party' && !e.vendor && !e.tools)
      .map((e) => e.name);
    expect(loose).toEqual([]);
  });
});
