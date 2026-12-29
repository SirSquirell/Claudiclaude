/**
 * US-91 + US-92 — Asteria op trader.degiro.nl: de strip én de toast.
 *
 * Twee oppervlakken, één brein. De strip (US-91, de keuze van de eigenaar) is
 * de blijvende aanwezigheid: permanent bovenaan, en hij dúwt de pagina omlaag
 * (marge op `<html>`) in plaats van iets te bedekken — een orderknop
 * verstoppen is de enige echte schade die dit feature kan doen. De toast
 * (US-92, "vind beide goed") is de binnenkomst-nudge: schuift rechtsonder
 * binnen bij het laden en ruimt zichzelf na een paar seconden op, want twee
 * permanente meldingen naast elkaar is dubbelop. Raak je hem aan, dan blijft
 * hij staan tot jij beslist.
 *
 * Beide tonen exact dezelfde regel uit `bannermodel.js` — daar is alles al
 * beslist en getest; hier wordt alleen getekend. Dit script leest niets van
 * de pagina en raakt er niets van aan behalve die ene marge. Elk oppervlak
 * heeft zijn eigen kruisje met dezelfde semantiek: weg tot de volgende
 * browserstart (`chrome.storage.session` — per browsersessie, zonder eigen
 * klokwerk), en onafhankelijk van elkaar.
 */

import { bannerModel, bannerText, pickLang } from '../lib/bannermodel.js';

const HEIGHT = 34; // px — de duw en de strip zijn per definitie even hoog
const TOAST_AUTO_HIDE_MS = 12000;
/** Hoe vaak we de worker opnieuw vragen zolang hij "bezig" antwoordt. Twee
 *  seconden: een sync duurt seconden tot minuten, en de vraag is goedkoop
 *  (`getStatus` raakt het netwerk niet) maar niet gratis — hij wekt de worker. */
const SYNC_POLL_MS = 2000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (window !== window.top) return; // nooit in een iframe van de broker

  const flags = await chrome.storage.session
    .get(['bannerDismissed', 'toastDismissed'])
    .catch(() => ({}));
  const wantStrip = !flags?.bannerDismissed;
  const wantToast = !flags?.toastDismissed;
  if (!wantStrip && !wantToast) return;

  const res = await chrome.runtime.sendMessage({ type: 'banner-status' }).catch(() => null);
  if (!res?.ok) return; // worker onbereikbaar: stil blijven op andermans pagina

  const lang = pickLang(navigator.language);
  const model = bannerModel({ ...statusFields(res.data), now: Date.now(), lang });
  if (!model.show) return; // losgekoppeld (US-79): geen van beide

  mount(model, bannerText(lang), lang, { strip: wantStrip, toast: wantToast });
}

/**
 * `banner-status`, niet `status`: de worker stuurt naar deze pagina alleen de
 * vier velden die `bannerModel` leest. Of er een fout was is genoeg — de tekst
 * ervan, en de posities die `status` meedraagt, horen niet op andermans pagina.
 */
const statusFields = (s) => ({
  lastSyncAt: s?.lastSyncAt ?? 0,
  lastError: s?.hasError === true ? true : null,
  syncing: s?.syncing === true,
  disconnected: s?.disconnected === true,
});

