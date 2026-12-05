import { readFileSync } from 'node:fs';
import { env as processEnv } from 'node:process';
import { beforeAll, afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDocFromServer, updateDoc, setLogLevel } from 'firebase/firestore';
import { createLobby, createLobbyWithCode, readWaitingSave, claimCharacter, markPlayerLeft, addPlayerToLobby, cycleSlotMode, endGame } from '../src/services/lobbyService';
import { buildInitialGameState, writeGameState, readGMState, writePendingRequest, startLobbyGame } from '../src/services/gameStateService';

const client = vi.hoisted(() => ({ db: null, uid: null }));
vi.mock('../src/firebase', () => ({
  get db() { return client.db; },
  get auth() { return { currentUser: { uid: client.uid }, authStateReady: async () => {} }; },
}));
let env;
const emulator = { host:'127.0.0.1', port:Number(processEnv.FIRESTORE_EMULATOR_HOST?.split(':').pop() || 8085) };
const code = 'TEST';
const initial = { gmId:'gm', gameStarted:true, players:{}, pendingRequests:{},
  gameState:{players:[{id:7, hp:12}]},
  saveSlots:{'7':{playerData:{id:7,playerName:'Scout'},isAbsent:false,claimedByUid:null}} };
const use = uid => {
  client.uid = uid;
  client.db = env.authenticatedContext(uid).firestore();
  return client.db;
};
const campaign = db => doc(db, 'campaigns', code);
beforeAll(async () => {
  setLogLevel('silent');
  env = await initializeTestEnvironment({ projectId:'demo-battle-tracker', firestore:{
    ...emulator,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8'),
  } });
});
beforeEach(async () => {
  await env.clearFirestore();
  await setDoc(campaign(use('gm')), initial);
});
afterAll(async () => { await env?.cleanup(); });
afterEach(() => vi.unstubAllGlobals());

it('publishes only allowed fields, keeps notes GM-only, and reloads both halves', async () => {
  const gm = use('gm');
  const state = { players:[], currentRound:3, roundTimers:[{id:'t'}], commanderTokens:[{id:'c'}],
    dmNotes:[{text:'private plan'}], pastSessionNPCs:[{sessionName:'First',npcs:[]}], unknownPrivateField:'omit' };
  await writeGameState(code, state);
  const playerDb = use('player');
  const publicDoc = (await getDocFromServer(campaign(playerDb))).data();
  expect(publicDoc.gameState.currentRound).toBe(3);
  for (const key of ['dmNotes','pastSessionNPCs','unknownPrivateField']) expect(publicDoc.gameState).not.toHaveProperty(key);
  await assertFails(getDocFromServer(doc(campaign(playerDb),'private','gm')));
  await assertFails(setDoc(doc(campaign(playerDb),'private','gm'),{dmNotes:[]}));
  await assertFails(updateDoc(campaign(playerDb),{'gameState.currentRound':99}));
  use('gm');
  const restored = await readGMState(code,(await getDocFromServer(campaign(gm))).data(),'gm');
  expect(restored).toMatchObject({roundTimers:state.roundTimers,commanderTokens:state.commanderTokens,dmNotes:state.dmNotes});
});

it('moves legacy notes out of the shared document before reopening it to players', async () => {
  await env.withSecurityRulesDisabled(async ctx => updateDoc(campaign(ctx.firestore()),{
    'gameState.dmNotes':[{text:'legacy'}],
  }));
  await assertFails(getDocFromServer(campaign(use('player'))));
  const gm = use('gm');
  const restored = await readGMState(code,(await getDocFromServer(campaign(gm))).data(),'gm');
  expect(restored.dmNotes).toMatchObject([{text:'legacy'}]);
  expect((await getDocFromServer(campaign(use('player')))).data().gameState).not.toHaveProperty('dmNotes');
});

