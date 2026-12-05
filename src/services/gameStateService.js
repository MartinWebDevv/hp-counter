import { publicGameState, privateGameState, readCampaignSave } from '../utils/campaignSave';
import { db, auth } from '../firebase';
import { createUUID } from '../utils/idUtils';
import { doc, setDoc, updateDoc, onSnapshot, deleteField, runTransaction, writeBatch, getDocFromServer } from 'firebase/firestore';
import { getModeConfig } from '../data/gameModes';

// ── Convert a lobby player (from CharacterCreator) → game player object ────────
export const lobbyPlayerToGamePlayer = (lobbyPlayer, gameMode = 'campaign', customSettings = null) => {
  const config = gameMode === 'custom' && customSettings ? customSettings : getModeConfig('campaign');
  const soldierLives = config.squadLives ?? 1;

  return {
    id:           lobbyPlayer.uid || `player_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    uid:          lobbyPlayer.uid || null,   // Firebase uid — null for manually added players
    admissionId: lobbyPlayer.admissionId || null,
    playerName:   lobbyPlayer.playerName    || lobbyPlayer.commanderName || lobbyPlayer.commander || 'Player',
    faction:      lobbyPlayer.faction       || 'Red Rovers',
    commander:    lobbyPlayer.commander     || 'Lord Fantastic',
    playerColor:  lobbyPlayer.playerColor   || '#3b82f6',
    isSquad:      false,
    selectedUnit: 'commander',
    commanderStats: {
      hp:           config.commanderHP,
      maxHp:        config.commanderHP,
      baseMaxHp:    config.commanderHP,
      cooldownRounds: 0,
      revives:      config.commanderRevives,
      isDead:       false,
    },
    subUnits: Array(5).fill(null).map((_, i) => ({
      hp:             config.squadHP,
      maxHp:          config.squadHP,
      baseMaxHp:      config.squadHP,
      name:           (lobbyPlayer.squadNames || [])[i] || '',
      unitType:       i === 0 ? 'special' : 'soldier',
      unitSubType:    lobbyPlayer.faction === 'Uncivilized'
                        ? ((lobbyPlayer.squadSubTypes || [])[i] || 'caveman')
                        : null,
      revives:        config.squadRevives,
      livesRemaining: soldierLives,
    })),
    squadMembers:  [],
    actionHistory: [],
    reviveQueue:   [],
    inventory:     [],
  };
};

// A saved roster ID can belong to a reserved slot even when its former owner
// creates a new character. The Firebase UID still identifies the new owner.
export function appendLobbyPlayer(roster, registration, gameMode, settings) {
  if (roster.some(p => p.uid === registration.uid)) return roster;
  const newcomer = lobbyPlayerToGamePlayer(registration, gameMode, settings);
  while (roster.some(p => String(p.id) === newcomer.id)) newcomer.id = 'new_' + newcomer.id;
  return [...roster, newcomer];
}

// ── Build the initial game state from lobby data ──────────────────────────────
export const buildInitialGameState = (lobbyData, gameMode = 'campaign') => {
  const lobbyPlayers = Object.values(lobbyData.players || {});
  const gamePlayers  = lobbyPlayers.map(p => lobbyPlayerToGamePlayer(p, gameMode));

  return {
    players:                  gamePlayers,
    currentRound:             1,
    combatLog:                [],
    gameMode,
    currentPlayerIndex:       0,
    playersWhoActedThisRound: [],
    gameStarted:              true,
    lootPool:                 [],
    npcs:                     [],
    vpStats:                  {},
    roundTimers:              [],
    commanderTokens:          [],
    rooms:                    [],
    chests:                   [],
  };
};

// ── Sanitize for Firestore: remove undefined/Infinity/NaN ────────────────────
// Undefined keys are skipped entirely (not written as null) so that item effect
// objects arrive intact on the player side — writing null for undefined fields
// would corrupt effect data like usesRemaining, type, description, etc.
const sanitize = (val) => {
  if (val === undefined) return undefined;
  if (val === Infinity || val === -Infinity || (typeof val === 'number' && isNaN(val))) return 0;
  if (Array.isArray(val)) return val.map(sanitize).filter(v => v !== undefined);
  if (val !== null && typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val)) {
      const v = sanitize(val[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return val;
};

// ── Write full game state to Firestore ────────────────────────────────────────
function saveDocuments(writer, ref, gameState, updates) {
  const admittedPlayers = Object.fromEntries(gameState.players.filter(p => p.uid && !p.isAbsent)
    .map(p => [p.uid, String(p.id)]));
  writer.update(ref, { ...updates, admittedPlayers, gameState: sanitize(publicGameState(gameState)) });
  writer.set(doc(ref, 'private', auth.currentUser.uid), sanitize(privateGameState(gameState)));
}

export async function startLobbyGame(code, buildState) {
  await auth.authStateReady();
  const uid = auth.currentUser?.uid;
  const ownerMessage = 'Open this lobby in the same browser profile and site address you used to create it. Only that GM session can start the game.';
  if (!uid) throw new Error(ownerMessage);
  const ref = doc(db, 'campaigns', code);
  let verifiedOwner = false;
  try {
    return await runTransaction(db, async tx => {
      const campaign = (await tx.get(ref)).data();
      if (!campaign || campaign.gameEnded || campaign.gameStarted) throw new Error('This lobby is no longer waiting to start.');
      if (campaign.gmId !== uid || auth.currentUser?.uid !== uid) throw new Error(ownerMessage);
      verifiedOwner = true;
      const state = readCampaignSave(buildState(campaign));
      const revision = createUUID();
      const instance = campaign.instanceId ?? createUUID();
      saveDocuments(tx, ref, state, { gameStarted: true, stateRevision: revision,
        stateParentRevision: campaign.stateRevision ?? null, instanceId: instance, stateInstance: instance });
      return { ...state, syncMeta: { owner: uid, instance, revision } };
    });
  } catch (err) {
    if (err.code !== 'permission-denied') throw err;
    if (auth.currentUser?.uid !== uid) throw new Error(ownerMessage, { cause: err });
    const message = verifiedOwner
      ? 'Firebase recognized this GM session but denied Start Game. Check that the active Firestore rules allow the GM to save both the campaign and its private GM document. You can retry this lobby after the rules are corrected.'
      : 'Firebase denied access to the waiting lobby. Check the GM browser session and the active Firestore rules.';
    throw Object.assign(new Error(message, { cause: err }), { code: err.code });
  }
}

// Rules compare this write's parent revision and lobby instance at commit time.
// Player requests sharing the campaign document cannot force a transaction retry.
export const writeGameState = async (lobbyCode, gameState, acknowledgements = [], expected = {}) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  const writeId = expected.writeId ?? createUUID();
  const updates = { stateRevision: writeId, stateParentRevision: expected.revision ?? null,
    stateInstance: expected.instance ?? null };
  for (const { field, id } of acknowledgements) updates[`${field}.${id}`] = deleteField();
  const batch = writeBatch(db);
  saveDocuments(batch, ref, gameState, updates);
  try {
    await batch.commit();
  } catch (error) {
    if (error.code !== 'permission-denied') throw error;
    const current = (await getDocFromServer(ref)).data();
    if (!current || current.gameEnded || current.gmId !== auth.currentUser?.uid) throw error;
    if ((current.instanceId ?? null) === updates.stateInstance && current.stateRevision === writeId) return writeId;
    if ((current.instanceId ?? null) !== updates.stateInstance ||
        (current.stateRevision ?? null) !== updates.stateParentRevision) {
      throw Object.assign(new Error('The server has a newer campaign'), { code: 'campaign-conflict' });
    }
    throw error;
  }
  return writeId;
};

// The GM alone reads the private document. The first save migrates legacy notes.
export async function readGMState(code, campaign, uid) {
  if (campaign.gmId !== uid || campaign.gameEnded || !campaign.gameState) {
    throw new Error('This campaign is unavailable.');
  }
  const ref = doc(db, 'campaigns', code);
  return runTransaction(db, async tx => {
    const current = (await tx.get(ref)).data();
    if (!current?.gameState || current.gameEnded || current.gmId !== uid) {
      throw new Error('This campaign is unavailable.');
    }
    const privateSnap = await tx.get(doc(ref, 'private', uid));
    const state = readCampaignSave({ ...privateSnap.data(), ...current.gameState });
    const instance = current.instanceId ?? createUUID();
    let revision = current.stateRevision ?? null;
    if ('dmNotes' in current.gameState) {
      revision = createUUID();
      saveDocuments(tx, ref, state, { instanceId: instance, stateInstance: instance,
        stateParentRevision: current.stateRevision ?? null, stateRevision: revision });
    } else if (!current.instanceId) tx.update(ref, { instanceId: instance });
    return { ...state, syncMeta: { owner: uid, instance, revision } };
  });
}

// ── Subscribe to game state changes ──────────────────────────────────────────
export const subscribeGameState = (lobbyCode, callback) => {
  let lastRevision;
  const ref = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      const data = snap.data();
      if (data.gameState && (!data.stateRevision || data.stateRevision !== lastRevision)) {
        lastRevision = data.stateRevision;
        callback(data.gameState);
      }
    }
  });
};

// ── Write a pending request (player action waiting for GM approval) ───────────
export const writePendingRequest = async (lobbyCode, requestId, request) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  await updateDoc(ref, { lastRequestId: requestId, [`pendingRequests.${requestId}`]: sanitize(request) });
};

// ── Resolve (remove) a pending request ───────────────────────────────────────
export const resolvePendingRequest = async (lobbyCode, requestId) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  await updateDoc(ref, { [`pendingRequests.${requestId}`]: deleteField() });
};

// ── Subscribe to pending requests ────────────────────────────────────────────
export const subscribePendingRequests = (lobbyCode, callback) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      const requests = snap.data().pendingRequests || {};
      // Filter out nulls (resolved requests)
      const active = Object.fromEntries(
        Object.entries(requests).filter(([, v]) => v !== null)
      );
      callback(active);
    }
  });
};

// ── Pending Choices — GM → Player ─────────────────────────────────────────────
// Written by GM after approving a choice-required item.
// Player subscribes and shows the appropriate choice screen.
// Once player submits their choice it goes back via writePendingRequest.

export const writePendingChoice = async (lobbyCode, choiceId, choice) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  await updateDoc(ref, { [`pendingChoices.${choiceId}`]: sanitize(choice) });
};

export const resolvePendingChoice = async (lobbyCode, choiceId) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  await updateDoc(ref, { [`pendingChoices.${choiceId}`]: deleteField() });
};

export const subscribePendingChoices = (lobbyCode, callback) => {
  const ref = doc(db, 'campaigns', lobbyCode);
  return onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      const choices = snap.data().pendingChoices || {};
      const active = Object.fromEntries(
        Object.entries(choices).filter(([, v]) => v !== null)
      );
      callback(active);
    }
  });
};
// ── Player Notes — stored per UID, separate from game state (DM cannot see) ─
export const writePlayerNotes = async (uid, notes) => {
  const ref = doc(db, 'playerNotes', uid);
  await setDoc(ref, { notes, updatedAt: new Date().toISOString() }, { merge: true });
};

export const subscribePlayerNotes = (uid, callback) => {
  const ref = doc(db, 'playerNotes', uid);
  return onSnapshot(ref, (snap) => {
    callback(snap.exists() ? (snap.data().notes || []) : []);
  });
};
