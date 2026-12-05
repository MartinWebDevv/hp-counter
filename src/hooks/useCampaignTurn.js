import { useState, useRef } from 'react';
import { unitNameByType } from '../utils/unitUtils';

/**
 * useCampaignTurn
 * Manages campaign-mode turn rotation, NPC attack calculator, and First Strike.
 */
export const useCampaignTurn = (
  players,
  activeNPCs,
  getNPCById,
  playersWhoActedThisRound,
  currentRound,
  endTurn,           // now = endTurnSideEffectsOnly — fires cooldowns + timer callbacks only
  addLog,
  updatePlayer,
  setNpcs,
  applyDamageToNPC,
  trackVP,
  onRoundAdvance = null,
  onUnitDied = null,
  onCreateTimer = null,
  onTurnStart = null,
  onGuyCloseCall = null,
  setPlayersWhoActedThisRound = null,  // direct setter — avoids double-accounting with endTurn
  setCurrentRound = null               // direct setter — campaign owns round advancement
) => {
  const [cursor, setCursor] = useState({ index: 0, actor: null });
  const [npcsWhoActedThisRound, setNpcsWhoActedThisRound] = useState([]);

  // ── NPC Attack calculator state ───────────────────────────────────────────
  const [npcAttackData,              setNpcAttackData]              = useState(null);
  const [showNPCCalculator,          setShowNPCCalculator]          = useState(false);
  const [isSquadAttack,              setIsSquadAttack]              = useState(false);
  const [npcDamageDistribution,      setNpcDamageDistribution]      = useState({});
  const [showNPCDamageDistribution,  setShowNPCDamageDistribution]  = useState(false);

  // ── Rebuttal state (#8) ──────────────────────────────────────────────────
  const [rebuttalModal, setRebuttalModal] = useState(null); // { npcId, npcName, attacks }
  const [npcBuffModal,  setNpcBuffModal]  = useState(null); // { sourceNpcId, sourceNpcName, attack, selectedNpcIds }

  const openRebuttal = (npcId, aggressorPlayerId, aggressorUnitTypes) => {
    const npc = getNPCById(npcId);
    if (!npc || !npc.active || npc.isDead) return;
    if (npc.hasRebuttal === false) return; // rebuttal disabled for this NPC
    const attackMoves = (npc.attacks || []).filter(a => (a.attackType || 'attack') === 'attack');
    if (attackMoves.length === 0) return;
    setRebuttalModal({ npcId, npcName: npc.name, attacks: attackMoves, aggressorPlayerId, aggressorUnitTypes: aggressorUnitTypes || [] });
  };

  const confirmRebuttal = (attackIndex) => {
    if (!rebuttalModal) return;
    openNPCAttack(rebuttalModal.npcId, attackIndex, {
      prefilledPlayerId: rebuttalModal.aggressorPlayerId,
      prefilledUnitTypes: rebuttalModal.aggressorUnitTypes,
    });
    setRebuttalModal(null);
  };

  const dismissRebuttal = () => setRebuttalModal(null);

  // ── First Strike state ────────────────────────────────────────────────────
  const [firstStrikeModal,    setFirstStrikeModal]    = useState(null); // { npcId }
  const [firstStrikeSelected, setFirstStrikeSelected] = useState([]);

  const lastAttackerIdRef = useRef(null);
  const [lastAggressors, setLastAggressors] = useState({}); // { npcId: playerId }

  // ── Turn order ────────────────────────────────────────────────────────────

  const buildTurnOrder = (roster = players) => {
    // Players always in order — skip absent players
    const order = [];
    roster.forEach(p => {
      if (p.isAbsent) return;
      order.push({ type: 'player', id: p.id });
    });

    const rebuttalNPCs    = [];
    const nonRebuttalNPCs = [];

    activeNPCs.forEach(npc => {
      const aggressorId = lastAggressors[npc.id];
      if (!aggressorId) return; // not yet aggroed or activated — hidden from turn order
      if (npc.hasRebuttal === false) {
        nonRebuttalNPCs.push(npc);
      } else {
        rebuttalNPCs.push({ npc, aggressorId });
      }
    });

    // Rebuttal NPCs: insert after their last aggressor (visual-only, skipped in endCampaignTurn)
    rebuttalNPCs.forEach(({ npc, aggressorId }) => {
      // '__activated__' sentinel means no specific aggressor — append at end among players
      if (aggressorId === '__activated__') {
        order.push({ type: 'npc', id: npc.id, isRebuttal: true });
        return;
      }
      const idx = order.findIndex(e => e.type === 'player' && e.id === aggressorId);
      if (idx !== -1) {
        order.splice(idx + 1, 0, { type: 'npc', id: npc.id, isRebuttal: true });
      } else {
        order.push({ type: 'npc', id: npc.id, isRebuttal: true });
      }
    });

    // Non-rebuttal NPCs: always appended after all players, in order of activation/aggro
    nonRebuttalNPCs.forEach(npc => {
      order.push({ type: 'npc', id: npc.id, isRebuttal: false });
    });

    return order;
  };

  const order = buildTurnOrder();
  const sameActor = cursor.actor && order.findIndex(entry =>
    entry.type === cursor.actor.type && String(entry.id) === String(cursor.actor.id));
  const eligible = entry => entry && !entry.isRebuttal;
  const remaining = order.findIndex(entry => eligible(entry) && (entry.type === 'npc'
    || !playersWhoActedThisRound.includes(entry.id)));
  const position = Math.min(cursor.index, Math.max(0, order.length - 1));
  const campaignTurnIndex = cursor.actor && sameActor >= 0 ? sameActor
    : (!cursor.actor && eligible(order[position]) ? position : Math.max(0, remaining));
  const activeActor = order[campaignTurnIndex];
  if (activeActor && (!cursor.actor || sameActor < 0)) {
    setCursor({ index: campaignTurnIndex, actor: activeActor });
  }
  const setCampaignTurnIndex = (index, actor = order[index] ?? null) => setCursor({ index, actor });

  const endCampaignTurn = () => {
    const campaignTurnOrder = buildTurnOrder();
    if (campaignTurnOrder.length === 0) return;

    const current = campaignTurnOrder[campaignTurnIndex];
    if (!current) return;

    // NPCs: rebuttal NPCs are visual-only markers — skip them automatically.
    // Non-rebuttal NPCs hold the active turn — the DM manually advances past them.
    if (current.type === 'npc') {
      if (current.isRebuttal !== false) {
        // Rebuttal NPC — skip automatically
        const freshOrder = buildTurnOrder();
        let nextIndex = (campaignTurnIndex + 1) % Math.max(freshOrder.length, 1);
        let attempts = 0;
        while (attempts < freshOrder.length) {
          const candidate = freshOrder[nextIndex];
          if (!candidate || candidate.type === 'player' || candidate.isRebuttal === false) break;
          nextIndex = (nextIndex + 1) % freshOrder.length;
          attempts++;
        }
        setCampaignTurnIndex(nextIndex);
        return;
      } else {
        // Non-rebuttal NPC — check if more non-rebuttal NPCs remain after this one
        const freshOrder = buildTurnOrder();
        const pendingNonRebuttalNPCs = freshOrder
          .map((e, i) => ({ ...e, idx: i }))
          .filter(e => e.type === 'npc' && e.isRebuttal === false && e.idx > campaignTurnIndex);

        if (pendingNonRebuttalNPCs.length > 0) {
          // More non-rebuttal NPCs — advance to the next one
          setCampaignTurnIndex(pendingNonRebuttalNPCs[0].idx);
        } else {
          // All non-rebuttal NPCs done — reset round
          setCampaignTurnIndex(0);
          setNpcsWhoActedThisRound([]);
          if (setPlayersWhoActedThisRound) setPlayersWhoActedThisRound([]);
          if (setCurrentRound) setCurrentRound(prev => prev + 1);
          addLog(`----- Round ${currentRound + 1} -----`, 'system');
          if (onRoundAdvance) onRoundAdvance();
          const firstPlayer = freshOrder.find(e => e.type === 'player');
          if (firstPlayer && onTurnStart) onTurnStart(firstPlayer.id);
        }
        return;
      }
    }

    // current is a player — normal flow
    const freshOrder = buildTurnOrder();
    // Add current player to acted set immediately (no longer relying on endTurn to do this)
    const playersWhoActedIncludingCurrent = [...playersWhoActedThisRound, current.id];
    if (setPlayersWhoActedThisRound) setPlayersWhoActedThisRound(playersWhoActedIncludingCurrent);

    const allPlayersActed = freshOrder
      .filter(e => e.type === 'player')
      .every(e => playersWhoActedIncludingCurrent.includes(e.id));

    let nextIndex = (campaignTurnIndex + 1) % Math.max(freshOrder.length, 1);

    if (allPlayersActed) {
      const pendingNonRebuttalNPCs = freshOrder
        .map((e, i) => ({ ...e, idx: i }))
        .filter(e => e.type === 'npc' && e.isRebuttal === false && e.idx > campaignTurnIndex);

      if (pendingNonRebuttalNPCs.length > 0) {
        setCampaignTurnIndex(pendingNonRebuttalNPCs[0].idx);
      } else {
        setCampaignTurnIndex(0);
        setNpcsWhoActedThisRound([]);
        if (setPlayersWhoActedThisRound) setPlayersWhoActedThisRound([]);
        if (setCurrentRound) setCurrentRound(prev => prev + 1);
        addLog(`----- Round ${currentRound + 1} -----`, 'system');
        if (onRoundAdvance) onRoundAdvance();
        const firstPlayer = freshOrder.find(e => e.type === 'player');
        if (firstPlayer && onTurnStart) onTurnStart(firstPlayer.id);
      }
    } else {
      let attempts = 0;
      while (attempts < freshOrder.length) {
        const candidate = freshOrder[nextIndex];
        if (!candidate) break;
        if (candidate.type === 'player' && !playersWhoActedIncludingCurrent.includes(candidate.id)) break;
        if (candidate.type === 'npc' && candidate.isRebuttal === false) break;
        nextIndex = (nextIndex + 1) % freshOrder.length;
        attempts++;
      }
      setCampaignTurnIndex(nextIndex);
      const nextPlayer = freshOrder[nextIndex];
      if (nextPlayer?.type === 'player' && onTurnStart) onTurnStart(nextPlayer.id);
    }

    // Fire side effects only (cooldown decrement + timer callbacks)
    if (!playersWhoActedThisRound.includes(current.id)) endTurn(current.id);
  };

  // ── NPC Attack ────────────────────────────────────────────────────────────

  const openNPCAttack = (npcId, attackIndex, prefilled = {}) => {
    const npc = getNPCById(npcId);
    if (!npc) return;
    const attack = npc.attacks[attackIndex];
    // Build prefilled targets from aggressor info
    const prefilledTargets = prefilled.prefilledPlayerId
      ? (prefilled.prefilledUnitTypes || []).map(unitType => ({ playerId: prefilled.prefilledPlayerId, unitType }))
      : [];
    setNpcAttackData({
      npcId,
      npcName: npc.name,
      attackIndex,
      attack,
      armor: npc.armor,
      attackBonus: npc.attackBonus || 0,
      prefilledPlayerId: prefilled.prefilledPlayerId || null,
      targetSquadMembers: prefilledTargets,
      targetIsSquad: false,
      totalDamage: 0,
      d20Rolls: [],
    });
    setShowNPCCalculator(true);
  };

  const setNpcAttackDataDirect = (data) => {
    setNpcAttackData(data);
    setShowNPCCalculator(true);
  };

  const closeNPCCalculator = () => {
    setShowNPCDamageDistribution(false);
    setNpcAttackData(null);
    setNpcDamageDistribution({});
    setIsSquadAttack(false);
  };

  // ── NPC Squad Attack ──────────────────────────────────────────────────────
  // squadMembers: [{ npcId, npcName, attackIndex, attack, armor, attackBonus }]
  const openNPCSquadAttack = (squadMembers) => {
    setNpcAttackData({
      isSquad: true,
      squadMembers,
      // For squad: no single npcId/attack — calculator sequences through members
      targetId: null,
      targetSquadMembers: [],
      targetIsSquad: false,
      totalDamage: 0,
      d20Rolls: [],
    });
    setIsSquadAttack(true);
    setShowNPCCalculator(true);
  };


  const applyNPCDamage = (distributionOverride) => {
    if (!npcAttackData) return;
    const dist = distributionOverride || npcDamageDistribution;
    // DamageDistribution already enforces remaining === 0 before calling onApply,
    // so we trust the distribution passed in rather than re-checking against totalDamage.

    // Group targets by player so we apply all damage in one updatePlayer call per player
    // (multiple forEach calls for the same player would overwrite each other)
    const killerLabel = npcAttackData.isSquad
      ? (npcAttackData.squadMembers?.map(m => m.npcName).join(', ') || 'NPC Squad')
      : (npcAttackData.npcName || 'NPC');
    const attackEffect = npcAttackData.isSquad ? null : npcAttackData.attack?.attackEffect;

    const targetsByPlayer = {};
    const actualDamage = {};
    (npcAttackData.targetSquadMembers || []).forEach(target => {
      const dmg = dist[`${target.playerId}-${target.unitType}`] || 0;
      if (!targetsByPlayer[target.playerId]) targetsByPlayer[target.playerId] = [];
      // Include all targets (even 0 dmg) so closeCall check can fire
      targetsByPlayer[target.playerId].push({ ...target, dmg });
    });

    Object.entries(targetsByPlayer).forEach(([playerIdStr, targets]) => {
      const player = players.find(p => String(p.id) === playerIdStr);
      if (!player) return;

      // Skip entirely if no actual damage is being dealt to this player
      const totalIncoming = targets.reduce((sum, t) => sum + (t.dmg || 0), 0);

      let newCmdStats = { ...player.commanderStats };
      let newSubs = [...(player.subUnits || [])];
      let newReviveQueue = [...(player.reviveQueue || [])];
      let cmdUpdated = false;

      // ── Close Call (The Guy Legendary 3) — auto-triggers on NPC damage ────
      // Fires whenever this player is targeted, regardless of dmg distribution amount
      const hasCloseCall = (newCmdStats.statusEffects || []).some(ef => ef.type === 'closeCall');
      if (hasCloseCall && totalIncoming > 0) {
        newCmdStats = {
          ...newCmdStats,
          statusEffects: (newCmdStats.statusEffects || []).filter(ef => ef.type !== 'closeCall'),
        };
        addLog(`🛡️ The Guy took ${totalIncoming}hp damage for ${player.playerName}!`, 'combat');
        updatePlayer(player.id, { commanderStats: newCmdStats });
        if (onGuyCloseCall) onGuyCloseCall({ playerName: player.playerName, damage: totalIncoming });
        return;
      }

      // Skip if no damage after closeCall check
      if (totalIncoming <= 0) return;

      targets.forEach(({ unitType, dmg: rawDmg }) => {
        // Shield Wall — unit takes 0 damage this round
        const getUnitEffects = (unitType) => {
          if (unitType === 'commander') return newCmdStats.statusEffects || [];
          const idx = unitType === 'special' ? 0 : parseInt((unitType||'').replace('soldier',''));
          return newSubs[idx]?.statusEffects || [];
        };
        const hasShield = getUnitEffects(unitType).some(ef => ef.type === 'shieldWall');
        const unitHp = unitType === 'commander' ? newCmdStats.hp : newSubs[unitType === 'special' ? 0 : Number(unitType.slice(7))]?.hp;
        const dmg = hasShield ? 0 : Math.min(rawDmg, unitHp || 0);
        if (unitHp == null || unitHp <= 0 || hasShield || (unitType !== 'commander' &&
            newSubs[unitType === 'special' ? 0 : Number(unitType.slice(7))]?.revivedOnPlayerId != null)) return;
        actualDamage[`${player.id}-${unitType}`] = dmg;
        if (unitType === 'commander') {
          cmdUpdated = true;
          const newHp = Math.max(0, newCmdStats.hp - dmg);
          newCmdStats = { ...newCmdStats, hp: newHp, isDead: newHp === 0 };
          if (attackEffect && (attackEffect.damageGate === 0 || !attackEffect.damageGate || dmg >= attackEffect.damageGate)) {
            if (attackEffect.type === 'poison') {
              newCmdStats.statusEffects = [...(newCmdStats.statusEffects || []), { type: 'poison', value: attackEffect.value ?? 2, duration: attackEffect.duration ?? 2, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`🤢 Poison — ${newCmdStats?.customName || player.commander}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType: 'commander' }]);
            }
            if (attackEffect.type === 'burn') {
              newCmdStats.statusEffects = [...(newCmdStats.statusEffects || []), { type: 'burn', value: attackEffect.value ?? 2, duration: attackEffect.duration ?? 2, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`🔥 Burn — ${newCmdStats?.customName || player.commander}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType: 'commander' }]);
            }
            if (attackEffect.type === 'stun') {
              newCmdStats.statusEffects = [...(newCmdStats.statusEffects || []), { type: 'stun', duration: attackEffect.duration ?? 1, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`💫 Stun — ${newCmdStats?.customName || player.commander}`, attackEffect.duration || 1, [{ type: 'player', playerId: player.id, unitType: 'commander' }]);
            }
            if (['attackBuff','defenseBuff','attackDebuff','defenseDebuff'].includes(attackEffect.type)) {
              const cmdLabel = newCmdStats?.customName || player.commander || 'Commander';
              const buffEntry = { type: attackEffect.type, value: attackEffect.value || 2, duration: attackEffect.permanent ? null : (attackEffect.duration || 2), permanent: !!attackEffect.permanent };
              newCmdStats.statusEffects = [...(newCmdStats.statusEffects || []), buffEntry];
              if (!attackEffect.permanent && onCreateTimer) onCreateTimer(`${attackEffect.type.includes('Debuff') ? '↓' : '↑'} ${attackEffect.type} — ${cmdLabel}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType: 'commander' }]);
              addLog(`${attackEffect.type.includes('Debuff') ? '↓' : '↑'} ${player.playerName}'s ${cmdLabel} ${attackEffect.type} ${attackEffect.type.includes('Debuff') ? 'reduced' : 'boosted'} by ${attackEffect.value || 2}${attackEffect.permanent ? ' (permanent)' : ` for ${attackEffect.duration || 2} rounds`}`, 'combat');
            }
          }
          if (newHp === 0 && player.commanderStats.hp > 0) {
            const cmdLabel = newCmdStats.customName || player.commander || 'Commander';
            const items = (player.inventory || []).filter(it => it.heldBy === 'commander');
            if (items.length) onUnitDied?.({ unitLabel: cmdLabel, playerName: player.playerName, items, playerId: player.id });
            addLog(`💀 ${killerLabel} has killed ${player.playerName}'s ${cmdLabel}. Damage dealt: ${dmg}hp.`, 'combat');
          }
        } else {
          const idx = unitType === 'special' ? 0 : parseInt(unitType.replace('soldier', ''));
          const unit = newSubs[idx];
          const newHp = unit ? Math.max(0, unit.hp - dmg) : 0;
          const justDied = unit && unit.hp > 0 && newHp === 0;
          let updatedUnit = { ...(newSubs[idx] || {}), hp: newHp };
          if (attackEffect && (attackEffect.damageGate === 0 || !attackEffect.damageGate || dmg >= attackEffect.damageGate)) {
            const uLabel = unit?.name?.trim() || (idx === 0 ? 'Special' : `Soldier ${idx}`);
            if (attackEffect.type === 'poison') {
              updatedUnit.statusEffects = [...(updatedUnit.statusEffects || []), { type: 'poison', value: attackEffect.value ?? 2, duration: attackEffect.duration ?? 2, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`🤢 Poison — ${player.playerName}'s ${uLabel}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType }]);
            }
            if (attackEffect.type === 'burn') {
              updatedUnit.statusEffects = [...(updatedUnit.statusEffects || []), { type: 'burn', value: attackEffect.value ?? 2, duration: attackEffect.duration ?? 2, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`🔥 Burn — ${player.playerName}'s ${uLabel}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType }]);
            }
            if (attackEffect.type === 'stun') {
              updatedUnit.statusEffects = [...(updatedUnit.statusEffects || []), { type: 'stun', duration: attackEffect.duration ?? 1, permanent: !!attackEffect.permanent }];
              if (onCreateTimer) onCreateTimer(`💫 Stun — ${player.playerName}'s ${uLabel}`, attackEffect.duration || 1, [{ type: 'player', playerId: player.id, unitType }]);
            }
            if (['attackBuff','defenseBuff','attackDebuff','defenseDebuff'].includes(attackEffect.type)) {
              const buffEntry = { type: attackEffect.type, value: attackEffect.value || 2, duration: attackEffect.permanent ? null : (attackEffect.duration || 2), permanent: !!attackEffect.permanent };
              updatedUnit.statusEffects = [...(updatedUnit.statusEffects || []), buffEntry];
              if (!attackEffect.permanent && onCreateTimer) onCreateTimer(`${attackEffect.type.includes('Debuff') ? '↓' : '↑'} ${attackEffect.type} — ${player.playerName}'s ${uLabel}`, attackEffect.duration || 2, [{ type: 'player', playerId: player.id, unitType }]);
              addLog(`${attackEffect.type.includes('Debuff') ? '↓' : '↑'} ${player.playerName}'s ${uLabel} ${attackEffect.type} ${attackEffect.type.includes('Debuff') ? 'reduced' : 'boosted'} by ${attackEffect.value || 2}${attackEffect.permanent ? ' (permanent)' : ` for ${attackEffect.duration || 2} rounds`}`, 'combat');
            }
          }
          newSubs = newSubs.map((u, i) => i === idx ? updatedUnit : u);
          if (justDied) {
            const unitLabel = unit.name?.trim() || (idx === 0 ? 'Special' : `Soldier ${idx}`);
            addLog(`💀 ${killerLabel} has killed ${player.playerName}'s ${unitLabel}. Damage dealt: ${dmg}hp.`, 'combat');
            const unitItems = (player.inventory || []).filter(it => it.heldBy === unitType);
            if (unitItems.length > 0 && onUnitDied) {
              onUnitDied({ unitLabel, playerName: player.playerName, items: unitItems, playerId: player.id });
            }
            const lives = unit?.livesRemaining ?? unit?.revives ?? 1;
            if (lives > 0 && !newReviveQueue.includes(idx)) newReviveQueue = [...newReviveQueue, idx];
          }
        }
        trackVP(playerIdStr, 'damageTaken', dmg);
      });

      const allDead = newSubs.every(u => u.hp === 0);
      if (allDead) {
        newReviveQueue = [];
        newSubs = newSubs.map(u => ({ ...u, livesRemaining: 0, revives: 0 }));
      }
      const updates = { subUnits: newSubs, reviveQueue: newReviveQueue };
      if (cmdUpdated) updates.commanderStats = newCmdStats;
      updatePlayer(player.id, updates);
    });

    // CounterStrike — if any targeted unit has counterStrike, reflect half damage to NPC
    (npcAttackData.targetSquadMembers || []).forEach(target => {
      const tp = players.find(p => String(p.id) === String(target.playerId));
      if (!tp) return;
      const dmg = actualDamage[`${target.playerId}-${target.unitType}`] || 0;
      if (dmg <= 0) return;
      const getEfx = (p, unitType) => {
        if (unitType === 'commander') return p.commanderStats?.statusEffects || [];
        const idx = unitType === 'special' ? 0 : parseInt((unitType || '').replace('soldier', ''));
        return p.subUnits?.[idx]?.statusEffects || [];
      };
      const hasCounter = getEfx(tp, target.unitType).some(ef => ef.type === 'counterStrike');
      if (!hasCounter) return;
      const reflect = Math.ceil(dmg / 2);
      const attackingNpc = getNPCById(npcAttackData.npcId);
      if (attackingNpc) {

        const dealt = applyDamageToNPC(attackingNpc.id, reflect, tp.playerName, 'Counter Strike', tp.id);
        if (dealt) trackVP(tp.id, 'npcDamage', dealt);
        addLog(`⚡ Counter Strike! ${tp.playerName} reflected ${reflect}hp back to "${attackingNpc.name}"`);
      }
    });


    const targets = (npcAttackData.targetSquadMembers || [])
      .filter(t => actualDamage[`${t.playerId}-${t.unitType}`] > 0)
      .map(t => {
        const tp = players.find(p => String(p.id) === String(t.playerId));
        const dmg = actualDamage[`${t.playerId}-${t.unitType}`];
        return `${tp?.playerName || 'Unknown'}'s ${unitNameByType(tp, t.unitType)} for ${dmg}hp`;
      }).join(', ');

    if (npcAttackData.isSquad) {
      const names = (npcAttackData.squadMembers || []).map(m => m.npcName).join(', ');
      addLog(`👾 Squad [${names}] attacked → ${targets}`, 'combat');
    } else {
      const npc = getNPCById(npcAttackData.npcId);
      addLog(`👾 "${npc?.name}" used "${npcAttackData.attack?.name}" → ${targets}`);
    }
    closeNPCCalculator();
    return actualDamage;
  };

  // ── NPC Buff/Debuff modal ─────────────────────────────────────────────────

  const openNpcBuffModal = (npcId, attackIndex) => {
    const npc = getNPCById(npcId);
    if (!npc) return;
    const attack = npc.attacks[attackIndex];
    // Support both dedicated buff type (buffEffect) and action attacks with attackEffect
    const hasBuff = attack?.buffEffect || (attack?.attackEffect && ['attackBuff','defenseBuff','attackDebuff','defenseDebuff'].includes(attack.attackEffect?.type));
    if (!hasBuff) return;
    setNpcBuffModal({ sourceNpcId: npcId, sourceNpcName: npc.name, attack, selectedNpcIds: [] });
  };

  const toggleNpcBuffTarget = (npcId) => {
    setNpcBuffModal(prev => {
      if (!prev) return prev;
      const already = prev.selectedNpcIds.includes(npcId);
      return { ...prev, selectedNpcIds: already ? prev.selectedNpcIds.filter(id => id !== npcId) : [...prev.selectedNpcIds, npcId] };
    });
  };

  const applyNpcBuff = () => {
    if (!npcBuffModal) return;
    const { attack, selectedNpcIds, sourceNpcName } = npcBuffModal;
    // Resolve effect from buffEffect (dedicated buff type) or attackEffect (legacy action type)
    let ef, effectType, isBuff, label;
    if (attack.buffEffect) {
      ef = attack.buffEffect;
      isBuff = (ef.value ?? 0) >= 0;
      effectType = ef.stat === 'attack'
        ? (isBuff ? 'attackBuff' : 'attackDebuff')
        : (isBuff ? 'defenseBuff' : 'defenseDebuff');
      label = ef.stat === 'attack'
        ? (isBuff ? '⚔️↑ Atk Buff' : '⚔️↓ Atk Debuff')
        : (isBuff ? '🛡️↑ Def Buff' : '🛡️↓ Def Debuff');
    } else {
      ef = attack.attackEffect;
      isBuff = ['attackBuff', 'defenseBuff'].includes(ef?.type);
      effectType = ef?.type;
      label = ef?.type === 'attackBuff' ? '⚔️↑ Atk Buff'
        : ef?.type === 'defenseBuff'  ? '🛡️↑ Def Buff'
        : ef?.type === 'attackDebuff' ? '⚔️↓ Atk Debuff'
        : '🛡️↓ Def Debuff';
    }
    if (!ef || selectedNpcIds.length === 0) { setNpcBuffModal(null); return; }
    const absValue = Math.abs(ef.value ?? 2);
    setNpcs(prev => prev.map(n => {
      if (!selectedNpcIds.includes(n.id)) return n;
      const entry = { type: effectType, value: absValue, duration: ef.permanent ? null : (ef.duration ?? 2), permanent: !!ef.permanent };
      const updated = { ...n, statusEffects: [...(n.statusEffects || []), entry] };
      addLog(`${isBuff ? '↑' : '↓'} ${sourceNpcName} applied ${label} to "${n.name}" ${isBuff ? '+' : '-'}${absValue}${ef.permanent ? ' (permanent)' : ` for ${ef.duration ?? 2}r`}`, 'combat');
      if (!ef.permanent && onCreateTimer) onCreateTimer(`${label} — ${n.name}`, ef.duration ?? 2, []);
      return updated;
    }));
    setNpcBuffModal(null);
  };

  // ── First Strike ──────────────────────────────────────────────────────────

  const handleActivateNPC = (npcId) => {
    setFirstStrikeSelected([]);
    setFirstStrikeModal({ npcId });
  };

  const toggleFirstStrikePlayer = (playerId) => {
    setFirstStrikeSelected(prev =>
      prev.includes(playerId) ? prev.filter(id => id !== playerId) : [...prev, playerId]
    );
  };

  const confirmActivation = (activateNPCFn, awardFirstStrike) => {
    if (!firstStrikeModal) return;
    const npcId = firstStrikeModal.npcId;
    activateNPCFn(npcId);

    // Determine if this NPC has rebuttal — check activeNPCs + players list
    // We read from activeNPCs which is passed in; the NPC may not be active yet so
    // also check all npcs via getNPCById
    const npc = getNPCById(npcId);
    const hasRebuttal = npc?.hasRebuttal !== false; // default true unless explicitly false

    if (!hasRebuttal) {
      // Non-rebuttal: lock to bottom of turn order immediately on activation
      // Use '__activated__' as sentinel — buildTurnOrder appends these after last player
      setLastAggressors(prev => ({ ...prev, [npcId]: '__activated__' }));
      addLog(`👾 ${npc?.name || 'NPC'} activated — placed at end of turn order (no rebuttal).`, 'system');
    }

    if (awardFirstStrike && firstStrikeSelected.length > 0) {
      firstStrikeSelected.forEach(playerId => updatePlayer(playerId, { firstStrike: true }));
      const names = firstStrikeSelected
        .map(id => players.find(p => String(p.id) === String(id))?.playerName || 'Unknown')
        .join(', ');
      addLog(`⚡ First Strike awarded to: ${names}!`, 'combat');
    }
    setFirstStrikeModal(null);
    setFirstStrikeSelected([]);
  };

  const handlePlayerAttackNPC = (attackData) => {
    const attacker = players.find(p => String(p.id) === String(attackData?.attackerId));
    const targetsNPC = attackData?.targetSquadMembers?.some(t => t.isNPC);
    if (attacker?.firstStrike && targetsNPC) {
      updatePlayer(attacker.id, { firstStrike: false });
      addLog(`⚡ ${attacker.playerName} used their First Strike bonus!`, 'combat');
    }
    // Track last aggressor for each targeted NPC (#9)
    if (attackData?.attackerId && targetsNPC) {
      const newAggressors = { ...lastAggressors };
      (attackData.targetSquadMembers || []).forEach(t => {
        if (t.isNPC) newAggressors[t.npcId] = attackData.attackerId;
      });
      setLastAggressors(newAggressors);
    }
  };

  // ── Increment NPC attack counter ──────────────────────────────────────────

  const handleIncrementAttack = (npcId, reset) => {
    setNpcs(prev => prev.map(n => n.id !== npcId ? n : { ...n, attackCount: reset ? 0 : (n.attackCount || 0) + 1 }));
  };

  return {
    campaignTurnIndex,
    setCampaignTurnIndex,
    npcsWhoActedThisRound,
    setNpcsWhoActedThisRound,
    npcAttackData,
    setNpcAttackData,
    showNPCCalculator,
    setShowNPCCalculator,
    npcDamageDistribution,
    setNpcDamageDistribution,
    showNPCDamageDistribution,
    setShowNPCDamageDistribution,
    firstStrikeModal,
    firstStrikeSelected,
    lastAttackerIdRef,
    buildTurnOrder,
    endCampaignTurn,
    openNPCAttack,
    setNpcAttackDataDirect,
    openNPCSquadAttack,
    isSquadAttack,
    closeNPCCalculator,
    applyNPCDamage,
    handleActivateNPC,
    toggleFirstStrikePlayer,
    confirmActivation,
    handlePlayerAttackNPC,
    handleIncrementAttack,
    lastAggressors, setLastAggressors,
    onCreateTimer,
    rebuttalModal,
    openRebuttal,
    confirmRebuttal,
    dismissRebuttal,
    npcBuffModal,
    setNpcBuffModal,
    openNpcBuffModal,
    toggleNpcBuffTarget,
    applyNpcBuff,
  };
};
