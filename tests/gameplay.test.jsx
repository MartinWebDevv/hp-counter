// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import App from '../src/App';
import * as lobbySession from '../src/utils/lobbySession';
import { tableSnapshot } from '../src/utils/tableDisplay';
import { createUUID } from '../src/utils/idUtils';
import { copyLobbyCode } from '../src/utils/copyLobbyCode';
import TableDisplay from '../src/components/TableDisplay';
import TableDisplayControl from '../src/components/TableDisplayControl';
import HPCounter from '../src/components/HPCounter';
import PvPDeathModal from '../src/components/PvPDeathModal';
import VictoryPanel from '../src/components/VictoryPanel';
import Calculator from '../src/components/Calculator';
import DamageDistribution from '../src/components/DamageDistribution';
import { GuyItemPickScreen } from '../src/components/player/GuyScreens';
import { useGMRequests } from '../src/hooks/useGMRequests';
import { readCampaignSave } from '../src/utils/campaignSave';
import { resolvePlayerAttack } from '../src/utils/resolvePlayerAttack';
import { FACTION_STATS } from '../src/data/factionStats';
import { getUnitStats } from '../src/utils/statsUtils';
import PlayerWaitingRoom from '../src/components/PlayerWaitingRoom';
import LoadGameLobby from '../src/components/LoadGameLobby';
import CreateLobby from '../src/components/CreateLobby';
import NPCCalculator from '../src/components/NPCCalculator';
import { NpcLootModal } from '../src/components/LootModals';
import PlayerGameView from '../src/components/PlayerGameView';
import ChestPanel from '../src/components/ChestPanel';
import { tickPlayerEffects } from '../src/utils/statusEffects';
import useFirestoreSync, { recoverLobbyDraft } from '../src/hooks/useFirestoreSync';
import * as games from '../src/services/gameStateService';
import * as lobby from '../src/services/lobbyService';

const roll = vi.hoisted(() => ({ replay: null }));
vi.mock('../src/components/Calculator', async importOriginal => {
  const { default: Actual } = await importOriginal();
  return { default: props => roll.replay
    ? <button onClick={() => props.onProceedToDistribution(roll.replay)}>Use recorded roll</button>
    : <Actual {...props} /> };
});
vi.mock('../src/services/gameStateService', async importOriginal => ({
  ...(await importOriginal()),
  startLobbyGame: vi.fn(), readGMState: vi.fn(), writeGameState: vi.fn(), writePendingRequest: vi.fn(),
  resolvePendingRequest: vi.fn(), resolvePendingChoice: vi.fn(), writePendingChoice: vi.fn(),
  subscribePendingRequests: () => () => {},
  subscribePendingChoices: vi.fn(() => () => {}), subscribeGameState: vi.fn(() => () => {}),
  subscribePlayerNotes: () => () => {},
}));
vi.mock('../src/services/lobbyService', () => ({
  ensureAuth: vi.fn(), addPlayerToLobby: vi.fn(),
  joinLobby: vi.fn(), endGame: vi.fn(), readWaitingSave: vi.fn(), createLobbyWithCode: vi.fn(), generateLobbyCode: () => 'DEMO-1234',
  subscribeLobby: vi.fn(() => () => {}),
  subscribeGameEnded: () => () => {},
}));

const player = {
  id: 'alice', uid: 'alice', playerName: 'Alice', commander: 'Lord Fantastic', faction: 'Red Rovers',
  playerColor: '#336699', commanderStats: { hp: 20, maxHp: 20 }, subUnits: [], inventory: [],
  selectedUnit: 'commander', squadMembers: [], actionHistory: [], reviveQueue: [],
};
const item = { id: 'potion', name: 'Silver Potion', tier: 'Common' };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.clearAllMocks(); });
afterEach(() => { roll.replay = null; cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('uses secure random bytes to format a v4 UUID on local-network HTTP', () => {
  const bytes = vi.fn(array => array.fill(255));
  vi.stubGlobal('crypto', { getRandomValues: bytes });
  expect(createUUID()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  expect(bytes).toHaveBeenCalledTimes(1);
});

it('offers the lobby code for manual copying when clipboard access is missing or denied', async () => {
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
  vi.stubGlobal('navigator', {});
  await expect(copyLobbyCode('GAME-123')).resolves.toBe(false);
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValueOnce();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await expect(copyLobbyCode('GAME-123')).resolves.toBe(false);
  await expect(copyLobbyCode('GAME-123')).resolves.toBe(true);
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(prompt).toHaveBeenCalledWith(expect.any(String), 'GAME-123');
  expect(writeText).toHaveBeenCalledWith('GAME-123');
});

it('registers a player from a Wi-Fi address without secure-context UUID support', async () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  lobby.joinLobby.mockResolvedValueOnce({code:'WOLF-7842',uid:'alice',isGM:false,data:{players:{}}});
  lobby.ensureAuth.mockResolvedValueOnce({uid:'alice'});
  render(<App />);
  fireEvent.click(await screen.findByRole('button',{name:/Join Lobby/i}));
  fireEvent.change(screen.getByPlaceholderText('e.g. WOLF-7842'),{target:{value:'WOLF-7842'}});
  fireEvent.click(screen.getByRole('button',{name:/Join Session/i}));
  fireEvent.click(await screen.findByRole('button',{name:/Lord Fantastic/i}));
  fireEvent.click(screen.getByRole('button',{name:/Murder Bots/i}));
  fireEvent.click(screen.getByRole('button',{name:/Next.*Name Your Units/i}));
  fireEvent.click(screen.getByRole('button',{name:/Enter the Lobby/i}));
  await waitFor(() => expect(lobby.addPlayerToLobby).toHaveBeenCalledWith('WOLF-7842','alice',
    expect.objectContaining({newCharacter:true,admissionId:expect.any(String)})));
  await waitFor(() => expect(JSON.parse(localStorage.getItem('bt_session')).screen).toBe('player-waiting'));
});

it('lets the GM retry Start Game from the same two-player waiting lobby', async () => {
  const bob = {...player,id:'bob',uid:'bob',playerName:'Bob'};
  const waitingLobby = {code:'TEST',uid:'gm',data:{players:{alice:player,bob}}};
  let failStart;
  games.startLobbyGame.mockImplementationOnce(() => new Promise((_,reject) => { failStart = reject; }));
  const started = vi.fn();
  const state = {players:[player,bob],gameStarted:true};
  games.startLobbyGame.mockResolvedValueOnce(state);
  render(<CreateLobby waitingLobby={waitingLobby} onGameStart={started} />);
  const start = screen.getByRole('button',{name:/Start Game/});
  fireEvent.click(start);
  expect(start.disabled).toBe(true);
  fireEvent.click(start);
  expect(games.startLobbyGame).toHaveBeenCalledTimes(1);
  await act(async () => failStart(new Error('Firebase denied Start Game.')));
  expect(screen.getByRole('alert').textContent).toMatch(/denied Start Game/);
  expect(screen.getByText('Start with 2 players')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Start Game/}));
  await waitFor(() => expect(started).toHaveBeenCalledWith({lobbyCode:'TEST',gmUid:'gm',initialState:state}));
});