it('gives one winner to simultaneous claims and leaves the GM roster untouched', async () => {
  const users = ['first','second'];
  const attempts = users.map(uid => { use(uid); return claimCharacter(code,7,uid); });
  const outcomes = await Promise.allSettled(attempts);
  expect(outcomes.map(o => o.status).sort()).toEqual(['fulfilled','rejected']);
  const winner = users[outcomes.findIndex(o => o.status === 'fulfilled')];
  const docAfter = (await getDocFromServer(campaign(use(winner)))).data();
  expect(docAfter.saveSlots['7'].claimedByUid).toBe(winner);
  expect(docAfter.gameState.players).toEqual(initial.gameState.players);
  expect(Object.values(docAfter.playerRejoin)).toHaveLength(1);
  await claimCharacter(code,7,winner);
  await addPlayerToLobby(code,winner,{playerName:'Scout'});
  await writePendingRequest(code,'turn',{type:'endTurn',reqId:'turn',playerId:7});
  await markPlayerLeft(code,winner,'Scout');
  const next = winner === 'first' ? 'second' : 'first';
  use(next);
  await expect(claimCharacter(code,7,next)).resolves.toMatchObject({uid:next});
});

it('supports new-player actions, leave notices, and explicit GM-only ending', async () => {
  const db = use('p1');
  await addPlayerToLobby(code,'p1',{playerName:'Player'});
  await writePendingRequest(code,'r1',{type:'attack',reqId:'r1',playerId:'p1'});
  await assertFails(writePendingRequest(code,'r2',{type:'attack',reqId:'r2',playerId:'p2'}));
  await assertFails(endGame(code));
  await markPlayerLeft(code,'p1','Player');
  use('gm');
  await endGame(code);
  expect((await getDocFromServer(campaign(db))).data().gameEnded).toBe(true);
});

it('registers a claimed legacy character when an optional profile field is missing', async () => {
  const db = use('returning');
  const claimed = await claimCharacter(code, 7, 'returning');
  await addPlayerToLobby(code, 'returning', {playerName:claimed.playerName, playerColor:claimed.playerColor});
  const saved = (await getDocFromServer(campaign(db))).data();
  expect(saved.saveSlots['7'].claimedByUid).toBe('returning');
  expect(saved.players.returning).toMatchObject({uid:'returning',playerName:'Scout'});
  expect(saved.players.returning).not.toHaveProperty('playerColor');
});

it('starts the lobby from its committed slots and protects against a repeated start', async () => {
  await updateDoc(campaign(use('gm')), {gameStarted:false});
  use('player');
  await claimCharacter(code,7,'player');
  const gm = use('gm');
  const build = data => ({players:[{id:7,hp:12,uid:data.saveSlots['7'].claimedByUid}],gameStarted:true,dmNotes:[{text:'map'}]});
  const saved = await startLobbyGame(code,build);
  expect(saved.players[0].uid).toBe('player');
  const current = (await getDocFromServer(campaign(gm))).data();
  expect(current.gameStarted).toBe(true);
  expect(current.gameState).not.toHaveProperty('dmNotes');
  await expect(startLobbyGame(code,build)).rejects.toThrow(/no longer waiting/);
});

it('creates a custom lobby, starts two players and syncs a GM save without crypto.randomUUID', async () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const code = 'MY-GAME';
  const gm = use('gm');
  await createLobbyWithCode(code);
  const players = ['alice', 'bob'];
  for (const uid of players) {
    use(uid);
    await addPlayerToLobby(code, uid, {playerName:uid, faction:'Red Rovers', commander:'Lord Fantastic'});
  }
  const lobby = doc(gm, 'campaigns', code);
  await expect(startLobbyGame(code, buildInitialGameState)).rejects.toThrow(/Only that GM session/);
  expect((await getDocFromServer(lobby)).data().gameStarted).toBe(false);
  use('gm');
  const state = await startLobbyGame(code, buildInitialGameState);
  expect(state.players.map(p => p.uid).sort()).toEqual(players);
  for (const uid of players) {
    const db = use(uid);
    const game = (await getDocFromServer(doc(db, 'campaigns', code))).data();
    expect(game).toMatchObject({gameStarted:true, admittedPlayers:{alice:'alice',bob:'bob'}});
  }
  use('gm');
  const nextRevision = await writeGameState(code, { ...state, currentRound: 2 }, [], state.syncMeta);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const ids = [state.syncMeta.instance, state.syncMeta.revision, nextRevision];
  for (const id of ids) expect(id).toMatch(uuid);
  expect(new Set(ids).size).toBe(ids.length);
  expect(await readGMState(code, (await getDocFromServer(lobby)).data(), 'gm')).toMatchObject({
    currentRound: 2, players: state.players, syncMeta: {revision: nextRevision},
  });
  for (const uid of players) {
    const snapshot = await getDocFromServer(doc(use(uid), 'campaigns', code));
    expect(snapshot.data().gameState.currentRound).toBe(2);
  }
});

