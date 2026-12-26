// LenzFlix: Link zur eigenständigen Statistik-Seite (siehe docs/stats-api.md).
// Nur sichtbar, wenn konfiguriert; das öffentliche Theme bleibt sonst neutral.
import { getTheme } from './theme.js';
import { getPageUrl, themedHref, isSamePage } from './pagelink.js';

/** Stats-URL: window.LenzFlixConfig.statsUrl -> CSS-Var --lfx-stats-url -> null. */
export function getStatsUrl() {
  return getPageUrl('statsUrl', '--lfx-stats-url');
}

/** Statistik-URL mit angehängtem theme=<id> (Seite übernimmt das Design). null ohne statsUrl. */
export function statsHref(theme = getTheme() || 'flix') {
  return themedHref(getStatsUrl(), theme);
}

export const STATS_LABEL = 'Meine Statistik';

/** Ziel-Vergleich ohne Hash/Query: zeigt href auf die konfigurierte Statistik-Seite? */
export function isStatsHref(href) {
  return isSamePage(href, getStatsUrl());
}