it.each([false,true])('opens the player portal when the owner joins a lobby (started %s)', async started => {
  const data = { gmId:'gm', gameStarted:started, players:{} };
  lobby.joinLobby.mockResolvedValueOnce({code:'CAKE',uid:'gm',data})
    .mockResolvedValueOnce({code:'CAKE',uid:'player-identity',data});
  const navigate = vi.spyOn(lobbySession, 'navigatePlayerPortal').mockImplementation(() => {});
  const view = render(<App />);
  fireEvent.click(await screen.findByRole('button',{name:/Join Lobby/i}));
  fireEvent.change(screen.getByPlaceholderText('e.g. WOLF-7842'),{target:{value:'CAKE'}});
  fireEvent.click(screen.getByRole('button',{name:/Join Session/i}));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('CAKE'));
  view.unmount();
  const savedGM = JSON.stringify({screen:'gm-game',lobbyCode:'CAKE',gmUid:'gm',tabScoped:true});
  localStorage.setItem('bt_session',savedGM);
  sessionStorage.setItem('bt_session',savedGM);
  const originalUrl = window.location.href;
  try {
    window.history.replaceState(null, '', '?player=CAKE');
    render(<App />);
    expect(await screen.findByRole('heading',{name:/choose your commander/i})).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem('bt_player_session'))).toMatchObject({
      screen:'character-create', lobbyCode:'CAKE', myUid:'player-identity',
    });
    expect(localStorage.getItem('bt_session')).toBe(savedGM);
    expect(sessionStorage.getItem('bt_session')).toBe(savedGM);
  } finally { window.history.replaceState(null, '', originalUrl); }
  expect(screen.queryByRole('button',{name:/Resume as GM|Start Game|Open Table Display/})).toBeNull();
  expect(games.readGMState).not.toHaveBeenCalled();
  expect(lobby.readWaitingSave).not.toHaveBeenCalled();
});

it('drops a saved GM screen when the current player does not own that lobby', async () => {
  localStorage.setItem('bt_session',JSON.stringify({screen:'gm-game',gmUid:'gm',lobbyCode:'TEST'}));
  lobby.joinLobby.mockResolvedValue({code:'TEST',uid:'alice',data:{gmId:'gm',gameStarted:true}});
  render(<App />);
  const join = await screen.findByRole('button',{name:/Join Lobby/i});
  expect(localStorage.getItem('bt_session')).toBeNull();
  fireEvent.click(join);
  fireEvent.change(screen.getByPlaceholderText('e.g. WOLF-7842'),{target:{value:'TEST'}});
  fireEvent.click(screen.getByRole('button',{name:/Join Session/i}));
  expect(await screen.findByRole('heading',{name:/choose your commander/i})).toBeTruthy();
  expect(games.readGMState).not.toHaveBeenCalled();
  expect(lobby.readWaitingSave).not.toHaveBeenCalled();
});

it('keeps a fresh tab free to join while allowing the GM to reopen the saved waiting room from Home', async () => {
  lobbySession.saveSession({screen:'gm-waiting',gmUid:'gm',lobbyCode:'CAKE'});
  sessionStorage.clear();
  lobby.joinLobby.mockResolvedValue({code:'CAKE',uid:'gm',data:{gmId:'gm',players:{},gameStarted:false}});
  render(<App />);
  fireEvent.click(await screen.findByRole('button',{name:/Join Lobby/i}));
  expect(screen.queryByRole('button',{name:/Continue CAKE|Resume as GM/})).toBeNull();
  expect(lobby.joinLobby).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/Back/i}));
  fireEvent.click(screen.getByRole('button',{name:'Continue CAKE'}));
  expect(await screen.findByRole('heading',{name:'GAME MASTER LOBBY'})).toBeTruthy();
});

it('restores the character picker on refresh and keeps player sessions on player screens', async () => {
  localStorage.setItem('bt_session',JSON.stringify({screen:'character-create',myUid:'alice',lobbyCode:'TEST'}));
  lobby.joinLobby.mockResolvedValue({code:'TEST',uid:'alice',data:{gmId:'gm',players:{}}});
  const first = render(<App />);
  expect(await screen.findByRole('heading',{name:/choose your commander/i})).toBeTruthy();
  first.unmount();
  lobby.joinLobby.mockResolvedValue({code:'TEST',uid:'alice',data:{gmId:'gm',gameStarted:false,players:{alice:player}}});
  render(<App />);
  expect(await screen.findByText('Your Character')).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('bt_session')).screen).toBe('player-waiting');
  expect(games.readGMState).not.toHaveBeenCalled();
});

it('sends only visible combatants, public HP and explicitly projected timers', () => {
  const state = readCampaignSave({ players: [
    { ...player, uid:'private-id', inventory:[item] }, { ...player, id:'other', playerName:'Absent', isAbsent:true },
  ], dmNotes:[{text:'secret'}], combatLog:[{message:'unrevealed'}], gameStarted:true,
    currentCampaignTurn:{type:'npc', id:'ogre'}, npcs:[
      {id:'ogre',name:'Ogre',hp:9,maxHp:10,active:true,lootTable:[item]},
      {id:'hidden',name:'Ambush',hp:12,maxHp:12,active:false},
    ], roundTimers:[{id:'private',name:'Secret timer',remaining:3},
      {id:'visible',name:'Escape',remaining:2,showOnTable:true}] });
  expect(tableSnapshot(state, null)).toEqual({ scene:'battle', round:1, turn:'Ogre', attack:null,
    players:[{name:'Alice',units:[{name:'Lord Fantastic', hp:20,max:20}]}],
    enemies:[{name:'Ogre',hp:9,max:10}], timers:[{name:'Escape',remaining:2}] });
  expect(tableSnapshot({...state, gameMode:'standard',currentPlayerIndex:1}, null).turn).toBeNull();
});

it('publishes only the revealed award, followed by final public VP totals', () => {
  const state = { players:[player], vpCeremonyActive:true, vpCeremonySession:'Finale',
    vpAwardShowcase:{index:0,awards:[{label:'First blood',playerName:'Alice',pts:1,icon:'A'},
      {label:'Surprise winner',playerName:'Bob',pts:2}]},
    vpStats:{alice:{manualAwards:[{points:2,reason:'private draft'}], sessionAwards:[{pts:1}]}} };
  const first = JSON.parse(JSON.stringify(tableSnapshot(state, null)));
  expect(first).toEqual({scene:'awards',session:'Finale',
    award:{number:1,total:2,label:'First blood',recipient:'Alice',points:1,icon:'A'}});
  expect(tableSnapshot({...state, vpAwardShowcase:null, vpCeremonyFinished:true}, null).standings)
    .toEqual([{name:'Alice',points:3}]);
});

it('keeps an unpaired table window on a neutral screen even with a saved GM session', () => {
  localStorage.setItem('bt_session',JSON.stringify({screen:'gm-game',lobbyCode:'TEST',gmUid:'gm'}));
  render(<TableDisplay token="" />);
  expect(screen.getByRole('heading').textContent).toBe('Waiting for the GM');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(lobby.joinLobby).not.toHaveBeenCalled();
});

