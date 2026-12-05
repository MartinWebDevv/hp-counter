import { db, auth } from '../firebase';
import { createUUID } from '../utils/idUtils';
import {
  doc, getDocFromServer, updateDoc, onSnapshot, runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { signInAnonymously } from 'firebase/auth';

// ── Lobby code generator ──────────────────────────────────────────────────────
// Format: WORD-1234  (avoids confusing chars like 0/O, 1/I/L)
const WORDS = [
  'BEAR', 'WOLF', 'IRON', 'FIRE', 'GOLD', 'DARK', 'STORM', 'BLADE',
  'CROW', 'VIPER', 'RUNE', 'FROST', 'EMBER', 'TITAN', 'SHADOW', 'DRAGON',
  'OAK', 'STEEL', 'BONE', 'DUSK', 'MOON', 'SUN', 'VOID', 'BLOOD',
];
const SAFE_DIGITS = '23456789';

export const generateLobbyCode = () => {
  const word   = WORDS[Math.floor(Math.random() * WORDS.length)];
  const digits = Array.from({ length: 4 }, () => SAFE_DIGITS[Math.floor(Math.random() * SAFE_DIGITS.length)]).join('');
  return `${word}-${digits}`;
};

// ── Sign in anonymously (idempotent) ─────────────────────────────────────────
export const ensureAuth = async () => {
  await auth.authStateReady();
  if (!auth.currentUser) {
    await signInAnonymously(auth);
  }
  return auth.currentUser;
};

// ── Create a new lobby (GM) ───────────────────────────────────────────────────
export async function createLobbyWithCode(customCode, { save, fileName } = {}) {
  const { uid } = await ensureAuth();
  const code = customCode.trim().toUpperCase();
  const ref = doc(db, 'campaigns', code);
  await runTransaction(db, async tx => {
    const existing = (await tx.get(ref)).data();
    if (existing && !existing.gameEnded) {
      const error = new Error('That lobby code is already in use.');
      if (existing.gmId === uid) error.resumeCode = code;
      error.code = 'lobby-in-use';
      throw error;
    }
    const data = { lobbyCode: code, gmId: uid, instanceId: createUUID(), createdAt: serverTimestamp(),
      gameStarted: false, gameMode: 'campaign', players: {}, admittedPlayers: {}, gameState: null, pendingRequests: {} };
    if (save) {
      data.isLoadedGame = true;
      data.saveSlots = Object.fromEntries(save.players.map(p => [p.id,
        { playerData: p, claimedByUid: null, isAbsent: false }]));
      data.saveMetadata = { fileName, currentRound: save.currentRound, playerCount: save.players.length, savedAt: save.savedAt };
      tx.set(doc(ref, 'private', uid), { waitingSave: save });
    }
    tx.set(ref, data);
  });
  return { code, uid };
}

export async function createLobby(firstCode = generateLobbyCode(), options) {
  let code = firstCode;
  for (;;) {
    try { return await createLobbyWithCode(code, options); }
    catch (err) {
      if (err.code !== 'lobby-in-use') throw err;
      code = generateLobbyCode();
    }
  }
}

export async function readWaitingSave(code, uid) {
  return (await getDocFromServer(doc(db, 'campaigns', code, 'private', uid))).data()?.waitingSave;
}

export const joinLobby = async (lobbyCode) => {
  const user = await ensureAuth();
  const code = lobbyCode.trim().toUpperCase();

  const campaignRef = doc(db, 'campaigns', code);
  const snap        = await getDocFromServer(campaignRef);

  if (!snap.exists()) {
    throw new Error('Lobby not found. Check the code and try again.');
  }

  const data = snap.data();
  return { code, uid: user.uid, isGM: data.gmId === user.uid, data };
};

// ── Subscribe to lobby state changes ─────────────────────────────────────────
export const subscribeLobby = (lobbyCode, callback) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(campaignRef, (snap) => {
    if (snap.exists()) callback(snap.data());
  });
};

