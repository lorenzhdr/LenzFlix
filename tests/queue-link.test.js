// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { getQueueUrl, queueHref, QUEUE_LABEL } from '../src/js/core/queue.js';

const setVar = (v) => document.documentElement.style.setProperty('--lfx-queue-url', v);

afterEach(() => {
  delete window.LenzFlixConfig;
  document.documentElement.style.removeProperty('--lfx-queue-url');
});

describe('getQueueUrl', () => {
  it('ohne Konfiguration: null', () => {
    expect(getQueueUrl()).toBeNull();
  });
  it('LenzFlixConfig.queueUrl (Pfad und https)', () => {
    window.LenzFlixConfig = { queueUrl: '/lenzflix-queue/' };
    expect(getQueueUrl()).toBe('/lenzflix-queue/');
    window.LenzFlixConfig = { queueUrl: 'https://queue.example.com/x/' };
    expect(getQueueUrl()).toBe('https://queue.example.com/x/');
  });
  it('CSS-Variable, Anführungszeichen werden entfernt', () => {
    setVar('"/lenzflix-queue/"');
    expect(getQueueUrl()).toBe('/lenzflix-queue/');
  });
  it('Config hat Vorrang vor der CSS-Variable', () => {
    setVar('"/aus-css/"');
    window.LenzFlixConfig = { queueUrl: '/aus-config/' };
    expect(getQueueUrl()).toBe('/aus-config/');
  });
  it.each(['javascript:alert(1)', '//evil.com', '//evil.com/x', 'http://example.com/', 'data:text/html,x', '/\\evil.com', 'lenzflix-queue', '', '   ', 'https://'])(
    'ungültig: %s -> null',
    (v) => {
      window.LenzFlixConfig = { queueUrl: v };
      expect(getQueueUrl()).toBeNull();
      delete window.LenzFlixConfig;
      setVar(JSON.stringify(v));
      expect(getQueueUrl()).toBeNull();
    },
  );
  it('Nicht-String in Config: null', () => {
    window.LenzFlixConfig = { queueUrl: 42 };
    expect(getQueueUrl()).toBeNull();
  });
});

describe('queueHref', () => {
  it('ohne queueUrl: null', () => {
    expect(queueHref('plus')).toBeNull();
  });
  it('hängt theme=<id> an (? oder &), Default flix', () => {
    window.LenzFlixConfig = { queueUrl: '/lenzflix-queue/' };
    expect(queueHref('plus')).toBe('/lenzflix-queue/?theme=plus');
    expect(queueHref()).toBe('/lenzflix-queue/?theme=flix');
    window.LenzFlixConfig = { queueUrl: 'https://q.example/x?a=1' };
    expect(queueHref('prime')).toBe('https://q.example/x?a=1&theme=prime');
  });
  it('Menütext', () => {
    expect(QUEUE_LABEL).toBe('Downloads');
  });
});