it('explains a blocked projector pop-up and leaves the GM session active', () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  vi.stubGlobal('BroadcastChannel', class {});
  vi.spyOn(window,'open').mockReturnValue(null);
  render(<TableDisplayControl state={{}} attack={null} />);
  fireEvent.click(screen.getByRole('button',{name:'Open Table Display'}));
  expect(screen.getByRole('alert').textContent).toMatch(/allow pop-ups/i);
  expect(screen.getByRole('button',{name:'Open Table Display'})).toBeTruthy();
});

it.each(['drop', 'useKey'])('approves %s on the requested item and preserves other inventory', action => {
  const updatePlayer = vi.fn();
  const { result } = renderHook(() => useGMRequests({ lobbyCode: 'TEST', players: [
    { ...player, inventory: [item, { id: 'key' }] }], updatePlayer }));
  act(() => result.current.handleApproveItemRequest({ reqId: 'r1', playerId: 'alice', itemId: 'key', action }));
  expect(updatePlayer).toHaveBeenCalledWith('alice', { inventory: [item] });
  expect(result.current.appliedItems).toEqual([{field:'pendingRequests',id:'r1'}]);
  expect(games.resolvePendingRequest).not.toHaveBeenCalled();
});

it('lets the attacker take PvP loot and select a living unit', () => {
  const onConfirm = vi.fn();
  render(<PvPDeathModal items={[item]} attackerPlayer={player} onConfirm={onConfirm} />);
  fireEvent.click(screen.getByRole('button', { name: /Take/ }));
  fireEvent.click(screen.getByText('Lord Fantastic', { exact: true }));
  fireEvent.click(screen.getByRole('button', { name: /Confirm/ }));
  expect(onConfirm).toHaveBeenCalledWith([expect.objectContaining({ id: 'potion', unitType: 'commander' })], []);
});

it('shows a legendary reward and submits the chosen item and recipient', async () => {
  render(<GuyItemPickScreen choice={{choiceId: 'reward', lootPool: [item]}} lobbyCode="TEST"
    myPlayer={player} allPlayers={[player]} onSubmit={vi.fn()} />);
  fireEvent.click(screen.getByText(item.name));
  fireEvent.click(screen.getByText('Lord Fantastic'));
  fireEvent.click(screen.getByRole('button', { name: /Confirm/ }));
  await waitFor(() => expect(games.writePendingRequest).toHaveBeenCalledWith('TEST', expect.any(String),
    expect.objectContaining({ guyPickedItem: item, targetUnitKey: 'commander' })));
});

it('keeps hook order stable when displays gain and lose their data', () => {
  const views = players => <>
    <VictoryPanel players={players} vpStats={{}} />
    <Calculator players={players} data={{ attackerId: 'alice', attackingUnitType: 'commander', action: 'shoot' }} />
    <DamageDistribution players={players} calculatorData={players.length ? { totalDamage: 0 } : null}
      damageDistribution={{}} onUpdateDistribution={vi.fn()} />
  </>;
  const view = render(views([]));
  view.rerender(views([player]));
  view.rerender(views([]));
  expect(screen.getByText('No players yet')).toBeTruthy();
});

it('round-trips campaign saves and supplies empty defaults for legacy files', () => {
  const saved = readCampaignSave({ players:[player], roundTimers:[{id:'t',remaining:3}],
    commanderTokens:[{id:'c'}], tokensEnabled:true, campaignTurnIndex:2, dmNotes:[{text:'secret'}] });
  expect(readCampaignSave(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  expect(readCampaignSave({ players:[] })).toMatchObject({saveVersion:1,roundTimers:[],commanderTokens:[],chests:[],npcs:[],dmNotes:[]});
  expect(() => readCampaignSave({players:[],saveVersion:99})).toThrow(/version/);
});

it('opens a fresh lobby without publishing stale local NPCs, loot, timers, or tokens', async () => {
  for (const key of ['bt_npcs','bt_chests','bt_lootPool','bt_roundTimers','bt_commanderTokens']) {
    localStorage.setItem(key, JSON.stringify([{id:'old', name:'Old', targets:[]}]));
  }
  render(<HPCounter isMultiplayer lobbyCode="NEW" initialGameState={{players:[]}} />);
  await waitFor(() => expect(games.writeGameState).toHaveBeenCalled());
  for (const [,snapshot] of games.writeGameState.mock.calls) {
    expect(snapshot).toMatchObject({ npcs:[],chests:[],lootPool:[],roundTimers:[],commanderTokens:[] });
  }
});

it('waits for the GM snapshot, restores live progress, and keeps the lobby open on refresh', async () => {
  localStorage.setItem('bt_session', JSON.stringify({screen:'gm-game', lobbyCode:'TEST', gmUid:'gm'}));
  lobby.joinLobby.mockResolvedValue({uid:'gm', data:{gmId:'gm',gameStarted:true}});
  let finishRead;
  games.readGMState.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
  render(<App />);
  await waitFor(() => expect(games.readGMState).toHaveBeenCalled());
  expect(games.writeGameState).not.toHaveBeenCalled();
  const state = {players:[player],gameStarted:true,currentRound:7,dmNotes:[{text:'secret'}],
    vpStats:{alice:{npcDamage:6}},roundTimers:[{id:'t',remaining:2,targets:[]}],commanderTokens:[]};
  await act(async () => finishRead(state));
  await waitFor(() => expect(games.writeGameState).toHaveBeenCalled());
  for (const [,snapshot] of games.writeGameState.mock.calls) expect(snapshot).toMatchObject(state);
  window.dispatchEvent(new Event('beforeunload'));
  expect(lobby.endGame).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem('bt_session')).lobbyCode).toBe('TEST');
});

it('exports a real save and imports it into a fresh offline tracker', async () => {
  const state = { players:[player], currentRound:9, dmNotes:[{text:'boss clue'}],
    roundTimers:[{id:'t',targets:[],remaining:2}], commanderTokens:[{id:'c',status:'cooldown'}], tokensEnabled:true };
  const first = render(<HPCounter isMultiplayer lobbyCode="TEST" initialGameState={state} />);
  fireEvent.click(screen.getByText('Settings', {exact:true}));
  let blob;
  class DownloadURL extends URL {
    static createObjectURL(file) { blob = file; return 'blob:test'; }
    static revokeObjectURL() {}
  }
  vi.stubGlobal('URL', DownloadURL);
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(() => {});
  fireEvent.click(screen.getByRole('button',{name:/Save Game/}));
  const contents = await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob);
  });
  expect(JSON.parse(contents)).toMatchObject({...state,saveVersion:1});
  first.unmount();
  localStorage.clear();
  let picker;
  vi.spyOn(HTMLInputElement.prototype,'click').mockImplementation(function () { picker = this; });
  vi.spyOn(window,'alert').mockImplementation(() => {});
  render(<HPCounter />);
  fireEvent.click(screen.getByText('Settings', {exact:true}));
  fireEvent.click(screen.getByRole('button',{name:/Load Game/}));
  fireEvent.change(picker,{target:{files:[new File([contents],'saved.json',{type:'application/json'})]}});
  await waitFor(() => expect(JSON.parse(localStorage.getItem('bt_roundTimers'))).toEqual(state.roundTimers));
  expect(JSON.parse(localStorage.getItem('bt_commanderTokens'))).toEqual(state.commanderTokens);
  expect(localStorage.getItem('bt_round')).toBe('9');
});

