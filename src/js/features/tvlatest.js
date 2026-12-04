// LenzFlix: „Neu hinzugefügt“ über alle Bibliotheken auf Jellyfins nativer TV-Startseite (Kern in ../tvlatest/tvlatest.js,
// eigenständig; dasselbe läuft im TV-Zusatzskript lenzupnext.js, Besitz über window.__lfxTvLatest). Nur html.layout-tv.
import { isTv } from '../core/layout.js';
import { startTvLatest, stopTvLatest } from '../tvlatest/tvlatest.js';

export default {
  name: 'tvlatest',
  match() {
    return isTv();
  },
  mount() {
    startTvLatest();
  },
  unmount() {
    stopTvLatest();
  },
};