it('retries the same two-player lobby after the backend permits private GM saves', async () => {
  // Previous published rules, used only inside this isolated emulator project.
  const backend = await initializeTestEnvironment({projectId:'demo-lobby-start-compat', firestore:{
    ...emulator, rules:`rules_version = '2'; service cloud.firestore {
      match /databases/{database}/documents {
        match /campaigns/{lobbyCode} { allow read, write: if true; }
        match /playerNotes/{uid} { allow read, write: if request.auth != null && request.auth.uid == uid; }
      }
    }`,
  }});
  try {
    await backend.clearFirestore();
    client.uid = 'gm';
    client.db = backend.authenticatedContext('gm').firestore();
    await createLobbyWithCode(code);
    for (const uid of ['alice','bob']) {
      client.uid = uid;
      client.db = backend.authenticatedContext(uid).firestore();
      await addPlayerToLobby(code, uid, {playerName:uid});
    }
    client.uid = 'gm';
    client.db = backend.authenticatedContext('gm').firestore();
    const data = (await getDocFromServer(campaign(client.db))).data();
    await expect(startLobbyGame(code, buildInitialGameState)).rejects.toMatchObject({
      code:'permission-denied', message:expect.stringContaining('private GM document'),
    });
    expect((await getDocFromServer(campaign(client.db))).data()).toEqual(data);
    const upgraded = await initializeTestEnvironment({projectId:'demo-lobby-start-compat', firestore:{
      ...emulator, rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8'),
    }});
    try {
      const game = await startLobbyGame(code, buildInitialGameState);
      expect(game.players.map(p => p.uid).sort()).toEqual(['alice','bob']);
      expect((await getDocFromServer(campaign(client.db))).data().gameStarted).toBe(true);
      client.uid = 'alice';
      client.db = upgraded.authenticatedContext('alice').firestore();
      const attack = {type:'attack',reqId:'shot',playerId:'alice'};
      // The older player client writes the entry without the request ID field required by the newer rules.
      await assertFails(updateDoc(campaign(client.db), {'pendingRequests.shot':attack}));
      await writePendingRequest(code, 'shot', attack);
      expect((await getDocFromServer(campaign(client.db))).data().pendingRequests.shot).toEqual(attack);
    } finally { await upgraded.cleanup(); }
  } finally { await backend.cleanup(); }
});

it('commits presence acknowledgements with the roster and retains unrelated notices', async () => {
  const gm = use('gm');
  const notice = {uid:'p1',playerId:'7',timestamp:1};
  await updateDoc(campaign(gm),{playerRejoin:{r1:notice,r2:notice},pendingRequests:{item:{type:'useItem'}}});
  await writeGameState(code,{players:[{id:7,uid:'p1'}]},[{field:'playerRejoin',id:'r1'},{field:'pendingRequests',id:'item'}]);
  const data = (await getDocFromServer(campaign(gm))).data();
  expect(data.playerRejoin).toEqual({r2:notice});
  expect(data.pendingRequests).toEqual({});
  expect(data.gameState.players).toEqual([{id:7,uid:'p1'}]);
});