it('applies a rejoin to the matching GM roster entry and acknowledges it with the state write', async () => {
  let notify;
  lobby.subscribeLobby.mockImplementationOnce((_code, callback) => { notify = callback; return () => {}; });
  const players = [{...player,uid:null,isAbsent:true}, {...player,id:'other',uid:'other'}];
  render(<HPCounter isMultiplayer lobbyCode="TEST" initialGameState={{players}} />);
  await waitFor(() => expect(notify).toBeTypeOf('function'));
  act(() => notify({playerRejoin:{r1:{uid:'new',playerId:'alice',playerName:'Alice',timestamp:1}}}));
  await waitFor(() => expect(games.writeGameState).toHaveBeenCalledWith('TEST',expect.objectContaining({
    players:[expect.objectContaining({uid:'new',isAbsent:false}),players[1]],
  }),[{field:'playerRejoin',id:'r1'}],expect.objectContaining({writeId:expect.any(String)})));
});

it('ends the campaign through the confirmed GM action', async () => {
  localStorage.setItem('bt_session', JSON.stringify({screen:'gm-game',lobbyCode:'TEST'}));
  lobby.joinLobby.mockResolvedValue({uid:'gm',data:{gmId:'gm',gameStarted:true}});
  games.readGMState.mockResolvedValue({players:[]});
  vi.spyOn(window,'confirm').mockReturnValue(true);
  render(<App />);
  fireEvent.click(await screen.findByText('Settings',{exact:true}));
  fireEvent.click(screen.getByRole('button',{name:/End Game/}));
  await waitFor(() => expect(lobby.endGame).toHaveBeenCalledWith('TEST'));
  await waitFor(() => expect(localStorage.getItem('bt_session')).toBeNull());
});

it('leaves the offline roster and round intact after two hosted campaigns', async () => {
  localStorage.setItem('bt_players',JSON.stringify([player]));
  localStorage.setItem('bt_round','8');
  for (const code of ['FIRST','SECOND']) {
    const view = render(<HPCounter isMultiplayer lobbyCode={code} initialGameState={{players:[],currentRound:2}} />);
    await screen.findByText('Saved to lobby');
    view.unmount();
  }
  render(<HPCounter />);
  expect(JSON.parse(localStorage.getItem('bt_players'))[0].playerName).toBe('Alice');
  expect(localStorage.getItem('bt_round')).toBe('8');
  expect(screen.getByText('8',{exact:true})).toBeTruthy();
});

it.each([
  [{players:[null]},'players[0]'],
  [{players:[{id:'x'}]},'commanderStats'],
  [{players:[{...player,subUnits:[null]}]},'subUnits[0]'],
  [{players:[{...player,commanderStats:{hp:-2,maxHp:10}}]},'.hp'],
  [{players:[{...player,commanderStats:{hp:30,maxHp:20}}]},'.hp'],
  [{players:[player,{...player}]},'unique'],
  [{players:[{...player,inventory:[null]}]},'inventory[0]'],
  [{players:[],roundTimers:[{id:1,targets:{}}]},'targets'],
  [{players:[],currentRound:0},'currentRound'],
  [{players:[],vpAwardShowcase:{awards:[],index:0}},'index'],
  [{players:[],vpStats:{alice:{manualAwards:[null]}}},'manualAwards'],
])('rejects malformed campaign data before restore (%#)', (save,field) => {
  expect(() => readCampaignSave(save)).toThrow(field);
});

it('opens legacy flat HP and a real archived chest snapshot', () => {
  const state = readCampaignSave({players:[{id:7,hp:0}],pastSessionChests:[{sessionName:'One',chests:[
    {id:'chest',name:'Box',isOpened:true,droppedItems:[item]}]}]});
  expect(state.players[0]).toMatchObject({id:7,commanderStats:{hp:0,maxHp:20},inventory:[],subUnits:[]});
  expect(readCampaignSave(state)).toEqual(state);
});

it('shows the invalid field in both file pickers and preserves the open campaign', async () => {
  const file = new File(['{"players":[null]}'],'broken.json');
  let picker;
  vi.spyOn(HTMLInputElement.prototype,'click').mockImplementation(function () { picker = this; });
  const alert = vi.spyOn(window,'alert').mockImplementation(() => {});
  localStorage.setItem('bt_players',JSON.stringify([player]));
  localStorage.setItem('bt_round','11');
  const view = render(<HPCounter />);
  fireEvent.click(screen.getByText('Settings',{exact:true}));
  fireEvent.click(screen.getByRole('button',{name:/Load Game/}));
  fireEvent.change(picker,{target:{files:[file]}});
  await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('players[0]')));
  expect(localStorage.getItem('bt_round')).toBe('11');
  expect(JSON.parse(localStorage.getItem('bt_players'))[0].id).toBe('alice');
  view.unmount();
  const online = render(<LoadGameLobby />);
  fireEvent.change(online.container.querySelector('input[type=file]'),{target:{files:[file]}});
  expect(await screen.findByText(/players\[0\]/)).toBeTruthy();
  expect(screen.queryByText('SAVE FILE PREVIEW')).toBeNull();
});

it('shows a GM sync failure and saves the current state on manual retry', async () => {
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  games.writeGameState.mockRejectedValueOnce(Object.assign(new Error('Denied'),{code:'permission-denied'}));
  render(<HPCounter isMultiplayer lobbyCode="TEST" initialGameState={{players:[],currentRound:5}} />);
  expect(await screen.findByRole('button',{name:'Retry save'})).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('GM access');
  fireEvent.click(screen.getByRole('button',{name:'Retry save'}));
  await screen.findByText('Saved to lobby');
  expect(games.writeGameState.mock.lastCall[1].currentRound).toBe(5);
});

it('ignores obsolete confirmations and sends the latest round after reconnecting', async () => {
  const writes = [];
  games.writeGameState.mockImplementation(() => new Promise(done => writes.push(done)));
  try {
    const view = renderHook(({round}) => useFirestoreSync({lobbyCode:'TEST',gameState:{currentRound:round},
      acknowledgements:[],onAcknowledged:vi.fn()}),{initialProps:{round:1}});
    view.rerender({round:2});
    await act(async () => writes[0]());
    expect(view.result.current.status).toBe('Saving…');
    act(() => window.dispatchEvent(new Event('offline')));
    view.rerender({round:3});
    expect(view.result.current.status).toContain('Offline');
    await act(async () => writes[1]());
    expect(writes).toHaveLength(2);
    act(() => window.dispatchEvent(new Event('online')));
    expect(games.writeGameState.mock.lastCall[1]).toEqual({currentRound:3});
    await act(async () => writes[2]());
    expect(view.result.current.status).toBe('Saved to lobby');
  } finally { games.writeGameState.mockReset(); }
});

