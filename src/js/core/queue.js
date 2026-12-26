// LenzFlix: Link zur eigenständigen Download-Seite (siehe docs/queue-api.md).
// Nur sichtbar, wenn konfiguriert; das öffentliche Theme bleibt sonst neutral.
import { getTheme } from './theme.js';
import { getPageUrl, themedHref } from './pagelink.js';

/** Downloads-URL: window.LenzFlixConfig.queueUrl -> CSS-Var --lfx-queue-url -> null. */
export function getQueueUrl() {
  return getPageUrl('queueUrl', '--lfx-queue-url');
}

/** Downloads-URL mit angehängtem theme=<id> (Seite übernimmt das Design). null ohne queueUrl. */
export function queueHref(theme = getTheme() || 'flix') {
  return themedHref(getQueueUrl(), theme);
}

export const QUEUE_LABEL = 'Downloads';
