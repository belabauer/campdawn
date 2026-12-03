/**
 * Help sheet ("?" map button) and install guidance. A web page can tell whether
 * it runs as an installed app, but on iPhone it cannot install itself, so the
 * app shows the steps for the device it is on. Android Chrome (and desktop
 * Chrome/Edge) offer a real install prompt, which the Install buttons use.
 */

type Platform = 'ios-safari' | 'ios-other' | 'android' | 'desktop';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'campdawn.installBannerDismissed';
const DISMISS_DAYS = 30;

let deferredPrompt: InstallPromptEvent | null = null;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function isInstalled(): boolean {
  return (navigator as { standalone?: boolean }).standalone === true
    || window.matchMedia('(display-mode: standalone)').matches;
}

function platform(): Platform {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support gives it away.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua) ? 'ios-other' : 'ios-safari';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}

const isPhone = () => platform() !== 'desktop';

// The iOS share icon: a square with an arrow out of the top.
const SHARE_ICON = '<svg class="share-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-label="Share"><path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';

const KEEP_AREAS = 'Then open campdawn from the Home Screen and download your areas there. On iPhone the installed app keeps its own storage, so areas saved in the browser stay in the browser.';

/** Install steps for this device, as HTML. */
function installSteps(): string {
  if (isInstalled()) return '<p>You are using the installed app. Areas you download here stay on this device and work with no signal.</p>';
  const button = deferredPrompt ? '<p><button type="button" class="btn install-now">Install campdawn</button></p>' : '';
  switch (platform()) {
    case 'ios-safari':
      return `<ol>
        <li>Tap the Share button ${SHARE_ICON} in Safari's toolbar.</li>
        <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
        <li>Leave <b>Open as Web App</b> on, then tap <b>Add</b>.</li>
      </ol><p>${KEEP_AREAS}</p>`;
    case 'ios-other':
      return `<ol>
        <li>Tap the Share button ${SHARE_ICON} (in Chrome it sits at the right of the address bar).</li>
        <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
      </ol><p>On iOS older than 16.4 this only works in Safari: open this page there first.</p><p>${KEEP_AREAS}</p>`;
    case 'android':
      return `${button}<ol>
        <li>${deferredPrompt ? 'Or open' : 'Open'} the browser menu <b>⋮</b>.</li>
        <li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li>
      </ol><p>Then open campdawn from the home screen and download your areas there.</p>`;
    default:
      return `${button}<p>campdawn is made for phones, but it also installs on a computer: in Chrome or Edge, use the install icon at the right of the address bar; in Safari on a Mac, choose <b>File → Add to Dock</b>.</p>
        <p>On a phone, open <b>${location.origin}${location.pathname}</b> and follow the steps shown there.</p>`;
  }
}

async function promptInstall() {
  if (!deferredPrompt) return;
  const p = deferredPrompt;
  deferredPrompt = null;
  await p.prompt();
  await p.userChoice.catch(() => undefined);
  refresh();
}

function wireInstallButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>('.install-now').forEach((b) => { b.onclick = () => void promptInstall(); });
}

/** Open the help sheet, optionally scrolled to a section ("install"). */
export function openHelp(section?: 'install'): void {
  const dlg = $<HTMLDialogElement>('help');
  const steps = $('help-install-steps');
  steps.innerHTML = installSteps();
  wireInstallButtons(steps);
  if (!dlg.open) dlg.showModal();
  const body = dlg.querySelector<HTMLElement>('.help-body')!;
  if (section) $(`help-${section}`).scrollIntoView({ block: 'start' });
  else body.scrollTop = 0;
}

// ---------- Install banner (phones, not installed, not dismissed lately) ----------

function dismissedRecently(): boolean {
  let t = 0;
  try { t = Number(localStorage.getItem(DISMISS_KEY) || 0); } catch { /* storage unavailable */ }
  return Date.now() - t < DISMISS_DAYS * 86400e3;
}