it('admits a late registration once and leaves the current turn in place', async () => {
  let notify;
  lobby.subscribeLobby.mockImplementationOnce((_code,cb) => { notify=cb; return () => {}; });
  const second = {...player,id:'bob',uid:'bob',playerName:'Bob'};
  const registration = {uid:'new',playerName:'Newcomer',faction:'Uncivilized',squadSubTypes:['dinosaur'],newCharacter:true};
  render(<HPCounter isMultiplayer lobbyCode="TEST" initialGameState={{players:[player,second],campaignTurnIndex:1}} />);
  await waitFor(() => expect(notify).toBeTypeOf('function'));
  const data = {players:{new:registration,alice:player}};
  act(() => notify(data));
  fireEvent.click(screen.getByRole('button',{name:'Admit player'}));
  act(() => notify(data));
  expect(screen.queryByRole('button',{name:'Admit player'})).toBeNull();
  const saved = games.writeGameState.mock.lastCall[1];
  expect(saved.players.map(p => p.id)).toEqual(['alice','bob','new']);
  expect(saved.players[2].subUnits[0].unitSubType).toBe('dinosaur');
  expect(saved.currentCampaignPlayerId).toBe('bob');
});

it('keeps a late player in the waiting room until their active roster entry arrives', () => {
  vi.useFakeTimers();
  try {
    let notify;
    lobby.subscribeLobby.mockImplementationOnce((_code,cb) => { notify=cb; return () => {}; });
    const start = vi.fn();
    render(<PlayerWaitingRoom lobbyCode="TEST" playerData={player} onGameStart={start} />);
    act(() => notify({gameStarted:true,players:{alice:player},gameState:{players:[]}}));
    act(() => vi.advanceTimersByTime(2500));
    expect(screen.getByText(/Waiting for GM admission/)).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    act(() => notify({gameStarted:true,gameState:{players:[player]}}));
    act(() => vi.advanceTimersByTime(2100));
    expect(start).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('uses the character creation attack count and subtype data for each squad member', () => {
  const units = ['caveman','dinosaur'].map(unitSubType => ({unitType:'soldier',unitSubType}));
  for (const [index,type] of ['special','soldier1'].entries()) {
    const subtype = units[index].unitSubType;
    const stats = getUnitStats({...player,faction:'Uncivilized',subUnits:units},type);
    expect(stats.attacksPerHit).toBe(FACTION_STATS.Uncivilized[subtype].attacksPerHit);
    expect(stats.attacksPerHit).toBe(2);
  }
});

it('lets a unit carrying a key and a legacy extra slot receive the legendary reward', async () => {
  const receiver = {...player, inventory:[{id:'key',heldBy:'commander',effect:{type:'key'}},
    {id:'extra',heldBy:'commander',effect:{type:'extraSlot'}}]};
  render(<GuyItemPickScreen choice={{choiceId:'reward',lootPool:[item]}} lobbyCode="TEST"
    myPlayer={receiver} allPlayers={[receiver]} onSubmit={vi.fn()} />);
  fireEvent.click(screen.getByText(item.name));
  fireEvent.click(screen.getByText('Lord Fantastic'));
  fireEvent.click(screen.getByRole('button',{name:/Confirm/}));
  await waitFor(() => expect(games.writePendingRequest.mock.lastCall[2]).toMatchObject({swapItemId:null}));
});

it('caps reflected damage at HP lost and queues the reflected casualty for revival', () => {
  const attacker = {...player,subUnits:[{hp:1,maxHp:2},{hp:2,maxHp:2}]};
  const defender = {...player,id:2,commanderStats:{hp:3,maxHp:20,statusEffects:[{type:'counterStrike'}]}};
  const result = resolvePlayerAttack([attacker,defender],{attackerId:'alice',attackingUnitType:'special',
    targetSquadMembers:[{playerId:'2',unitType:'commander'}]}, {'2-commander':10});
  expect(result.hits.map(h => [h.damage,h.killed,h.reflected])).toEqual([[3,true,false],[1,true,true]]);
  expect(result.players[0].reviveQueue).toEqual([0]);
});

it.each([false,true])('resolves the recorded attack, VP and every loot prompt (Close Call %s)', async protectedHit => {
  const victim = {...player,id:'victim',uid:'victim',playerName:'Vic',
    commanderStats:{hp:1,maxHp:20,statusEffects:protectedHit ? [{type:'closeCall'},{type:'counterStrike'}] : []},
    subUnits:[{name:'Scout',hp:1,maxHp:10}],inventory:[
      {...item,id:'first',heldBy:'commander'}, {...item,id:'second',name:'Last Potion',heldBy:'special'}]};
  roll.replay = {attackerId:'alice',attackingUnitType:'commander',action:'shoot',totalDamage:8,
    targetSquadMembers:['commander','special'].map(unitType => ({playerId:'victim',unitType}))};
  render(<HPCounter isMultiplayer lobbyCode="BATTLE" initialGameState={{players:[player,victim],gameStarted:true}} />);
  fireEvent.click(screen.getAllByRole('button',{name:/Shoot/})[0]);
  fireEvent.click(screen.getByText('Use recorded roll'));
  fireEvent.click(screen.getByRole('button',{name:/Apply Damage/i}));
  const saved = () => games.writeGameState.mock.lastCall[1];
  await screen.findByText('Saved to lobby');
  if (protectedHit) {
    expect(saved().players[1].commanderStats.hp).toBe(1);
    expect(saved().players[1].subUnits[0].hp).toBe(1);
    expect(saved().vpStats).toEqual({});
    expect(saved().firstBloodAwarded).toBe(false);
    expect(saved().pendingDeathLoot).toHaveLength(0);
    expect(saved().players[0].commanderStats.hp).toBe(20);
  } else {
    expect(saved().vpStats).toMatchObject({alice:{pvpDamage:2,firstBlood:1,warmonger:1},victim:{damageTaken:2}});
    expect(saved().pendingDeathLoot).toHaveLength(2);
    fireEvent.click(screen.getByRole('button',{name:'Drop all on map'}));
    await waitFor(() => expect(saved().pendingDeathLoot).toHaveLength(1));
    fireEvent.click(screen.getByRole('button',{name:/Take/}));
    fireEvent.click(screen.getByText('Lord Fantastic',{selector:'span',exact:true}));
    fireEvent.click(screen.getByRole('button',{name:/Confirm/}));
    await waitFor(() => expect(saved().pendingDeathLoot).toHaveLength(0));
    await waitFor(() => expect(saved().players[1].inventory).toEqual([]));
    expect(saved().players[0].inventory).toMatchObject([{id:'second',heldBy:'commander'}]);
  }
});

it('restores a waiting GM lobby without starting a new campaign', async () => {
  localStorage.setItem('bt_session',JSON.stringify({screen:'gm-waiting',lobbyCode:'WAIT'}));
  lobby.joinLobby.mockResolvedValue({uid:'gm',data:{gmId:'gm',gameStarted:false,isLoadedGame:true,
    saveSlots:{alice:{playerData:player,claimedByUid:'alice'}}}});
  lobby.readWaitingSave.mockResolvedValue(readCampaignSave({players:[player],currentRound:8}));
  render(<App />);
  expect(await screen.findByText('LOADED GAME LOBBY')).toBeTruthy();
  expect(screen.getByText(/Round 8/)).toBeTruthy();
  expect(lobby.createLobbyWithCode).not.toHaveBeenCalled();
  expect(games.writeGameState).not.toHaveBeenCalled();
});

it('preserves a reserved character when its old UID registers a new character', () => {
  const reserved = {...player,uid:null,isManual:true};
  const roster = games.appendLobbyPlayer([reserved],{uid:'alice',playerName:'New Alice'},'custom',{
    commanderHP:13,squadHP:4,squadLives:2,commanderRevives:1,squadRevives:1});
  expect(roster[0]).toEqual(reserved);
  expect(roster[1]).toMatchObject({id:'new_alice',uid:'alice',commanderStats:{hp:13}});
  expect(games.appendLobbyPlayer(roster,{uid:'alice'})).toBe(roster);
});

it('keeps duplicate legacy loot copies independently selectable after import', () => {
  const saved = readCampaignSave({players:[{...player,inventory:[item,item,{...item,id:'copy_potion'}]}]});
  expect(new Set(saved.players[0].inventory.map(it => it.id)).size).toBe(3);
  expect(readCampaignSave(saved)).toEqual(saved);
});

it('retries a temporary sync failure and acknowledges only the committed write', async () => {
  vi.useFakeTimers();
  try {
    games.writeGameState.mockRejectedValueOnce(Object.assign(new Error('Unavailable'),{code:'unavailable'}));
    const ack = vi.fn();
    const view = renderHook(() => useFirestoreSync({lobbyCode:'TEST',gameState:{players:[]},
      acknowledgements:[{field:'playerRejoin',id:'r'}],onAcknowledged:ack}));
    await act(async () => {});
    expect(view.result.current.status).toContain('retrying');
    expect(ack).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.result.current.status).toBe('Saved to lobby');
    expect(ack).toHaveBeenCalledWith(new Set(['r']));
  } finally { vi.useRealTimers(); }
});

it('ticks stacked DOT on the owning turn, caps overkill, and preserves permanent effects', () => {
  const unit = {hp:3,maxHp:10,statusEffects:[
    {type:'attackBuff',value:1,duration:3}, {type:'burn',value:2,duration:2,sourcePlayerId:7},
    {type:'poison',value:4,duration:1,sourcePlayerId:8}, {type:'defenseBuff',permanent:true},
    {type:'shieldWall',shieldedPlayerId:'alice',duration:9}]};
  const result = tickPlayerEffects({...player,commanderStats:unit,subUnits:[{...unit},{hp:10,maxHp:10}]},'alice');
  expect(result.changes.commanderStats).toMatchObject({hp:0,isDead:true,statusEffects:[
    {type:'attackBuff',duration:2},{type:'burn',duration:1},{type:'defenseBuff',permanent:true}]});
  expect(result.hits.map(h => [h.damage,h.killed])).toEqual([[2,false],[1,true],[2,false],[1,true]]);
  expect(result.changes.reviveQueue).toEqual([0]);
  expect(tickPlayerEffects({...player,...result.changes},'alice').hits).toEqual([]);
  const ally = tickPlayerEffects({...player,id:7,commanderStats:unit},'alice');
  expect(ally.changes.commanderStats.hp).toBe(3);
  expect(ally.changes.commanderStats.statusEffects).toHaveLength(4);
});

it('processes NPC poison through resurrection, final boss scoring, and loot only once', async () => {
  const npc={id:'boss',name:'Boss',hp:1,maxHp:3,active:true,isFinalBoss:true,currentPhase:0,
    hasPhases:true,phases:[{triggerHP:0,resurrectHP:3}],lootTable:[item],attacks:[],
    statusEffects:[{type:'poison',value:5,duration:2,sourcePlayerId:'alice'}]};
  render(<HPCounter lobbyCode="BOSS" isMultiplayer initialGameState={{players:[player],npcs:[npc],gameStarted:true}}/>);
  const latest = () => games.writeGameState.mock.lastCall[1];
  const advance = () => fireEvent.click(screen.getByRole('button',{name:/End Round|End Turn/i}));
  advance();
  await waitFor(() => expect(latest().npcs[0]).toMatchObject({hp:3,currentPhase:1,active:true}));
  expect(latest().vpStats.alice).toMatchObject({npcDamage:1});
  advance();
  await waitFor(() => expect(latest().vpStats.alice).toMatchObject({npcDamage:4,finalBossKill:1}));
  expect(latest().npcs[0]).toMatchObject({hp:0,active:false,isDead:true,statusEffects:[]});
  expect(screen.getByText(/Boss Defeated/)).toBeTruthy();
});

it('archives a session while keeping chest contents and resetting configured NPCs', async () => {
  vi.spyOn(window,'confirm').mockReturnValue(true);
  const chest={id:'c',name:'Cache',mode:'preloaded',preloadedItems:[item.id],isOpened:true,droppedItems:[item]};
  const npc={id:'n',name:'Scout',hp:0,maxHp:7,isDead:true,active:false,statusEffects:[{type:'burn'}]};
  render(<HPCounter isMultiplayer lobbyCode="RESET" initialGameState={{players:[player],npcs:[npc],chests:[chest],
    lootPool:[item],gameStarted:true,firstBloodAwarded:true,vpCeremonyActive:true}}/>);
  fireEvent.click(screen.getByText('Settings',{exact:true}));
  fireEvent.click(screen.getByRole('button',{name:/New Session/}));
  await waitFor(() => expect(games.writeGameState.mock.lastCall[1]).toMatchObject({
    currentRound:1,gameStarted:false,firstBloodAwarded:false,vpCeremonyActive:false,chests:[chest],lootPool:[item],
    npcs:[{hp:7,isDead:false,active:false,statusEffects:[]}],pastSessionNPCs:[{npcs:[{hp:0}]}],pastSessionChests:[{chests:[{id:'c'}]}]}));
});

it('keeps offline notes, the active player, and ceremony progress across a reload', async () => {
  const saved={players:[player,{...player,id:7,uid:null}],dmNotes:[{text:'GM clue'}],currentRound:5,
    currentCampaignPlayerId:7,playersWhoActedThisRound:['alice'],firstBloodAwarded:true,vpCeremonyFinished:true};
  localStorage.setItem('bt_campaignSave',JSON.stringify(saved));
  const first=render(<HPCounter/>);
  fireEvent.click(screen.getByText('DM Tools',{exact:true}));
  fireEvent.click(screen.getByText(/Notes/));
  fireEvent.change(screen.getByPlaceholderText(/Write a note/),{target:{value:'The gate is open'}});
  fireEvent.click(screen.getByRole('button',{name:/Save Note/}));
  first.unmount(); render(<HPCounter/>);
  const restored=JSON.parse(localStorage.getItem('bt_campaignSave'));
  expect(restored).toMatchObject({...saved,dmNotes:expect.arrayContaining([expect.objectContaining({text:'GM clue'}),expect.objectContaining({text:'The gate is open'})])});
});

it('preserves the same-tab hosted draft across refresh and keeps conflicting edits exportable', async () => {
  const meta={instance:'test-run',owner:'gm',revision:'previous'};
  const recovery=recoverLobbyDraft('QA',meta);
  const view=renderHook(({round})=>useFirestoreSync({lobbyCode:'QA',gameState:{currentRound:round},acknowledgements:[],
    meta,recovery,onAcknowledged:vi.fn()}),{initialProps:{round:2}});
  await waitFor(()=>expect(view.result.current.status).toBe('Saved to lobby'));
  const revision=games.writeGameState.mock.lastCall[3].writeId;
  act(()=>window.dispatchEvent(new Event('offline')));
  view.rerender({round:3});view.unmount();
  const recovered=recoverLobbyDraft('QA',{...meta,revision});
  expect(recovered).toMatchObject({revision,gameState:{currentRound:3}});
  expect(recoverLobbyDraft('QA',{...meta,instance:'new-game'}).gameState).toBeUndefined();
  games.writeGameState.mockRejectedValueOnce(Object.assign(new Error('Stale'),{code:'campaign-conflict'}));
  const res=renderHook(()=>useFirestoreSync({lobbyCode:'QA',gameState:recovered.gameState,acknowledgements:[],
    meta:{...meta,revision:'other'},recovery:recovered,onAcknowledged:vi.fn()}));
  await waitFor(()=>expect(res.result.current.conflict).toBe(true));
  expect(games.writeGameState.mock.lastCall[3].revision).toBe(revision);
  expect(JSON.parse(sessionStorage.getItem(recovery.key)).payload).toContain('"currentRound":3');
});

it('shows both pending player choices in sequence even after a repeated snapshot', () => {
  const choices={one:{choiceId:'one',targetPlayerUid:'alice',type:'guyItemPick',lootPool:[item]},
    two:{choiceId:'two',targetPlayerUid:'alice',type:'guyItemPick',lootPool:[{...item,name:'Second Item'}]}};
  games.subscribeGameState.mockImplementationOnce((_,cb)=>{cb({players:[player]});return ()=>{};});
  let emit;
  games.subscribePendingChoices.mockImplementationOnce((_,cb)=>{emit=cb;return ()=>{};});
  render(<PlayerGameView lobbyCode="QUEUE" playerData={player}/>);
  act(()=>emit(choices));
  expect(screen.getByText(item.name)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Cancel/}));
  act(()=>emit(choices));
  expect(screen.getByText('Second Item')).toBeTruthy();
  expect(screen.queryByText(item.name)).toBeNull();
});