it('allows absent characters to return and keeps GM-controlled slots reserved', async () => {
  use('gm');
  await cycleSlotMode(code,7);
  use('p1');
  await expect(claimCharacter(code,7,'p1')).rejects.toThrow(/no longer available/);
  use('gm');
  await cycleSlotMode(code,7);
  const db = use('p1');
  await claimCharacter(code,7,'p1');
  expect((await getDocFromServer(campaign(db))).data().saveSlots['7']).toMatchObject({
    claimedByUid:'p1',isAbsent:false,isManual:false,
  });
});

it('preserves waiting and running games on code collisions and reuses an ended code', async () => {
  const gm = use('gm');
  for (const gameStarted of [false,true]) {
    await updateDoc(campaign(gm), {gameStarted});
    const original = (await getDocFromServer(campaign(gm))).data();
    await expect(createLobbyWithCode(code)).rejects.toMatchObject({resumeCode:code});
    expect((await getDocFromServer(campaign(gm))).data()).toEqual(original);
    use('someone');
    await expect(createLobbyWithCode(code)).rejects.toMatchObject({code:'lobby-in-use'});
    use('gm');
  }
  const fresh = await createLobby(code);
  expect(fresh.code).not.toBe(code);
  await endGame(code);
  use('someone');
  await expect(createLobbyWithCode(code)).resolves.toEqual({code,uid:'someone'});
});

it('resumes a loaded waiting lobby with its original slots and private save', async () => {
  const gm = use('gm');
  const save = {players:[{id:7,playerName:'Scout',hp:12}],savedAt:null,currentRound:9,dmNotes:[{text:'GM only'}]};
  await createLobbyWithCode('WAIT',{save,fileName:'game.json'});
  use('player');
  await claimCharacter('WAIT',7,'player');
  await assertFails(readWaitingSave('WAIT','gm'));
  use('gm');
  await expect(createLobbyWithCode('WAIT',{save:{...save,currentRound:1},fileName:'other.json'})).rejects.toMatchObject({resumeCode:'WAIT'});
  expect(await readWaitingSave('WAIT','gm')).toEqual(save);
  const data = (await getDocFromServer(doc(gm,'campaigns','WAIT'))).data();
  expect(data.saveSlots['7'].claimedByUid).toBe('player');
  expect(JSON.stringify(data)).not.toContain('GM only');
});

it('enables requests for a late registration only after the GM admits the player', async () => {
  use('gm');
  const revision = await writeGameState(code,{players:[]});
  use('new');
  await addPlayerToLobby(code,'new',{playerName:'New'});
  const request = {type:'endTurn',reqId:'late',playerId:'new'};
  await assertFails(writePendingRequest(code,'late',request));
  use('gm');
  await writeGameState(code,{players:[{id:'new',uid:'new',hp:20}]},[],{revision});
  use('new');
  await writePendingRequest(code,'late',request);
});

it('keeps a newer GM save and its acknowledgements when a stale tab writes', async () => {
  const gm = use('gm');
  const base = await writeGameState(code,{players:[],currentRound:2});
  await updateDoc(campaign(gm),{'pendingRequests.keep':{type:'endTurn'}});
  const writes = await Promise.allSettled([3,4].map(round => writeGameState(code,
    {players:[],currentRound:round},[],{revision:base,writeId:'round'+round})));
  expect(writes.filter(w => w.status === 'fulfilled')).toHaveLength(1);
  expect(writes.find(w => w.status === 'rejected').reason.code).toBe('campaign-conflict');
  await expect(writeGameState(code,{players:[]},[{field:'pendingRequests',id:'keep'}],
    {revision:base,writeId:'stale'})).rejects.toMatchObject({code:'campaign-conflict'});
  const current = (await getDocFromServer(campaign(gm))).data();
  expect(current.pendingRequests.keep.type).toBe('endTurn');
  expect(current.stateRevision).toBe('round'+current.gameState.currentRound);
});
