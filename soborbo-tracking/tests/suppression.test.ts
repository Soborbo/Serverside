/**
 * Mérés-elnyomás (6.20.0) — automatizált és belső böngésző.
 *
 * A `<Tracking />` ELSŐ inline szkriptje dönt (`window.__sboSuppressed`), a két
 * GTM-loader és a böngésző→gateway beacon pedig tiszteletben tartja. A dataLayer
 * NEM változik: a site-ok e2e szerződés-tesztjei a dataLayer-re építenek.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sendToWorker, isTrackingSuppressed } from '../lib/gateway';
import { getDiagnostics, clearDiagnostics } from '../lib/observability';
import { resetAll, setUrl } from './helpers';

const RAW = (import.meta as unknown as {
  glob: (p: string, o: unknown) => Record<string, string>;
}).glob('../components/Tracking.astro', { query: '?raw', eager: true, import: 'default' });
const SRC = Object.values(RAW)[0]!;

/** A frontmatter utáni ELSŐ `<script is:inline>` törzse = a suppression-boot. */
function extractSuppressionBoot(): string {
  const afterFrontmatter = SRC.indexOf('---', SRC.indexOf('---') + 3) + 3;
  const open = SRC.indexOf('<script is:inline>', afterFrontmatter);
  expect(open, 'a suppression-boot nem található').toBeGreaterThan(-1);
  const body = open + '<script is:inline>'.length;
  return SRC.slice(body, SRC.indexOf('</script>', body));
}
const BOOT = extractSuppressionBoot();

type W = Window & { __sboSuppressed?: boolean; __sboAllowAutomation?: boolean };

function clearCookies(): void {
  document.cookie.split(';').map((c) => c.split('=')[0]!.trim()).filter(Boolean)
    .forEach((n) => { document.cookie = `${n}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`; });
}

function setWebdriver(v: boolean | undefined): void {
  Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => v });
}

function runBoot(): boolean | undefined {
  // eslint-disable-next-line no-new-func
  new Function(BOOT)();
  return (window as W).__sboSuppressed;
}

beforeEach(() => {
  resetAll();
  clearDiagnostics();
  clearCookies();
  setWebdriver(false);
  delete (window as W).__sboSuppressed;
  delete (window as W).__sboAllowAutomation;
  setUrl('/');
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as W).__sboSuppressed;
});

describe('suppression-boot', () => {
  it('átlagos látogató: NINCS elnyomás', () => {
    expect(runBoot()).toBe(false);
  });

  it('automatizált böngésző (webdriver): elnyom', () => {
    setWebdriver(true);
    expect(runBoot()).toBe(true);
  });

  it('automatizált böngésző, de a teszt mérést kér (__sboAllowAutomation): NEM nyom el', () => {
    setWebdriver(true);
    (window as W).__sboAllowAutomation = true;
    expect(runBoot()).toBe(false);
  });

  it('?sbo_internal=1 beállítja a sütit és elnyom; a süti a következő oldalon is elnyom', () => {
    setUrl('/?sbo_internal=1');
    expect(runBoot()).toBe(true);
    // jsdom http-n a Secure sütit nem tárolja — a süti-ágat külön, kézzel állítjuk.
    setUrl('/');
    document.cookie = 'sbo_internal=1; path=/';
    expect(runBoot()).toBe(true);
  });

  it('?sbo_internal=0 felülírja a meglévő sütit', () => {
    document.cookie = 'sbo_internal=1; path=/';
    setUrl('/?sbo_internal=0');
    expect(runBoot()).toBe(false);
  });

  it('hasonló nevű süti (sbo_internal=10, x_sbo_internal=1) NEM számít', () => {
    document.cookie = 'sbo_internal=10; path=/';
    document.cookie = 'x_sbo_internal=1; path=/';
    expect(runBoot()).toBe(false);
  });

  it('hiba esetén fail-open: nincs elnyomás', () => {
    Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => { throw new Error('x'); } });
    expect(runBoot()).toBe(false);
  });
});

describe('GTM-loaderek', () => {
  it('a cookieyes-ági loader elnyomásnál nem injektál', () => {
    expect(SRC).toContain("if (!window.__sboSuppressed) (function(w,d,s,l,i)");
  });

  it('az sbo-ági __sboLoadGtm elnyomásnál nem injektál', () => {
    expect(SRC).toContain('if (loaded || w.__sboSuppressed === true) return; loaded = true;');
  });

  it('a suppression-boot MINDEN más szkript előtt fut (a CookieYes előtt is)', () => {
    const boot = SRC.indexOf('w.__sboSuppressed = s;');
    expect(boot).toBeGreaterThan(-1);
    expect(boot).toBeLessThan(SRC.indexOf('{cookieYesId && ('));
    expect(boot).toBeLessThan(SRC.indexOf('{isSbo && ('));
  });
});

describe('sendToWorker — elnyomott böngésző', () => {
  it('nem küld beacont/fetch-et, és TRK-1007-et jelent', async () => {
    (window as W).__sboSuppressed = true;
    const beacon = vi.fn(() => true);
    const fetchSpy = vi.fn();
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
    vi.stubGlobal('fetch', fetchSpy);

    expect(isTrackingSuppressed()).toBe(true);
    const ok = await sendToWorker({ event_name: 'phone_number_clicked', event_id: 'e1' } as never);
    expect(ok).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(getDiagnostics().map((d) => d.code)).toContain('TRK-1007');
  });

  it('elnyomás nélkül a beacon megy (változatlan viselkedés)', async () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
    expect(isTrackingSuppressed()).toBe(false);
    const ok = await sendToWorker({ event_name: 'phone_number_clicked', event_id: 'e2' } as never);
    expect(ok).toBe(true);
    expect(beacon).toHaveBeenCalledTimes(1);
  });
});