it.each([false,true])('opens an empty chest and consumes one matching key, keyed %s', keyed => {
  const key={id:'key',name:'Brass Key'},chest={id:'c',name:'Chest',mode:'preloaded',preloadedItems:[],
    ...(keyed ? {requiredKeyName:key.name} : {})};
  const setChests=vi.fn(),consume=vi.fn();
  render(<ChestPanel players={[{...player,inventory:[key,{...key,id:'two'}]}]} chests={[chest]} lootPool={[]}
    setChests={setChests} onConsumeKey={consume}/>);
  fireEvent.click(screen.getByRole('button',{name:/🔓 Open/}));
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'alice'}});
  fireEvent.click(screen.getByRole('button',{name:/Open Chest/}));
  fireEvent.click(screen.getByRole('button',{name:/Open empty chest/}));
  expect(setChests.mock.lastCall[0]([chest])[0].isOpened).toBe(true);
  if(keyed) expect(consume).toHaveBeenCalledWith('alice',[{...key,id:'two'}]);
  else expect(consume).not.toHaveBeenCalled();
});

it('advances the round when the last unacted player leaves, without ticking the previous player twice', async () => {
  let notify;
  lobby.subscribeLobby.mockImplementationOnce((_,cb)=>{notify=cb;return ()=>{};});
  const bob={...player,id:'bob',uid:'bob',playerName:'Bob'};
  render(<HPCounter isMultiplayer lobbyCode="LEAVE" initialGameState={{players:[player,bob],gameStarted:true,
    currentRound:4,currentCampaignPlayerId:'bob',playersWhoActedThisRound:['alice']}}/>);
  act(()=>notify({playerLeft:{leave:{uid:'bob',playerName:'Bob',timestamp:1}}}));
  await waitFor(()=>expect(games.writeGameState.mock.lastCall[1].currentCampaignPlayerId).toBe('alice'));
  fireEvent.click(screen.getByRole('button',{name:/End Turn|End Round/i}));
  await waitFor(()=>expect(games.writeGameState.mock.lastCall[1]).toMatchObject({currentRound:5,playersWhoActedThisRound:[]}));
});

