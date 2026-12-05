// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearSession, lastLobbySession, loadSession, playerPortalCode, saveSession } from '../src/utils/lobbySession';

afterEach(() => {
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
  localStorage.clear();
});

it('initializes Auth and Firestore on a separate Firebase app in the player portal', async () => {
  const gm = await import('../src/firebase');
  window.history.replaceState(null, '', '?player=cake');
  expect(playerPortalCode()).toBe('CAKE');
  vi.resetModules(); // A portal navigation loads the module again in a new document.
  const player = await import('../src/firebase');
  expect(gm.auth.app.name).toBe('[DEFAULT]');
  expect(player.auth.app.name).not.toBe(gm.auth.app.name);
  expect(player.db.app).toBe(player.auth.app);
  expect(player.db.app.options.projectId).toBe(gm.db.app.options.projectId);
});

it('migrates an existing GM session and keeps its refresh and recovery independent of the player', () => {
  const gm = { screen: 'gm-waiting', gmUid: 'host', lobbyCode: 'CAKE' };
  const player = { screen: 'player-waiting', myUid: 'player', lobbyCode: 'CAKE' };
  localStorage.setItem('bt_session', JSON.stringify(gm));
  expect(loadSession()).toEqual(gm);
  saveSession(gm);
  window.history.replaceState(null, '', '?player=CAKE');
  expect(loadSession()).toBeNull();
  saveSession(player);
  expect(loadSession()).toEqual(player);
  clearSession();
  window.history.replaceState(null, '', '/');
  expect(loadSession()).toEqual(gm);
  sessionStorage.clear(); // A fresh tab starts at Home and still offers the saved game.
  expect(loadSession()).toBeNull();
  expect(lastLobbySession()).toMatchObject(gm);
});