// ── Add a player slot to the lobby (called after character creation) ──────────
export const addPlayerToLobby = async (lobbyCode, uid, playerData) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  // Older character slots may omit optional fields such as playerColor.
  const fields = Object.fromEntries(Object.entries(playerData).filter(([, value]) => value !== undefined));
  await updateDoc(campaignRef, {
    [`players.${uid}`]: {
      uid,
      joinedAt: serverTimestamp(),
      ready: false,
      ...fields,
    },
  });
};

// ── Update lobby meta (game started, game mode, etc.) ────────────────────────
export const updateLobbyMeta = async (lobbyCode, updates) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  await updateDoc(campaignRef, updates);
};

// ── End Game — sets gameEnded flag, all clients redirect to home ──────────────
export const endGame = async (lobbyCode) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  await updateDoc(campaignRef, { gameEnded: true });
};

// ── Subscribe to gameEnded flag ───────────────────────────────────────────────
export const subscribeGameEnded = (lobbyCode, callback) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(campaignRef, (snap) => {
    if (snap.exists() && snap.data().gameEnded === true) {
      callback();
    }
  });
};

export async function cycleSlotMode(code, playerId) {
  const ref = doc(db, 'campaigns', code);
  await runTransaction(db, async tx => {
    const slot = (await tx.get(ref)).data()?.saveSlots?.[playerId];
    if (!slot || slot.claimedByUid) return;
    tx.update(ref, {
      [`saveSlots.${playerId}.isManual`]: !slot.isManual && !slot.isAbsent,
      [`saveSlots.${playerId}.isAbsent`]: !!slot.isManual,
    });
  });
}

// Claim against the latest slot. Only the GM writes the live roster.
export async function claimCharacter(code, playerId, uid) {
  const ref = doc(db, 'campaigns', code);
  const id = String(playerId);
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const data = snap.data();
    const slot = data?.saveSlots?.[id];
    if (!slot || data.gameEnded || slot.isManual ||
        (slot.claimedByUid && slot.claimedByUid !== uid)) {
      throw new Error('That character is no longer available. Choose another character.');
    }
    if (Object.entries(data.saveSlots).some(([key, other]) => key !== id && other.claimedByUid === uid)) {
      throw new Error('You already claimed a character in this lobby.');
    }
    if (slot.claimedByUid !== uid) {
      const timestamp = Date.now();
      const noticeId = 'rejoin_' + uid + '_' + timestamp;
      const updates = {
        slotId: id,
        [`saveSlots.${id}.claimedByUid`]: uid,
        [`saveSlots.${id}.isLeft`]: false,
        [`saveSlots.${id}.isAbsent`]: false,
        [`saveSlots.${id}.lockedInAt`]: timestamp,
      };
      if (data.gameStarted) {
        updates.noticeId = noticeId;
        updates[`playerRejoin.${noticeId}`] = { uid, playerId: id, playerName: slot.playerData.playerName, timestamp };
      }
      tx.update(ref, updates);
    }
    return { ...slot.playerData, uid, id };
  });
}

export async function markPlayerLeft(code, uid, playerName) {
  const ref = doc(db, 'campaigns', code);
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const slots = snap.data()?.saveSlots || {};
    const id = Object.keys(slots).find(key => slots[key].claimedByUid === uid);
    const timestamp = Date.now();
    const noticeId = 'left_' + uid + '_' + timestamp;
    const updates = { noticeId, slotId: id ?? null, [`playerLeft.${noticeId}`]: { uid, playerName, timestamp } };
    if (id) {
      updates[`saveSlots.${id}.claimedByUid`] = null;
      updates[`saveSlots.${id}.isLeft`] = true;
    }
    tx.update(ref, updates);
  });
}

// ── Subscribe to playerLeft notices ──────────────────────────────────────────
export const subscribePlayerLeft = (lobbyCode, callback) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(campaignRef, (snap) => {
    if (snap.exists()) {
      const notices = snap.data().playerLeft || {};
      callback(notices);
    }
  });
};
// ── Subscribe to player rejoin notices ────────────────────────────────────────
export const subscribePlayerRejoin = (lobbyCode, callback) => {
  const campaignRef = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(campaignRef, (snap) => {
    if (snap.exists()) {
      const notices = snap.data().playerRejoin || {};
      callback(notices);
    }
  });
};