it('keeps saved initiative when characters reclaim their slots in reverse order', async () => {
  const bob={...player,id:'bob',playerName:'Bob'},save={players:[player,bob],campaignTurnIndex:1,currentCampaignPlayerId:'bob'};
  const data={players:{},saveSlots:{bob:{playerData:bob,claimedByUid:'new1',lockedInAt:1},
    alice:{playerData:player,claimedByUid:'new2',lockedInAt:2}}};
  games.startLobbyGame.mockImplementationOnce(async (_,build)=>build(data));
  const started=vi.fn();
  render(<LoadGameLobby waitingLobby={{data,save,code:'LOAD',uid:'gm'}} onGameStart={started}/>);
  fireEvent.click(screen.getByRole('button',{name:/Start Game/i}));
  await waitFor(()=>expect(started.mock.lastCall[0].initialState).toMatchObject({currentCampaignPlayerId:'bob',
    campaignTurnIndex:1,players:[{id:'alice',uid:'new2'},{id:'bob',uid:'new1'}]}));
});

it('commits a chest only after its loot assignment is confirmed', () => {
  const chest={id:'c',name:'Cache',mode:'preloaded',preloadedItems:[item.id]};
  const setChests=vi.fn(),onGiveLoot=vi.fn();
  render(<ChestPanel players={[player]} chests={[chest]} lootPool={[item]} setChests={setChests} onGiveLoot={onGiveLoot}/>);
  fireEvent.click(screen.getByRole('button',{name:/🔓 Open/}));
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'alice'}});
  fireEvent.click(screen.getByRole('button',{name:/Open Chest/}));
  fireEvent.click(screen.getByRole('button',{name:/Give Loot/}));
  expect(setChests).not.toHaveBeenCalled();
  expect(onGiveLoot.mock.lastCall.slice(0,3)).toEqual([[item],'alice',null]);
  onGiveLoot.mock.lastCall[3]();
  expect(setChests.mock.lastCall[0]([chest])[0]).toMatchObject({isOpened:true,openedBy:'Alice',droppedItems:[item]});
});

it('requires a separate free slot or held item for each reward', () => {
  const items=[{...item,name:'First reward'},{...item,id:'other',name:'Second reward'}];
  const full={...player,inventory:[{...item,name:'Old item',heldBy:'commander'}]};
  render(<NpcLootModal npc={{name:'Boss',lootTable:items}} player={full} players={[full]}/>);
  fireEvent.click(screen.getByText('First reward'));
  fireEvent.click(screen.getByText('Lord Fantastic'));
  fireEvent.click(screen.getByText('Old item'));
  fireEvent.click(screen.getByText('Second reward'));
  fireEvent.click(screen.getByText('Lord Fantastic'));
  expect(screen.queryByText('Old item')).toBeNull();
  expect(screen.getByText('Full')).toBeTruthy();
});