function mount(model, t, lang, want) {
  const host = document.createElement('div');
  host.id = 'asteria-strip';
  // Aan <html>, niet <body>: de SPA vervangt zijn eigen wortel, niet de onze.
  document.documentElement.appendChild(host);
  // 'open', bewust: de isolatie komt van de shadow-grens zelf (stijlen lekken
  // geen van beide kanten door), en open laat de headless verificatie — en een
  // nieuwsgierige eigenaar in devtools — naar binnen kijken. 'closed' zou hier
  // alleen de eigen test buitensluiten.
  const root = host.attachShadow({ mode: 'open' });

  const mark = '<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.6 6.9L22 12l-7.4 3.1L12 22l-2.6-6.9L2 12l7.4-3.1z" fill="#1F7A4D"/></svg>';
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .surface {
        background: #FFFFFF; color: #173F2D; box-sizing: border-box;
        font: 12.5px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      }
      .mark { flex: none; }
      b { font-size: 12.5px; letter-spacing: 0.01em; }
      .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
      .dot.ok { background: #1F7A4D; } .dot.warn { background: #A06A00; } .dot.err { background: #C02434; }
      .line { color: #3F6351; overflow: hidden; text-overflow: ellipsis; }
      button { font: inherit; cursor: pointer; flex: none; }
      .open {
        background: #1F7A4D; color: #FFFFFF; border: 1.5px solid #1F7A4D; border-radius: 999px;
        padding: 4px 12px; font-size: 12px; font-weight: 600;
      }
      .sync {
        background: #FFFFFF; color: #173F2D; border: 1.5px solid #BFDCCB;
        border-radius: 999px; padding: 4px 12px; font-size: 12px;
      }
      .sync[disabled] { opacity: 0.55; cursor: default; }
      .close {
        background: none; border: 0; color: #3F6351; font-size: 14px; line-height: 1;
        padding: 4px 6px; border-radius: 999px;
      }
      .close:hover { color: #173F2D; background: #EAF4EE; }
      [hidden] { display: none; }

      .strip {
        position: fixed; top: 0; left: 0; right: 0; z-index: 2147483000;
        height: ${HEIGHT}px; display: flex; align-items: center; gap: 10px; padding: 0 12px;
        background: #EAF4EE; border-bottom: 1.5px solid #BFDCCB;
      }
      .strip .close:hover { background: #FFFFFF; }
      .strip .line { white-space: nowrap; }
      .sp { flex: 1; }

      .toast {
        position: fixed; right: 18px; bottom: 18px; z-index: 2147483000;
        width: 300px; border: 1.5px solid #BFDCCB; border-radius: 22px; padding: 13px 15px;
        box-shadow: 0 10px 30px rgba(23, 63, 45, 0.18);
        animation: asteria-slide-in 260ms cubic-bezier(0.23, 1, 0.32, 1);
      }
      @keyframes asteria-slide-in { from { transform: translateY(12px); opacity: 0; } }
      @media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
      .toast .row1 { display: flex; align-items: center; gap: 8px; margin-bottom: 3px; }
      .toast .row1 .close { margin-left: auto; }
      .toast .status { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; font-size: 12px; }
      .toast .acts { display: flex; gap: 8px; }
      .toast .foot { color: #3F6351; font-size: 10.5px; margin-top: 9px; }
    </style>
    ${want.strip ? `
    <div class="surface strip" role="region" aria-label="Asteria">
      ${mark.replace('class="mark"', 'class="mark" width="15" height="15"')}
      <b>${t.name}</b>
      <span class="dot"></span>
      <span class="line"></span>
      <span class="sp"></span>
      <button type="button" class="open"></button>
      <button type="button" class="sync" hidden></button>
      <button type="button" class="close" aria-label="${t.close}" title="${t.close}">✕</button>
    </div>` : ''}
    ${want.toast ? `
    <div class="surface toast" role="region" aria-label="Asteria">
      <div class="row1">
        ${mark.replace('class="mark"', 'class="mark" width="18" height="18"')}
        <b>${t.name}</b>
        <button type="button" class="close" aria-label="${t.close}" title="${t.close}">✕</button>
      </div>
      <div class="status"><span class="dot"></span><span class="line"></span></div>
      <div class="acts">
        <button type="button" class="open"></button>
        <button type="button" class="sync" hidden></button>
      </div>
      <div class="foot">${t.foot}</div>
    </div>` : ''}`;

  // De duw hoort bij de strip, niet bij de host: alleen wanneer er werkelijk
  // een strip staat schuift de pagina omlaag.
  const previousMargin = document.documentElement.style.marginTop;
  if (want.strip) document.documentElement.style.marginTop = `${HEIGHT}px`;

  /**
   * Blijven vragen zolang de worker "bezig" antwoordt, en repainten bij het
   * eerste antwoord dat dat niet is — geslaagd, mislukt of losgekoppeld.
   *
   * Eén lus per strip (`following`), want `apply` wordt ook door de sync-knop
   * aangeroepen. Stopt zodra de host weg is: de gebruiker die het kruisje
   * indrukt heeft ook gezegd dat hij niets meer wil, en een lus die tegen een
   * verwijderde shadow root praat wekt de worker voor niemand.
   */
  let following = false;
  async function follow() {
    if (following) return;
    following = true;
    try {
      for (;;) {
        await sleep(SYNC_POLL_MS);
        if (!host.isConnected) return;
        const res = await chrome.runtime.sendMessage({ type: 'banner-status' }).catch(() => null);
        if (!res?.ok) return; // worker weg: de regel staat op "bezig" en dat is het eerlijkste wat we weten
        const fields = statusFields(res.data);
        if (fields.syncing) continue;
        const next = bannerModel({ ...fields, now: Date.now(), lang });
        if (!next.show) return; // losgekoppeld tijdens de run: niets meer te zeggen
        apply(next);
        return;
      }
    } finally {
      following = false;
    }
  }

  const apply = (m) => {
    for (const dot of root.querySelectorAll('.dot')) dot.className = `dot ${m.tone}`;
    for (const line of root.querySelectorAll('.line')) line.textContent = m.line;
    for (const btn of root.querySelectorAll('.sync')) {
      btn.hidden = !m.showSync;
      btn.disabled = false;
      btn.textContent = t.sync;
    }
    for (const btn of root.querySelectorAll('.open')) btn.textContent = t.open;
    // "Bezig met syncen…" was het enige wat de strip kon zeggen en niet kon
    // intrekken: de status wordt eenmaal gelezen, en de sync die hem "bezig"
    // liet zeggen is de opportunistische run die precies bij het laden van
    // deze tab begon — meestal seconden later klaar. De regel bleef dan een
    // run melden die niet meer liep, tot je de pagina verversde. Elke toestand
    // die zichzelf niet meer wijzigt vraagt niets; deze wel, dus die volgen we.
    if (m.syncing) follow();
  };
  apply(model);

  // A click the page script made up (`el.click()`) has `isTrusted === false`.
  // The strip is in an open shadow root, so without this any script on the
  // broker's page could press these buttons on the reader's behalf.
  for (const btn of root.querySelectorAll('.open')) {
    btn.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      chrome.runtime.sendMessage({ type: 'openApp' }).catch(() => {});
    });
  }

  for (const btn of root.querySelectorAll('.sync')) {
    btn.addEventListener('click', async (e) => {
      if (!e.isTrusted) return;
      // Dezelfde boodschap als de sync-knop in de popup, met de uitkomst in
      // de regel — geen verzonnen getal, alleen wat de worker terugmeldt.
      for (const b of root.querySelectorAll('.sync')) b.disabled = true;
      for (const line of root.querySelectorAll('.line')) line.textContent = t.syncing;
      for (const dot of root.querySelectorAll('.dot')) dot.className = 'dot ok';
      await chrome.runtime.sendMessage({ type: 'sync', force: true }).catch(() => null);
      const after = await chrome.runtime.sendMessage({ type: 'banner-status' }).catch(() => null);
      if (!after?.ok) return; // worker weg: de regel blijft op "bezig", de tab is toch stervende
      apply(bannerModel({ ...statusFields(after.data), now: Date.now(), lang }));
    });
  }

  const strip = root.querySelector('.strip');
  const toast = root.querySelector('.toast');
  const gone = () => {
    if (!root.querySelector('.strip') && !root.querySelector('.toast')) host.remove();
  };

  if (strip) {
    strip.querySelector('.close').addEventListener('click', () => {
      strip.remove();
      document.documentElement.style.marginTop = previousMargin;
      chrome.storage.session.set({ bannerDismissed: true }).catch(() => {});
      gone();
    });
  }

  if (toast) {
    // De toast ruimt zichzelf op — dat is wat hem naast een permanente strip
    // verdraagbaar maakt. Zonder vlag: bij de volgende paginalading is hij er
    // gewoon weer. Aanraken annuleert de timer; het kruisje is de echte keuze.
    let autoHide = setTimeout(() => { toast.remove(); gone(); }, TOAST_AUTO_HIDE_MS);
    const keep = () => { clearTimeout(autoHide); autoHide = null; };
    toast.addEventListener('pointerenter', keep);
    toast.addEventListener('pointerdown', keep);
    toast.querySelector('.close').addEventListener('click', () => {
      keep();
      toast.remove();
      chrome.storage.session.set({ toastDismissed: true }).catch(() => {});
      gone();
    });
  }
}

main();
