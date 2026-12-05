import React from 'react';
import { subscribePendingRequests, writePendingRequest, resolvePendingRequest, writePendingChoice, resolvePendingChoice } from '../services/gameStateService';

export function useGMRequests({
    recoveredAcks, isRolling = false, lobbyCode, isMultiplayer, players, npcs, lootPool, updatePlayer, setNpcs, addLog, loot,
    openCalculator, setCalculatorData, setCalculatorDataDirect, setGuyTargetUnit, setGuyConfirmModal,
    setEnemyItemModal, setEnemyTargetMode, lastItemPlayed, setLastItemPlayed, setGmTradeResult
}) {
  // ── GM: subscribe to player attack requests ───────────────────────────────
  const [pendingRequests, setPendingRequests] = React.useState({});
  const [appliedItems, setAppliedItems] = React.useState(() => (recoveredAcks || []).filter(a => a.field === 'pendingRequests'));
  const acknowledgeWithSave = id => setAppliedItems(prev => prev.some(a => a.id === id) ? prev
    : [...prev, { field: 'pendingRequests', id }]);
  const acknowledgeItems = ids => {
    setPendingRequests(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !ids.has(id))));
    setAppliedItems(prev => prev.filter(item => !ids.has(item.id)));
  };
  React.useEffect(() => {
    if (!isMultiplayer || !lobbyCode) return;
    const unsub = subscribePendingRequests(lobbyCode, setPendingRequests);
    return () => unsub();
  }, [isMultiplayer, lobbyCode]);

  // ── Auto-process trade/gift responses outside of render ───────────────────
  // firstPassChoice with a tradeAction must be handled in a useEffect, NOT during
  // render — calling setGmTradeResult during render causes an infinite re-render loop.
  const handledTradeRefs = React.useRef(new Set());
  React.useEffect(() => {
    if (!isMultiplayer) return;
    const passChoices = Object.values(pendingRequests).filter(
      r => r?.type === 'itemChoice' && r?.itemEffect === 'passChoice' && r?.tradeAction
    );
    passChoices.forEach(req => {
      if (handledTradeRefs.current.has(req.reqId)) return;
      handledTradeRefs.current.add(req.reqId);
      handleTradeGiftResponse(req);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRequests, isMultiplayer]);

  const available = isRolling ? [] : Object.values(pendingRequests).filter(req =>
    req && !appliedItems.some(ack => ack.id === req.reqId));
  // First pending attack request (show one at a time)
  const firstRequest = available.find(r => r?.type === 'attack');
  // First pending item request (shown when no attack request is pending)
  const firstItemRequest = !firstRequest ? available.find(r => r?.type === 'useItem') : null;
  // First pending item choice (player made their choice, GM confirms to execute)
  const firstItemChoice = (!firstRequest && !firstItemRequest)
    ? available.find(r => r?.type === 'itemChoice' && r?.itemEffect !== 'passChoice')
    : null;
  // First pending pass choice (player chose where to send item, GM confirms hand-off)
  const firstPassChoice = (!firstRequest && !firstItemRequest && !firstItemChoice)
    ? available.find(r => r?.type === 'itemChoice' && r?.itemEffect === 'passChoice')
    : null;
  // First pending end turn request
  const firstEndTurnRequest = available.find(r => r?.type === 'endTurn') || null;

  // Total queued requests behind whatever is currently showing
  const totalAttackQueue = Object.values(pendingRequests).filter(r => r?.type === 'attack').length;
  const totalItemQueue   = Object.values(pendingRequests).filter(r => r?.type === 'useItem').length;
  const totalChoiceQueue = Object.values(pendingRequests).filter(r => r?.type === 'itemChoice').length;
  // Combined behind-the-current count
  const queueBehindAttack = totalAttackQueue - 1 + totalItemQueue + totalChoiceQueue;
  const queueBehindItem   = totalItemQueue - 1 + totalChoiceQueue;

  // ── GM: execute an approved item choice from the player ───────────────────
  const handleExecuteItemChoice = (req) => {
    resolvePendingRequest(lobbyCode, req.reqId);
    // Also clear the pending choice that triggered this
    if (req.choiceId) resolvePendingChoice(lobbyCode, req.choiceId);

    const player = players.find(p => String(p.id) === String(req.playerId));
    if (!player) return;

    // Look up by id — never by index (inventory may be sorted differently than when request was sent)
    const item = req.itemId
      ? (player.inventory || []).find(it => it.id === req.itemId)
      : null;
    const effectType = req.itemEffect;

    // ── The Guy unblockable attack — player attacks target ─────────────────
    if (effectType === 'guyAttack') {
      const numRolls = req.guyNumRolls || 1;
      const dieType  = req.guyDieType  || 'd10';
      const targetLabel = req.targetName || req.targetUnitLabel || 'Target';
      const npcId = req.targetNpcId || null;

      addLog(`🎲 The Guy — ${player.playerName} rolls ${numRolls}${dieType} unblockable vs ${targetLabel}`, 'combat');

      // Open the player-direction calculator (attacker = player, target = NPC or player unit)
      // openCalculator sets up the base data, then we patch in the target and Guy-specific fields
      openCalculator(player.id, 'attack', 'commander');

      // Patch calculatorData with target and Guy-specific overrides
      // We do this via setCalculatorData which is exposed from useDamageCalculation
      const hasPlayerTarget = !!(req.targetPlayerId && req.targetUnitKey);
      const guyAttackData = {
        attackerId: player.id,
        attackerName: player.playerName,
        attackingUnitType: 'commander',
        attackerIsSquad: false,
        attackerSquadMembers: [],
        action: 'attack',
        npcs,
        // Guy-specific
        isGuyAttack: true,
        unblockable: true,
        guyNumRolls: numRolls,
        guyDieType: dieType,
        // Target — NPC path
        targetNPCId: npcId || null,
        targetNPCIds: npcId ? [npcId] : [],
        // Target — player path
        targetId: hasPlayerTarget
          ? { playerId: req.targetPlayerId, unitType: req.targetUnitKey }
          : null,
        targetSquadMembers: hasPlayerTarget
          ? [{ playerId: req.targetPlayerId, unitType: req.targetUnitKey }]
          : [],
        targetIsSquad: hasPlayerTarget,
        squadMemberHits: {},
        soloHits: 0,
      };
      setCalculatorDataDirect(guyAttackData);
      return;
    }

    // ── Own-unit targeting effects ──────────────────────────────────────────
    if (req.targetType === 'self') {
      const unitKey = req.targetUnitKey;
      const isCommander = unitKey === 'commander';
      const unitIdx = unitKey === 'special' ? 0 : parseInt((unitKey || '').replace('soldier', ''));

      if (effectType === 'heal') {
        const healAmt = item?.effect?.value || 0;
        if (isCommander) {
          const newHp = Math.min(player.commanderStats.hp + healAmt, player.commanderStats.maxHp);
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, hp: newHp } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, hp: Math.min(u.hp + healAmt, u.maxHp) } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`💚 ${player.playerName}'s ${req.targetUnitLabel} healed ${healAmt}hp`, 'combat');
      } else if (effectType === 'maxHP') {
        const boost = item?.effect?.value || 0;
        if (isCommander) {
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, maxHp: player.commanderStats.maxHp + boost, hp: player.commanderStats.hp + boost } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, maxHp: u.maxHp + boost, hp: u.hp + boost } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`❤️ ${player.playerName}'s ${req.targetUnitLabel} max HP +${boost}`, 'combat');
      } else if (effectType === 'attackBonus' || effectType === 'defenseBonus') {
        const bonus = item?.effect?.value || 1;
        const effectName = effectType === 'attackBonus' ? 'attackBuff' : 'defenseBuff';
        const label = effectType === 'attackBonus' ? '⚔️↑' : '🛡️↑';
        const newEffect = { type: effectName, value: bonus, duration: item?.effect?.duration || 1 };
        if (isCommander) {
          const existing = player.commanderStats.statusEffects || [];
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...existing, newEffect] } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: [...(u.statusEffects || []), newEffect] } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`${label} ${player.playerName}'s ${req.targetUnitLabel} +${bonus}`, 'combat');
      } else if (effectType === 'shieldWall') {
        const newEffect = { type: 'shieldWall', duration: 1, shieldedPlayerId: player.id };
        if (isCommander) {
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...(player.commanderStats.statusEffects || []), newEffect] } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: [...(u.statusEffects || []), newEffect] } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`🛡️ Shield Wall applied to ${player.playerName}'s ${req.targetUnitLabel}`, 'combat');
      } else if (effectType === 'counterStrike') {
        const newEffect = { type: 'counterStrike', duration: item?.effect?.duration || 1 };
        if (isCommander) {
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...(player.commanderStats.statusEffects || []), newEffect] } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: [...(u.statusEffects || []), newEffect] } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`⚡ Counter Strike applied to ${player.playerName}'s ${req.targetUnitLabel}`, 'combat');
      } else if (effectType === 'cleanse') {
        if (isCommander) {
          const effects = (player.commanderStats.statusEffects || []);
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: effects.slice(0, -1) } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: (u.statusEffects || []).slice(0, -1) } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`✨ ${player.playerName}'s ${req.targetUnitLabel} cleansed one status effect`, 'combat');
      } else if (effectType === 'fullCleanse') {
        if (isCommander) {
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [] } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: [] } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`✨✨ ${player.playerName}'s ${req.targetUnitLabel} fully cleansed`, 'combat');
      } else if (effectType === 'resurrect') {
        const unit = isCommander ? player.commanderStats : player.subUnits[unitIdx];
        if (!unit || unit.hp > 0) return;
        const reviveHp = Math.min(5, unit.maxHp);
        if (isCommander) updatePlayer(player.id, { commanderStats: { ...unit, hp: reviveHp, isDead: false } });
        else updatePlayer(player.id, {
          subUnits: player.subUnits.map((u, i) => i === unitIdx ? { ...u, hp: reviveHp } : u),
          reviveQueue: (player.reviveQueue || []).filter(i => i !== unitIdx),
        });
        addLog(`💫 ${player.playerName}'s ${req.targetUnitLabel} resurrected at ${reviveHp}hp`, 'combat');
      } else if (effectType === 'extraSlot') {
        if (isCommander) {
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, bonusSlots: (player.commanderStats.bonusSlots || 0) + 1 } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, bonusSlots: (u.bonusSlots || 0) + 1 } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`🎒 ${player.playerName}'s ${req.targetUnitLabel} gained an extra item slot`, 'items');
      }

      // Remove item after use (unless uses remaining)
      if (item) {
        const uses = item.effect?.uses ?? 1;
        const usesRemaining = item.effect?.usesRemaining ?? uses;
        if (uses === 0) {
          // unlimited — don't remove
        } else if (usesRemaining <= 1) {
          updatePlayer(player.id, { inventory: (player.inventory || []).filter(it => it.id !== item.id) });
        } else {
          const newInv = (player.inventory || []).map(it =>
            it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: usesRemaining - 1 } }
          );
          updatePlayer(player.id, { inventory: newInv });
        }
      }

      // Guy Legendary 1 — player picked an item, assign it to their chosen unit
      if (effectType === 'theGuyLegendary1' && req.guyPickedItem) {
        const pickedItem = { ...req.guyPickedItem, id: `guy_${Date.now()}_${Math.random().toString(36).slice(2,5)}`, heldBy: req.targetUnitKey, effect: { ...req.guyPickedItem.effect, usesRemaining: req.guyPickedItem.effect?.uses ?? 1 } };
        const freshPlayer = players.find(p => String(p.id) === String(req.playerId));
        if (freshPlayer) {
          let newInv = [...(freshPlayer.inventory || [])];
          if (req.swapItemId) newInv = newInv.filter(it => it.id !== req.swapItemId);
          newInv = [...newInv, pickedItem];
          updatePlayer(req.playerId, { inventory: newInv });
          addLog(`🎲 The Guy (Legendary) — ${player.playerName} received ${pickedItem.name}`, 'items');
        }
        return;
      }
    }

    // ── Enemy targeting effects ─────────────────────────────────────────────
    if (req.targetType === 'enemy') {
      const targetPlayerId = req.targetPlayerId;
      const targetNpcId    = req.targetNpcId;
      const unitKey        = req.targetUnitKey;
      const isNPC          = !!targetNpcId;

      if (isNPC) {
        // Apply status effect directly to NPC (applyDamageToNPC doesn't support effects)
        const npc = npcs.find(n => n.id === targetNpcId);
        if (!npc) return;
        const dur = item?.effect?.duration || 2;
        const val = item?.effect?.damagePerRound ?? item?.effect?.value ?? 2;
        let statusEntry = null;
        let logMsg = '';
        if (effectType === 'poisonVial') {
          statusEntry = { type: 'poison', value: val, duration: dur, permanent: false, sourcePlayerId: player.id };
          logMsg = `🧪 ${player.playerName} poisoned ${npc.name} (${val}hp×${dur}r)`;
        } else if (effectType === 'stunGrenade') {
          statusEntry = { type: 'stun', duration: 1, permanent: false, sourcePlayerId: player.id };
          logMsg = `💣 ${player.playerName} stunned ${npc.name}`;
        } else if (effectType === 'attackDebuffItem') {
          statusEntry = { type: 'attackDebuff', value: item?.effect?.debuffValue || 1, duration: dur, permanent: false, sourcePlayerId: player.id };
          logMsg = `⚔️↓ ${player.playerName} debuffed ${npc.name}'s attack`;
        } else if (effectType === 'defenseDebuffItem') {
          statusEntry = { type: 'defenseDebuff', value: item?.effect?.debuffValue || 1, duration: dur, permanent: false, sourcePlayerId: player.id };
          logMsg = `🛡️↓ ${player.playerName} debuffed ${npc.name}'s defense`;
        } else if (effectType === 'marked') {
          statusEntry = { type: 'marked', duration: 1, permanent: false, sourcePlayerId: player.id };
          logMsg = `🎯 ${player.playerName} marked ${npc.name}`;
        }
        if (!statusEntry) return;
        setNpcs(prev => prev.map(n => n.id === targetNpcId ? { ...n, statusEffects: [...(n.statusEffects || []), statusEntry] } : n));
        addLog(logMsg, 'combat');
      } else {
        // Apply to enemy player unit
        const targetPlayer = players.find(p => String(p.id) === String(targetPlayerId));
        if (!targetPlayer) return;
        const isCommander = unitKey === 'commander';
        const unitIdx = unitKey === 'special' ? 0 : parseInt((unitKey || '').replace('soldier', ''));
        const dur = item?.effect?.duration || 2;
        const val = item?.effect?.damagePerRound ?? item?.effect?.value ?? 2;
        const newEffect = (() => {
          if (effectType === 'poisonVial')        return { type: 'poison',       value: val,                          duration: dur };
          if (effectType === 'stunGrenade')        return { type: 'stun',                                              duration: 1   };
          if (effectType === 'attackDebuffItem')   return { type: 'attackDebuff', value: item?.effect?.debuffValue || 1, duration: dur };
          if (effectType === 'defenseDebuffItem')  return { type: 'defenseDebuff',value: item?.effect?.debuffValue || 1, duration: dur };
          if (effectType === 'marked')             return { type: 'marked',                                            duration: 1   };
          return null;
        })();
        if (!newEffect) return;
        newEffect.sourcePlayerId = player.id;
        if (isCommander) {
          updatePlayer(targetPlayerId, { commanderStats: { ...targetPlayer.commanderStats, statusEffects: [...(targetPlayer.commanderStats.statusEffects || []), newEffect] } });
        } else {
          const newSubs = (targetPlayer.subUnits || []).map((u, i) => i === unitIdx ? { ...u, statusEffects: [...(u.statusEffects || []), newEffect] } : u);
          updatePlayer(targetPlayerId, { subUnits: newSubs });
        }
        const effectLabels = { poisonVial: '🧪 Poisoned', stunGrenade: '💣 Stunned', attackDebuffItem: '⚔️↓ Attack Debuffed', defenseDebuffItem: '🛡️↓ Defense Debuffed', marked: '🎯 Marked' };
        addLog(`${effectLabels[effectType] || effectType}: ${player.playerName} → ${targetPlayer.playerName}'s ${req.targetUnitLabel}`, 'combat');
      }

      // Remove item after use
      if (item) {
        updatePlayer(player.id, { inventory: (player.inventory || []).filter(it => it.id !== item.id) });
      }
    }

    // ── Destroy Item ────────────────────────────────────────────────────────
    if (req.targetType === 'destroyItem') {
      const targetPlayer = players.find(p => String(p.id) === String(req.targetPlayerId));
      if (!targetPlayer) return;
      const newInv = (targetPlayer.inventory || []).filter(it => it.id !== req.destroyItemId);
      updatePlayer(req.targetPlayerId, { inventory: newInv });

      // Notify the targeted player
      const noticeId = `destroyed_${Date.now()}`;
      writePendingChoice(lobbyCode, noticeId, {
        choiceId: noticeId,
        type: 'destroyNotice',
        targetPlayerUid: targetPlayer.uid,
        targetPlayerId:  targetPlayer.id,
        destroyedItemName: req.destroyedItemName,
        byPlayerName:    player.playerName,
        timestamp: Date.now(),
      });
      setTimeout(() => resolvePendingChoice(lobbyCode, noticeId), 6000);

      // Remove destroyer's item too
      if (item) updatePlayer(player.id, { inventory: (player.inventory || []).filter(it => it.id !== item.id) });
      addLog(`💥 ${player.playerName} destroyed ${targetPlayer.playerName}'s "${req.destroyedItemName}"`, 'items');
      if (item) setLastItemPlayed({ item, sourcePlayerId: player.id });
    }
    // Track last item played for Mirror — covers self, enemy, and destroy paths
    if (item && req.targetType !== 'destroyItem') setLastItemPlayed({ item, sourcePlayerId: player.id });
  };

  const handleExecutePassChoice = (req) => {
    resolvePendingRequest(lobbyCode, req.reqId);
    if (req.choiceId) resolvePendingChoice(lobbyCode, req.choiceId);

    const freshSource = players.find(p => String(p.id) === String(req.playerId));
    const freshTarget = players.find(p => String(p.id) === String(req.passTargetPlayerId));
    if (!freshSource || !freshTarget) return;

    const item = req.itemId ? (freshSource.inventory || []).find(it => it.id === req.itemId) : null;
    if (!item) return;

    const sourceUnitLabel = loot.unitNameByType(freshSource, item.heldBy);
    

    if (req.passMode === 'give') {
      // ── GIVE: remove item from source, send giftNotice to target so they place it ──
      const newSourceInv = (freshSource.inventory || []).filter(it => it.id !== item.id);
      updatePlayer(freshSource.id, { inventory: newSourceInv });

      // Write giftNotice to the target player
      const noticeId = `gift_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      writePendingChoice(lobbyCode, noticeId, {
        choiceId:              noticeId,
        type:                  'giftNotice',
        targetPlayerUid:       freshTarget.uid,
        targetPlayerId:        freshTarget.id,
        initiatorPlayerName:   freshSource.playerName,
        initiatorPlayerId:     freshSource.id,
        offeredItemId:         item.id,
        offeredItemName:       item.name,
        offeredItemTier:       item.tier,
        offeredItemDescription: item.description,
        offeredItemEffect:     item.effect,
        offeredItemIsQuestItem: !!item.isQuestItem,
        offeredItemHeldBy:     req.passTargetUnitType,
        timestamp:             Date.now(),
      });
      addLog(`🎁 ${freshSource.playerName}'s ${sourceUnitLabel} gave "${item.name}" to ${freshTarget.playerName} — awaiting placement`, 'items');

    } else if (req.passMode === 'trade') {
      // ── TRADE INITIATION: send tradeRequest to target player ──
      const tradeId = `trade_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      writePendingChoice(lobbyCode, tradeId, {
        choiceId:              tradeId,
        type:                  'tradeRequest',
        targetPlayerUid:       freshTarget.uid,
        targetPlayerId:        freshTarget.id,
        initiatorPlayerName:   freshSource.playerName,
        initiatorPlayerId:     freshSource.id,
        initiatorPlayerUid:    freshSource.uid,
        initiatorUnitType:     item.heldBy,
        offeredItemId:         item.id,
        offeredItemName:       item.name,
        offeredItemTier:       item.tier,
        offeredItemDescription: item.description,
        offeredItemIsQuest:    item.isQuestItem || false,
        targetUnitType:        req.passTargetUnitType,
        timestamp:             Date.now(),
      });
      addLog(`⇄ ${freshSource.playerName} initiated a trade with ${freshTarget.playerName} — awaiting response`, 'items');
    }
  };

  // ── Handle trade/gift responses that come back as itemChoice pending requests ──
  const handleTradeGiftResponse = (req) => {
    resolvePendingRequest(lobbyCode, req.reqId);
    if (req.choiceId) resolvePendingChoice(lobbyCode, req.choiceId);

    const action = req.tradeAction;

    // ── Gift placed: target chose a unit — execute immediately, no GM window needed ──
    if (action === 'giftPlaced') {
      const freshTarget = players.find(p => String(p.id) === String(req.playerId));
      if (!freshTarget) return;
      let newInv = [...(freshTarget.inventory || [])];
      if (req.swapItemId) newInv = newInv.filter(it => it.id !== req.swapItemId);
      // Look up item across all players — source already removed it on approve
      let giftItem = null;
      players.forEach(p => { const f = (p.inventory || []).find(it => it.id === req.itemId); if (f) giftItem = f; });
      if (!giftItem) {
        giftItem = { id: req.itemId, name: req.itemName, tier: req.itemTier || 'Common', heldBy: req.passTargetUnitType, effect: req.offeredItemEffect || { type: 'manual', uses: 1, usesRemaining: 1 }, description: req.offeredItemDescription || '', isQuestItem: false };
      }
      newInv = [...newInv, { ...giftItem, heldBy: req.passTargetUnitType }];
      updatePlayer(freshTarget.id, { inventory: newInv });
      const unitLabel = loot.unitNameByType(freshTarget, req.passTargetUnitType);
      addLog(`🎁 ${freshTarget.playerName}'s ${unitLabel} received "${req.itemName}"`, 'items');
      return;
    }

    // ── Trade: target offered an item back ──
    if (action === 'offer') {
      const initiator = players.find(p => String(p.id) === String(req.passTargetPlayerId));
      const target    = players.find(p => String(p.id) === String(req.playerId));
      if (!initiator || !target) return;
      const counterItem = (target.inventory || []).find(it => it.id === req.passTradeItemId);
      // Send tradeReview to initiator (player1)
      const reviewId = `tradereview_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      writePendingChoice(lobbyCode, reviewId, {
        choiceId:              reviewId,
        type:                  'tradeReview',
        targetPlayerUid:       req.passTargetPlayerUid || initiator.uid,  // ← player1.uid (who sees this)
        targetPlayerId:        initiator.id,
        initiatorPlayerName:   initiator.playerName,
        targetPlayerName:      target.playerName,
        targetPlayerId2:       target.id,       // player2's id (for accept to find them)
        targetPlayerUid2:      target.uid,      // player2's uid (renamed — NOT targetPlayerUid to avoid overwrite)
        targetUnitType:        req.passTargetUnitType,
        myItemId:              req.itemId,
        myItemName:            req.itemName,
        myItemTier:            req.itemTier,
        counterItemId:         counterItem?.id,
        counterItemName:       counterItem?.name,
        counterItemTier:       counterItem?.tier,
        counterItemDescription: counterItem?.description,
        timestamp:             Date.now(),
      });
      addLog(`⇄ ${target.playerName} offered "${counterItem?.name || 'an item'}" in return — awaiting ${initiator.playerName}'s decision`, 'items');
      return;
    }

    // ── Trade: target denied — notify initiator, no GM window needed ──
    if (action === 'deny') {
      const initiator = players.find(p => String(p.id) === String(req.passTargetPlayerId));
      const target    = players.find(p => String(p.id) === String(req.playerId));
      if (!initiator) return;
      const resultId = `result_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      writePendingChoice(lobbyCode, resultId, {
        choiceId:        resultId,
        type:            'tradeResult',
        targetPlayerUid: req.passTargetPlayerUid || initiator.uid,
        resultIcon:      '❌',
        resultTitle:     'Trade Denied',
        resultMessage:   `${target?.playerName || 'The other player'} declined your trade offer.`,
        timestamp:       Date.now(),
      });
      addLog(`❌ ${target?.playerName || 'Player'} denied the trade with ${initiator.playerName}`, 'items');
      return;
    }

    // ── Trade: initiator accepted — show GM final confirmation window ──
    if (action === 'accept') {
      const freshSource = players.find(p => String(p.id) === String(req.playerId));           // player1 (initiator)
      const freshTarget = players.find(p => String(p.id) === String(req.passTargetPlayerId)); // player2 (target)
      if (!freshSource || !freshTarget) return;
      const myItem    = (freshSource.inventory || []).find(it => it.id === req.itemId);
      const theirItem = (freshTarget.inventory || []).find(it => it.id === req.passTradeItemId);
      if (!myItem || !theirItem) return;
      setGmTradeResult({
        outcome:    'accepted',
        p1Name:     freshSource.playerName, p1Item: myItem.name,    p1ItemId: myItem.id,    p1Id: freshSource.id,
        p2Name:     freshTarget.playerName, p2Item: theirItem.name, p2ItemId: theirItem.id, p2Id: freshTarget.id,
        // Each item keeps its current heldBy — the traded item lands on the same unit slot
        p1HeldBy:   myItem.heldBy,     // unit on player1 that receives theirItem
        p2HeldBy:   theirItem.heldBy,  // unit on player2 that receives myItem
        execReq:    req,
      });
      return;
    }

    // ── Trade: initiator countered (bounce trade request back to target) ──
    if (action === 'counter') {
      const initiator = players.find(p => String(p.id) === String(req.playerId));
      const target    = players.find(p => String(p.id) === String(req.passTargetPlayerId));
      if (!initiator || !target) return;
      const myItem = (initiator.inventory || []).find(it => it.id === req.itemId);
      if (!myItem) return;
      const tradeId = `trade_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      writePendingChoice(lobbyCode, tradeId, {
        choiceId:              tradeId,
        type:                  'tradeRequest',
        targetPlayerUid:       req.passTargetPlayerUid || target.uid,
        targetPlayerId:        target.id,
        initiatorPlayerName:   initiator.playerName,
        initiatorPlayerId:     initiator.id,
        initiatorPlayerUid:    initiator.uid,
        initiatorUnitType:     myItem.heldBy,
        offeredItemId:         myItem.id,
        offeredItemName:       myItem.name,
        offeredItemTier:       myItem.tier,
        offeredItemDescription: myItem.description,
        targetUnitType:        req.passTargetUnitType,
        isCounter:             true,
        timestamp:             Date.now(),
      });
      addLog(`🔄 ${initiator.playerName} countered — trade sent back to ${target.playerName}`, 'items');
      return;
    }

    // ── Trade: initiator denied/cancelled — notify target, no GM window needed ──
    if (action === 'cancel') {
      const initiator = players.find(p => String(p.id) === String(req.playerId));
      const target    = players.find(p => String(p.id) === String(req.passTargetPlayerId));
      if (target?.uid) {
        const resultId = `result_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        writePendingChoice(lobbyCode, resultId, {
          choiceId:        resultId,
          type:            'tradeResult',
          targetPlayerUid: req.passTargetPlayerUid || target.uid,
          resultIcon:      '❌',
          resultTitle:     'Trade Cancelled',
          resultMessage:   `${initiator?.playerName || 'The other player'} declined the trade.`,
          timestamp:       Date.now(),
        });
      }
      addLog(`❌ Trade cancelled by ${initiator?.playerName || 'player'}`, 'items');
      return;
    }
  };

  const handleApproveRequest = (req) => {
    const attacker = players.find(p => String(p.id) === String(req.playerId));
    if (!attacker || attacker.isAbsent) { handleDenyRequest(req); return; }

    // Build target data from the request
    const isNPCTarget    = req.targetType === 'npc';
    const targetNPCId    = isNPCTarget ? req.targetId : null;
    

    // Build target squad members for DamageDistribution
    // NPC target: use existing targetNPCIds path
    // Player target with specific units: build from targetUnitKeys
    // Player target without units (legacy): target the whole player (commander)
    let targetSquadMembers = [];
    if (isNPCTarget) {
      const targetNPC = npcs.find(n => n.id === req.targetId);
      if (targetNPC) {
        targetSquadMembers = [{ isNPC: true, npcId: targetNPC.id, name: targetNPC.name }];
      }
    } else if (Array.isArray(req.targetUnitKeys) && req.targetUnitKeys.length > 0) {
      // New flow: player selected specific units
      req.targetUnitKeys.forEach((unitKey, i) => {
        targetSquadMembers.push({
          isNPC: false,
          playerId: req.targetId,
          unitType: unitKey,
          name: req.targetUnitLabels?.[i] || unitKey,
        });
      });
    } else {
      // Legacy fallback: just the commander
      targetSquadMembers = [{
        isNPC: false,
        playerId: req.targetId,
        unitType: 'commander',
        name: req.targetName,
      }];
    }
    // (calculator counts initiator separately via attackingUnitType)
    const isSquad = req.isSquadAttack && Array.isArray(req.squadUnits) && req.squadUnits.length > 0;
    const squadMembers = isSquad
      ? req.squadUnits.filter(k => k !== req.unitKey)
      : [];
    const squadMemberHits = {};
    if (isSquad) {
      // Initiator gets a hits entry too
      squadMemberHits[req.unitKey] = 0;
      squadMembers.forEach(uKey => { squadMemberHits[uKey] = 0; });
    }

    // openCalculator sets showCalculator + seeds basic data, then we override with full pre-fill
    openCalculator(req.playerId, req.action, req.unitKey);
    // Override with fully pre-filled data (target, squad) — runs synchronously after openCalculator
    setCalculatorData({
      requestId: req.reqId,
      attackerId:           req.playerId,
      attackerName:         attacker.playerName,
      attackingUnitType:    req.unitKey,
      attackerIsSquad:      isSquad,
      attackerSquadMembers: squadMembers,
      squadMemberHits,
      action:               req.action,
      // Pre-fill NPC target
      targetNPCId,
      targetNPCIds:         targetNPCId ? [targetNPCId] : [],
      // Pre-fill player target
      // Always use the targetSquadMembers path for player targets —
      // setting targetId with no unitType causes a crash in CalculatorD20
      targetId:             null,
      targetIsSquad:        targetSquadMembers.length > 0,
      targetSquadMembers,
      soloHits:             0,
      npcs,
    });
  };

  const handleDenyRequest = (req) => {
    resolvePendingRequest(lobbyCode, req.reqId);
    // Write a brief "denied" notice the player can detect
    const noticeId = `deny_${req.reqId}`;
    writePendingRequest(lobbyCode, noticeId, {
      type: 'denied',
      reqId: noticeId,
      targetPlayerId: players.find(p => String(p.id) === String(req.playerId))?.uid ?? req.playerId,
      timestamp: Date.now(),
    });
    // Auto-clear after 4 seconds
    setTimeout(() => resolvePendingRequest(lobbyCode, noticeId), 4000);
  };

  // Effect types that require the player to make a choice before GM executes
  const PLAYER_CHOICE_EFFECTS = [
    // Enemy targeting
    'poisonVial', 'stunGrenade', 'attackDebuffItem', 'defenseDebuffItem', 'marked', 'destroyItem',
    // Own unit targeting
    'heal', 'maxHP', 'shieldWall', 'counterStrike',
    'cleanse', 'fullCleanse', 'resurrect', 'extraSlot',
  ];

  const handleApproveItemRequest = (req) => {
    const player = players.find(p => String(p.id) === String(req.playerId));
    if (!player) { handleDenyRequest(req); return; }
    const item = player.inventory?.find(entry => entry.id === req.itemId);
    if (!item) { handleDenyRequest(req); return; }

    // Auto-execute simple destructive actions — no choice needed
    if (req.action === 'drop' || req.action === 'useKey') {
      updatePlayer(player.id, { inventory: (player.inventory || []).filter(it => it.id !== item.id) });
      // Remove the request in the same commit as the updated inventory.
      acknowledgeWithSave(req.reqId);
      return;
    }
    resolvePendingRequest(lobbyCode, req.reqId);

    // The Guy — open specialized DM confirm modal
    if (req.action === 'use' && req.itemEffect === 'theGuy') {
      setGuyTargetUnit(null);
      setGuyConfirmModal({ req, player });
      return;
    }

    // attackBonus / defenseBonus — auto-execute, no player picker needed
    // Sets pending bonus on the player; calculator picks it up on next roll
    if (req.action === 'use' && (req.itemEffect === 'attackBonus' || req.itemEffect === 'defenseBonus')) {
      const item = req.itemId ? (player.inventory || []).find(it => it.id === req.itemId) : null;
      if (item) {
        const bonusKey = req.itemEffect === 'attackBonus' ? 'pendingAttackBonus' : 'pendingDefenseBonus';
        const val = item.effect?.value || 1;
        const label = req.itemEffect === 'attackBonus' ? '⚔️↑' : '🛡️↑';
        // Consume item
        const uses = item.effect?.uses ?? 1;
        const usesRemaining = item.effect?.usesRemaining ?? uses;
        let newInv;
        if (uses === 0) {
          newInv = player.inventory; // unlimited
        } else if (usesRemaining <= 1) {
          newInv = (player.inventory || []).filter(it => it.id !== item.id);
        } else {
          newInv = (player.inventory || []).map(it => it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: usesRemaining - 1 } });
        }
        updatePlayer(player.id, { [bonusKey]: (player[bonusKey] || 0) + val, inventory: newInv });
        setLastItemPlayed({ item, sourcePlayerId: player.id });
        addLog(`${label} ${player.playerName} primed +${val} ${req.itemEffect === 'attackBonus' ? 'attack' : 'defense'} bonus — applies on next roll`, 'items');
      }
      return;
    }

    // For 'use' — check if this effect needs a player-side choice
    if (req.action === 'use' && PLAYER_CHOICE_EFFECTS.includes(req.itemEffect)) {
      const choiceId = `choice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      writePendingChoice(lobbyCode, choiceId, {
        choiceId,
        targetPlayerUid: player.uid,
        targetPlayerId:  player.id,
        playerName:      player.playerName,
        itemId:          req.itemId,
        itemName:        req.itemName,
        itemEffect:      req.itemEffect,
        // Pass full game context the player needs to make their choice
        allPlayers:      players.map(p => ({
          id: p.id, uid: p.uid, playerName: p.playerName, playerColor: p.playerColor,
          commanderStats: p.commanderStats,
          subUnits: p.subUnits,
          inventory: p.inventory,
          commander: p.commander,
        })),
        npcs: npcs.filter(n => n.active && !n.isDead).map(n => ({ id: n.id, name: n.name, hp: n.hp, maxHp: n.maxHp })),
        timestamp: Date.now(),
      });
      return;
    }

    // 'pass' — send the player a picker so they choose target player + unit
    if (req.action === 'pass') {
      const choiceId = `passchoice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      writePendingChoice(lobbyCode, choiceId, {
        choiceId,
        type:            'passChoice',
        targetPlayerUid: player.uid,
        targetPlayerId:  player.id,
        playerName:      player.playerName,
        itemId:          req.itemId,
        itemName:        req.itemName,
        itemEffect:      req.itemEffect,
        timestamp:       Date.now(),
      });
      return;
    }

    // ── 'use' with no-target / global effects — auto-execute on approval ───
    if (req.action === 'use') {
      const item = req.itemId
        ? (player.inventory || []).find(it => it.id === req.itemId)
        : null;
      const ef   = item?.effect;
      if (!ef) return;

      const dmgPerRound = ef.damagePerRound || 2;
      const duration    = ef.duration || 3;

      const consumeItem = () => {
        // Always track this as the last-played item (for Mirror to copy)
        setLastItemPlayed({ item, sourcePlayerId: player.id });
        // Re-read fresh player inventory to avoid stale closure
        const fresh = players.find(p => String(p.id) === String(req.playerId));
        if (!fresh) return;
        const uses          = ef.uses ?? 1;
        const usesRemaining = ef.usesRemaining ?? uses;
        if (uses === 0) return; // unlimited — keep in inventory, tracking already done above
        if (usesRemaining <= 1) {
          updatePlayer(player.id, { inventory: (fresh.inventory || []).filter(it => it.id !== item.id) });
        } else {
          const newInv = (fresh.inventory || []).map(it =>
            it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: usesRemaining - 1 } }
          );
          updatePlayer(player.id, { inventory: newInv });
        }
      };

      if (ef.type === 'npcPlague') {
        const poisonEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false, sourcePlayerId: player.id };
        setNpcs(prev => prev.map(n =>
          n.active && !n.isDead ? { ...n, statusEffects: [...(n.statusEffects || []), poisonEntry] } : n
        ));
        consumeItem();
        addLog(`☠️ ${player.playerName} unleashed NPC Plague! All active NPCs are poisoned (${dmgPerRound}hp×${duration}r).`, 'items');
        return;
      }

      if (ef.type === 'playerPlague') {
        const poisonEntry = { type: 'poison', value: dmgPerRound, duration, permanent: false, sourcePlayerId: player.id };
        players.forEach(p => {
          if (String(p.id) === String(player.id)) return;
          const newCmdStats = { ...p.commanderStats, statusEffects: [...(p.commanderStats.statusEffects || []), poisonEntry] };
          const newSubs     = (p.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), poisonEntry] } : u);
          updatePlayer(p.id, { commanderStats: newCmdStats, subUnits: newSubs });
        });
        consumeItem();
        addLog(`☠️ ${player.playerName} unleashed Player Plague! All enemy units are poisoned (${dmgPerRound}hp×${duration}r).`, 'items');
        return;
      }

      if (ef.type === 'crownsFavor') {
        const buffDuration = ef.duration || 1;
        const buffEntry    = { type: 'attackBuff', value: 1, duration: buffDuration, permanent: false };
        const freshSrc     = players.find(p => String(p.id) === String(player.id));
        if (freshSrc) {
          const newCmdStats = { ...freshSrc.commanderStats, statusEffects: [...(freshSrc.commanderStats.statusEffects || []), buffEntry] };
          const newSubs     = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), buffEntry] } : u);
          updatePlayer(freshSrc.id, { commanderStats: newCmdStats, subUnits: newSubs });
        }
        consumeItem();
        addLog(`👑 Crown's Favor! ${player.playerName}'s faction gains +1 to all rolls for ${buffDuration} round(s).`, 'items');
        return;
      }

      if (ef.type === 'nullify') {
        const lastEf = lastItemPlayed?.item?.effect;
        const effectTypeToRemove = lastEf ? ({
          poisonVial: 'poison', npcPlague: 'poison', playerPlague: 'poison',
          stunGrenade: 'stun', attackDebuffItem: 'attackDebuff',
          defenseDebuffItem: 'defenseDebuff', marked: 'marked',
          shieldWall: 'shieldWall', counterStrike: 'counterStrike',
          attackBonus: 'attackBuff', crownsFavor: 'attackBuff',
          defenseBonus: 'defenseBuff',
        }[lastEf.type] || null) : null;
        const removeLastEffect = (effects) => {
          if (effectTypeToRemove) {
            const idx = [...effects].reverse().findIndex(e => e.type === effectTypeToRemove);
            if (idx !== -1) return effects.filter((_, i) => i !== effects.length - 1 - idx);
          }
          return effects.length > 0 ? effects.slice(0, -1) : [];
        };
        const freshSrc = players.find(p => String(p.id) === String(player.id));
        if (freshSrc) {
          const newCmdStats = { ...freshSrc.commanderStats, statusEffects: removeLastEffect(freshSrc.commanderStats.statusEffects || []) };
          const newSubs     = (freshSrc.subUnits || []).map(u => ({ ...u, statusEffects: removeLastEffect(u.statusEffects || []) }));
          updatePlayer(freshSrc.id, { commanderStats: newCmdStats, subUnits: newSubs });
        }
        consumeItem();
        const label = effectTypeToRemove ? (lastItemPlayed?.item?.name || 'last effect') : 'last effect';
        addLog(`🚫 ${player.playerName} used Nullify — ${label} removed from all own units!`, 'items');
        return;
      }

      if (ef.type === 'mirror') {
        if (!lastItemPlayed) {
          addLog(`🪞 Mirror failed — no item has been played yet.`, 'items');
          consumeItem();
          return;
        }
        const { item: mirroredItem } = lastItemPlayed;
        const mef = mirroredItem.effect;
        if (mef?.type === 'mirror' || mef?.type === 'nullify') {
          addLog(`🪞 Mirror cannot copy Mirror or Nullify.`, 'items');
          consumeItem();
          return;
        }
        const enemyTargetTypes = ['poisonVial','stunGrenade','attackDebuffItem','defenseDebuffItem','marked'];
        const globalTypes      = ['npcPlague','playerPlague','crownsFavor'];
        const selfTypes        = ['cleanse','fullCleanse','shieldWall','counterStrike','resurrect'];
        if (enemyTargetTypes.includes(mef?.type)) {
          // Need a target — open enemy picker with the mirrored item
          setEnemyItemModal({ sourcePlayer: player, item: { ...mirroredItem, id: `mirror_${Date.now()}` }, isMirror: true, originalItemId: item.id, mirrorSourcePlayerId: player.id });
          setEnemyTargetMode(null);
          updatePlayer(player.id, { inventory: (player.inventory || []).filter(it => it.id !== item.id) });
          setLastItemPlayed({ item, sourcePlayerId: player.id });
        } else if (globalTypes.includes(mef?.type)) {
          const mDmg = mef.damagePerRound || 2;
          const mDur = mef.duration || 3;
          const poisonEntry = { type: 'poison', value: mDmg, duration: mDur, permanent: false, sourcePlayerId: player.id };
          if (mef.type === 'npcPlague') {
            setNpcs(prev => prev.map(n => n.active && !n.isDead ? { ...n, statusEffects: [...(n.statusEffects || []), poisonEntry] } : n));
            addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — all active NPCs poisoned (${mDmg}hp×${mDur}r)!`, 'items');
          } else if (mef.type === 'playerPlague') {
            players.forEach(p => {
              if (String(p.id) === String(player.id)) return;
              const newCmd  = { ...p.commanderStats, statusEffects: [...(p.commanderStats.statusEffects || []), poisonEntry] };
              const newSubs = (p.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), poisonEntry] } : u);
              updatePlayer(p.id, { commanderStats: newCmd, subUnits: newSubs });
            });
            addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — all enemy units poisoned (${mDmg}hp×${mDur}r)!`, 'items');
          } else if (mef.type === 'crownsFavor') {
            const mBufDur = mef.duration || 1;
            const buffEntry = { type: 'attackBuff', value: 1, duration: mBufDur, permanent: false };
            const freshSrc  = players.find(p => String(p.id) === String(player.id));
            if (freshSrc) {
              const newCmd  = { ...freshSrc.commanderStats, statusEffects: [...(freshSrc.commanderStats.statusEffects || []), buffEntry] };
              const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: [...(u.statusEffects || []), buffEntry] } : u);
              updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
            }
            addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — faction gains +1 to all rolls for ${mBufDur} round(s)!`, 'items');
          }
          consumeItem();
        } else if (selfTypes.includes(mef?.type)) {
          const freshSrc = players.find(p => String(p.id) === String(player.id));
          if (freshSrc) {
            const mDuration2 = mef.duration || 1;
            const addEff = (effects, entry) => [...(effects || []), entry];
            if (mef.type === 'shieldWall') {
              const entry   = { type: 'shieldWall', shieldedPlayerId: player.id, duration: mDuration2, permanent: false };
              const newCmd  = { ...freshSrc.commanderStats, statusEffects: addEff(freshSrc.commanderStats.statusEffects, entry) };
              const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: addEff(u.statusEffects, entry) } : u);
              updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
              addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — Shield Wall active!`, 'items');
            } else if (mef.type === 'counterStrike') {
              const entry   = { type: 'counterStrike', duration: mDuration2, permanent: false };
              const newCmd  = { ...freshSrc.commanderStats, statusEffects: addEff(freshSrc.commanderStats.statusEffects, entry) };
              const newSubs = (freshSrc.subUnits || []).map(u => u.hp > 0 ? { ...u, statusEffects: addEff(u.statusEffects, entry) } : u);
              updatePlayer(freshSrc.id, { commanderStats: newCmd, subUnits: newSubs });
              addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — Counter Strike active!`, 'items');
            } else {
              // cleanse, fullCleanse, resurrect need a unit choice — log it for the DM
              addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}" — select a unit on their card.`, 'items');
            }
          }
          consumeItem();
        } else {
          consumeItem();
          addLog(`🪞 ${player.playerName} mirrored "${mirroredItem.name}"!`, 'items');
        }
        return;
      }

      // 'manual' and any unrecognised effect — just consume the item, DM narrates the effect
      if (ef.type === 'manual' || ef.type === 'none') {
        consumeItem();
        addLog(`✦ ${player.playerName} used "${req.itemName}".`, 'items');
        return;
      }
    }
  };

  // ── The Guy — execute the rolled outcome ──────────────────────────────────
  const handleExecuteGuy = (req, player, extraData = {}) => {
    const { guyRoll, itemTier } = req;
    const tier = itemTier || 'Common';

    // Remove the item from inventory first (one-time use) — look up by id
    const removeItem = (p) => {
      if (!req.itemId) return;
      updatePlayer(p.id, { inventory: (p.inventory || []).filter(it => it.id !== req.itemId) });
    };

    if (tier === 'Common') {
      if (guyRoll === 1) {
        // +2 attack buff on commander (consumed on next calculator roll)
        const newEffect = { type: 'attackBuff', value: 2, duration: 1, permanent: false };
        const existing = player.commanderStats.statusEffects || [];
        updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...existing, newEffect] } });
        addLog(`🎲 The Guy (Common) — ${player.playerName} gets +2 to next attack roll`, 'combat');
        removeItem(player);
      } else if (guyRoll === 2) {
        // Heal 2HP — DM picks unit via guyUnitTarget passed in extraData
        const { targetUnitKey, targetUnitLabel } = extraData;
        if (!targetUnitKey) return; // needs unit selection first
        const isCommander = targetUnitKey === 'commander';
        const unitIdx = targetUnitKey === 'special' ? 0 : parseInt((targetUnitKey || '').replace('soldier', ''));
        if (isCommander) {
          const newHp = Math.min(player.commanderStats.hp + 2, player.commanderStats.maxHp);
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, hp: newHp } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, hp: Math.min(u.hp + 2, u.maxHp) } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`🎲 The Guy (Common) — healed ${player.playerName}'s ${targetUnitLabel} 2hp`, 'combat');
        removeItem(player);
      } else if (guyRoll === 3) {
        // Send player a target picker — they choose NPC or player unit, then DM gets calculator
        addLog(`🎲 The Guy (Common) — ${player.playerName} picks a target for 1d10 unblockable damage`, 'combat');
        removeItem(player);
        setGuyConfirmModal(null);
        const choiceId = `choice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        writePendingChoice(lobbyCode, choiceId, {
          choiceId, type: 'guyTargetPick',
          targetPlayerUid: player.uid,
          targetPlayerId: player.id,
          playerName: player.playerName,
          dice: '1d10', numRolls: 1, dieType: 'd10',
          timestamp: Date.now(),
        });
        return;
      } else if (guyRoll === 4) {
        // Cleanse squad units of poison, burn, stun
        const cleansedSubs = (player.subUnits || []).map(u => ({
          ...u,
          statusEffects: (u.statusEffects || []).filter(ef => !['poison','burn','stun'].includes(ef.type)),
        }));
        updatePlayer(player.id, { subUnits: cleansedSubs });
        addLog(`🎲 The Guy (Common) — ${player.playerName}'s squad cleansed of poison, burn & stun`, 'combat');
        removeItem(player);
      }
    } else if (tier === 'Rare') {
      if (guyRoll === 1) {
        // Heal 5HP — needs unit selection
        const { targetUnitKey, targetUnitLabel } = extraData;
        if (!targetUnitKey) return;
        const isCommander = targetUnitKey === 'commander';
        const unitIdx = targetUnitKey === 'special' ? 0 : parseInt((targetUnitKey || '').replace('soldier', ''));
        if (isCommander) {
          const newHp = Math.min(player.commanderStats.hp + 5, player.commanderStats.maxHp);
          updatePlayer(player.id, { commanderStats: { ...player.commanderStats, hp: newHp } });
        } else {
          const newSubs = (player.subUnits || []).map((u, i) => i === unitIdx ? { ...u, hp: Math.min(u.hp + 5, u.maxHp) } : u);
          updatePlayer(player.id, { subUnits: newSubs });
        }
        addLog(`🎲 The Guy (Rare) — healed ${player.playerName}'s ${targetUnitLabel} 5hp`, 'combat');
        removeItem(player);
      } else if (guyRoll === 2) {
        // Extra 10" movement — visual status badge on commander, DM removes manually
        const newEffect = { type: 'movementBoost', value: 10, duration: 999, permanent: true };
        const existing = player.commanderStats.statusEffects || [];
        updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...existing, newEffect] } });
        addLog(`🎲 The Guy (Rare) — ${player.playerName} gets +10″ movement`, 'combat');
        removeItem(player);
      } else if (guyRoll === 3) {
        // Send player a target picker — they choose NPC or player unit, then DM gets calculator
        addLog(`🎲 The Guy (Rare) — ${player.playerName} picks a target for 2d10 unblockable damage`, 'combat');
        removeItem(player);
        setGuyConfirmModal(null);
        const choiceId = `choice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        writePendingChoice(lobbyCode, choiceId, {
          choiceId, type: 'guyTargetPick',
          targetPlayerUid: player.uid,
          targetPlayerId: player.id,
          playerName: player.playerName,
          dice: '2d10', numRolls: 2, dieType: 'd10',
          timestamp: Date.now(),
        });
        return;
      } else if (guyRoll === 4) {
        // +5 defense buff on commander
        const newEffect = { type: 'defenseBuff', value: 5, duration: 1, permanent: false };
        const existing = player.commanderStats.statusEffects || [];
        updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...existing, newEffect] } });
        addLog(`🎲 The Guy (Rare) — ${player.playerName} gets +5 to next defense roll`, 'combat');
        removeItem(player);
      }
    } else if (tier === 'Legendary') {
      if (guyRoll === 1) {
        // Send player a loot picker (Common + Rare items from pool)
        removeItem(player);
        const choiceId = `choice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        writePendingChoice(lobbyCode, choiceId, {
          choiceId,
          type: 'guyItemPick',
          targetPlayerUid: player.uid,
          targetPlayerId: player.id,
          playerName: player.playerName,
          lootPool: lootPool.filter(it => ['Common','Rare'].includes(it.tier)),
          timestamp: Date.now(),
        });
        addLog(`🎲 The Guy (Legendary) — ${player.playerName} picks a Common or Rare item`, 'items');
      } else if (guyRoll === 2) {
        // Poison all NPCs (npcPlague)
        const poisonEntry = { type: 'poison', value: 2, duration: 2, permanent: false, sourcePlayerId: player.id };
        setNpcs(prev => prev.map(n => n.active && !n.isDead ? { ...n, statusEffects: [...(n.statusEffects || []), poisonEntry] } : n));
        addLog(`🎲 The Guy (Legendary) — ${player.playerName} poisoned all NPCs`, 'combat');
        removeItem(player);
      } else if (guyRoll === 3) {
        // Close Call — absorb next damage instance
        const newEffect = { type: 'closeCall', duration: 999, permanent: true };
        const existing = player.commanderStats.statusEffects || [];
        updatePlayer(player.id, { commanderStats: { ...player.commanderStats, statusEffects: [...existing, newEffect] } });
        addLog(`🎲 The Guy (Legendary) — ${player.playerName} will absorb their next hit`, 'combat');
        removeItem(player);
      } else if (guyRoll === 4) {
        // Revive — needs unit selection from extraData
        const { targetUnitKey, targetUnitLabel } = extraData;
        if (!targetUnitKey) return;
        const unitIdx = targetUnitKey === 'special' ? 0 : parseInt((targetUnitKey || '').replace('soldier', ''));
        const newSubs = (player.subUnits || []).map((u, i) => {
          if (i !== unitIdx) return u;
          return { ...u, hp: u.maxHp, livesRemaining: 0 };
        });
        updatePlayer(player.id, { subUnits: newSubs });
        addLog(`🎲 The Guy (Legendary) — ${player.playerName}'s ${targetUnitLabel} revived at full HP`, 'combat');
        removeItem(player);
      }
    }
    setGuyConfirmModal(null);
  };

  return {
    appliedItems, acknowledgeItems, acknowledgeWithSave,
    firstRequest, firstItemRequest, firstItemChoice, firstPassChoice, firstEndTurnRequest,
    queueBehindAttack, queueBehindItem, handleExecuteItemChoice, handleExecutePassChoice,
    handleApproveRequest, handleDenyRequest, handleApproveItemRequest, handleExecuteGuy
  };
}
