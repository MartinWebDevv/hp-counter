const sessionKey = 'bt_session';
const playerKey = 'bt_player_session';

export function playerPortalCode() {
  return new URLSearchParams(globalThis.location?.search).get('player')?.trim().toUpperCase() || null;
}

// A full navigation gives this tab its own Firebase client before any listeners start.
export function navigatePlayerPortal(code) {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set('player', code);
  else url.searchParams.delete('player');
  window.location.replace(url.href);
}

function read(storageName, key) {
  try { return JSON.parse(window[storageName].getItem(key)); }
  catch { return null; }
}

function store(storageName, key, value) {
  try {
    if (value) window[storageName].setItem(key, JSON.stringify(value));
    else window[storageName].removeItem(key);
  } catch (err) { console.warn('Could not persist the lobby session:', err); }
}

export const lastLobbySession = () => read('localStorage', sessionKey);

export function loadSession() {
  if (playerPortalCode()) return read('sessionStorage', playerKey);
  const tab = read('sessionStorage', sessionKey);
  if (tab) return tab;
  // Import the active session from builds that only had a shared browser record.
  const last = lastLobbySession();
  return last?.tabScoped ? null : last;
}

export function saveSession(data) {
  if (playerPortalCode()) {
    store('sessionStorage', playerKey, data);
    return;
  }
  store('sessionStorage', sessionKey, data);
  store('localStorage', sessionKey, { ...data, tabScoped: true });
}

export function clearSession() {
  if (playerPortalCode()) {
    store('sessionStorage', playerKey, null);
    return;
  }
  const current = loadSession();
  const last = lastLobbySession();
  if (current && last && last.lobbyCode === current.lobbyCode &&
      last.gmUid === current.gmUid && last.myUid === current.myUid) {
    store('localStorage', sessionKey, null);
  }
  store('sessionStorage', sessionKey, null);
}
