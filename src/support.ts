/** After a few moves: one friendly pop-up — buy me a coffee, or install Seer as an app (PWA). */
import { BASE, BMC_URL } from './base';

interface BIPEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }>; }
let deferred: BIPEvent | null = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export function initSupport() {
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register(`${BASE}sw.js`).catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as BIPEvent; });
  window.addEventListener('appinstalled', () => { set('seer.installed', '1'); document.querySelector('.modal-back')?.remove(); });
  let moves = 0;
  window.addEventListener('seer:usermove', () => {
    moves++;
    if (moves < 4) return;                                   // "first few moves"
    const last = Number(get('seer.popupAt') ?? 0);
    if (Date.now() - last < 14 * 86400_000) return;          // at most once per 14 days
    if (document.querySelector('.modal-back')) return;
    set('seer.popupAt', String(Date.now()));
    setTimeout(show, 900);
    moves = -999;
  });
}

function show() {
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const canInstall = !standalone() && !get('seer.installed');
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-label="Support Seer">
    <svg viewBox="0 0 32 32" class="logo"><defs><linearGradient id="lg2" x1="0" x2="1"><stop offset="0" stop-color="#f6d98a"/><stop offset="1" stop-color="#c8962e"/></linearGradient></defs><path d="M2 16c4.2-7.4 9.5-11 14-11s9.8 3.6 14 11c-4.2 7.4-9.5 11-14 11S6.2 23.4 2 16z" fill="none" stroke="url(#lg2)" stroke-width="1.8"/><circle cx="16" cy="16" r="5.2" fill="#ff5a3c"/><circle cx="16" cy="16" r="2.2" fill="#0b0d12"/></svg>
    <h2>You're starting to see it 👀</h2>
    <p>Seer is free and built by one person. If it's helping your chess, you can fuel the next features
    ${canInstall ? '— or keep it one tap away as an app.' : '.'}</p>
    <div class="acts">
      <a class="btn coffee" href="${BMC_URL}" target="_blank" rel="noopener">☕ Buy me a coffee</a>
      ${canInstall ? `<button class="btn" id="pwaInstall">📲 Install Seer as an app</button>` : ''}
      ${canInstall && isIOS && !deferred ? `<div class="ios">On iPhone/iPad: tap <b>Share</b> → <b>Add to Home Screen</b>.</div>` : ''}
      <button class="later" id="pwaLater">Maybe later</button>
    </div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    if (t === back || t.id === 'pwaLater') close();
    else if (t.id === 'pwaInstall') {
      if (deferred) { await deferred.prompt(); const r = await deferred.userChoice; deferred = null; if (r.outcome === 'accepted') close(); }
      else if (!isIOS) { t.textContent = 'Use your browser menu → "Install app" / "Add to Home screen"'; }
    }
  });
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });
}