function refresh() {
  const show = isPhone() && !isInstalled() && !dismissedRecently();
  const banner = $('install-banner');
  banner.hidden = !show;
  document.body.classList.toggle('has-install-banner', show);
  $<HTMLButtonElement>('install-banner-install').hidden = !deferredPrompt;
  $<HTMLButtonElement>('install-banner-how').hidden = !!deferredPrompt;
  // Map controls at the top move down by the banner's height.
  if (show) document.documentElement.style.setProperty('--banner', `${banner.offsetHeight}px`);
  const dlg = $<HTMLDialogElement>('help');
  if (dlg.open) { $('help-install-steps').innerHTML = installSteps(); wireInstallButtons($('help-install-steps')); }
}

export function setupHelp(): void {
  const dlg = $<HTMLDialogElement>('help');
  $('help-close').addEventListener('click', () => dlg.close());
  // A tap on the backdrop (outside the sheet) closes it.
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  $('install-banner-how').addEventListener('click', () => openHelp('install'));
  $('install-banner-install').addEventListener('click', () => void promptInstall());
  $('install-banner-close').addEventListener('click', () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* storage unavailable */ }
    $('install-banner').hidden = true;
    document.body.classList.remove('has-install-banner');
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as InstallPromptEvent;
    refresh();
  });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; refresh(); });
  window.addEventListener('resize', () => { if (!$('install-banner').hidden) refresh(); });
  refresh();
}

/** After a download outside the installed app: why and how to install, or null. */
export function installTip(): string | null {
  if (isInstalled()) return null;
  switch (platform()) {
    case 'ios-safari':
    case 'ios-other':
      return 'Safari may clear saved data of websites you have not opened for about a week, and the Home Screen app does not see areas saved here. Add campdawn to your Home Screen and download your areas in it.';
    case 'android':
      return 'Install campdawn on your home screen so your areas are easy to reach with no signal.';
    default:
      return null;
  }
}

const OR_TAP = 'Or tap the map to place the pin yourself.';

/**
 * A plain explanation of why "Use my location" failed, with where to fix it on
 * this device. Browser messages ("User denied Geolocation", "Origin does not
 * have permission…") say little, and the setting to change differs per device.
 */
/** Whether a location failure is best answered by installing (iPhone, in the browser, blocked). */
export function locationNeedsInstall(err: { code: number } | null): boolean {
  return !!err && err.code === 1 && !isInstalled() && platform().startsWith('ios');
}

export function locationErrorMessage(err: { code: number } | null): string {
  if (!err) return `This browser has no location service. ${OR_TAP}`;
  if (err.code === 2) return `Your device couldn't work out where you are. Check that Location Services (Location on Android) are on; indoors, GPS can need a window or a minute. ${OR_TAP}`;
  if (err.code === 3) return `Finding your position took too long. Try again, ideally with a view of the sky. ${OR_TAP}`;
  // code 1: permission denied
  const installed = isInstalled();
  switch (platform()) {
    case 'ios-safari':
      return installed
        ? `campdawn isn't allowed to use your location. On the iPhone, open Settings → Privacy & Security → Location Services: it must be on, and Safari Websites set to "While Using the App". ${OR_TAP}`
        : `Safari isn't sharing your location with this page. Add campdawn to your Home Screen: the installed app asks for your location itself, and also works offline. To use it in Safari instead, tap aA in the address bar → Website Settings → Location → Allow. ${OR_TAP}`;
    case 'ios-other':
      return `This browser isn't sharing your location with this page. Add campdawn to your Home Screen: the installed app asks for your location itself, and also works offline. To use it in this browser instead, open Settings → Privacy & Security → Location Services and set your browser to "While Using the App". ${OR_TAP}`;
    case 'android':
      return installed
        ? `campdawn isn't allowed to use your location. Long-press the campdawn icon → App info → Permissions → Location → Allow, and check that Location is on in quick settings. ${OR_TAP}`
        : `Location is blocked for this site. Tap the icon at the left of the address bar → Permissions → Location → Allow, and check that Location is on in quick settings. ${OR_TAP}`;
    default:
      return `Your browser is blocking location for this site. Allow it in the site settings (the icon at the left of the address bar), and check that location is on for your computer. ${OR_TAP}`;
  }
}
