import { useCampaignStorage, CampaignStorage, lobbyStorage } from '../utils/campaignStorage';
import { settingsBtn, styles } from './gmPanelStyles';
import { useGMRequests } from '../hooks/useGMRequests';
import { parseCampaignFile, readCampaignSave } from '../utils/campaignSave';
import React from 'react';
import { useGameState }        from '../hooks/useGameState';
import { colors, surfaces, fonts } from '../theme';
import { useDamageCalculation } from '../hooks/useDamageCalculation';
import { useNPCState }          from '../hooks/useNPCState';
import { useVPState }           from '../hooks/UseVPState';
import { useLootHandlers }      from '../hooks/UseLootHandlers';
import { useCampaignTurn }      from '../hooks/useCampaignTurn';



import PlayerCard          from './PlayerCard';
import Calculator          from './Calculator';
import DamageDistribution  from './DamageDistribution';
import LogPanel            from './LogPanel';
import StatsModal          from './StatsModal';
import GameModeSelector    from './GameModeSelector';
import SquadReviveModal    from './SquadReviveModal';
import DMPanel             from './DMPanel';
import DMSidebar           from './DMSidebar';
import NPCCard             from './NPCCard';
import LootPanel           from './LootPanel';
import ChestPanel          from './ChestPanel';
import VictoryPanel        from './VictoryPanel';
import HandOffModal        from './HandOffModal';
import { NpcLootModal, StealLootModal, DestroyItemModal } from './LootModals';

import { getModeConfig }   from '../data/gameModes';
import { useRoundTimers }       from '../hooks/useRoundTimers';
import DMToolsPanel            from './DMToolsPanel';
import { useCommanderTokens }  from '../hooks/useCommanderTokens';
import RoundTimerPanel         from './RoundTimerPanel';
import CommanderTokenPanel     from './CommanderTokenPanel';
import { appendLobbyPlayer } from '../services/gameStateService';
import { tickPlayerEffects, tickEffects } from '../utils/statusEffects';
import useFirestoreSync, { recoverLobbyDraft } from '../hooks/useFirestoreSync';
import { resolvePendingRequest, resolvePendingChoice } from '../services/gameStateService';
import { subscribeLobby, markPlayerLeft } from '../services/lobbyService';
import NPCCalculator from './NPCCalculator';
import { SessionChestArchiveEntry, SessionRoomArchiveEntry, SessionArchiveEntry } from './SessionArchiveEntries';
import SpawnModal from './SpawnModal';
import FirstStrikeModal from './FirstStrikeModal';
import { EndSessionModal, ManualStatsModal, STAT_FIELDS } from './SessionModals';
import AwardShowcase from './AwardShowcase';
import TableDisplayControl from './TableDisplayControl';
import { unitDisplayLabel } from '../utils/unitUtils';
import PvPDeathModal from './PvPDeathModal';
import { TokenNotificationToast, TimerExpiredToast } from './GMStyles';