it('calculates NPC interactions with the defending unit modifiers and keeps round buffs through multiple rolls', () => {
  const bob={...player,id:'bob',playerName:'Bob',commanderStats:{hp:20,maxHp:20,
    statusEffects:[{type:'defenseDebuff',value:1,permanent:true}]}};
  const alice={...player,commanderStats:{hp:20,maxHp:20,statusEffects:[{type:'defenseBuff',value:2,permanent:true}]}};
  const proceed=vi.fn(),update=vi.fn();
  render(<NPCCalculator npcAttackData={{npcId:'n',npcName:'Ogre',attack:{name:'Claw',numRolls:1,dieType:'d20'},
    targetSquadMembers:[alice,bob].map(p=>({playerId:p.id,unitType:'commander'}))}}
    players={[alice,bob]} onProceed={proceed} onUpdatePlayer={update}/>);
  function rollHit(atk) {
    const [att,def]=screen.getAllByRole('spinbutton');
    fireEvent.change(att,{target:{value:String(atk)}});
    fireEvent.change(def,{target:{value:'2'}});
  }
  rollHit(21);expect(screen.getByRole('button',{name:/Add Roll/}).disabled).toBe(true);
  rollHit(10);fireEvent.click(screen.getByRole('button',{name:/Add Roll/}));
  fireEvent.click(screen.getByRole('button',{name:/Next/}));
  rollHit(10);fireEvent.click(screen.getByRole('button',{name:/Add Roll/}));
  fireEvent.click(screen.getByRole('button',{name:/Proceed/}));
  expect(proceed.mock.lastCall[0]).toMatchObject({totalDamage:15,perPlayerDamage:{alice:6,bob:9}});
  expect(update).not.toHaveBeenCalled();
});

it.each(['commander','special'])('resurrects a downed %s up to its current maximum and clears its queue entry', unitKey => {
  const target={...player,commanderStats:{hp:0,maxHp:2,isDead:true},subUnits:[{hp:0,maxHp:3}],reviveQueue:[0],
    inventory:[{...item,effect:{type:'resurrect'}}]};
  const update=vi.fn();
  const view=renderHook(()=>useGMRequests({players:[target],updatePlayer:update,addLog:vi.fn(),setLastItemPlayed:vi.fn(),lobbyCode:'QA'}));
  act(()=>view.result.current.handleExecuteItemChoice({reqId:'r',playerId:target.id,itemId:item.id,itemEffect:'resurrect',targetType:'self',targetUnitKey:unitKey}));
  expect(update).toHaveBeenCalledWith(target.id,unitKey==='commander'?{commanderStats:{hp:2,maxHp:2,isDead:false}}
    :{subUnits:[{hp:3,maxHp:3}],reviveQueue:[]});
});

it('automatically restores a disconnected session once it is online again', async () => {
  localStorage.setItem('bt_session',JSON.stringify({screen:'gm-game',lobbyCode:'QA',gmUid:'gm'}));
  lobby.joinLobby.mockRejectedValueOnce(Object.assign(new Error('offline'),{code:'unavailable'}))
    .mockResolvedValueOnce({uid:'gm',data:{gmId:'gm',gameStarted:true}});
  games.readGMState.mockResolvedValueOnce({players:[],currentRound:8});
  render(<App/>);
  await screen.findByText('Waiting to reconnect to your lobby.');
  act(()=>window.dispatchEvent(new Event('online')));
  await screen.findByText('Saved to lobby');
  expect(games.writeGameState.mock.lastCall[1].currentRound).toBe(8);
});

it('applies a pending defense bonus to the actual damage of exactly one roll', () => {
  const attacker={...player,faction:'Red Rovers'}, target={...player,id:'bob',playerName:'Bob',pendingDefenseBonus:3};
  const update=vi.fn(),proceed=vi.fn();
  render(<Calculator attacker={attacker} players={[attacker,target]} data={{attackerId:'alice',action:'shoot',
    attackingUnitType:'commander',targetId:{playerId:'bob',unitType:'commander'}}}
    onUpdatePlayer={update} onProceedToDistribution={proceed}/>);
  fireEvent.click(screen.getByRole('button',{name:/Use Bonus/}));
  expect(update).toHaveBeenCalledWith('bob',expect.objectContaining({pendingDefenseBonus:0}));
  const inputRoll=()=>{const [a,b]=screen.getAllByRole('spinbutton').slice(-2);
    fireEvent.change(a,{target:{value:'6'}});fireEvent.change(b,{target:{value:'1'}});
    fireEvent.click(screen.getByRole('button',{name:/Add Roll/}));};
  for(let i=0;i<10 && screen.getByRole('button',{name:/Proceed/}).disabled;i++)inputRoll();
  fireEvent.click(screen.getByRole('button',{name:/Proceed/}));
  const result=proceed.mock.lastCall[0];
  expect(result.d20Rolls[0]).toMatchObject({damage:2,effectiveDefenderRoll:4});
  expect(result.d20Rolls.slice(1).every(r=>r.damage===5)).toBe(true);
});

it('retains the age of an in-flight offline draft when a different write arrives', async () => {
  const meta={owner:'gm',instance:'test',revision:'r1'},recovery=recoverLobbyDraft('TEST',meta);
  const resolvers=[];
  games.writeGameState.mockImplementation(()=>new Promise(resolve=>resolvers.push(resolve)));
  try {
    const hook=renderHook(({round})=>useFirestoreSync({lobbyCode:'TEST',meta,recovery,gameState:{currentRound:round},
      acknowledgements:[],onAcknowledged:vi.fn()}),{initialProps:{round:2}});
    const committed=games.writeGameState.mock.lastCall[3].writeId;
    hook.rerender({round:3});hook.unmount();
    await act(async()=>resolvers[0]());
    expect(recoverLobbyDraft('TEST',{...meta,revision:committed})).toMatchObject({revision:committed,gameState:{currentRound:3}});
  } finally {games.writeGameState.mockReset();}
});

it('applies a shared attack pool to shielded and marked units independently', () => {
  const target={...player,id:'bob',commanderStats:{hp:10,maxHp:10,statusEffects:[{type:'shieldWall'}]},
    subUnits:[{hp:10,maxHp:10,statusEffects:[{type:'marked'}]},{hp:10,maxHp:10}]};
  const attack={attackerId:'alice',applyMarksAfterDistribution:true,
    targetSquadMembers:['commander','special','soldier1'].map(unitType=>({playerId:'bob',unitType}))};
  const result=resolvePlayerAttack([player,target],attack,{'bob-commander':2,'bob-special':2,'bob-soldier1':2});
  expect(result.players[1].commanderStats.hp).toBe(10);
  expect(result.hits.map(h=>h.damage)).toEqual([4,2]);
});

it('keeps a player attack pending until the GM commits its outcome', () => {
  const calculator=vi.fn();
  const view=renderHook(()=>useGMRequests({lobbyCode:'TEST',players:[player],npcs:[],
    openCalculator:vi.fn(),setCalculatorData:calculator}));
  act(()=>view.result.current.handleApproveRequest({reqId:'attack1',playerId:'alice',action:'shoot',unitKey:'commander',
    targetType:'player',targetId:'bob',targetUnitKeys:['commander']}));
  expect(calculator.mock.lastCall[0]).toMatchObject({requestId:'attack1',attackerId:'alice'});
  expect(games.resolvePendingRequest).not.toHaveBeenCalled();
  act(()=>view.result.current.acknowledgeWithSave('attack1'));
  expect(view.result.current.appliedItems).toEqual([{field:'pendingRequests',id:'attack1'}]);
});
