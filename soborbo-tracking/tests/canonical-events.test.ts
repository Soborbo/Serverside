import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  trackCalculatorStart, trackCalculatorStep, trackCalculatorOption, trackCalculatorComplete,
  trackPhoneClick, trackCallbackClick, trackEmailClick, trackWhatsappClick,
  pushLeadConversion, pushContactConversion,
  pushConsultationConversion, pushTrainingSignupConversion,
} from '../lib/events';
import { CLICK_GATEWAY_EVENT } from '../lib/index';
import { BROWSER_GATEWAY_EVENTS } from '../lib/event-contract';
import { setCkyConsent, resetAll, getDataLayer } from './helpers';

// The authoritative browser dataLayer vocabulary (CANONICAL-EVENTS.md) — if the
// code drifts, this test fails.
const BROWSER_EVENTS = [
  'quote_calculator_opened', 'quote_calculator_step_completed', 'quote_calculator_option_selected', 'quote_calculator_submitted',
  'contact_form_submitted', 'phone_number_clicked', 'callback_request_submitted',
  'consultation_request_submitted', 'training_signup_submitted',
  'email_address_clicked', 'whatsapp_button_clicked', 'form_abandoned', 'scroll_depth',
];

beforeEach(() => {
  resetAll();
  setCkyConsent({ analytics: true, marketing: true });
});

describe('contract — browser dataLayer event names', () => {
  it('every tracker emits the documented name', () => {
    trackCalculatorStart('c');
    trackCalculatorStep('s', 1);
    trackCalculatorOption('s', 'v');
    trackCalculatorComplete('c');
    pushLeadConversion({ email: 'a@b.com', eventId: 'E1' });
    pushContactConversion({ email: 'a@b.com', eventId: 'E2' });
    pushConsultationConversion({ email: 'a@b.com', eventId: 'E3' });
    pushTrainingSignupConversion({ email: 'a@b.com', eventId: 'E4' });
    trackPhoneClick();
    trackCallbackClick();
    trackEmailClick();
    trackWhatsappClick();

    const emitted = new Set(getDataLayer().map((e) => e.event as string));
    for (const name of ['quote_calculator_opened', 'quote_calculator_step_completed', 'quote_calculator_option_selected', 'quote_calculator_submitted',
      'contact_form_submitted', 'consultation_request_submitted', 'training_signup_submitted',
      'phone_number_clicked', 'callback_request_submitted', 'email_address_clicked', 'whatsapp_button_clicked']) {
      expect(emitted.has(name)).toBe(true);
    }
    // no emitted name falls outside the documented list
    for (const name of emitted) expect(BROWSER_EVENTS).toContain(name);
  });
});

describe('contract — gateway event names the code actually dispatches', () => {
  it('every REAL browser gateway name is in the browser-path allow-list (from events.json)', () => {
    // Assert against the REAL map the code dispatches with (imported from index.ts),
    // not a local copy — so a code change to a non-allowed name fails this test.
    // The allow-list itself is derived from events.json (see event-contract.test.ts),
    // closing the chain: engine events.json → event-contract.ts → CLICK_GATEWAY_EVENT.
    const used: string[] = Object.values(CLICK_GATEWAY_EVENT).filter((n) => n !== null);
    for (const n of used) {
      expect(BROWSER_GATEWAY_EVENTS.has(n), n).toBe(true);
    }
    // sanity: phone/email/whatsapp dispatch, callback is dataLayer-only (server-ingress-only)
    expect(used.sort()).toEqual(['email_address_clicked', 'phone_number_clicked', 'whatsapp_button_clicked']);
    expect(CLICK_GATEWAY_EVENT.callback).toBeNull();
  });
});

// A `last_field` a fókuszált mező NEVE (analytics), nem `last_*` attribúció:
// marketing-hozzájárulás nélkül is megmarad (Codex, Serverside #154).
describe('form_abandoned — last_field analytics-only hozzájárulással', () => {
  it('megmarad, a tárolt attribúció nem', async () => {
    const { initFormAbandonTracking } = await import('../lib/events');
    vi.useFakeTimers();
    try {
      setCkyConsent({ analytics: true, marketing: false });
      const form = document.createElement('form');
      const input = document.createElement('input');
      input.name = 'postcode';
      form.appendChild(input);
      document.body.appendChild(form);
      const stop = initFormAbandonTracking(form, 'quote', 1000);
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(1000);
      const ev = getDataLayer().find((e) => e.event === 'form_abandoned');
      expect(ev?.last_field).toBe('postcode');
      expect(typeof ev?.session_id).toBe('string');
      stop();
      form.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('form_abandoned — inactivity, pagehide, once per start', () => {
  const setup = async () => {
    const { initFormAbandonTracking } = await import('../lib/events');
    setCkyConsent({ analytics: true, marketing: false });
    const form = document.createElement('form');
    const a = document.createElement('input'); a.name = 'name';
    const b = document.createElement('input'); b.name = 'phone';
    form.append(a, b);
    document.body.appendChild(form);
    const before = getDataLayer().filter((e) => e.event === 'form_abandoned').length;
    const count = () => getDataLayer().filter((e) => e.event === 'form_abandoned').length - before;
    const last = () => getDataLayer().filter((e) => e.event === 'form_abandoned').at(-1);
    const stop = initFormAbandonTracking(form, 'contact', 1000);
    return { form, a, b, count, last, stop };
  };

  it('an active filler past the timeout who submits is not an abandoner', async () => {
    vi.useFakeTimers();
    try {
      const { form, a, b, count, stop } = await setup();
      a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(800);
      a.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(800);
      b.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(800);
      form.dispatchEvent(new Event('submit'));
      vi.advanceTimersByTime(5000);
      expect(count()).toBe(0);
      stop(); form.remove();
    } finally { vi.useRealTimers(); }
  });

  it('fires once after inactivity, with the last field', async () => {
    vi.useFakeTimers();
    try {
      const { b, a, count, last, stop, form } = await setup();
      a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      b.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(1000);
      window.dispatchEvent(new Event('pagehide'));
      expect(count()).toBe(1);
      expect(last()?.last_field).toBe('phone');
      expect(last()?.form_id).toBe('contact');
      stop(); form.remove();
    } finally { vi.useRealTimers(); }
  });

  it('leaving before the timeout counts; an untouched form does not', async () => {
    vi.useFakeTimers();
    try {
      const s1 = await setup();
      window.dispatchEvent(new Event('pagehide'));
      expect(s1.count()).toBe(0);
      s1.a.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(200);
      window.dispatchEvent(new Event('pagehide'));
      expect(s1.count()).toBe(1);
      vi.advanceTimersByTime(5000);
      expect(s1.count()).toBe(1);
      s1.stop(); s1.form.remove();
    } finally { vi.useRealTimers(); }
  });
});