const HPCounter = ({ lobbyCode = null, isMultiplayer = false, initialGameState = null, onEndGame = null }) => {
  const storage = useCampaignStorage();
  // ── Round timers (init first so callback is ready for useGameState) ────────
  const roundTimers = useRoundTimers();
  // addLogRef — lets tokens use addLog before it's in scope
  const addLogRef = React.useRef(() => {});
  const tokensOnRoundRef = React.useRef(null);

  // ── Core game state ───────────────────────────────────────────────────────
  const {
    players, currentRound, combatLog, gameMode, customModeSettings,
    currentPlayerIndex, playersWhoActedThisRound, setPlayersWhoActedThisRound, gameStarted,
    setPlayers, addPlayer, removePlayer, reorderPlayers, updatePlayer,
    toggleSquad, useRevive: useReviveBase, changeGameMode, startGame,
    endTurn, endTurnSideEffectsOnly, addLog, clearLog, loadGameState, processSquadRevive,
    lootPool, setLootPool, startNewSession, setCurrentRound,
  } = useGameState(
    () => { roundTimers.onRoundAdvance(); tickNPCEffectsForPlayer(); },
    (playerId) => { roundTimers.onPlayerTurnEnd(playerId); tokensOnRoundRef.current?.(playerId); tickNPCEffectsForPlayer(playerId); },
    playerId => tickStatusForPlayer(playerId)
  );

  // Keep addLogRef current each render
  addLogRef.current = addLog;

  // ── Multiplayer: initial load ref (effect placed after useNPCState) ────────
  const initialStateLoaded = React.useRef(false);
  const [recovery] = React.useState(() => recoverLobbyDraft(lobbyCode, initialGameState?.syncMeta));





  // ── Rooms ────────────────────────────────────────────────────────────────

  // ── Commander tokens (after addLog is available) ──────────────────────────
  const tokens = useCommanderTokens((...args) => addLogRef.current(...args));
  tokensOnRoundRef.current = tokens.onPlayerTurnEnd;

  // Wrap useRevive to handle token return on revive and VP tracking
  const useRevive = (playerId, isSuccessful) => {
    const player = players.find(p => String(p.id) === String(playerId));
    if (player && isSuccessful) {
      tokens.onCommanderRevived(playerId);
      vp.trackVP(playerId, 'revivesUsed', 1);
    }
    useReviveBase(playerId, isSuccessful);
  };


  // ── Firestore sync moved below — needs npcs, chests, rooms, tokens, vp ────

  // ── Chest state ───────────────────────────────────────────────────────────
  const [chests, setChests] = React.useState(() => {
    try { const s = storage.getItem('bt_chests'); return s ? JSON.parse(s) : []; } catch { return []; }
  });
  React.useEffect(() => {
    try { storage.setItem('bt_chests', JSON.stringify(chests)); } catch (err) { console.warn('Could not persist this change:', err); }
  }, [storage, chests]);

  // ── VP state ──────────────────────────────────────────────────────────────
  const vp = useVPState(players, addLog);

  // ── NPC state ─────────────────────────────────────────────────────────────
  // Kill resolution can open the loot dialog after both hooks have initialized.
  const npcLootClaimSetterRef  = React.useRef(null);


  // Past session NPC archive — persisted to localStorage
  const [pastSessionNPCs, setPastSessionNPCs] = React.useState(() => {
    try { const s = storage.getItem('bt_pastSessionNPCs'); return s ? JSON.parse(s) : []; }
    catch { return []; }
  });
  const archiveNPCsRef = React.useRef(null);

  // Persist past session NPCs to localStorage
  React.useEffect(() => {
    try { storage.setItem('bt_pastSessionNPCs', JSON.stringify(pastSessionNPCs)); } catch (err) { console.warn('Could not persist this change:', err); }
  }, [storage, pastSessionNPCs]);

  // Past session Chest archive — persisted to localStorage
  const [pastSessionChests, setPastSessionChests] = React.useState(() => {
    try { const s = storage.getItem('bt_pastSessionChests'); return s ? JSON.parse(s) : []; }
    catch { return []; }
  });

  // Persist past session Chests to localStorage
  React.useEffect(() => {
    try { storage.setItem('bt_pastSessionChests', JSON.stringify(pastSessionChests)); } catch (err) { console.warn('Could not persist this change:', err); }
  }, [storage, pastSessionChests]);

  const {
    npcs, activeNPCs, inactiveNPCs, deadNPCs,
    showNPCCreator, editingNPCId,
    blankNPC, blankAttack, blankPhase,
    openCreator, closeCreator, saveNPC, removeNPC, duplicateNPC,
    activateNPC, deactivateNPC,
    applyDamageToNPC, setNPCHP, triggerNextPhase, triggerNextEvolution, getNPCById, setNpcs, resetAllNPCs,
  } = useNPCState(addLog, (killedNPC, sourceId) => {
    const attackingPlayer = players.find(p => String(p.id) === String(sourceId)) || null;
    const hasLoot = killedNPC.lootMode === 'weighted'
      ? (killedNPC.lootItemCount || 1) > 0
      : (killedNPC.lootTable?.length > 0);
    if (hasLoot && npcLootClaimSetterRef.current) {
      let resolvedLootTable = killedNPC.lootTable || [];
      if (killedNPC.lootMode === 'weighted') {
        const available = lootPool.filter(i => !i.isQuestItem && i.effect?.type !== 'key');
        const weights = killedNPC.lootTierWeights || { Common: 60, Rare: 30, Legendary: 10 };
        const tiers = ['Common', 'Rare', 'Legendary'];
        const total = tiers.reduce((s, t) => s + (weights[t] || 0), 0);
        const count = killedNPC.lootItemCount || 1;
        resolvedLootTable = [];
        if (total > 0 && available.length > 0) {
          for (let i = 0; i < count; i++) {
            let rand = Math.random() * total;
            let tier = 'Common';
            for (const t of tiers) { rand -= (weights[t] || 0); if (rand <= 0) { tier = t; break; } }
            const pool = available.filter(it => it.tier === tier);
            const src = pool.length > 0 ? pool : available;
            resolvedLootTable.push(src[Math.floor(Math.random() * src.length)]);
          }
        }
      }
      if (resolvedLootTable.length > 0) {
        npcLootClaimSetterRef.current({ npc: { ...killedNPC, lootTable: resolvedLootTable }, player: attackingPlayer });
      }
    }
    if (killedNPC.isFinalBoss && attackingPlayer) {
      vp.trackVP(attackingPlayer.id, 'finalBossKill', 1);
      addLog(`👑 ${attackingPlayer.playerName} dealt the killing blow to ${killedNPC.name}!`, 'combat');
    }
  });

  // ── Loot handlers ─────────────────────────────────────────────────────────
  const loot = useLootHandlers(players, updatePlayer, addLog, vp.trackVP);
  // Wire the ref so useNPCState callback can reach setNpcLootClaim
  npcLootClaimSetterRef.current = loot.setNpcLootClaim;

  const [dmNotes, setDmNotes] = React.useState([]);
  const [hydrated, setHydrated] = React.useState(false);
  const [tableAttack, setTableAttack] = React.useState(null);
  function announceAttack(actor, action, impacts) {
    if (!actor) return;
    setTableAttack(prev => ({ number: (prev?.number ?? 0) + 1, actor, action,
      result: impacts.join(' · ') || 'No HP lost' }));
  }
  function announceNPCAttack(data, impacts) {
    const members = data.isSquad ? data.squadMembers : [data];
    const actor = members.map(m => activeNPCs.find(n => n.id === m.npcId)?.name).filter(Boolean).join(', ');
    announceAttack(actor, data.attack?.name || 'Squad attack', impacts);
  }

  const [leftToasts, setLeftToasts] = React.useState([]);
  const [rejoinToasts, setRejoinToasts] = React.useState([]);
  const [processedNotices, setProcessedNotices] = React.useState(() => (recovery.acknowledgements || []).filter(a => a.field !== 'pendingRequests'));
  const seenNotices = React.useRef(new Set(processedNotices.map(a => a.id)));
  const [registrations, setRegistrations] = React.useState([]);
  const applyPresence = React.useEffectEvent(data => {
    const claims = new Set(Object.values(data.saveSlots || {}).map(slot => slot.claimedByUid));
    setRegistrations(Object.values(data.players || {}).filter(p => !claims.has(p.uid) &&
      (!data.isLoadedGame || p.newCharacter)));
    const events = ['playerLeft', 'playerRejoin'].flatMap(field =>
      Object.entries(data[field] || {}).map(([id, notice]) => ({ field, id, notice }))
    ).filter(event => event.notice && !seenNotices.current.has(event.id))
      .sort((a, b) => a.notice.timestamp - b.notice.timestamp);
    if (!events.length) return;
    for (const { field, id, notice } of events) {
      seenNotices.current.add(id);
      const leaving = field === 'playerLeft';
      const show = leaving ? setLeftToasts : setRejoinToasts;
      setPlayers(prev => prev.map(p => {
        if (leaving && p.uid === notice.uid) return { ...p, isLeft: true, isAbsent: true };
        if (!leaving && String(p.id) === String(notice.playerId)) {
          return { ...p, uid: notice.uid, isLeft: false, isAbsent: false, isManual: false };
        }
        return p;
      }));
      addLog(notice.playerName + (leaving ? ' has left the game' : ' has rejoined the game'), 'system');
      show(prev => [...prev, { id, playerName: notice.playerName }]);
      setTimeout(() => show(prev => prev.filter(t => t.id !== id)), 5000);
    }
    setProcessedNotices(prev => [...prev, ...events.map(({ field, id }) => ({ field, id }))]);
  });
  React.useEffect(() => {
    if (hydrated && lobbyCode) return subscribeLobby(lobbyCode, data => applyPresence(data));
  }, [hydrated, lobbyCode]);

  // ── Campaign turn management ───────────────────────────────────────────────
  function tickStatusForPlayer(playerId) {
    for (const player of players) {
      const { changes, hits, expired } = tickPlayerEffects(player, playerId);
      if (!changes) continue;
      updatePlayer(player.id, changes);
      for (const { type, effect, damage, killed } of hits) {
        const unitLabel = loot.unitNameByType(player, type);
        addLog(`${player.playerName}'s ${unitLabel} took ${damage}hp ${effect.type} damage${killed ? ' and was defeated' : ''}`, 'combat');
        vp.trackVP(player.id, 'damageTaken', damage);
        if (effect.sourcePlayerId != null) vp.trackVP(effect.sourcePlayerId, 'pvpDamage', damage);
        const items = killed && player.inventory.filter(it => it.heldBy === type);
        if (items?.length) setDeathQueue(queue => [...queue, { unitLabel, playerName: player.playerName,
          items, playerId: player.id, victimUnitType: type, attackerId: effect.sourcePlayerId ?? null,
          attackerUnitType: effect.sourceUnitType ?? 'commander' }]);
      }
      for (const { type, effect } of expired)
        addLog(`${effect.type} expired on ${player.playerName}'s ${loot.unitNameByType(player, type)}`, 'combat');
    }
  }

  function tickNPCEffectsForPlayer(playerId = null) {
    // An absent source has no turns. Keep its effects on the round clock until it returns.
    const due = effect => playerId == null
      ? !players.some(p => !p.isAbsent && String(p.id) === String(effect.sourcePlayerId))
      : effect.sourcePlayerId != null && String(effect.sourcePlayerId) === String(playerId);
    for (const entry of npcs) {
      const npc = getNPCById(entry.id);
      if (!npc?.active || npc.isDead || !npc.statusEffects?.some(due)) continue;
      const statusEffects = tickEffects(npc.statusEffects, due, (effect, amount) => {
        const source = players.find(p => String(p.id) === String(effect.sourcePlayerId));
        const damage = applyDamageToNPC(npc.id, amount, source?.playerName, effect.type, source?.id, effect.type);
        if (damage && source) vp.trackVP(source.id, 'npcDamage', damage);
      }, effect => addLog(`${effect.type} expired on ${npc.name}`, 'combat'));
      setNpcs(prev => prev.map(n => n.id === npc.id ? { ...n, statusEffects } : n));
    }
  }

  const campaign = useCampaignTurn(
    players, activeNPCs, getNPCById, playersWhoActedThisRound, currentRound,
    endTurnSideEffectsOnly, addLog, updatePlayer, setNpcs, applyDamageToNPC, vp.trackVP,
    () => { roundTimers.onRoundAdvance(); tickNPCEffectsForPlayer(); },
    death => setDeathQueue(queue => [...queue, death]),
    null, // onCreateTimer — passed per-call not globally
    tickStatusForPlayer, // onTurnStart
    (data) => setGuyCloseCallModal(data), // onGuyCloseCall
    setPlayersWhoActedThisRound,  // direct setter — campaign owns acted list
    setCurrentRound               // direct setter — campaign owns round counter
  );

  // Archive the completed session before resetting live combat state.
  archiveNPCsRef.current = (sessionName) => {
    const snapshot = npcs.map(npc => ({
      id: npc.id, name: npc.name, hp: npc.hp, maxHp: npc.maxHp,
      status: npc.isDead ? 'defeated' : npc.active ? 'active' : 'inactive',
    }));
    if (snapshot.length > 0) {
      setPastSessionNPCs(prev => [...prev, { sessionName, npcs: snapshot }]);
    }
    // Archive chests snapshot
    if (chests.length > 0) {
      const chestSnapshot = chests.map(c => ({
        id: c.id, name: c.name, description: c.description,
        isOpened: c.isOpened, openedBy: c.openedBy || null,
        droppedItems: c.droppedItems || [],
      }));
      setPastSessionChests(prev => [...prev, { sessionName, chests: chestSnapshot }]);
    }

  };

  // ── Damage calculation ────────────────────────────────────────────────────
  const {
    showCalculator, showDamageDistribution, calculatorData, damageDistribution,
    openCalculator, closeCalculator, updateDamageDistribution,
    setShowDamageDistribution, closeCalculatorKeepDistribution, setCalculatorData, setCalculatorDataDirect, applyDamage,
  } = useDamageCalculation(players, addLog, npcs);

  // ── Squad revive ──────────────────────────────────────────────────────────
  const [squadRevivePlayerId, setSquadRevivePlayerId] = React.useState(null);
  const [deathQueue, setDeathQueue] = React.useState(() => {
    try { return JSON.parse(storage.getItem('bt_pendingDeathLoot') || '[]'); }
    catch { return []; }
  });
  React.useEffect(() => {
    try { storage.setItem('bt_pendingDeathLoot', JSON.stringify(deathQueue)); }
    catch (err) { console.warn('Could not save pending loot:', err); }
  }, [storage, deathQueue]);
  const casualty = deathQueue[0];
  const looter = casualty && players.find(p => p.id === casualty.attackerId);
  const pvpDeathModal = looter ? casualty : null;
  const deathLootModal = pvpDeathModal ? null : casualty;
  const nextCasualty = () => setDeathQueue(queue => queue.slice(1));
  const [spawnModal, setSpawnModal] = React.useState(null);
  const [guyConfirmModal, setGuyConfirmModal] = React.useState(null); // { req, player } — The Guy DM confirm
  const [guyTargetUnit, setGuyTargetUnit] = React.useState(null); // { unitKey, label } — unit picked in Guy modal
  const [guyCloseCallModal, setGuyCloseCallModal] = React.useState(null);
  const [gmTradeResult, setGmTradeResult] = React.useState(null); // { outcome, p1Name, p1Item, p2Name, p2Item }
  const [enemyItemModal, setEnemyItemModal] = React.useState(null); // { sourcePlayer, item, isMirror, originalItemId }
  const [lastItemPlayed, setLastItemPlayed] = React.useState(null); // { item, sourcePlayerId }
  const [enemyTargetMode, setEnemyTargetMode] = React.useState(null); // 'npc' | 'player' // { attack } — confirm before creating NPC
  const {
    appliedItems, acknowledgeItems, acknowledgeWithSave, firstRequest, firstItemRequest, firstItemChoice, firstPassChoice, firstEndTurnRequest,
    queueBehindAttack, queueBehindItem, handleExecuteItemChoice, handleExecutePassChoice,
    handleApproveRequest, handleDenyRequest, handleApproveItemRequest, handleExecuteGuy
  } = useGMRequests({ isRolling: showCalculator || showDamageDistribution, recoveredAcks: recovery.acknowledgements,
    lobbyCode, isMultiplayer, players, npcs, lootPool, updatePlayer, setNpcs, addLog, loot,
    openCalculator, setCalculatorData, setCalculatorDataDirect, setGuyTargetUnit, setGuyConfirmModal,
    setEnemyItemModal, setEnemyTargetMode, lastItemPlayed, setLastItemPlayed, setGmTradeResult
  });
  const squadRevivePlayer = squadRevivePlayerId ? players.find(p => String(p.id) === String(squadRevivePlayerId)) : null;
  const handleSquadRevive = (playerId, isSuccessful) => {
    processSquadRevive(playerId, isSuccessful);
    if (isSuccessful) vp.trackVP(playerId, 'revivesUsed', 1);
    setSquadRevivePlayerId(null);
  };

  // ── UI state ──────────────────────────────────────────────────────────────
  const [activePanel,      setActivePanel]      = React.useState('players');
  const [showStats,        setShowStats]        = React.useState(false);
  const [showModeSelector, setShowModeSelector] = React.useState(false);
  const [viewMode,         setViewMode]         = React.useState('all');
  const [gameSettingsOpen, setGameSettingsOpen] = React.useState(true);
  const [draggedIndex,     setDraggedIndex]     = React.useState(null);

  const isCampaign = gameMode === 'campaign';

  // ── Mobile detection (GM side) ────────────────────────────────────────────
  const [isMobile, setIsMobile] = React.useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768
  );
  React.useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [carouselIndex, setCarouselIndex] = React.useState(0);

  // ── Derived turn info ─────────────────────────────────────────────────────
  const campaignTurnOrder       = isCampaign ? campaign.buildTurnOrder() : [];
  const currentCampaignTurn     = campaignTurnOrder[campaign.campaignTurnIndex] || null;
  const currentCampaignPlayerId = currentCampaignTurn?.type === 'player' ? currentCampaignTurn.id : null;
  const currentNonRebuttalNPC   = (currentCampaignTurn?.type === 'npc' && currentCampaignTurn.isRebuttal === false)
    ? getNPCById(currentCampaignTurn.id) : null;
  const currentCampaignNPCId    = null; // NPCs are visual-only in turn order — they never hold the active turn

  const campaignState = {
    players, currentRound, combatLog, gameMode, customModeSettings, currentPlayerIndex,
    currentCampaignTurn, currentCampaignPlayerId, playersWhoActedThisRound, gameStarted, lootPool, npcs, chests,
    campaignTurnIndex: campaign.campaignTurnIndex, npcsWhoActedThisRound: campaign.npcsWhoActedThisRound,
    roundTimers: roundTimers.timers, commanderTokens: tokens.tokens, tokensEnabled: tokens.tokensEnabled,
    vpStats: vp.vpStats, sessionCount: vp.sessionCount, firstBloodAwarded: vp.firstBloodAwarded,
    vpAwardShowcase: vp.awardShowcase, vpCeremonyActive: vp.vpCeremonyActive,
    vpCeremonyFinished: vp.vpCeremonyFinished, vpCeremonySession: vp.vpCeremonySession,
    dmNotes, pendingDeathLoot: deathQueue, pastSessionNPCs, pastSessionChests, lastAggressors: campaign.lastAggressors, lastItemPlayed,
  };

  function restoreCampaign(raw) {
    const state = readCampaignSave(raw);
    setTableAttack(null);
    loadGameState(state);
    setNpcs(state.npcs);
    setChests(state.chests);
    setLootPool(state.lootPool);
    setDmNotes(state.dmNotes);
    setDeathQueue(state.pendingDeathLoot);
    setPastSessionNPCs(state.pastSessionNPCs);
    setPastSessionChests(state.pastSessionChests);
    roundTimers.setTimers(state.roundTimers);
    tokens.setTokens(state.commanderTokens);
    tokens.setTokensEnabled(state.tokensEnabled);
    campaign.setLastAggressors(state.lastAggressors);
    setLastItemPlayed(state.lastItemPlayed);
    campaign.setCampaignTurnIndex(state.campaignTurnIndex, state.currentCampaignTurn ??
      (state.currentCampaignPlayerId != null ? { type: 'player', id: state.currentCampaignPlayerId } : null));
    campaign.setNpcsWhoActedThisRound(state.npcsWhoActedThisRound);
    vp.saveVpStats(state.vpStats);
    vp.persistSessionCount(state.sessionCount);
    vp.setFirstBloodAwarded(state.firstBloodAwarded);
    vp.setAwardShowcase(state.vpAwardShowcase);
    vp.setVpCeremonyActive(state.vpCeremonyActive);
    vp.setVpCeremonyFinished(state.vpCeremonyFinished);
    vp.setVpCeremonySession(state.vpCeremonySession);
  }

  const restoreInitial = React.useEffectEvent(restoreCampaign);
  React.useEffect(() => {
    if (initialStateLoaded.current || (isMultiplayer && !initialGameState)) return;
    initialStateLoaded.current = true;
    if (isMultiplayer) restoreInitial(recovery.gameState ?? initialGameState);
    else {
      try {
        const saved = storage.getItem('bt_campaignSave');
        if (saved) restoreInitial(JSON.parse(saved));
      } catch (error) { console.warn('Could not restore the offline campaign:', error); }
    }
    setHydrated(true);
  }, [isMultiplayer, initialGameState, storage, recovery]);

  const offlineSave = !isMultiplayer && hydrated ? JSON.stringify(campaignState) : null;
  React.useEffect(() => {
    if (offlineSave) {
      try { storage.setItem('bt_campaignSave', offlineSave); }
      catch (error) { console.warn('Could not save the offline campaign:', error); }
    }
  }, [storage, offlineSave]);

  const sync = useFirestoreSync({
    lobbyCode, recovery, initialState: initialGameState, meta: initialGameState?.syncMeta, gameState: isMultiplayer && hydrated ? campaignState : null,
    acknowledgements: [...processedNotices, ...appliedItems],
    onAcknowledged: ids => {
      setProcessedNotices(prev => prev.filter(notice => !ids.has(notice.id)));
      acknowledgeItems(ids);
    },
  });

  const currentModeConfig = getModeConfig(gameMode);
  const currentPlayer     = isCampaign
    ? players.find(p => String(p.id) === String(currentCampaignPlayerId))
    : players[currentPlayerIndex];
  // Absent players pushed to the bottom of the GM view
  const displayedPlayers = (viewMode === 'current' && currentPlayer ? [currentPlayer] : players)
    .slice()
    .sort((a, b) => {
      if (a.isAbsent === b.isAbsent) return 0;
      return a.isAbsent ? 1 : -1;
    });
  const activeTurnLabel   = isCampaign && currentCampaignNPCId
    ? `👾 ${getNPCById(currentCampaignNPCId)?.name || 'NPC'}'s Turn`
    : currentPlayer ? currentPlayer.playerName : null;

  // ── Drag handlers ─────────────────────────────────────────────────────────
  const handleDragStart = (e, i)  => { setDraggedIndex(i); e.dataTransfer.effectAllowed = 'move'; };
  const handleDragOver  = (e)     => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; };
  const handleDrop      = (e, di) => { e.preventDefault(); if (draggedIndex === null || draggedIndex === di) return; reorderPlayers(draggedIndex, di); setDraggedIndex(null); };
  const handleDragEnd   = ()      => setDraggedIndex(null);

  // ── Save / Load ───────────────────────────────────────────────────────────
  const saveGameToFile = () => {
    const state = readCampaignSave({ ...campaignState, savedAt: new Date().toISOString() });
    const blob  = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url   = URL.createObjectURL(blob);
    const a     = document.createElement('a');
    a.href = url; a.download = `battle-tracker-${new Date().toISOString().split('T')[0]}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  const loadGameFromFile = () => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json';
    input.onchange = (e) => {
      const file = e.target.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const state = parseCampaignFile(ev.target.result);
          // In offline mode, clear all session-specific flags — absent/manual/left only apply in live multiplayer
          if (!isMultiplayer && state.players) {
            state.players = state.players.map(p => ({ ...p, isAbsent: false, isManual: false, isLeft: false }));
          }
          restoreCampaign(state);
          addLog(`Game loaded from ${file.name}`, 'system');
          alert('Game loaded successfully!');
        } catch (err) { alert(err.message); }
      };
      reader.onerror = () => alert('The save file could not be read.');
      reader.readAsText(file);
    };
    input.click();
  };

  // ── Kick player (GM action) ─────────────────────────────────────────────────
  const handleKick = async (playerId, mode) => {
    const player = players.find(p => String(p.id) === String(playerId));
    if (!player) return;
    if (mode === 'absent') {
      updatePlayer(playerId, { isAbsent: true, isManual: true, isLeft: false });
      addLog(`😴 ${player.playerName} was marked absent by GM`, 'system');
    } else if (mode === 'left') {
      updatePlayer(playerId, { isAbsent: true, isLeft: true, isManual: false });
      addLog(`🚪 ${player.playerName} was kicked — slot available for rejoin`, 'system');
      if (isMultiplayer && lobbyCode && player.uid) {
        try { await markPlayerLeft(lobbyCode, player.uid, player.playerName); } catch (err) { console.warn('Could not persist this change:', err); }
      }
    }
  };

  const handleGlobalItem = (srcPlayer, item) => {
    const ef = item.effect;
    const dmgPerRound = ef.damagePerRound ?? ef.value ?? 2;
    const duration = ef.duration ?? 2;
    const consume = () => {
      const freshSrc = players.find(p => String(p.id) === String(srcPlayer.id));
      if (!freshSrc) return;
      const uses = item.effect?.uses ?? 1;
      const remaining = item.effect?.usesRemaining ?? uses;
      if (uses !== 0) {
        const inventory = remaining <= 1 ? freshSrc.inventory.filter(it => it.id !== item.id)
          : freshSrc.inventory.map(it => it.id === item.id ? { ...it, effect: { ...it.effect, usesRemaining: remaining - 1 } } : it);
        updatePlayer(srcPlayer.id, { inventory });
      }
      setLastItemPlayed({ item, sourcePlayerId: srcPlayer.id });
    };
    if (ef?.type === 'npcPlague') {
      // Poison all active NPCs
      const poisonEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false, sourcePlayerId: srcPlayer.id };
      setNpcs(prev => prev.map(n => n.active && !n.isDead ? { ...n, statusEffects: [...(n.statusEffects || []), poisonEntry] } : n));
      consume();
      addLog(`☠️ ${srcPlayer.playerName} unleashed NPC Plague! All active NPCs are poisoned (${dmgPerRound}hp×${duration}r).`, 'items');
    } else if (ef?.type === 'playerPlague') {
      // Poison all enemy players' units
      const poisonEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false, sourcePlayerId: srcPlayer.id };
      players.forEach(p => {
        if (String(p.id) === String(srcPlayer.id)) return;
        const newCmdStats = { ...p.commanderStats, statusEffects: [...(p.commanderStats.statusEffects || []), poisonEntry] };
        const newSubs = (p.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), poisonEntry] } : u);
        updatePlayer(p.id, { commanderStats: newCmdStats, subUnits: newSubs });
      });
      consume();
      addLog(`☠️ ${srcPlayer.playerName} unleashed Player Plague! All enemy units are poisoned (${dmgPerRound}hp×${duration}r).`, 'items');
    } else if (ef?.type === 'crownsFavor') {
      const buffDuration = ef.duration || 1;
      const buffEntry = { type: 'attackBuff', value: 1, duration: buffDuration, permanent: false };
      const freshSrc = players.find(p => String(p.id) === String(srcPlayer.id));
      if (freshSrc) {
        const newCmdStats = { ...freshSrc.commanderStats, statusEffects: [...(freshSrc.commanderStats.statusEffects || []), buffEntry] };
        const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), buffEntry] } : u);
        updatePlayer(freshSrc.id, { commanderStats: newCmdStats, subUnits: newSubs });
      }
      consume();
      addLog(`👑 Crown's Favor! ${srcPlayer.playerName}'s faction gains +1 to all rolls for ${buffDuration} round(s).`, 'items');
    } else if (ef?.type === 'mirror') {
      // Mirror — re-fire the last item played
      if (!lastItemPlayed) {
        addLog(`🪞 Mirror failed — no item has been played yet.`, 'items');
        return;
      }
      const { item: mirroredItem } = lastItemPlayed;
      const mef = mirroredItem.effect;
      if (mef?.type === 'mirror' || mef?.type === 'nullify') {
        addLog(`🪞 Mirror cannot copy Mirror or Nullify.`, 'items');
        return;
      }
      // For enemy-targeted items, open enemy picker with mirrored item
      const enemyTargetTypes = ['poisonVial','stunGrenade','attackDebuffItem','defenseDebuffItem','marked'];
      const globalTypes = ['npcPlague','playerPlague','crownsFavor'];
      const selfTypes = ['cleanse','fullCleanse','shieldWall','counterStrike','resurrect'];
      if (enemyTargetTypes.includes(mef?.type)) {
        setEnemyItemModal({ sourcePlayer: srcPlayer, item: { ...mirroredItem, id: `mirror_${Date.now()}` }, isMirror: true, originalItemId: item.id, mirrorSourcePlayerId: srcPlayer.id }); setEnemyTargetMode(null);
        const freshSrc2 = players.find(p => String(p.id) === String(srcPlayer.id));
        if (freshSrc2) updatePlayer(srcPlayer.id, { inventory: (freshSrc2.inventory || []).filter(it => it.id !== item.id) });
      } else if (globalTypes.includes(mef?.type)) {
        // Re-apply the global effect for the mirror user
        const mDmgPerRound = mef.damagePerRound ?? mef.value ?? 2;
        const mDuration = mef.duration || 3;
        const poisonEntry = { type: 'poison', value: mDmgPerRound, duration: mDuration, permanent: false, sourcePlayerId: srcPlayer.id };
        if (mef.type === 'npcPlague') {
          setNpcs(prev => prev.map(n => n.active && !n.isDead ? { ...n, statusEffects: [...(n.statusEffects || []), poisonEntry] } : n));
          addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — all active NPCs poisoned (${mDmgPerRound}hp×${mDuration}r)!`, 'items');
        } else if (mef.type === 'playerPlague') {
          players.forEach(p => {
            if (String(p.id) === String(srcPlayer.id)) return;
            const newCmdStats = { ...p.commanderStats, statusEffects: [...(p.commanderStats.statusEffects || []), poisonEntry] };
            const newSubs = (p.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), poisonEntry] } : u);
            updatePlayer(p.id, { commanderStats: newCmdStats, subUnits: newSubs });
          });
          addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — all enemy units poisoned (${mDmgPerRound}hp×${mDuration}r)!`, 'items');
        } else if (mef.type === 'crownsFavor') {
          const mBufDur = mef.duration || 1;
          const buffEntry = { type: 'attackBuff', value: 1, duration: mBufDur, permanent: false };
          const freshSrc = players.find(p => String(p.id) === String(srcPlayer.id));
          if (freshSrc) {
            const newCmd = { ...freshSrc.commanderStats, statusEffects: [...(freshSrc.commanderStats.statusEffects || []), buffEntry] };
            const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), buffEntry] } : u);
            updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
          }
          addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — faction gains +1 to all rolls for ${mBufDur} round(s)!`, 'items');
        }
        consume();
      } else if (selfTypes.includes(mef?.type)) {
        // Self-targeted items — apply to the mirror user's own units
        const freshSrc = players.find(p => String(p.id) === String(srcPlayer.id));
        if (freshSrc) {
          const mDuration2 = mef.duration || 1;
          const addEffect = (effects, entry) => [...(effects || []), entry];
          if (mef.type === 'shieldWall') {
            const entry = { type: 'shieldWall', shieldedPlayerId: srcPlayer.id, duration: mDuration2, permanent: false };
            const newCmd = { ...freshSrc.commanderStats, statusEffects: addEffect(freshSrc.commanderStats.statusEffects, entry) };
            const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: addEffect(u.statusEffects, entry) } : u);
            updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
            addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — Shield Wall active!`, 'items');
          } else if (mef.type === 'counterStrike') {
            const entry = { type: 'counterStrike', duration: mDuration2, permanent: false };
            const newCmd = { ...freshSrc.commanderStats, statusEffects: addEffect(freshSrc.commanderStats.statusEffects, entry) };
            const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: addEffect(u.statusEffects, entry) } : u);
            updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
            addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — Counter Strike active!`, 'items');
          } else {
            // cleanse, fullCleanse, resurrect — open the unit picker for the mirror user
            addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}" — select a unit.`, 'items');
          }
        }
        consume();
      } else {
        consume();
        addLog(`🪞 ${srcPlayer.playerName} mirrored "${mirroredItem.name}"!`, 'items');
      }
    }
  };

  const handleNewSession = () => {
    if (!window.confirm('Start New Session?\n\nPlayer + NPC HP and revives reset. Timers and tokens cleared. Loot and chests are preserved.')) return;
    // Archive NPCs and chests from this session before resetting
    const sessionLabel = `Session ${new Date().toLocaleDateString()}`;
    archiveNPCsRef.current?.(sessionLabel);
    startNewSession(resetAllNPCs);
    setTableAttack(null);
    campaign.setCampaignTurnIndex(0, null);
    campaign.setNpcsWhoActedThisRound([]);
    campaign.setLastAggressors({});
    setLastItemPlayed(null);
    setDeathQueue([]);
    vp.resetLiveVPTrackers();
    vp.setAwardShowcase(null);
    vp.setVpCeremonyActive(false);
    vp.setVpCeremonyFinished(false);
    vp.setVpCeremonySession('');
    tokens.resetAllTokens();
    roundTimers.resetAllTimers();
  };

  const handleEndSessionFromFileUI = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = (e) => {
      const file = e.target.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const state = parseCampaignFile(ev.target.result);
          vp.handleEndSessionFromFile(state, file.name);
        } catch (err) { alert(err.message); }
      };
      reader.onerror = () => alert('The save file could not be read.');
      reader.readAsText(file);
    };
    inp.click();
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div style={styles.container}>

      {isMultiplayer && <div style={{ color: colors.textSecondary, fontFamily: fonts.body, marginBottom: '0.5rem' }}>
        <span role="status">{sync.status}</span>{' '}
        {sync.canExport && <button onClick={saveGameToFile}>Export draft</button>}
        {sync.conflict && <button onClick={sync.useServerCopy}>Use server copy</button>}
        {sync.canRetry && <button type="button" onClick={sync.retry}>Retry save</button>}
        {registrations.filter(reg => {
          const existing = players.find(p => p.uid === reg.uid);
          return !existing || (existing.isAbsent && reg.admissionId && reg.admissionId !== existing.admissionId);
        }).map(reg => <div key={reg.uid}>
          {reg.playerName || reg.commanderName} is waiting to join.{' '}
          <button type="button" onClick={() => {
            const existing = players.find(p => p.uid === reg.uid);
            const roster = existing ? players.map(p => p === existing
              ? { ...p, admissionId: reg.admissionId, isAbsent: false, isLeft: false, isManual: false } : p)
              : appendLobbyPlayer(players, reg, gameMode, customModeSettings);
            setPlayers(roster);
            if (currentCampaignTurn) {
              const index = campaign.buildTurnOrder(roster).findIndex(t => t.type === currentCampaignTurn.type && t.id === currentCampaignTurn.id);
              if (index >= 0) campaign.setCampaignTurnIndex(index, currentCampaignTurn);
            }
          }}>Admit player</button>
        </div>)}
      </div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.55rem' }}>
        {hydrated && <TableDisplayControl state={campaignState} attack={tableAttack} />}
      </div>
      {/* Header */}
      <div style={styles.header}>
        {/* Left: Round + Mode */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexShrink: 0 }}>
          <div style={styles.roundDisplay}>
            <div style={styles.roundLabel}>ROUND</div>
            <div style={styles.roundNumber}>{currentRound}</div>
          </div>
          <div style={{ ...styles.modeDisplay, cursor: 'default' }}>
            <span style={styles.modeIcon}>{currentModeConfig.icon}</span>
            <span style={styles.modeText}>{currentModeConfig.name}</span>
          </div>
        </div>

        {/* Center: Active player */}
        <div style={{ flex: 1, display: 'flex', justifyContent: 'center' }}>
          {activeTurnLabel && (
            <div style={styles.currentPlayerDisplay}>
              <div style={styles.currentPlayerLabel}>{isCampaign && currentCampaignNPCId ? 'NPC TURN' : 'ACTIVE PLAYER'}</div>
              <div style={{ ...styles.currentPlayerName, color: isCampaign && currentCampaignNPCId ? '#fca5a5' : '#a78bfa' }}>{activeTurnLabel}</div>
            </div>
          )}
        </div>

        {/* Right: Stats, Focus/All, End Turn */}
        <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexShrink: 0 }}>
          <button onClick={() => setShowStats(true)} style={styles.statsBtn}>📊 STATS</button>
          <button onClick={() => setViewMode(v => v === 'all' ? 'current' : 'all')} style={styles.viewModeBtn} disabled={!currentPlayer}>{viewMode === 'all' ? '👤 FOCUS' : '👥 ALL'}</button>
          <button onClick={() => {
            if (!gameStarted) { startGame(); campaign.setCampaignTurnIndex(0); }
            else { isCampaign ? campaign.endCampaignTurn() : endTurn(); }
          }} style={styles.endTurnBtn}>
            {!gameStarted ? '▶️ START GAME' : (() => {
              if (isCampaign) {
                const allActed = campaignTurnOrder.filter(e => e.type === 'player').every(e => playersWhoActedThisRound.includes(e.id));
                return allActed ? '🔄 END ROUND' : '➡️ END TURN';
              }
              const alive = players.filter(p => p.commanderStats.hp > 0);
              const acted = alive.filter(p => playersWhoActedThisRound.includes(p.id));
              return (currentPlayer && acted.length === alive.length - 1) ? '🔄 END ROUND' : '➡️ END TURN';
            })()}
          </button>
        </div>
      </div>

      {/* Log panel — desktop only */}
      {!isMobile && (
        <div style={{ marginBottom: '1rem' }}>
          <LogPanel battleLog={combatLog} onClearLog={clearLog} />
        </div>
      )}

      {/* Main content */}
      <div style={{ display: 'flex', gap: '1rem', alignItems: 'flex-start', paddingBottom: isMobile ? '5.5rem' : 0 }}>

        {/* Campaign sidebar nav */}
        {isCampaign && (
          <DMSidebar
            activePanel={activePanel}
            setActivePanel={setActivePanel}
            activeNPCsCount={activeNPCs.length}
            unopenedChestCount={chests.filter(c => !c.isOpened).length}
            activeTimersCount={roundTimers.timers.length}
          />
        )}

        {/* Campaign turn order sidebar */}
        {isCampaign && viewMode === 'current' && activePanel === 'players' && (
          <div style={{ ...styles.sidebar, top: 0 }}>
            <h3 style={styles.sidebarTitle}>⚔️ TURN ORDER</h3>
            {campaignTurnOrder.map((entry, index) => {
              const isPlayer    = entry.type === 'player';
              const isNonReb    = entry.type === 'npc' && entry.isRebuttal === false;
              const isRebuttal  = entry.type === 'npc' && entry.isRebuttal !== false;
              const isCurr      = index === campaign.campaignTurnIndex;
              const entity      = isPlayer ? players.find(p => p.id === entry.id) : getNPCById(entry.id);
              if (!entity) return null;
              const hasActed    = isPlayer ? playersWhoActedThisRound.includes(entity.id) : false;

              if (isRebuttal) {
                return (
                  <div key={`npc-reb-${entry.id}`} style={{ ...styles.sidebarPlayer, background: 'rgba(239,68,68,0.05)', borderLeft: '4px solid rgba(239,68,68,0.3)', opacity: 0.75 }}>
                    <div style={styles.sidebarPlayerHeader}>
                      <span style={{ ...styles.sidebarPlayerName, color: colors.textSecondary, fontSize: '0.72rem' }}>👾 {entity.name}</span>
                      <span style={{ color: colors.textFaint, fontSize: '0.6rem' }}>⚔️ retaliate</span>
                    </div>
                    <div style={{ ...styles.sidebarPlayerInfo, color: colors.textFaint }}>{entity.hp}/{entity.maxHp}hp • 🛡️{entity.armor}+</div>
                  </div>
                );
              }

              if (isNonReb) {
                return (
                  <div key={`npc-nr-${entry.id}`} style={{ ...styles.sidebarPlayer, background: isCurr ? 'linear-gradient(135deg,rgba(239,68,68,0.2),rgba(185,28,28,0.2))' : 'rgba(239,68,68,0.05)', borderLeft: `4px solid ${isCurr ? '#f87171' : 'rgba(239,68,68,0.35)'}` }}>
                    <div style={styles.sidebarPlayerHeader}>
                      <span style={{ ...styles.sidebarPlayerName, color: isCurr ? '#fca5a5' : colors.textSecondary, fontSize: '0.75rem' }}>👾 {entity.name}</span>
                      {isCurr && <span style={{ color: '#f87171' }}>▶</span>}
                    </div>
                    <div style={{ ...styles.sidebarPlayerInfo, color: colors.textFaint }}>{entity.hp}/{entity.maxHp}hp • 🛡️{entity.armor}+</div>
                  </div>
                );
              }

              return (
                <div key={entry.id} style={{ ...styles.sidebarPlayer, background: isCurr ? 'linear-gradient(135deg,rgba(139,92,246,0.2),rgba(99,102,241,0.2))' : hasActed ? 'rgba(34,197,94,0.1)' : 'rgba(255,255,255,0.03)', borderLeft: isCurr ? `4px solid ${entity.playerColor||'#8b5cf6'}` : hasActed ? '4px solid #22c55e' : '4px solid transparent' }}>
                  <div style={styles.sidebarPlayerHeader}>
                    <span style={{ ...styles.sidebarPlayerName, color: isCurr ? (entity.playerColor||'#8b5cf6') : '#d4af37' }}>{entity.playerName}</span>
                    {isCurr && <span style={{ color: entity.playerColor||'#8b5cf6' }}>▶</span>}
                    {!isCurr && hasActed && <span style={{ color: '#22c55e' }}>✓</span>}
                  </div>
                  <div style={styles.sidebarPlayerInfo}>{entity.commanderStats.customName||entity.commander} • {entity.commanderStats.hp}/{entity.commanderStats.maxHp}hp</div>
                </div>
              );
            })}
          </div>
        )}

        {/* Panel content */}
        <div style={{ flex: 1, minWidth: 0 }}>

          {/* Players */}
          {(!isCampaign || activePanel === 'players') && viewMode !== 'current' && (
            <div style={styles.addPlayerSection}>
              <button onClick={addPlayer} style={styles.addPlayerBtn}>+ ADD PLAYER</button>
            </div>
          )}

          {/* Non-rebuttal NPC turn — show enlarged NPC card in focus mode */}
          {isCampaign && viewMode === 'current' && activePanel === 'players' && currentNonRebuttalNPC && (
            <div style={{ padding: '0.5rem', maxWidth: '640px', margin: '0 auto', width: '100%' }}>
              <div style={{ textAlign: 'center', marginBottom: '0.75rem' }}>
                <span style={{ color: '#f87171', fontWeight: '900', fontSize: '0.75rem', letterSpacing: '0.15em', textTransform: 'uppercase', fontFamily: fonts.display }}>
                  👾 NPC TURN — {currentNonRebuttalNPC.name}
                </span>
              </div>
              <NPCCard
                npc={currentNonRebuttalNPC}
                isCurrentTurn={true}
                hasActedThisRound={campaign.npcsWhoActedThisRound?.includes(currentNonRebuttalNPC.id)}
                onActivate={(id) => campaign.handleActivateNPC(id)}
                onDeactivate={(id) => deactivateNPC(id)}
                onEdit={() => {}}
                onRemove={() => {}}
                onHPChange={(id, hp) => { setNPCHP(id, hp); }}
                onTriggerPhase={(id) => triggerNextPhase(id)}
                onTriggerEvolution={(id) => triggerNextEvolution(id)}
                onOpenNPCAttack={(npcId, attackIndex, opts) => campaign.openNPCAttack(npcId, attackIndex, opts)}
                onSpawnAttack={(attack, parentName) => setSpawnModal({ attack, parentNPCName: parentName })}
                onIncrementAttack={(npcId, reset) => campaign.handleIncrementAttack(npcId, reset)}
                players={players}
                onDropLoot={(npc) => loot.setDeathLootModal({ ...npc, lootTable: npc.lootTable })}
                getTimersForNPC={roundTimers.getTimersForNPC || (() => [])}
                onUpdateNPC={(id, updates) => setNpcs(prev => prev.map(n => n.id === id ? { ...n, ...updates } : n))}
                onDuplicate={() => {}}
              />
            </div>
          )}

          {(!isCampaign || activePanel === 'players') && !(isCampaign && viewMode === 'current' && currentNonRebuttalNPC) && (
            isMobile ? (
              <div style={{ width: '100%' }}>
                {/* Lobby code above carousel — mobile only */}
                {isMultiplayer && lobbyCode && (
                  <div style={{ textAlign: 'center', marginBottom: '0.75rem' }}>
                    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', padding: '0.35rem 1rem', background: 'rgba(201,169,97,0.08)', border: '1px solid rgba(201,169,97,0.25)', borderRadius: '8px' }}>
                      <span style={{ color: colors.textFaint, fontSize: '0.5rem', fontWeight: '800', letterSpacing: '0.12em', textTransform: 'uppercase' }}>Lobby</span>
                      <span style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1rem', letterSpacing: '0.12em' }}>{lobbyCode}</span>
                    </div>
                  </div>
                )}
                {displayedPlayers.length > 1 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                    <button onClick={() => setCarouselIndex(i => Math.max(0, i - 1))} disabled={carouselIndex === 0} style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px', color: carouselIndex === 0 ? 'rgba(255,255,255,0.2)' : '#fff', fontSize: '1.2rem', padding: '0.3rem 0.9rem', cursor: carouselIndex === 0 ? 'default' : 'pointer', fontFamily: fonts.body }}>‹</button>
                    <span style={{ color: 'rgba(255,255,255,0.45)', fontSize: '0.72rem', fontWeight: '700' }}>{carouselIndex + 1} / {displayedPlayers.length}</span>
                    <button onClick={() => setCarouselIndex(i => Math.min(displayedPlayers.length - 1, i + 1))} disabled={carouselIndex === displayedPlayers.length - 1} style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px', color: carouselIndex === displayedPlayers.length - 1 ? 'rgba(255,255,255,0.2)' : '#fff', fontSize: '1.2rem', padding: '0.3rem 0.9rem', cursor: carouselIndex === displayedPlayers.length - 1 ? 'default' : 'pointer', fontFamily: fonts.body }}>›</button>
                  </div>
                )}
                {displayedPlayers.length > 1 && (
                  <div style={{ display: 'flex', justifyContent: 'center', gap: '0.35rem', marginBottom: '0.6rem' }}>
                    {displayedPlayers.map((_, di) => (
                      <div key={di} onClick={() => setCarouselIndex(di)} style={{ width: di === carouselIndex ? '18px' : '7px', height: '7px', borderRadius: '20px', background: di === carouselIndex ? '#8b5cf6' : 'rgba(255,255,255,0.2)', cursor: 'pointer', transition: 'all 0.2s' }} />
                    ))}
                  </div>
                )}
                {(() => {
                  const player = displayedPlayers[Math.min(carouselIndex, displayedPlayers.length - 1)];
                  if (!player) return null;
                  const actualIndex = players.findIndex(p => String(p.id) === String(player.id));
                  const isThisTurn  = isCampaign ? String(player.id) === String(currentCampaignPlayerId) : actualIndex === currentPlayerIndex;
                  return (
                    <div key={player.id} style={{ width: '100%' }}>
                      <PlayerCard
                        player={player}
                        onUpdate={updatePlayer}
                        onRemove={removePlayer}
                        onKick={isMultiplayer ? handleKick : undefined}
                        onToggleSquad={toggleSquad}
                        onOpenCalculator={(attackerId, action, unitType) => { openCalculator(attackerId, action, unitType); }}
                        onUseRevive={useRevive}
                        onOpenSquadRevive={id => setSquadRevivePlayerId(id)}
                        onCommanderDied={(p) => tokens.createToken(p, (p.commanderStats?.revives || 0) > 0)}
                        allPlayers={players}
                        isCurrentTurn={isThisTurn}
                        hasActedThisRound={playersWhoActedThisRound.includes(player.id)}
                        onOpenDestroyModal={(attackerPlayer, attackerItem) => loot.setDestroyModal({ attackerPlayer, attackerItem: attackerItem || null, targetPlayer: null, targetUnitType: null, allPlayers: players })}
                        onOpenHandOff={(srcPlayer, srcUnitType, item) => loot.openHandOff(srcPlayer, srcUnitType, item)}
                        isDM={true}
                        getTokenForPlayer={tokens.getTokenForPlayer}
                        isFocusMode={viewMode === 'current'}
                        onUseItemOnEnemy={(srcPlayer, item) => { setEnemyItemModal({ sourcePlayer: srcPlayer, item, isMirror: false }); setEnemyTargetMode(null); }}
                        onTrackLastItem={(srcPlayer, item) => setLastItemPlayed({ item, sourcePlayerId: srcPlayer.id })}
                        onNullifyLastEffect={(playerId) => {
                          const p = players.find(pl => String(pl.id) === String(playerId));
                          if (!p) return;
                          const lastEf = lastItemPlayed?.item?.effect;
                          const effectTypeToRemove = lastEf ? { poisonVial: 'poison', npcPlague: 'poison', playerPlague: 'poison', stunGrenade: 'stun', attackDebuffItem: 'attackDebuff', defenseDebuffItem: 'defenseDebuff', marked: 'marked', shieldWall: 'shieldWall', counterStrike: 'counterStrike', attackBonus: 'attackBuff', crownsFavor: 'attackBuff', defenseBonus: 'defenseBuff' }[lastEf.type] : null;
                          const removeEffect = (effects) => { if (effectTypeToRemove) { const idx = [...effects].reverse().findIndex(ef => ef.type === effectTypeToRemove); if (idx !== -1) { const ri = effects.length - 1 - idx; return effects.filter((_, i) => i !== ri); } } return effects.length > 0 ? effects.slice(0, -1) : []; };
                          updatePlayer(playerId, { commanderStats: { ...p.commanderStats, statusEffects: removeEffect(p.commanderStats.statusEffects || []) }, subUnits: (p.subUnits || []).map(u => ({ ...u, statusEffects: removeEffect(u.statusEffects || []) })) });
                          addLog('🚫 ' + p.playerName + ' used Nullify — ' + (effectTypeToRemove ? lastItemPlayed.item.name : 'last effect') + ' removed from all units!', 'items');
                        }}
                        onUseGlobalItem={handleGlobalItem}
                      />
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div style={{ display: players.length === 0 ? 'block' : 'grid', gridTemplateColumns: players.length === 1 ? '1fr' : viewMode === 'current' ? '1fr' : '48% 48%', gap: '1%', padding: '0 0.5%', maxWidth: players.length === 1 ? '50%' : '100%', margin: players.length === 1 ? '0 auto' : '0' }}>
              {players.length === 0 && (
                <div style={{ textAlign: 'center', padding: '4rem 2rem', color: colors.textFaint }}>
                  <div style={{ fontSize: '3rem', marginBottom: '1rem' }}>⚔️</div>
                  <div style={{ fontWeight: '700', fontSize: '1.1rem', marginBottom: '0.5rem', color: colors.textMuted }}>No players yet</div>
                  <div style={{ fontSize: '0.85rem' }}>Click ADD PLAYER to bring combatants into the battle.</div>
                </div>
              )}
              {displayedPlayers.map(player => {
                const actualIndex    = players.findIndex(p => String(p.id) === String(player.id));
                const isBeingDragged = draggedIndex === actualIndex;
                const isThisTurn     = isCampaign ? String(player.id) === String(currentCampaignPlayerId) : actualIndex === currentPlayerIndex;
                return (
                  <div key={player.id} draggable={viewMode==='all'} onDragStart={e => viewMode==='all'&&handleDragStart(e,actualIndex)} onDragOver={viewMode==='all'?handleDragOver:undefined} onDrop={e => viewMode==='all'&&handleDrop(e,actualIndex)} onDragEnd={viewMode==='all'?handleDragEnd:undefined} style={{ opacity: isBeingDragged?0.5:1, cursor: viewMode==='all'?'grab':'default', transition: 'opacity 0.2s' }}>
                    <PlayerCard
                      player={player}
                      onUpdate={updatePlayer}
                      onRemove={removePlayer}
                      onKick={isMultiplayer ? handleKick : undefined}
                      onToggleSquad={toggleSquad}
                      onOpenCalculator={(attackerId, action, unitType) => {
                        openCalculator(attackerId, action, unitType);
                      }}
                      onUseRevive={useRevive}
                      onOpenSquadRevive={id => setSquadRevivePlayerId(id)}
                      onCommanderDied={(p) => tokens.createToken(p, (p.commanderStats?.revives || 0) > 0)}
                      allPlayers={players}
                      isCurrentTurn={isThisTurn}
                      hasActedThisRound={playersWhoActedThisRound.includes(player.id)}
                      onOpenDestroyModal={(attackerPlayer, attackerItem) => loot.setDestroyModal({ attackerPlayer, attackerItem: attackerItem || null, targetPlayer: null, targetUnitType: null, allPlayers: players })}
                      onOpenHandOff={(srcPlayer, srcUnitType, item) => loot.openHandOff(srcPlayer, srcUnitType, item)}
                      isDM={true}
                      getTimersForPlayerUnit={roundTimers.getTimersForPlayerUnit}
                      getTokenForPlayer={tokens.getTokenForPlayer}
                      isFocusMode={viewMode === 'current'}
                      onUseItemOnEnemy={(srcPlayer, item) => { setEnemyItemModal({ sourcePlayer: srcPlayer, item, isMirror: false }); setEnemyTargetMode(null); }}
                      onTrackLastItem={(srcPlayer, item) => setLastItemPlayed({ item, sourcePlayerId: srcPlayer.id })}
                      onNullifyLastEffect={(playerId) => {
                        const p = players.find(pl => String(pl.id) === String(playerId));
                        if (!p) return;
                        // Find the effect type from the last item played
                        const lastEf = lastItemPlayed?.item?.effect;
                        const effectTypeToRemove = lastEf ? {
                          poisonVial: 'poison', npcPlague: 'poison', playerPlague: 'poison',
                          stunGrenade: 'stun', attackDebuffItem: 'attackDebuff',
                          defenseDebuffItem: 'defenseDebuff', marked: 'marked',
                          shieldWall: 'shieldWall', counterStrike: 'counterStrike',
                          attackBonus: 'attackBuff', crownsFavor: 'attackBuff',
                          defenseBonus: 'defenseBuff',
                        }[lastEf.type] : null;
                        const removeEffect = (effects) => {
                          if (effectTypeToRemove) {
                            // Remove the most recent instance of that specific effect type
                            const idx = [...effects].reverse().findIndex(ef => ef.type === effectTypeToRemove);
                            if (idx !== -1) {
                              const realIdx = effects.length - 1 - idx;
                              return effects.filter((_, i) => i !== realIdx);
                            }
                          }
                          // Fallback: remove last effect
                          return effects.length > 0 ? effects.slice(0, -1) : [];
                        };
                        const newCmdStats = { ...p.commanderStats, statusEffects: removeEffect(p.commanderStats.statusEffects || []) };
                        const newSubs = (p.subUnits || []).map(u => ({ ...u, statusEffects: removeEffect(u.statusEffects || []) }));
                        updatePlayer(playerId, { commanderStats: newCmdStats, subUnits: newSubs });
                        const label = effectTypeToRemove ? lastItemPlayed.item.name : 'last effect';
                        addLog('🚫 ' + p.playerName + ' used Nullify — ' + label + ' removed from all units!', 'items');
                      }}
                      onUseGlobalItem={handleGlobalItem}
                    />
                  </div>
                );
              })}
            </div>
            )
          )}

          {isCampaign && activePanel === 'dm' && (
            <DMPanel
              npcs={npcs} activeNPCs={activeNPCs} inactiveNPCs={inactiveNPCs} deadNPCs={deadNPCs}
              showNPCCreator={showNPCCreator} editingNPCId={editingNPCId}
              blankNPC={blankNPC} blankAttack={blankAttack} blankPhase={blankPhase}
              openCreator={openCreator} closeCreator={closeCreator}
              saveNPC={saveNPC} removeNPC={removeNPC}
              activateNPC={campaign.handleActivateNPC}
              deactivateNPC={deactivateNPC}
              onHPChange={setNPCHP}
              onTriggerPhase={triggerNextPhase}
              onTriggerEvolution={triggerNextEvolution}
              currentRound={currentRound}
              onOpenNPCAttack={campaign.openNPCAttack}
              onOpenNPCSquadAttack={campaign.openNPCSquadAttack}
              onSpawnAttack={(attack, npcName) => setSpawnModal({ attack, parentNPCName: npcName })}
              getNPCById={getNPCById}
              currentTurnId={currentCampaignNPCId}
              onIncrementAttack={campaign.handleIncrementAttack}
              npcsWhoActedThisRound={campaign.npcsWhoActedThisRound}
              players={players}
              onDropLoot={loot.handleDropLoot}
              lootPool={lootPool}
              getTimersForNPC={roundTimers.getTimersForNPC}
              onUpdateNPC={(npcId, updates) => setNpcs(prev => prev.map(n => n.id === npcId ? { ...n, ...updates } : n))}
              onDuplicateNPC={duplicateNPC}
            />
          )}

          {/* ── Session NPC Archive — own div, sibling to DMPanel, no stacking conflicts ── */}
          {isCampaign && activePanel === 'dm' && pastSessionNPCs.length > 0 && (
            <div style={{ width: '100%', marginTop: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ color: colors.textMuted, fontSize: '0.65rem', fontWeight: '800', letterSpacing: '0.15em', textTransform: 'uppercase', marginBottom: '0.25rem' }}>📅 Past Sessions</div>
              {[...pastSessionNPCs].reverse().map((session, si, arr) => (
                <SessionArchiveEntry key={si} session={session}
                  onDelete={() => setPastSessionNPCs(prev => prev.filter((_, i) => i !== (arr.length - 1 - si)))}
                />
              ))}
            </div>
          )}

          {isCampaign && activePanel === 'loot' && (
            <LootPanel players={players} lootPool={lootPool} setLootPool={setLootPool} onGiveItem={loot.handleDropLoot} />
          )}

          {isCampaign && activePanel === 'chests' && (
            <ChestPanel players={players} lootPool={lootPool} chests={chests} setChests={setChests} onGiveLoot={loot.handleChestLoot} onConsumeKey={(playerId, newInventory) => updatePlayer(playerId, { inventory: newInventory })} />
          )}

          {/* ── Session Chest Archive ── */}
          {isCampaign && activePanel === 'chests' && pastSessionChests.length > 0 && (
            <div style={{ width: '100%', marginTop: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ color: colors.textMuted, fontSize: '0.65rem', fontWeight: '800', letterSpacing: '0.15em', textTransform: 'uppercase', marginBottom: '0.25rem' }}>
                📅 Past Sessions
              </div>
              {[...pastSessionChests].reverse().map((session, si, arr) => (
                <SessionChestArchiveEntry key={si} session={session}
                  onDelete={() => setPastSessionChests(prev => prev.filter((_, i) => i !== (arr.length - 1 - si)))}
                />
              ))}
            </div>
          )}

          {isCampaign && activePanel === 'vp' && (
            <VictoryPanel players={players} vpStats={vp.vpStats} onAwardPoints={vp.awardVPPoints} onDeleteSession={vp.deleteSession} onUpdateVpStats={vp.saveVpStats} onClearTrackers={vp.resetLiveVPTrackers} isMobile={isMobile} />
          )}

          {isCampaign && activePanel === 'tools' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              <DMToolsPanel
                players={players}
                npcs={activeNPCs}
                currentRound={currentRound}
                updatePlayer={updatePlayer}
                setNpcs={setNpcs}
                addLog={addLog}
                dmNotes={dmNotes}
                setDmNotes={setDmNotes}
                onSetRound={(n) => {
                  setCurrentRound(n);
                  addLog(`📋 DM set round to ${n}`, 'system');
                }}
                onAdvanceRound={() => {
                  setCurrentRound(prev => prev + 1);
                  addLog(`----- Round ${currentRound + 1} -----`, 'system');
                  if (roundTimers.onRoundAdvance) roundTimers.onRoundAdvance();
                }}
              />
            </div>
          )}


          {isCampaign && activePanel === 'timers' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <CommanderTokenPanel
              tokens={tokens.tokens}
              players={players}
              tokensEnabled={tokens.tokensEnabled}
              setTokensEnabled={tokens.setTokensEnabled}
              onClaim={tokens.claimToken}
              onDelete={tokens.deleteToken}
            />
            <RoundTimerPanel
              timers={roundTimers.timers}
              players={players}
              npcs={npcs}
              onCreateTimer={roundTimers.createTimer}
              onDeleteTimer={roundTimers.deleteTimer}
              onAdjustTimer={roundTimers.adjustTimer}
              onUpdateTimer={roundTimers.updateTimer}
            />
            </div>
          )}
        {/* Settings panel — available on all screen sizes */}
          {isCampaign && activePanel === 'settings' && (() => {
            return (
              <div style={{ padding: '1rem 0.5rem', maxWidth: '480px', margin: '0 auto' }}>

                {/* Lobby code */}
                {isMultiplayer && lobbyCode && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.65rem 0.9rem', background: 'rgba(201,169,97,0.07)', border: '1px solid rgba(201,169,97,0.2)', borderRadius: '10px', marginBottom: '1rem' }}>
                    <span style={{ color: colors.textFaint, fontSize: '0.65rem', fontWeight: '800', letterSpacing: '0.12em', textTransform: 'uppercase' }}>Lobby Code</span>
                    <span style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1rem', letterSpacing: '0.14em' }}>{lobbyCode}</span>
                  </div>
                )}

                {/* Game Settings collapsible */}
                <button
                  onClick={() => setGameSettingsOpen(o => !o)}
                  style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.7rem 0.9rem', background: gameSettingsOpen ? 'rgba(201,169,97,0.08)' : 'rgba(0,0,0,0.3)', border: `1px solid ${gameSettingsOpen ? 'rgba(201,169,97,0.3)' : 'rgba(255,255,255,0.06)'}`, borderRadius: gameSettingsOpen ? '10px 10px 0 0' : '10px', cursor: 'pointer', fontFamily: fonts.body, marginBottom: 0, transition: 'all 0.2s' }}
                >
                  <span style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '0.78rem', letterSpacing: '0.12em', textTransform: 'uppercase' }}>⚙️ Game Settings</span>
                  <span style={{ color: colors.textFaint, fontSize: '0.7rem' }}>{gameSettingsOpen ? '▲' : '▼'}</span>
                </button>

                {gameSettingsOpen && (
                  <div style={{ background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(201,169,97,0.15)', borderTop: 'none', borderRadius: '0 0 10px 10px', padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
                    <button onClick={() => setShowModeSelector(true)} style={settingsBtn('rgba(139,92,246,0.1)', 'rgba(139,92,246,0.35)', '#c4b5fd')}>🎮 Change Game Mode</button>
                    <button onClick={() => vp.setEndSessionModal(true)} style={settingsBtn('rgba(251,191,36,0.1)', 'rgba(251,191,36,0.4)', '#fbbf24')}>🏆 End Session</button>
                    <button onClick={handleNewSession} style={settingsBtn('rgba(139,92,246,0.08)', 'rgba(139,92,246,0.3)', '#c4b5fd')}>🔄 New Session</button>
                    {isMultiplayer && onEndGame && (
                      <button onClick={() => { if (window.confirm('End Game for all players? Everyone will be returned to the home screen.')) onEndGame(); }} style={settingsBtn('rgba(239,68,68,0.1)', 'rgba(239,68,68,0.4)', '#fca5a5')}>🚪 End Game</button>
                    )}
                    <button onClick={saveGameToFile} style={settingsBtn('rgba(34,197,94,0.1)', 'rgba(34,197,94,0.35)', '#86efac')}>💾 Save Game</button>
                    <button onClick={loadGameFromFile} style={settingsBtn('rgba(99,102,241,0.1)', 'rgba(99,102,241,0.35)', '#a5b4fc')}>📂 Load Game</button>
                    {!isMultiplayer && <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.5rem', marginTop: '0.25rem' }}>
                      <button onClick={() => {
                        if (!window.confirm('Hard reset the entire app?\n\nThis will wipe all players, NPCs, loot, sessions, VP history, timers, tokens, and past session archives. This cannot be undone.')) return;
                        const clearEmpty = ['bt_pendingDeathLoot','bt_roundTimers','bt_commanderTokens','bt_npcs','bt_chests','bt_pastSessionNPCs','bt_pastSessionChests'];
                        const clearRemove = ['bt_campaignSave','bt_players','bt_round','bt_log','bt_gameMode','bt_customSettings','bt_playerIndex','bt_gameStarted','bt_lootPool','bt_vpStats','bt_sessionCount','bt_tokensEnabled','bt_archivedLoot'];
                        clearEmpty.forEach(k => { try { storage.setItem(k, '[]'); } catch (err) { console.warn('Could not persist this change:', err); } });
                        clearRemove.forEach(k => { try { storage.removeItem(k); } catch (err) { console.warn('Could not persist this change:', err); } });
                        window.location.reload();
                      }} style={settingsBtn('rgba(239,68,68,0.08)', 'rgba(239,68,68,0.3)', '#fca5a5')}>⚠️ Hard Reset App</button>
                    </div>}
                  </div>
                )}
              </div>
            );
          })()}

        </div>
      </div>

      {/* ── Modals ── */}

      {showCalculator && (() => {
        const attacker = players.find(p => p.id === calculatorData?.attackerId);
        return (
          <Calculator
            data={calculatorData} players={players} npcs={activeNPCs}
            onClose={closeCalculator}
            onProceedToDistribution={(data) => {
              setCalculatorData(data);
              setShowDamageDistribution(true);
              closeCalculatorKeepDistribution();
            }}
            gameMode="campaign"
            firstStrike={attacker?.firstStrike === true}
            onUpdatePlayer={updatePlayer}
            onAddLog={addLog}
            onEndTurn={() => {
              const actor = players.find(p => p.id === calculatorData.attackerId && !p.isAbsent);
              announceAttack(actor?.playerName, calculatorData.action, ['Damage negated']);
              if (calculatorData.requestId) acknowledgeWithSave(calculatorData.requestId);
              if (isCampaign) campaign.endCampaignTurn();
              else endTurn();
            }}
          />
        );
      })()}

      {showDamageDistribution && (
        <DamageDistribution
          calculatorData={calculatorData} players={players} npcs={activeNPCs}
          damageDistribution={damageDistribution}
          onUpdateDistribution={updateDamageDistribution}
          onApply={(distributionOverride) => {
            const calc       = calculatorData;
            const attackerId = calc?.attackerId;

            applyDamage((updatedPlayers, hits, npcHits) => {
              setPlayers(updatedPlayers);
              campaign.handlePlayerAttackNPC(calc);
              if (calc.requestId) acknowledgeWithSave(calc.requestId);
              const attacker = updatedPlayers.find(p => String(p.id) === String(attackerId));
              const impacts = hits.flatMap(hit => {
                const target = updatedPlayers.find(p => p.id === hit.targetId && !p.isAbsent);
                return target && hit.damage ? [unitDisplayLabel(target, hit.unitType) + ' −' + hit.damage + ' HP'] : [];
              });
              for (const { npc, damage } of npcHits) {
                if (npc.active && damage) impacts.push(npc.name + ' −' + damage + ' HP');
              }
              if (attacker && !attacker.isAbsent) announceAttack(attacker.playerName, calc.action, impacts);
              const deaths = [];
              for (const hit of hits) {
                vp.trackVP(hit.sourceId, 'pvpDamage', hit.damage);
                vp.trackVP(hit.targetId, 'damageTaken', hit.damage);
                if (!hit.killed) continue;
                const victim = updatedPlayers.find(p => p.id === hit.targetId);
                const items = victim.inventory.filter(it => it.heldBy === hit.unitType);
                if (items.length) deaths.push({ unitLabel: loot.unitNameByType(victim, hit.unitType),
                  playerName: victim.playerName, items, playerId: victim.id, victimUnitType: hit.unitType,
                  attackerId: updatedPlayers.find(p => String(p.id) === String(hit.sourceId))?.id ?? null,
                  attackerUnitType: hit.sourceUnit });
              }
              if (deaths.length) setDeathQueue(queue => [...queue, ...deaths]);
              if (attacker && (hits.some(h => !h.reflected) || npcHits.some(h => h.damage > 0))) {
                vp.trackVP(attacker.id, 'warmonger', 1);
                if (!vp.firstBloodAwarded) {
                  vp.trackVP(attacker.id, 'firstBlood', 1);
                  vp.setFirstBloodAwarded(true);
                  addLog(`🩸 First Blood! ${attacker.playerName} draws first!`, 'vp');
                }
              }
              for (const { npc, damage } of npcHits) {
                campaign.lastAttackerIdRef.current = attackerId;

                if (damage > 0) {
                  applyDamageToNPC(npc.id, damage, attacker?.playerName, loot.unitNameByType(attacker, calc.attackingUnitType), attackerId);
                  vp.trackVP(attackerId, 'npcDamage', damage);
                }
                if (npc.hp > damage) campaign.openRebuttal(npc.id, attackerId, [calc.attackingUnitType || 'commander']);
              }
            }, distributionOverride, (data) => {
              addLog(`🛡️ The Guy took ${data.damage}hp damage for ${data.playerName}!`, 'combat');
              setGuyCloseCallModal(data);
            });
          }}
          onClose={() => setShowDamageDistribution(false)}
        />
      )}

      {/* Spawn confirm modal (#10) */}
      {spawnModal && (() => {
        const attack = spawnModal.attack;
        const parentName = spawnModal.parentNPCName || '';
        const presets = attack.spawnPresets || [];
        const hasPresets = presets.length > 0;
        return (
          <SpawnModal
            attack={attack}
            parentName={parentName}
            presets={presets}
            hasPresets={hasPresets}
            onSpawn={(quantities) => {
              const prefix = parentName ? `${parentName}'s ` : '';
              let globalCount = 1;
              let totalSpawned = 0;
              if (hasPresets) {
                presets.forEach((preset, pi) => {
                  const cnt = quantities[pi] || 0;
                  const pName = preset.name || `Type ${pi+1}`;
                  for (let i = 0; i < cnt; i++) {
                    const newNPC = blankNPC();
                    newNPC.name = `${prefix}${pName} ${globalCount++}`;
                    newNPC.hp = preset.hp || 10;
                    newNPC.maxHp = preset.hp || 10;
                    newNPC.armor = preset.armor || 0;
                    newNPC.attackBonus = preset.attackBonus || 0;
                    newNPC.active = true;
                    newNPC.lootMode = 'weighted';
                    newNPC.lootTierWeights = { Common: 60, Rare: 30, Legendary: 10 };
                    newNPC.lootItemCount = 1;
                    // Apply move set: preset's own moves take priority, else inherit spawn move's attacks
                    if (preset.attacks && preset.attacks.length > 0) {
                      newNPC.attacks = preset.attacks.map(m => ({
                        name: m.name || '',
                        attackType: 'attack',
                        dieType: m.dieType || 'd20',
                        numRolls: parseInt(m.numRolls) || 1,
                        range: m.range || '',
                        attackBonus: 0,
                        attackEffect: null,
                        buffEffect: null,
                      }));
                    } else if (attack.attacks && attack.attacks.length > 0) {
                      newNPC.attacks = attack.attacks;
                    }
                    saveNPC(newNPC);
                    totalSpawned++;
                  }
                });
              } else {
                const cnt = quantities[0] || 0;
                const baseName = attack.name || 'Spawn';
                for (let i = 0; i < cnt; i++) {
                  const newNPC = blankNPC();
                  newNPC.name = `${prefix}${baseName} ${globalCount++}`;
                  newNPC.active = true;
                  newNPC.lootMode = 'weighted';
                  newNPC.lootTierWeights = { Common: 60, Rare: 30, Legendary: 10 };
                  newNPC.lootItemCount = 1;
                  // Inherit move set from the spawn attack
                  if (attack.attacks && attack.attacks.length > 0) {
                    newNPC.attacks = attack.attacks;
                  }
                  saveNPC(newNPC);
                  totalSpawned++;
                }
              }
              if (totalSpawned > 0) addLog(`🐣 ${totalSpawned} NPC(s) spawned by ${parentName || 'unknown'}!`, 'combat');
              setSpawnModal(null);
            }}
            onClose={() => setSpawnModal(null)}
          />
        );
      })()}

      {/* Rebuttal modal (#8) */}
      {campaign.rebuttalModal && (
        <div onClick={campaign.dismissRebuttal} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'linear-gradient(145deg,#1a0f0a,#0f0805)', border: '3px solid #ef4444', borderRadius: '12px', padding: '1.5rem', width: '380px', maxWidth: '95%', boxShadow: '0 20px 60px rgba(0,0,0,0.95)' }}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.25rem' }}>⚔️</div>
              <div style={{ color: '#fca5a5', fontWeight: '900', fontSize: '1.05rem', fontFamily: '"Cinzel",Georgia,serif' }}>
                {campaign.rebuttalModal.npcName} Retaliates?
              </div>
              <div style={{ color: colors.textMuted, fontSize: '0.78rem', marginTop: '0.25rem' }}>Is this NPC in range to counter-attack?</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
              {campaign.rebuttalModal.attacks.map((atk, i) => (
                <button key={i} onClick={() => campaign.confirmRebuttal(i)} style={{
                  padding: '0.75rem 1rem', background: 'linear-gradient(135deg,rgba(185,28,28,0.3),rgba(153,27,27,0.2))',
                  border: '2px solid #dc2626', borderRadius: '8px', cursor: 'pointer',
                  fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem', color: '#fca5a5',
                  display: 'flex', alignItems: 'center', gap: '0.75rem',
                }}>
                  <span style={{ flex: 1, textAlign: 'left' }}>⚔️ {atk.name}</span>
                  <span style={{ color: colors.textMuted, fontSize: '0.72rem' }}>{atk.dieType?.toUpperCase()} × {atk.numRolls}</span>
                </button>
              ))}
            </div>
            <button onClick={campaign.dismissRebuttal} style={{
              width: '100%', padding: '0.65rem', background: 'rgba(0,0,0,0.3)',
              border: '1px solid #374151', borderRadius: '8px', cursor: 'pointer',
              fontFamily: fonts.body, fontWeight: '700', fontSize: '0.85rem', color: colors.textMuted,
            }}>✕ Not in Range</button>
          </div>
        </div>
      )}

      {/* ── GM: Player Attack Approval Modal ── */}
      {isMultiplayer && firstRequest && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '1rem' }}>
          <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: '2px solid rgba(201,169,97,0.4)', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '400px', boxShadow: '0 24px 64px rgba(0,0,0,0.9)' }}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>
                {firstRequest.action === 'shoot' ? '🎯' : firstRequest.action === 'melee' ? '⚔️' : '⚡'}
              </div>
              <div style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.1rem', letterSpacing: '0.08em' }}>
                Attack Request
              </div>
              {queueBehindAttack > 0 && (
                <div style={{ marginTop: '0.4rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '20px' }}>
                  <span style={{ color: '#fca5a5', fontSize: '0.65rem', fontWeight: '800' }}>+{queueBehindAttack} more pending</span>
                </div>
              )}
            </div>

            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Player</span>
                <span style={{ color: colors.gold, fontWeight: '700', fontSize: '0.85rem' }}>{firstRequest.playerName}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Unit</span>
                <span style={{ color: colors.textPrimary, fontWeight: '700', fontSize: '0.85rem' }}>{firstRequest.unitLabel}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Action</span>
                <span style={{ color: colors.amber, fontWeight: '700', fontSize: '0.85rem', textTransform: 'capitalize' }}>{firstRequest.action}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Target</span>
                <span style={{ color: firstRequest.targetType === 'npc' ? '#fecaca' : colors.blueLight, fontWeight: '700', fontSize: '0.85rem' }}>{firstRequest.targetName}</span>
              </div>
              {firstRequest.targetType === 'player' && firstRequest.targetUnitLabels?.length > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.5rem' }}>
                  <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', flexShrink: 0 }}>Units</span>
                  <span style={{ color: colors.purpleLight, fontWeight: '700', fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '220px', textAlign: 'right' }}>
                    {firstRequest.targetUnitLabels.join(', ')}
                  </span>
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <button
                onClick={() => handleDenyRequest(firstRequest)}
                style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >
                ✕ Deny
              </button>
              <button
                onClick={() => handleApproveRequest(firstRequest)}
                style={{ padding: '0.85rem', background: 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '10px', color: '#86efac', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >
                ✓ Approve
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── GM: Player Item Request Modal ── */}
      {isMultiplayer && firstItemRequest && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '1rem' }}>
          <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: '2px solid rgba(201,169,97,0.4)', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '400px', boxShadow: '0 24px 64px rgba(0,0,0,0.9)' }}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>
                {firstItemRequest.action === 'drop' ? '🗑️' : firstItemRequest.action === 'useKey' ? '🔑' : firstItemRequest.action === 'pass' ? '🤝' : '✦'}
              </div>
              <div style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.1rem', letterSpacing: '0.08em' }}>
                Item Request
              </div>
              {queueBehindItem > 0 && (
                <div style={{ marginTop: '0.4rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '20px' }}>
                  <span style={{ color: '#fca5a5', fontSize: '0.65rem', fontWeight: '800' }}>+{queueBehindItem} more pending</span>
                </div>
              )}
            </div>

            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Player</span>
                <span style={{ color: colors.gold, fontWeight: '700', fontSize: '0.85rem' }}>{firstItemRequest.playerName}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Item</span>
                <span style={{ color: colors.textPrimary, fontWeight: '700', fontSize: '0.85rem' }}>{firstItemRequest.itemName}</span>
              </div>
              {firstItemRequest.itemDescription && (
                <div style={{ marginBottom: '0.5rem', padding: '0.4rem 0.6rem', background: 'rgba(255,255,255,0.04)', borderRadius: '6px' }}>
                  <span style={{ color: colors.textMuted, fontSize: '0.72rem', lineHeight: '1.4', fontStyle: 'italic' }}>{firstItemRequest.itemDescription}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Action</span>
                <span style={{ color: colors.amber, fontWeight: '700', fontSize: '0.85rem', textTransform: 'capitalize' }}>
                  {firstItemRequest.action === 'useKey' ? 'Use Key' : firstItemRequest.action}
                </span>
              </div>
              {firstItemRequest.itemEffect && firstItemRequest.itemEffect !== 'none' && (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Effect</span>
                  <span style={{ color: colors.textMuted, fontWeight: '700', fontSize: '0.85rem' }}>{{
                    heal: '💚 Heal', maxHP: '❤️ Max HP Boost', attackBonus: '⚔️↑ Attack Bonus',
                    defenseBonus: '🛡️↑ Defense Bonus', shieldWall: '🛡️ Shield Wall',
                    counterStrike: '⚡ Counter Strike', cleanse: '✨ Cleanse',
                    fullCleanse: '✨✨ Full Cleanse', resurrect: '💫 Resurrect',
                    extraSlot: '🎒 Extra Item Slot', poisonVial: '🧪 Poison Vial',
                    stunGrenade: '💣 Stun Grenade', attackDebuffItem: '⚔️↓ Attack Debuff',
                    defenseDebuffItem: '🛡️↓ Defense Debuff', marked: '🎯 Marked',
                    destroyItem: '💥 Destroy Item', npcPlague: '☠️ NPC Plague',
                    playerPlague: '☠️ Player Plague', crownsFavor: '👑 Crown\'s Favor',
                    nullify: '🚫 Nullify', mirror: '🪞 Mirror', theGuy: '🎲 The Guy',
                    manual: '📋 Manual — see description above',
                  }[firstItemRequest.itemEffect] || firstItemRequest.itemEffect}</span>
                </div>
              )}
              {firstItemRequest.itemTag && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.25rem' }}>
                  <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Tag</span>
                  <span style={{ fontWeight: '700', fontSize: '0.82rem', color: {reactive:'#a78bfa',combat:'#f87171',prebattle:'#38bdf8',quest:'#fde68a'}[firstItemRequest.itemTag] || colors.textMuted }}>
                    {{'reactive':'⚡ Reactive','combat':'🗡️ Combat','prebattle':'🌅 Pre-Battle','quest':'🗝️ Quest'}[firstItemRequest.itemTag] || firstItemRequest.itemTag}
                  </span>
                </div>
              )}
            </div>

            {firstItemRequest.action === 'use' && !['poisonVial','stunGrenade','attackDebuffItem','defenseDebuffItem','marked','destroyItem','heal','maxHP','attackBonus','defenseBonus','shieldWall','counterStrike','cleanse','fullCleanse','resurrect','extraSlot'].includes(firstItemRequest.itemEffect) && (
              <div style={{ background: 'rgba(34,197,94,0.06)', border: '1px solid rgba(34,197,94,0.2)', borderRadius: '8px', padding: '0.6rem 0.85rem', marginBottom: '1rem', color: '#86efac', fontSize: '0.72rem' }}>
                ✓ Approving will automatically apply this effect and remove the item from inventory.
              </div>
            )}
            {firstItemRequest.action === 'pass' && (
              <div style={{ background: 'rgba(201,169,97,0.06)', border: '1px solid rgba(201,169,97,0.2)', borderRadius: '8px', padding: '0.6rem 0.85rem', marginBottom: '1rem', color: colors.amber, fontSize: '0.72rem' }}>
                🤝 Approving allows <strong>{firstItemRequest.playerName}</strong> to choose who to pass <strong>{firstItemRequest.itemName}</strong> to and whether to give or trade.
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <button
                onClick={() => handleDenyRequest(firstItemRequest)}
                style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >
                ✕ Deny
              </button>
              <button
                onClick={() => handleApproveItemRequest(firstItemRequest)}
                style={{ padding: '0.85rem', background: 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '10px', color: '#86efac', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >
                ✓ Approve
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── GM: The Guy Confirm Modal ── */}
      {guyConfirmModal && isMultiplayer && (() => {
        const { req, player } = guyConfirmModal;
        const tier = req.itemTier || 'Common';
        const roll = req.guyRoll;
        const tierColor = { Common: colors.gold, Rare: '#a78bfa', Legendary: '#fbbf24' }[tier] || colors.gold;
        const tierBorder = { Common: 'rgba(201,169,97,0.4)', Rare: 'rgba(139,92,246,0.4)', Legendary: 'rgba(251,191,36,0.4)' }[tier] || 'rgba(201,169,97,0.4)';

        // Outcomes that need a unit picker on the DM side
        const needsUnitPicker = (tier === 'Common' && roll === 2) || (tier === 'Rare' && roll === 1) || (tier === 'Legendary' && roll === 4);
        // For revive, only show dead units with 0 revives
        const isRevive = tier === 'Legendary' && roll === 4;

        const unitOptions = (() => {
          if (!needsUnitPicker) return [];
          const units = [];
          if (!isRevive) {
            units.push({ key: 'commander', label: player.commanderStats?.customName || player.commander || 'Commander', hp: player.commanderStats?.hp, maxHp: player.commanderStats?.maxHp });
          }
          (player.subUnits || []).forEach((u, i) => {
            const key = i === 0 ? 'special' : `soldier${i}`;
            if (isRevive) {
              if (u.hp <= 0 && (u.livesRemaining ?? 1) <= 0) units.push({ key, label: u.name || key, hp: u.hp, maxHp: u.maxHp });
            } else {
              units.push({ key, label: u.name || key, hp: u.hp, maxHp: u.maxHp });
            }
          });
          return units;
        })();

        const canExecute = !needsUnitPicker || !!guyTargetUnit;

        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500, padding: '1rem' }}>
            <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: `2px solid ${tierBorder}`, borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '400px', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 24px 64px rgba(0,0,0,0.95)' }}>
              <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>🎲</div>
                <div style={{ color: tierColor, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.05rem', letterSpacing: '0.08em' }}>The Guy — {tier}</div>
              </div>

              {/* Info rows */}
              <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {[
                  { label: 'Player', value: player.playerName, color: colors.gold },
                  { label: 'Item', value: req.itemName, color: colors.textPrimary },
                  { label: 'Tier', value: tier, color: tierColor },
                  { label: 'Rolled', value: `${roll} / 4`, color: tierColor },
                  { label: 'Effect', value: req.guyOutcomeLabel, color: '#86efac' },
                ].filter(Boolean).map(({ label, value, color }) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                    <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', flexShrink: 0 }}>{label}</span>
                    <span style={{ color, fontWeight: '700', fontSize: '0.82rem', textAlign: 'right', flex: 1 }}>{value}</span>
                  </div>
                ))}
              </div>

              {/* Unit picker for heal/revive outcomes */}
              {needsUnitPicker && (
                <div style={{ marginBottom: '1.25rem' }}>
                  <div style={{ color: colors.textMuted, fontSize: '0.65rem', fontWeight: '900', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '0.5rem' }}>
                    {isRevive ? 'Choose unit to revive (0hp, 0 revives):' : 'Choose unit to heal:'}
                  </div>
                  {unitOptions.length === 0 && (
                    <div style={{ color: '#f87171', fontSize: '0.72rem' }}>No eligible units found.</div>
                  )}
                  {unitOptions.map(u => (
                    <div key={u.key} onClick={() => setGuyTargetUnit({ unitKey: u.key, label: u.label })} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                      padding: '0.45rem 0.7rem', borderRadius: '7px', cursor: 'pointer', marginBottom: '0.3rem',
                      background: guyTargetUnit?.unitKey === u.key ? 'rgba(34,197,94,0.1)' : 'rgba(0,0,0,0.3)',
                      border: `2px solid ${guyTargetUnit?.unitKey === u.key ? 'rgba(34,197,94,0.5)' : 'rgba(90,74,58,0.3)'}`,
                    }}>
                      <span style={{ color: guyTargetUnit?.unitKey === u.key ? '#86efac' : colors.textSecondary, fontWeight: '800', fontSize: '0.8rem' }}>{u.label}</span>
                      <span style={{ color: colors.textFaint, fontSize: '0.68rem' }}>{u.hp}/{u.maxHp}hp</span>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <button onClick={() => setGuyConfirmModal(null)} style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}>✕ Deny</button>
                <button disabled={!canExecute} onClick={() => handleExecuteGuy(req, player, guyTargetUnit ? { targetUnitKey: guyTargetUnit.unitKey, targetUnitLabel: guyTargetUnit.label } : {})} style={{ padding: '0.85rem', background: canExecute ? 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))' : 'rgba(0,0,0,0.2)', border: `1px solid ${canExecute ? 'rgba(34,197,94,0.4)' : 'rgba(90,74,58,0.3)'}`, borderRadius: '10px', color: canExecute ? '#86efac' : colors.textDisabled, cursor: canExecute ? 'pointer' : 'not-allowed', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}>✓ Execute</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── GM: Trade/Gift Final Confirmation ── */}
      {gmTradeResult && (() => {
        const r = gmTradeResult;

        const executeAndClose = () => {
          if (r.outcome === 'accepted') {
            const src = players.find(p => String(p.id) === String(r.p1Id));
            const tgt = players.find(p => String(p.id) === String(r.p2Id));
            if (src && tgt) {
              const myItem    = (src.inventory || []).find(it => it.id === r.p1ItemId);
              const theirItem = (tgt.inventory || []).find(it => it.id === r.p2ItemId);
              if (myItem && theirItem) {
                updatePlayer(src.id, { inventory: (src.inventory || []).filter(it => it.id !== myItem.id).concat({ ...theirItem, heldBy: r.p1HeldBy }) });
                updatePlayer(tgt.id, { inventory: (tgt.inventory || []).filter(it => it.id !== theirItem.id).concat({ ...myItem, heldBy: r.p2HeldBy }) });
                addLog(`✅ Trade complete: ${src.playerName} gave "${myItem.name}" ⇄ ${tgt.playerName} gave "${theirItem.name}"`, 'items');
              }
            }
          }
          setGmTradeResult(null);
        };

        // GM sees final confirmation only for accepted trades
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500, padding: '1rem' }}>
            <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: '2px solid rgba(34,197,94,0.5)', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '420px', boxShadow: '0 24px 64px rgba(0,0,0,0.95)' }}>
              <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                <div style={{ fontSize: '2rem', marginBottom: '0.25rem' }}>⇄</div>
                <div style={{ color: '#86efac', fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1rem', letterSpacing: '0.08em' }}>Trade Agreed</div>
                <div style={{ color: colors.textMuted, fontSize: '0.72rem', marginTop: '0.3rem' }}>Both players have accepted. Execute to swap items.</div>
              </div>
              <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '0.5rem', alignItems: 'center' }}>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ color: colors.textFaint, fontSize: '0.58rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '0.2rem' }}>{r.p1Name}</div>
                    <div style={{ color: colors.gold, fontWeight: '800', fontSize: '0.82rem' }}>{r.p1Item}</div>
                  </div>
                  <div style={{ color: colors.textFaint, fontSize: '1.2rem' }}>⇄</div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ color: colors.textFaint, fontSize: '0.58rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '0.2rem' }}>{r.p2Name}</div>
                    <div style={{ color: colors.purpleLight, fontWeight: '800', fontSize: '0.82rem' }}>{r.p2Item}</div>
                  </div>
                </div>
              </div>
              <button onClick={executeAndClose} style={{ width: '100%', padding: '0.85rem', background: 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '10px', color: '#86efac', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}>
                ✓ Execute Trade
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── The Guy Close Call epic modal ── */}
      {guyCloseCallModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'radial-gradient(ellipse at center, rgba(10,7,0,0.97) 0%, rgba(0,0,0,0.99) 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center', padding: '2rem', maxWidth: '400px' }}>
            <div style={{ fontSize: '4rem', marginBottom: '0.75rem', lineHeight: 1 }}>🎲</div>
            <div style={{ fontSize: '2.2rem', fontWeight: '900', letterSpacing: '0.15em', fontFamily: '"Cinzel", Georgia, serif', background: 'linear-gradient(135deg, #fde68a, #d97706)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', marginBottom: '0.5rem' }}>
              THE GUY
            </div>
            <div style={{ color: '#fbbf24', fontSize: '1rem', fontWeight: '700', marginBottom: '0.35rem', letterSpacing: '0.08em' }}>
              Legendary Protection
            </div>
            <div style={{ color: '#fde68a', fontSize: '1.1rem', fontWeight: '800', marginBottom: '0.5rem' }}>
              The Guy took {guyCloseCallModal.damage}hp damage for {guyCloseCallModal.playerName}
            </div>
            <div style={{ color: colors.textMuted, fontSize: '0.82rem', marginBottom: '2rem', lineHeight: 1.5 }}>
              The attack is completely negated.<br/>No damage. No effect. He handled it.
            </div>
            <div style={{ display: 'inline-block', padding: '0.4rem 1.5rem', background: 'rgba(251,191,36,0.1)', border: '1px solid rgba(251,191,36,0.4)', borderRadius: '8px', color: '#fbbf24', fontSize: '0.72rem', fontWeight: '800', letterSpacing: '0.1em', marginBottom: '2rem' }}>
              DAMAGE NEGATED
            </div>
            <br/>
            <button onClick={() => setGuyCloseCallModal(null)} style={{ padding: '0.75rem 2.5rem', background: 'linear-gradient(135deg, #78350f, #92400e)', border: '2px solid #d97706', borderRadius: '10px', color: '#fde68a', fontFamily: fonts.body, fontWeight: '900', fontSize: '0.95rem', cursor: 'pointer', letterSpacing: '0.1em' }}>
              ✕ Close
            </button>
          </div>
        </div>
      )}

      {/* ── GM: Player Item Choice Confirmation ── */}
      {isMultiplayer && firstItemChoice && (() => {
        const req = firstItemChoice;
        const effectLabels = {
          heal: '💚 Heal', maxHP: '❤️ Max HP Boost', attackBonus: '⚔️↑ Attack Bonus',
          defenseBonus: '🛡️↑ Defense Bonus', shieldWall: '🛡️ Shield Wall',
          counterStrike: '⚡ Counter Strike', cleanse: '✨ Cleanse',
          fullCleanse: '✨✨ Full Cleanse', resurrect: '💫 Resurrect', extraSlot: '🎒 Extra Item Slot',
          poisonVial: '🧪 Poison Vial', stunGrenade: '💣 Stun Grenade',
          attackDebuffItem: '⚔️↓ Attack Debuff', defenseDebuffItem: '🛡️↓ Defense Debuff',
          marked: '🎯 Marked', destroyItem: '💥 Destroy Item',
        };
        const isEnemy  = req.targetType === 'enemy';
        const isSelf   = req.targetType === 'self';
        const isDestroy = req.targetType === 'destroyItem';
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '1rem' }}>
            <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: '2px solid rgba(201,169,97,0.4)', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '400px', boxShadow: '0 24px 64px rgba(0,0,0,0.9)' }}>
              <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>✦</div>
                <div style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.1rem', letterSpacing: '0.08em' }}>
                  Item Effect — Confirm
                </div>
              </div>
              <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {[
                  { label: 'Player',  value: req.playerName,      color: colors.gold },
                  { label: 'Item',    value: req.itemName,         color: colors.textPrimary },
                  { label: 'Effect',  value: effectLabels[req.itemEffect] || req.itemEffect, color: colors.amber },
                  isSelf    && { label: 'Target Unit', value: req.targetUnitLabel, color: colors.purpleLight },
                  isEnemy   && { label: 'Target',      value: req.targetName,      color: '#fecaca' },
                  isEnemy   && req.targetUnitLabel && { label: 'Unit', value: req.targetUnitLabel, color: '#fecaca' },
                  isDestroy && { label: 'Destroying',  value: `"${req.destroyedItemName}"`, color: '#f87171' },
                  isDestroy && { label: 'From',        value: req.targetName,      color: '#fecaca' },
                ].filter(Boolean).map(({ label, value, color }) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{label}</span>
                    <span style={{ color, fontWeight: '700', fontSize: '0.85rem', textAlign: 'right', maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{value}</span>
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <button
                  onClick={() => { resolvePendingRequest(lobbyCode, req.reqId); if (req.choiceId) resolvePendingChoice(lobbyCode, req.choiceId); }}
                  style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
                >✕ Cancel</button>
                <button
                  onClick={() => handleExecuteItemChoice(req)}
                  style={{ padding: '0.85rem', background: 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '10px', color: '#86efac', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
                >✓ Execute</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── GM: Pass Choice Confirmation — player has chosen who + give/trade, GM approves to execute ── */}
      {isMultiplayer && firstPassChoice && !firstPassChoice.tradeAction && (() => {
        const req          = firstPassChoice;
        const sourcePlayer = players.find(p => String(p.id) === String(req.playerId));
        const targetPlayer = players.find(p => String(p.id) === String(req.passTargetPlayerId));
        if (!sourcePlayer || !targetPlayer) return null;
        const sourceItem   = req.itemId ? (sourcePlayer.inventory || []).find(it => it.id === req.itemId) : null;
        const isGive       = req.passMode === 'give';
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '1rem' }}>
            <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: `2px solid ${isGive ? 'rgba(34,197,94,0.4)' : 'rgba(167,139,250,0.4)'}`, borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '400px', boxShadow: '0 24px 64px rgba(0,0,0,0.9)' }}>
              <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>{isGive ? '🎁' : '⇄'}</div>
                <div style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.1rem', letterSpacing: '0.08em' }}>
                  {isGive ? 'Item Gift — Confirm' : 'Item Trade — Confirm'}
                </div>
              </div>
              <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {[
                  { label: 'From', value: sourcePlayer.playerName, color: colors.gold },
                  { label: 'Item', value: sourceItem?.name || req.itemName, color: colors.textPrimary },
                  { label: 'To',   value: targetPlayer.playerName, color: colors.purpleLight },
                  { label: 'Mode', value: isGive ? 'Give (no return)' : 'Trade (target picks counter-item)', color: isGive ? '#86efac' : '#a78bfa' },
                ].map(({ label, value, color }) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', flexShrink: 0 }}>{label}</span>
                    <span style={{ color, fontWeight: '700', fontSize: '0.85rem', textAlign: 'right' }}>{value}</span>
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <button onClick={() => { resolvePendingRequest(lobbyCode, req.reqId); if (req.choiceId) resolvePendingChoice(lobbyCode, req.choiceId); }}
                  style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}>✕ Deny</button>
                <button onClick={() => handleExecutePassChoice(req)}
                  style={{ padding: '0.85rem', background: 'linear-gradient(135deg,rgba(34,197,94,0.2),rgba(21,128,61,0.2))', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '10px', color: '#86efac', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}>✓ Approve</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── GM: End Turn Request Modal ── */}
      {isMultiplayer && firstEndTurnRequest && !firstRequest && !firstItemRequest && !firstItemChoice && !firstPassChoice && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '1rem' }}>
          <div style={{ background: 'linear-gradient(145deg,#160e0e,#0e0808)', border: '2px solid rgba(16,185,129,0.4)', borderRadius: '14px', padding: '1.5rem', width: '100%', maxWidth: '380px', boxShadow: '0 24px 64px rgba(0,0,0,0.9)' }}>
            <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.3rem' }}>⏭️</div>
              <div style={{ color: colors.gold, fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1.1rem', letterSpacing: '0.08em' }}>
                End Turn Request
              </div>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px', padding: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: colors.textFaint, fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Player</span>
                <span style={{ color: colors.gold, fontWeight: '700', fontSize: '0.9rem' }}>{firstEndTurnRequest.playerName}</span>
              </div>
              <div style={{ color: colors.textFaint, fontSize: '0.7rem', marginTop: '0.6rem', lineHeight: 1.4 }}>
                Wants to end their turn and pass to the next player.
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <button
                onClick={() => handleDenyRequest(firstEndTurnRequest)}
                style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '10px', color: '#fca5a5', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >✕ Deny</button>
              <button
                onClick={() => {
                  acknowledgeWithSave(firstEndTurnRequest.reqId);
                  if (!currentPlayer || String(firstEndTurnRequest.playerId) !== String(currentPlayer.id)) return;
                  addLog(`⏭️ ${firstEndTurnRequest.playerName} ended their turn.`, 'system');
                  if (isCampaign) campaign.endCampaignTurn();
                  else endTurn();
                }}
                style={{ padding: '0.85rem', background: 'linear-gradient(135deg,rgba(16,185,129,0.2),rgba(5,150,105,0.2))', border: '1px solid rgba(16,185,129,0.4)', borderRadius: '10px', color: '#6ee7b7', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.88rem' }}
              >✓ Approve</button>
            </div>
          </div>
        </div>
      )}

      {loot.npcLootClaim   && <NpcLootModal key={loot.npcLootClaim.npc.id} npc={loot.npcLootClaim.npc} player={loot.npcLootClaim.player} players={players} onConfirm={loot.handleConfirmNpcLoot} onClose={() => loot.setNpcLootClaim(null)} />}
      {loot.chestLootClaim && <NpcLootModal npc={{ name:'📦 Chest Loot', lootTable: loot.chestLootClaim.items }} player={loot.chestLootClaim.player} players={players} onConfirm={loot.handleConfirmChestLoot} onClose={() => loot.setChestLootClaim(null)} />}
      {loot.stealModal     && <StealLootModal {...loot.stealModal} onConfirm={loot.handleConfirmSteal} onClose={() => loot.setStealModal(null)} />}
      {loot.destroyModal   && <DestroyItemModal {...loot.destroyModal} allPlayers={loot.destroyModal.allPlayers||players} onConfirm={loot.handleConfirmDestroy} onClose={() => loot.setDestroyModal(null)} />}
      {loot.handOffModal   && (
        <HandOffModal
          sourcePlayer={loot.handOffModal.sourcePlayer}
          sourceUnitType={loot.handOffModal.sourceUnitType}
          item={loot.handOffModal.item}
          players={players}
          onConfirm={loot.handleConfirmHandOff}
          onClose={() => loot.setHandOffModal(null)}
        />
      )}

      {campaign.showNPCCalculator && campaign.npcAttackData && (
        <NPCCalculator
          npcAttackData={campaign.npcAttackData} players={players} npcs={npcs}
          onClose={campaign.closeNPCCalculator}
          onNegated={() => announceNPCAttack(campaign.npcAttackData, ['Damage negated'])}
          onUpdatePlayer={updatePlayer}
          onAddLog={addLog}
          onCreateTimer={roundTimers.createTimer}
          onProceed={(updatedData) => {
            const seed = updatedData.preSeedDistribution || {};
            campaign.setNpcDamageDistribution(seed);
            campaign.setNpcAttackData(updatedData);
            campaign.setShowNPCCalculator(false);
            campaign.setShowNPCDamageDistribution(true);
          }}
        />
      )}
      {campaign.showNPCDamageDistribution && campaign.npcAttackData && (
        <DamageDistribution
          calculatorData={{ ...campaign.npcAttackData, attackerId: campaign.npcAttackData.npcId, attackerIsNPC: true }}
          players={players} npcs={[]}
          damageDistribution={campaign.npcDamageDistribution}
          onUpdateDistribution={(key, val) => campaign.setNpcDamageDistribution(prev => ({ ...prev, [key]: val }))}
          onApply={distribution => {
            const data = campaign.npcAttackData;
            const damage = campaign.applyNPCDamage(distribution);
            const impacts = data.targetSquadMembers.flatMap(t => {
              const player = players.find(p => String(p.id) === String(t.playerId) && !p.isAbsent);
              const lost = damage?.[`${t.playerId}-${t.unitType}`];
              return player && lost ? [unitDisplayLabel(player, t.unitType) + ' −' + lost + ' HP'] : [];
            });
            announceNPCAttack(data, impacts);
          }}
          onClose={() => campaign.setShowNPCDamageDistribution(false)}
        />
      )}

      {campaign.firstStrikeModal && (
        <FirstStrikeModal
          players={players}
          selected={campaign.firstStrikeSelected}
          onToggle={campaign.toggleFirstStrikePlayer}
          onConfirm={(award) => campaign.confirmActivation(activateNPC, award)}
        />
      )}

      {squadRevivePlayer && <SquadReviveModal player={squadRevivePlayer} onRevive={handleSquadRevive} onClose={() => setSquadRevivePlayerId(null)} />}
      {showStats         && <StatsModal onClose={() => setShowStats(false)} />}
      {showModeSelector  && <GameModeSelector currentMode={gameMode} onModeChange={changeGameMode} onClose={() => setShowModeSelector(false)} />}

      {vp.endSessionModal && (
        <EndSessionModal
          sessionNameInput={vp.sessionNameInput}
          setSessionNameInput={vp.setSessionNameInput}
          onUseCurrentStats={() => { vp.handleEndSession(); }}
          onFromFile={handleEndSessionFromFileUI}
          onClose={() => { vp.setEndSessionModal(false); vp.setSessionNameInput(''); }}
        />
      )}
      {vp.manualStatsModal && (
        <ManualStatsModal
          data={vp.manualStatsModal}
          onChange={(playerId, key, val) => vp.setManualStatsModal(prev => ({ ...prev, stats: { ...prev.stats, [playerId]: { ...(prev.stats[playerId]||{}), [key]: val===''?'':Number(val) } } }))}
          onConfirm={() => {
            const ms = vp.manualStatsModal;
            const builtVp = {};
            ms.players.forEach(p => {
              const s = ms.stats[p.id]||{};
              builtVp[p.id] = { npcDamage:Number(s.npcDamage)||0, pvpDamage:Number(s.pvpDamage)||0, damageTaken:Number(s.damageTaken)||0, revivesUsed:Number(s.revivesUsed)||0, finalBossKill:Number(s.finalBossKill)||0, warmonger:Number(s.warmonger)||0, firstBlood:Number(s.firstBlood)||0 };
            });
            vp.runAwardsFromData(ms.players, builtVp, ms.sessionName);
            vp.setManualStatsModal(null);
          }}
          onClose={() => vp.setManualStatsModal(null)}
        />
      )}
      {/* ── NPC killed player unit — acknowledge and remove items ── */}
      {deathLootModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 4000 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: surfaces.elevated, border: `2px solid ${colors.redBorder}`, borderRadius: '12px', padding: '1.5rem', width: '390px', maxWidth: '95%', boxShadow: '0 20px 60px rgba(0,0,0,0.95)' }}>
            <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
              <div style={{ fontSize: '2rem', marginBottom: '0.25rem' }}>💀</div>
              <div style={{ color: '#fca5a5', fontWeight: '900', fontSize: '1rem', fontFamily: fonts.display }}>
                {deathLootModal.playerName ? `${deathLootModal.playerName}'s ` : ''}{deathLootModal.unitLabel} has fallen!
              </div>
              <div style={{ color: colors.textMuted, fontSize: '0.75rem', marginTop: '0.25rem' }}>
                {deathLootModal.items.length === 1 ? 'This item was' : 'These items were'} dropped:
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginBottom: '1rem' }}>
              {deathLootModal.items.map(item => {
                const tc = item.isQuestItem ? '#fde68a' : ({ Common: colors.textSecondary, Rare: '#a78bfa', Legendary: '#fbbf24' }[item.tier] || colors.textSecondary);
                return (
                  <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem 0.75rem', background: `${tc}12`, border: `1px solid ${tc}35`, borderRadius: '7px' }}>
                    <span>{item.isQuestItem ? '🗝️' : '📦'}</span>
                    <span style={{ color: tc, fontWeight: '800', fontSize: '0.85rem', flex: 1 }}>{item.name}</span>
                    <span style={{ color: colors.textFaint, fontSize: '0.62rem' }}>{item.isQuestItem ? 'Quest' : item.tier}</span>
                  </div>
                );
              })}
            </div>
            <button onClick={() => {
              const droppedIds = new Set(deathLootModal.items.map(it => it.id));
              const p = players.find(pl => pl.id === deathLootModal.playerId);
              if (p) updatePlayer(p.id, { inventory: (p.inventory||[]).filter(it => !droppedIds.has(it.id)) });
              nextCasualty();
            }} style={{ width: '100%', padding: '0.75rem', background: colors.redSubtle, border: `1px solid ${colors.red}`, color: '#fecaca', borderRadius: '8px', cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.9rem' }}>
              ✓ Acknowledged — Remove from Inventory
            </button>
          </div>
        </div>
      )}

      {/* ── Player killed player unit — take or drop ── */}
      {pvpDeathModal && (
        <PvPDeathModal
          key={JSON.stringify([casualty.playerId, casualty.victimUnitType])}
          {...pvpDeathModal}
          attackerPlayer={looter}
          onConfirm={(takenItems, droppedItems) => {
            const { items, playerId, unitLabel, playerName } = pvpDeathModal;
            const allIds = new Set(items.map(it => it.id));
            const victim = players.find(p => String(p.id) === String(playerId));
            if (victim) updatePlayer(victim.id, { inventory: (victim.inventory||[]).filter(it => !allIds.has(it.id)) });
            if (takenItems.length) {
              const swaps = new Set(takenItems.map(it => it.droppedItemId).filter(id => id != null));
              const inventory = looter.inventory.filter(it => !swaps.has(it.id));
              for (const { unitType, droppedItemId: _dropped, ...item } of takenItems) {
                // A legacy loot template can also be present in the attacker's inventory.
                let id = item.id;
                while (inventory.some(it => it.id === id)) id = 'copy_' + id;
                inventory.push({ ...item, id, heldBy: unitType });
                addLog(`⚔️ ${looter.playerName}'s ${loot.unitNameByType(looter, unitType)} took "${item.name}" from ${playerName}'s ${unitLabel}`, 'items');
              }
              updatePlayer(looter.id, { inventory });
            }
            droppedItems.forEach(it => addLog(`🗺️ "${it.name}" dropped on the map by ${playerName}'s ${unitLabel}`), 'items');
            nextCasualty();
          }}

        />
      )}


      {/* ── Enemy Item Targeting Modal ── */}
      {enemyItemModal && (() => {
        const { sourcePlayer, item, isMirror } = enemyItemModal;
        const ef = item.effect;
        const dmgPerRound = ef.damagePerRound ?? ef.value ?? 2;
        const duration = ef.duration || 1;
        const debuffVal = ef.debuffValue || 2;

        const consume = () => {
          if (!isMirror) {
            // Use item.id for non-mirror items; for mirror we already removed the source item when opening
            const freshSrc = players.find(p => String(p.id) === String(sourcePlayer.id));
            if (freshSrc) updatePlayer(sourcePlayer.id, { inventory: (freshSrc.inventory || []).filter(it => it.id !== item.id) });
          }
          setLastItemPlayed({ item, sourcePlayerId: sourcePlayer.id });
        };

        const targetMode = enemyTargetMode;
        const setTargetMode = setEnemyTargetMode;

        const applyToPlayerUnit = (targetPlayerId, unitType) => {
          const target = players.find(p => String(p.id) === String(targetPlayerId));
          if (!target) return;
          let statusEntry = null;
          if (ef.type === 'poisonVial')             statusEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false };
          else if (ef.type === 'stunGrenade')        statusEntry = { type: 'stun', duration, permanent: false };
          else if (ef.type === 'attackDebuffItem')   statusEntry = { type: 'attackDebuff', value: debuffVal, duration, permanent: false };
          else if (ef.type === 'defenseDebuffItem')  statusEntry = { type: 'defenseDebuff', value: debuffVal, duration, permanent: false };
          else if (ef.type === 'marked')             statusEntry = { type: 'marked', duration, permanent: false };
          if (!statusEntry) return;
          statusEntry.sourcePlayerId = sourcePlayer.id;
          if (unitType === 'commander') {
            updatePlayer(target.id, { commanderStats: { ...target.commanderStats, statusEffects: [...(target.commanderStats.statusEffects || []), statusEntry] } });
          } else {
            const idx = unitType === 'special' ? 0 : parseInt(unitType.replace('soldier', ''));
            const newSubs = (target.subUnits || []).map((u, si) => si === idx ? { ...u, statusEffects: [...(u.statusEffects || []), statusEntry] } : u);
            updatePlayer(target.id, { subUnits: newSubs });
          }
          consume();
          addLog(`${isMirror ? '🪞 Mirror: ' : ''}${item.name} → ${target.playerName}'s ${unitType}`, 'items');
          setEnemyItemModal(null);
        };

        const applyToNPC = (npcId) => {
          let statusEntry = null;
          if (ef.type === 'poisonVial')             statusEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false };
          else if (ef.type === 'stunGrenade')        statusEntry = { type: 'stun', duration, permanent: false };
          else if (ef.type === 'attackDebuffItem')   statusEntry = { type: 'attackDebuff', value: debuffVal, duration, permanent: false };
          else if (ef.type === 'defenseDebuffItem')  statusEntry = { type: 'defenseDebuff', value: debuffVal, duration, permanent: false };
          else if (ef.type === 'marked')             statusEntry = { type: 'marked', duration, permanent: false };
          if (!statusEntry) return;
          statusEntry.sourcePlayerId = sourcePlayer.id;
          setNpcs(prev => prev.map(n => n.id === npcId ? { ...n, statusEffects: [...(n.statusEffects || []), statusEntry] } : n));
          const npc = npcs.find(n => n.id === npcId);
          consume();
          addLog(`${isMirror ? '🪞 Mirror: ' : ''}${item.name} → NPC "${npc?.name}"`, 'items');
          setEnemyItemModal(null);
        };

        const icon = ef.type === 'poisonVial' ? '🧪' : ef.type === 'stunGrenade' ? '💣' : ef.type === 'attackDebuffItem' ? '⚔️↓' : ef.type === 'defenseDebuffItem' ? '🛡️↓' : '🎯';
        const accentColor = ef.type === 'marked' ? '#f87171' : ef.type === 'poisonVial' ? '#4ade80' : ef.type === 'stunGrenade' ? '#fbbf24' : '#fca5a5';
        const accentBg = ef.type === 'marked' ? 'rgba(239,68,68,0.15)' : ef.type === 'poisonVial' ? 'rgba(34,197,94,0.12)' : ef.type === 'stunGrenade' ? 'rgba(251,191,36,0.12)' : 'rgba(239,68,68,0.12)';
        const accentBorder = ef.type === 'marked' ? 'rgba(239,68,68,0.5)' : ef.type === 'poisonVial' ? 'rgba(34,197,94,0.4)' : ef.type === 'stunGrenade' ? 'rgba(251,191,36,0.4)' : 'rgba(239,68,68,0.4)';

        const enemies = players.filter(p => p.id !== sourcePlayer.id);
        const availableNPCs = activeNPCs.filter(n => !n.isDead);

        return (
          <div onClick={() => { setEnemyItemModal(null); setEnemyTargetMode(null); }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: 'linear-gradient(145deg,#1a0f0a,#0f0805)', border: `2px solid ${accentBorder}`, borderRadius: '12px', padding: '1.5rem', width: '440px', maxWidth: '95%', maxHeight: '88vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.95)' }}>
              <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
                <div style={{ fontSize: '1.75rem', marginBottom: '0.3rem' }}>{icon}</div>
                <div style={{ color: accentColor, fontWeight: '900', fontSize: '1rem', fontFamily: '"Cinzel",Georgia,serif' }}>{isMirror ? '🪞 ' : ''}{item.name}</div>
                <div style={{ color: '#9ca3af', fontSize: '0.72rem', marginTop: '0.25rem' }}>
                  {ef.type === 'poisonVial' ? `${dmgPerRound}hp/round × ${duration}r` : ef.type === 'stunGrenade' ? `Stun ${duration}r` : ef.type === 'attackDebuffItem' ? `-${debuffVal} Atk × ${duration}r` : ef.type === 'defenseDebuffItem' ? `-${debuffVal} Def × ${duration}r` : `Marked ${duration}r`}
                </div>
              </div>

              {/* Step 1 — choose NPC or Player */}
              {!targetMode && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem', marginBottom: '1rem' }}>
                  <button onClick={() => setTargetMode('npc')} style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.12)', border: `1px solid ${accentBorder}`, borderRadius: '8px', cursor: 'pointer', color: accentColor, fontFamily: '"Rajdhani",sans-serif', fontWeight: '800', fontSize: '0.9rem' }}>
                    👾 Target NPC<br/><span style={{ fontSize: '0.68rem', color: '#9ca3af', fontWeight: '600' }}>{availableNPCs.length} available</span>
                  </button>
                  <button onClick={() => setTargetMode('player')} style={{ padding: '0.85rem', background: 'rgba(239,68,68,0.12)', border: `1px solid ${accentBorder}`, borderRadius: '8px', cursor: 'pointer', color: accentColor, fontFamily: '"Rajdhani",sans-serif', fontWeight: '800', fontSize: '0.9rem' }}>
                    🧑 Target Player<br/><span style={{ fontSize: '0.68rem', color: '#9ca3af', fontWeight: '600' }}>{enemies.length} player{enemies.length !== 1 ? 's' : ''}</span>
                  </button>
                </div>
              )}

              {/* Step 2a — NPC list */}
              {targetMode === 'npc' && (
                <div>
                  <button onClick={() => setTargetMode(null)} style={{ color: '#9ca3af', background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.75rem', marginBottom: '0.5rem', fontFamily: '"Rajdhani",sans-serif' }}>← Back</button>
                  <div style={{ maxHeight: '300px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                    {availableNPCs.map(n => (
                      <div key={n.id} onClick={() => applyToNPC(n.id)}
                        style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0.85rem', borderRadius: '8px', cursor: 'pointer', background: accentBg, border: `1px solid ${accentBorder}` }}>
                        <span style={{ flex: 1, color: accentColor, fontWeight: '800', fontSize: '0.85rem' }}>{n.name}</span>
                        <span style={{ color: '#9ca3af', fontSize: '0.68rem' }}>{n.hp}/{n.maxHp}hp</span>
                      </div>
                    ))}
                    {availableNPCs.length === 0 && <div style={{ color: '#9ca3af', textAlign: 'center', padding: '1rem', fontSize: '0.8rem' }}>No active NPCs</div>}
                  </div>
                </div>
              )}

              {/* Step 2b — Player unit list */}
              {targetMode === 'player' && (
                <div>
                  <button onClick={() => setTargetMode(null)} style={{ color: '#9ca3af', background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.75rem', marginBottom: '0.5rem', fontFamily: '"Rajdhani",sans-serif' }}>← Back</button>
                  <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                    {enemies.map(enemy => {
                      const units = [
                        { unitType: 'commander', label: enemy.commanderStats?.customName || enemy.commander || 'Commander', icon: '⚔️', hp: enemy.commanderStats.hp, maxHp: enemy.commanderStats.maxHp },
                        ...(enemy.subUnits || []).filter(u => u.hp > 0).map((u, idx) => ({ unitType: idx === 0 ? 'special' : `soldier${idx}`, label: u.name?.trim() || (idx === 0 ? 'Special' : `Soldier ${idx}`), icon: idx === 0 ? '⭐' : '🛡️', hp: u.hp, maxHp: u.maxHp })),
                      ].filter(u => u.hp > 0);
                      return (
                        <div key={enemy.id} style={{ marginBottom: '0.75rem' }}>
                          <div style={{ color: '#9ca3af', fontSize: '0.65rem', fontWeight: '800', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.3rem' }}>{enemy.playerName}</div>
                          {units.map(u => (
                            <div key={u.unitType} onClick={() => applyToPlayerUnit(enemy.id, u.unitType)}
                              style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0.85rem', borderRadius: '8px', cursor: 'pointer', marginBottom: '0.25rem', background: accentBg, border: `1px solid ${accentBorder}` }}>
                              <span>{u.icon}</span>
                              <span style={{ flex: 1, color: accentColor, fontWeight: '800', fontSize: '0.85rem' }}>{u.label}</span>
                              <span style={{ color: '#9ca3af', fontSize: '0.68rem' }}>{u.hp}/{u.maxHp}hp</span>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <button onClick={() => { setEnemyItemModal(null); setEnemyTargetMode(null); }} style={{ width: '100%', marginTop: '0.75rem', padding: '0.65rem', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: '8px', color: '#fca5a5', cursor: 'pointer', fontFamily: '"Rajdhani",sans-serif', fontWeight: '800', fontSize: '0.9rem' }}>✕ Cancel</button>
            </div>
          </div>
        );
      })()}

      <TimerExpiredToast notifications={roundTimers.expiredNotifications} />
      <TokenNotificationToast notifications={tokens.tokenNotifications} />

      {vp.awardShowcase && (
        <AwardShowcase
          showcase={vp.awardShowcase}
          onPrev={()   => vp.setAwardShowcase(prev => ({ ...prev, index: prev.index-1 }))}
          onNext={()   => vp.setAwardShowcase(prev => ({ ...prev, index: prev.index+1 }))}
          onFinish={()  => { vp.setAwardShowcase(null); vp.setVpCeremonyFinished(true); }}
        />
      )}
      {/* ── Player left toasts ── */}
      {isMultiplayer && leftToasts.length > 0 && (
        <div style={{ position: 'fixed', top: '1rem', right: '1rem', zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '0.5rem', pointerEvents: 'none' }}>
          {leftToasts.map(t => (
            <div key={t.id} style={{ background: 'linear-gradient(135deg,#1a0f0a,#0f0805)', border: '2px solid rgba(239,68,68,0.5)', borderRadius: '10px', padding: '0.75rem 1.1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.8)', minWidth: '200px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '1.1rem' }}>🚪</span>
                <div>
                  <div style={{ color: '#fca5a5', fontWeight: '900', fontSize: '0.8rem', letterSpacing: '0.05em' }}>LEFT THE GAME</div>
                  <div style={{ color: '#e8dcc4', fontWeight: '700', fontSize: '0.82rem' }}>{t.playerName}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Player rejoin toasts ── */}
      {isMultiplayer && rejoinToasts.length > 0 && (
        <div style={{ position: 'fixed', top: leftToasts.length > 0 ? '5rem' : '1rem', right: '1rem', zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '0.5rem', pointerEvents: 'none' }}>
          {rejoinToasts.map(t => (
            <div key={t.id} style={{ background: 'linear-gradient(135deg,#0a1a0f,#050f08)', border: '2px solid rgba(34,197,94,0.5)', borderRadius: '10px', padding: '0.75rem 1.1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.8)', minWidth: '200px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '1.1rem' }}>🔄</span>
                <div>
                  <div style={{ color: '#86efac', fontWeight: '900', fontSize: '0.8rem', letterSpacing: '0.05em' }}>REJOINED</div>
                  <div style={{ color: '#e8dcc4', fontWeight: '700', fontSize: '0.82rem' }}>{t.playerName}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default function CampaignTracker(props) {
  const code = props.isMultiplayer ? props.lobbyCode : null;
  const storage = React.useMemo(() => code ? lobbyStorage(code) : null, [code]);
  return <CampaignStorage.Provider value={storage}><HPCounter key={code} {...props} /></CampaignStorage.Provider>;
}
