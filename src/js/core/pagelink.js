// LenzFlix: gemeinsame Logik für Links zu eigenständigen Seiten (Statistik, Downloads).

/** Erlaubt: https-URL oder same-origin-Pfad mit genau einem führenden "/". Sonst null. */
export function cleanPageUrl(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^["'\s]+|["'\s]+$/g, '');
  if (!s || /[\s"'\\<>]/.test(s)) return null;
  if (/^https:\/\/[^/]/i.test(s)) return s;
  if (/^\/(?![/\\])/.test(s)) return s;
  return null;
}

/** Seiten-URL: window.LenzFlixConfig[configKey] -> CSS-Variable cssVar -> null. */
export function getPageUrl(configKey, cssVar) {
  const fromConfig = cleanPageUrl(window.LenzFlixConfig && window.LenzFlixConfig[configKey]);
  if (fromConfig) return fromConfig;
  try {
    return cleanPageUrl(getComputedStyle(document.documentElement).getPropertyValue(cssVar));
  } catch {
    return null;
  }
}

/** URL mit angehängtem theme=<id> (die Seite übernimmt das Design). null ohne URL. */
export function themedHref(url, theme) {
  if (!url) return null;
  return `${url}${url.includes('?') ? '&' : '?'}theme=${encodeURIComponent(theme)}`;
}

/** Ziel-Vergleich ohne Hash/Query: zeigt href auf dieselbe Seite wie url? */
export function isSamePage(href, url) {
  if (!url || !href) return false;
  try {
    const a = new URL(href, window.location.href);
    const b = new URL(url, window.location.href);
    return a.origin === b.origin && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
  } catch {
    return false;
  }
}
