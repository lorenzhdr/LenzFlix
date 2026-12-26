// LenzFlix TV-Zusatzskript (dist/lenzupnext.js): für Fernseher (Chromium 53, z. B. LG webOS 4) als zusätzlicher
// JS-Injector-Eintrag, wenn das Hauptbundle dort nicht läuft. Enthält Auto-Weiter und (seit 1.23.2) die gemischten
// „Neu hinzugefügt“-Zeilen der nativen TV-Startseite. Besitzt schon eine Instanz (window.__lfxAutoNext bzw.
// window.__lfxTvLatest, z. B. aus dem Hauptbundle), tut der jeweilige Teil nichts.
import { startAutoNext } from './autonext.js';
import { startTvLatest } from '../tvlatest/tvlatest.js';

function start() {
  startAutoNext();
  startTvLatest();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
