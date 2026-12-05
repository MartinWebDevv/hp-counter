import { validDieRoll } from '../utils/unitUtils';
import React, { useState } from 'react';
import { colors, surfaces, borders, fonts } from '../theme';
import { getUnitStats } from '../utils/statsUtils';

const AttackCalculator = ({
  attacker,
  data, 
  players,
  npcs = [],
  onClose: onCloseRaw,
  onProceedToDistribution,
  onEndTurn = null,
  firstStrike = false,
  onUpdatePlayer = () => {},
  onAddLog = () => {},
}) => {
  const [calculatorData, setCalculatorData] = React.useState({ targetNPCId: null, targetNPCIds: [], ...data });
  const [attackRolls, setAttackRolls] = useState([]);
  const [currentAttackIndex, setCurrentAttackIndex] = useState(0);
  const [attackerRoll, setAttackerRoll] = useState('');
  const [defenderRoll, setDefenderRoll] = useState('');
  const [totalDamage, setTotalDamage] = useState(0);
  const [showBonusPrompt, setShowBonusPrompt] = useState(null);
  const [activeAttackBonus, setActiveAttackBonus] = useState(0);
  const [activeDefenseBonus, setActiveDefenseBonus] = useState(0);
  const [bonusPromptShown, setBonusPromptShown] = useState(false);
  const [consumedItems, setConsumedItems] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [showItemPanel, setShowItemPanel] = useState(false);
  const [showClosecall, setShowClosecall] = useState(false);
  const [closecallOwner, setClosecallOwner] = useState(null);
  const [expandedPlayers, setExpandedPlayers] = useState({});

  // Refund all consumed items then close
  const onClose = () => {
    consumedItems.forEach(({ owner, originalItem }) => {
      const currentPlayer = players.find(p => String(p.id) === String(owner.id));
      if (!currentPlayer) return;
      const alreadyHas = (currentPlayer.inventory || []).find(it => it.id === originalItem.id);
      if (alreadyHas) {
        // Item still there — restore uses
        onUpdatePlayer(owner.id, { inventory: (currentPlayer.inventory || []).map(it => it.id === originalItem.id ? originalItem : it) });
      } else {
        // Item was fully consumed — re-add it
        onUpdatePlayer(owner.id, { inventory: [...(currentPlayer.inventory || []), originalItem] });
      }
    });
    onCloseRaw();
  };

  // Defender player (PvP only — NPC targets have no inventory)
  // targetId is { playerId, unitType } — extract playerId
  // Fall back to first targetSquadMembers player if targetId not set
  const defenderPlayerId = calculatorData.targetId?.playerId
    ?? calculatorData.targetId
    ?? calculatorData.targetSquadMembers?.[0]?.playerId
    ?? null;
  const defender = defenderPlayerId ? players.find(p => String(p.id) === String(defenderPlayerId)) : null;

  // Helper: scan a player's full inventory for a given effect type
  const scanInventory = (player, effectType) => {
    if (!player) return [];
    return (player.inventory || []).filter(item => {
      if (item.effect?.type !== effectType) return false;
      const usesLeft = item.effect.uses === 0 ? Infinity : (item.effect.usesRemaining ?? item.effect.uses ?? 1);
      return usesLeft > 0;
    }).map(item => ({
      ...item,
      usesLeft: item.effect.uses === 0 ? Infinity : (item.effect.usesRemaining ?? item.effect.uses ?? 1),
    }));
  };

  // Attacker side — attacker's own reroll OR defender forcing attacker reroll
  const attackerRerollItems  = scanInventory(attacker, 'rerollAttack');      // attacker uses own item
  const forceAttackRerollItems = scanInventory(defender, 'forceAttackReroll'); // defender forces attacker reroll

  // Defender side — defender's own reroll OR attacker forcing defender reroll
  const defenderRerollItems    = scanInventory(defender, 'rerollDefense');      // defender uses own item
  const forceDefenseRerollItems = scanInventory(attacker, 'forceDefenseReroll'); // attacker forces defender reroll

  // Dice swap — either player can hold this; only usable when both rolls are entered
  const attackerSwapItems = scanInventory(attacker, 'diceSwap');
  const defenderSwapItems = scanInventory(defender, 'diceSwap');
  const allSwapItems = [
    ...attackerSwapItems.map(it => ({ ...it, owner: attacker, ownerLabel: 'Attacker' })),
    ...defenderSwapItems.map(it => ({ ...it, owner: defender, ownerLabel: 'Defender' })),
  ];

  // Attack/Defense bonus items — usable directly from inside the calculator
  const attackBonusItems  = scanInventory(attacker, 'attackBonus');
  const defenseBonusItems = scanInventory(defender, 'defenseBonus');

  // Close Call — scan defender + any targeted squad members for closecall items
  const allTargetedPlayers = (() => {
    const found = new Map();
    if (defender) found.set(defender.id, defender);
    (calculatorData.targetSquadMembers || []).forEach(t => {
      if (!t.isNPC && t.playerId) {
        const p = players.find(pl => pl.id === t.playerId);
        if (p) found.set(p.id, p);
      }
    });
    return [...found.values()];
  })();
  const closecallItems = allTargetedPlayers.flatMap(p =>
    scanInventory(p, 'closecall').map(it => ({ ...it, closecallOwner: p }))
  );

  // Get the attacking unit's pending bonuses
  const attackingUnit = calculatorData.attackingUnitType === 'commander'
    ? null
    : (() => {
        const idx = calculatorData.attackingUnitType === 'special' ? 0 : parseInt(calculatorData.attackingUnitType.replace('soldier', ''));
        return attacker.subUnits?.[idx];
      })();
  const pendingAttackBonus = (attacker.pendingAttackBonus || 0) + (attackingUnit?.pendingAttackBonus || 0) + (attacker.commanderStats?.pendingAttackBonus || 0);

  // Attacker status effects
  const unitStatusEffects = calculatorData.attackingUnitType === 'commander'
    ? (attacker.commanderStats?.statusEffects || [])
    : (() => { const idx = calculatorData.attackingUnitType === 'special' ? 0 : parseInt((calculatorData.attackingUnitType||'').replace('soldier','')); return attacker.subUnits?.[idx]?.statusEffects || []; })();
  const playerAtkDebuff = unitStatusEffects.filter(ef => ef.type === 'attackDebuff').reduce((s, ef) => s + (ef.value||0), 0);
  const playerAtkBuff   = unitStatusEffects.filter(ef => ef.type === 'attackBuff').reduce((s, ef) => s + (ef.value||0), 0);
  const netAtkModifier  = playerAtkBuff - playerAtkDebuff;

  // Target player unit status effects
  // Use targetId (set as soon as player picks a target) OR fall back to targetSquadMembers[0]
  const targetId     = calculatorData.targetId;
  const singleTarget = targetId
    ? { playerId: targetId.playerId, unitType: targetId.unitType }
    : calculatorData.targetSquadMembers?.[0];
  const targetPlayer = singleTarget ? players.find(p => String(p.id) === String(singleTarget.playerId)) : null;
  const targetUnitEffects = (() => {
    if (!targetPlayer || !singleTarget) return [];
    if (singleTarget.unitType === 'commander') return targetPlayer.commanderStats?.statusEffects || [];
    const idx = singleTarget.unitType === 'special' ? 0 : parseInt((singleTarget.unitType||'').replace('soldier',''));
    return targetPlayer.subUnits?.[idx]?.statusEffects || [];
  })();
  const defendingUnitIndex = !singleTarget?.unitType || singleTarget.unitType === 'commander' ? -1
    : singleTarget.unitType === 'special' ? 0 : Number(singleTarget.unitType.slice(7));
  const pendingDefenseBonus = (targetPlayer?.pendingDefenseBonus || 0) +
    (targetPlayer?.commanderStats?.pendingDefenseBonus || 0) + (targetPlayer?.subUnits?.[defendingUnitIndex]?.pendingDefenseBonus || 0);
  const targetIsMarked  = targetUnitEffects.some(ef => ef.type === 'marked');
  const targetHasShield = targetUnitEffects.some(ef => ef.type === 'shieldWall');
  const targetDefDebuff = targetUnitEffects.filter(ef => ef.type === 'defenseDebuff').reduce((s, ef) => s + (ef.value||0), 0);
  const targetDefBuff   = targetUnitEffects.filter(ef => ef.type === 'defenseBuff').reduce((s, ef) => s + (ef.value||0), 0);
  const netDefModifier  = targetDefBuff - targetDefDebuff;

  // NPC target status effects
  const currentTargetNPCId = (calculatorData.targetNPCIds?.[0]) || calculatorData.targetNPCId;
  const currentTargetNPC   = currentTargetNPCId ? npcs.find(n => n.id === currentTargetNPCId) : null;
  const npcDefBuff    = (currentTargetNPC?.statusEffects || []).filter(ef => ef.type === 'defenseBuff').reduce((s, ef) => s + (ef.value||0), 0);
  const npcDefDebuff  = (currentTargetNPC?.statusEffects || []).filter(ef => ef.type === 'defenseDebuff').reduce((s, ef) => s + (ef.value||0), 0);
  const liveNpcDefBonus = npcDefBuff - npcDefDebuff;
  const npcIsMarked   = (currentTargetNPC?.statusEffects || []).some(ef => ef.type === 'marked');
  const npcIsStunned  = (currentTargetNPC?.statusEffects || []).some(ef => ef.type === 'stun');
  const sharedPool = (calculatorData.targetNPCIds?.length || 0) > 1 ||
    (calculatorData.targetIsSquad && (calculatorData.targetSquadMembers?.length || 0) > 1);
  const isMarked = !sharedPool && (targetIsMarked || npcIsMarked);

  // When an NPC is the attacker (attackerIsNPC), read its own attack debuff/buff
  const attackingNPCId  = calculatorData.attackerIsNPC ? calculatorData.attackerId : null;
  const attackingNPC    = attackingNPCId ? npcs.find(n => n.id === attackingNPCId) : null;
  const npcAttackerAtkDebuff = (attackingNPC?.statusEffects || []).filter(ef => ef.type === 'attackDebuff').reduce((s, ef) => s + (ef.value||0), 0);
  const npcAttackerAtkBuff   = (attackingNPC?.statusEffects || []).filter(ef => ef.type === 'attackBuff').reduce((s, ef) => s + (ef.value||0), 0);

  // Show prompt once when first roll is about to happen
  React.useEffect(() => {
    if (bonusPromptShown || attackRolls.length > 0) return;
    if (pendingAttackBonus > 0) {
      setShowBonusPrompt({ type: 'attack', value: pendingAttackBonus });
      setBonusPromptShown(true);
    } else if (pendingDefenseBonus > 0) {
      setShowBonusPrompt({ type: 'defense', value: pendingDefenseBonus });
      setBonusPromptShown(true);
    }
  }, [bonusPromptShown, attackRolls.length, pendingAttackBonus, pendingDefenseBonus]);

  // Determine dice types based on attacker and defender
  //
  // NPC:                attacker mirrors their own type (cmd=D20, soldier=D10)
  // Cmd vs Cmd:         D20 v D20
  // Cmd vs Solo Soldier:D10 v D10
  // Cmd vs Squad:       D20 v D20
  // Soldier vs anything:D10 v D10

  const getAttackerDiceType = () => {
    // The Guy attack — use specified die type
    if (calculatorData.isGuyAttack) {
      return (calculatorData.guyDieType || 'd10').toUpperCase();
    }
    // NPC target — follows attacker unit type
    if (calculatorData.targetNPCId) {
      return calculatorData.attackingUnitType === 'commander' ? 'D20' : 'D10';
    }

    if (calculatorData.attackingUnitType === 'commander') {
      const targetIsCommander =
        calculatorData.targetId?.unitType === 'commander' ||
        calculatorData.targetSquadMembers?.some(t => t.unitType === 'commander');
      if (targetIsCommander) return 'D20'; // Cmd vs Cmd

      const isTargetingSquad =
        calculatorData.targetIsSquad ||
        (calculatorData.targetSquadMembers && calculatorData.targetSquadMembers.length > 1);
      if (isTargetingSquad) return 'D20'; // Cmd vs Squad

      return 'D10'; // Cmd vs Solo Soldier
    }

    return 'D10'; // Soldiers always D10
  };

  const getDefenderDiceType = () => {
    // The Guy attack — unblockable, defender doesn't roll (only armor floor applies)
    if (calculatorData.isGuyAttack) {
      return (calculatorData.guyDieType || 'd10').toUpperCase();
    }
    // NPC target — mirrors attacker
    if (calculatorData.targetNPCId) {
      return calculatorData.attackingUnitType === 'commander' ? 'D20' : 'D10';
    }

    if (calculatorData.attackingUnitType === 'commander') {
      const targetIsCommander =
        calculatorData.targetId?.unitType === 'commander' ||
        calculatorData.targetSquadMembers?.some(t => t.unitType === 'commander');
      if (targetIsCommander) return 'D20'; // Cmd vs Cmd

      const isTargetingSquad =
        calculatorData.targetIsSquad ||
        (calculatorData.targetSquadMembers && calculatorData.targetSquadMembers.length > 1);
      if (isTargetingSquad) return 'D20'; // Cmd vs Squad

      return 'D10'; // Cmd vs Solo Soldier
    }

    return 'D10'; // Soldier vs anything → D10
  };

  // Is this a Guy unblockable attack — defender roll locked to 0
  const isGuyAttack = !!calculatorData.isGuyAttack;

  // Check if attacker is special unit (gets +1)
  const isAttackerSpecial = () => {
    return calculatorData.attackingUnitType === 'special';
  };

  // Get number of attacks
  const getNumAttacks = () => {
    // The Guy attack — override with specified roll count
    if (calculatorData.isGuyAttack) return calculatorData.guyNumRolls || 1;

    if (calculatorData.attackerIsSquad) {
      // For squad attacks, each member gets their attacksPerHit
      let totalAttacks = 0;
      
      // Count initiating unit's attacks
      const initiatorStats = getUnitStats(attacker, calculatorData.attackingUnitType);
      totalAttacks += initiatorStats?.attacksPerHit || 1;
      
      // Count each squad member's attacks
      calculatorData.attackerSquadMembers?.forEach(memberType => {
        const memberStats = getUnitStats(attacker, memberType);
        totalAttacks += memberStats?.attacksPerHit || 1;
      });
      
      return totalAttacks;
    }
    
    // Solo unit - use their attacksPerHit (2 for Uncivilized)
    const attackerStats = getUnitStats(attacker, calculatorData.attackingUnitType);
    return attackerStats?.attacksPerHit || 1;
  };

  const numAttacks = getNumAttacks();
  const attackerDice = getAttackerDiceType();
  const defenderDice = getDefenderDiceType();

  // Calculate damage for current roll
  const calculateRollDamage = () => {
    const atkRoll = parseInt(attackerRoll) || 0;
    // Guy unblockable — defender can't roll, only armor floor applies
    const defRoll = isGuyAttack ? 0 : (parseInt(defenderRoll) || 0);
    
    // Apply +1 bonus logic:
    // - Commander using special action: EVERY roll gets +1
    // - Solo special soldier attacking: gets +1
    // - Squad with special soldier: ONLY first roll gets +1
    let isSpecialBonus = false;
    
    if (calculatorData.attackingUnitType === 'commander' && calculatorData.action === 'special') {
      // Commander special: always +1
      isSpecialBonus = true;
    } else if (!calculatorData.attackerIsSquad) {
      // Solo attack: special unit gets +1
      isSpecialBonus = isAttackerSpecial();
    } else if (calculatorData.attackerIsSquad) {
      // Squad attack: only first roll gets +1 if squad has special soldier
      const isFirstRoll = currentAttackIndex === 0;
      const hasSpecialInSquad = 
        calculatorData.attackingUnitType === 'special' || 
        calculatorData.attackerSquadMembers?.includes('special');
      isSpecialBonus = isFirstRoll && hasSpecialInSquad;
    }
    
    // Shield Wall — target takes 0 damage regardless of rolls
    if (!sharedPool && targetHasShield) return 0;

    const baseRoll = isSpecialBonus ? atkRoll + 1 : atkRoll;
    const finalAtkRoll = (firstStrike ? baseRoll + 2 : baseRoll) + activeAttackBonus + netAtkModifier + npcAttackerAtkBuff - npcAttackerAtkDebuff;

    // Apply NPC armor floor + status modifiers
    const firstNPCId = (calculatorData.targetNPCIds?.[0]) || calculatorData.targetNPCId;
    const targetNPC = firstNPCId ? npcs.find(n => n.id === firstNPCId) : null;
    const npcDefMod = (targetNPC?.statusEffects || []).filter(ef => ef.type === 'defenseBuff').reduce((s, ef) => s + (ef.value||0), 0)
                    - (targetNPC?.statusEffects || []).filter(ef => ef.type === 'defenseDebuff').reduce((s, ef) => s + (ef.value||0), 0);
    const effectiveDefRoll = (targetNPC
      ? Math.max(defRoll, targetNPC.armor || 0) + npcDefMod
      : defRoll + (targetPlayer ? netDefModifier : 0)) + activeDefenseBonus;

    // Defender must roll >= attacker to block
    if (effectiveDefRoll >= finalAtkRoll) return 0;
    const rawDmg = finalAtkRoll - effectiveDefRoll;
    return isMarked ? rawDmg * 2 : rawDmg;
  };

  const handleAddRoll = () => {
    const damage = calculateRollDamage();
    
    // Check if this roll gets special bonus (same logic as calculateRollDamage)
    let isSpecialBonus = false;
    
    if (calculatorData.attackingUnitType === 'commander' && calculatorData.action === 'special') {
      isSpecialBonus = true;
    } else if (!calculatorData.attackerIsSquad) {
      isSpecialBonus = isAttackerSpecial();
    } else if (calculatorData.attackerIsSquad) {
      const isFirstRoll = currentAttackIndex === 0;
      const hasSpecialInSquad = 
        calculatorData.attackingUnitType === 'special' || 
        calculatorData.attackerSquadMembers?.includes('special');
      isSpecialBonus = isFirstRoll && hasSpecialInSquad;
    }
    
    const firstNPCId2 = (calculatorData.targetNPCIds?.[0]) || calculatorData.targetNPCId;
    const targetNPCForRoll = firstNPCId2 ? npcs.find(n => n.id === firstNPCId2) : null;
    const rawDef = isGuyAttack ? 0 : Number(defenderRoll);
    const npcDefMod2 = (targetNPCForRoll?.statusEffects || []).filter(ef => ef.type === 'defenseBuff').reduce((s, ef) => s + (ef.value||0), 0)
                     - (targetNPCForRoll?.statusEffects || []).filter(ef => ef.type === 'defenseDebuff').reduce((s, ef) => s + (ef.value||0), 0);
    const effectiveDef = (targetNPCForRoll
      ? Math.max(rawDef + npcDefMod2, Math.max(0, (targetNPCForRoll.armor || 0) + npcDefMod2))
      : rawDef + (targetPlayer ? netDefModifier : 0)) + activeDefenseBonus;
    const defModApplied = targetNPCForRoll ? npcDefMod2 : (targetPlayer ? netDefModifier : 0);

    const newRoll = {
      attackerRoll: parseInt(attackerRoll),
      defenderRoll: rawDef,
      effectiveDefenderRoll: effectiveDef,
      damage,
      isSpecial: isSpecialBonus,
      isFirstStrike: firstStrike,
      armorFloored: targetNPCForRoll && rawDef < (targetNPCForRoll.armor || 0),
      attackBonusApplied: activeAttackBonus || 0,
      defenseBonusApplied: activeDefenseBonus || 0,
      isShielded: !sharedPool && targetHasShield,
      isMarked,
      playerAtkBuff: playerAtkBuff || 0,
      playerAtkDebuff: playerAtkDebuff || 0,
      npcAtkBuff: npcAttackerAtkBuff || 0,
      npcAtkDebuff: npcAttackerAtkDebuff || 0,
      defModApplied: defModApplied || 0,
    };
    
    const newAttackRolls = [...attackRolls, newRoll];
    const newTotal = totalDamage + damage;
    
    setAttackRolls(newAttackRolls);
    setTotalDamage(newTotal);
    setErrorMsg('');
    setCurrentAttackIndex(currentAttackIndex + 1);
    setAttackerRoll('');
    setDefenderRoll('');
    // Bonus is one-shot — clear after this roll
    setActiveAttackBonus(0);
    setActiveDefenseBonus(0);
  };

  const handleProceed = () => {
    if (attackRolls.length !== numAttacks) {
      setErrorMsg(`Complete all ${numAttacks} attack rolls first.`);
      return;
    }

    // Check target selection
    if (calculatorData.targetNPCIds?.length > 0) {
      // Multiple NPC targets — valid
    } else if (calculatorData.targetNPCId) {
      // Single NPC target (e.g. Guy attack) — valid
    } else if (calculatorData.targetIsSquad) {
      if (!calculatorData.targetSquadMembers || calculatorData.targetSquadMembers.length === 0) {
        setErrorMsg('Select at least one squad member to target.');
        return;
      }
    } else {
      if (!calculatorData.targetId) {
        setErrorMsg('Please select a target.');
        return;
      }
    }

    // Create targetSquadMembers array
    let targetMembers;
    if (calculatorData.targetNPCIds?.length > 0) {
      // Multiple NPC targets — one entry per NPC
      targetMembers = (calculatorData.targetNPCIds || []).map(npcId => ({ isNPC: true, npcId }));
    } else if (calculatorData.targetNPCId) {
      targetMembers = [{ isNPC: true, npcId: calculatorData.targetNPCId }];
    } else if (calculatorData.targetIsSquad && calculatorData.targetSquadMembers?.length > 0) {
      targetMembers = calculatorData.targetSquadMembers;
    } else {
      targetMembers = [{
        playerId: calculatorData.targetId.playerId,
        unitType: calculatorData.targetId.unitType
      }];
    }

    // Pass data with total damage to distribution
    const updatedData = {
      ...calculatorData,
      totalDamage,
      d20Rolls: attackRolls,
      applyMarksAfterDistribution: !!sharedPool,
      targetSquadMembers: targetMembers
    };

    onProceedToDistribution(updatedData);
  };

  const canAddRoll = validDieRoll(attackerRoll, Number(attackerDice.slice(1))) &&
    (isGuyAttack || validDieRoll(defenderRoll, Number(defenderDice.slice(1)))) && currentAttackIndex < numAttacks;

  // Consume one use of a reroll item and clear the appropriate roll input
  const consumeRerollItem = (item, owner, clearRoll) => {
    if (!owner) return;
    const livePlayer = players.find(p => String(p.id) === String(owner.id)) || owner;
    const originalItem = (livePlayer.inventory || []).find(it => it.id === item.id);
    if (!originalItem) return;
    const newUsesRemaining = originalItem.effect.uses === 0 ? Infinity : ((originalItem.effect.usesRemaining ?? originalItem.effect.uses ?? 1) - 1);
    const consumed = isFinite(newUsesRemaining) && newUsesRemaining <= 0;
    const newInventory = (livePlayer.inventory || [])
      .map(it => it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: newUsesRemaining } })
      .filter(it => it.id !== item.id ? true : !consumed);
    onUpdatePlayer(livePlayer.id, { inventory: newInventory });
    setConsumedItems(prev => [...prev, { owner: livePlayer, item: { ...originalItem, effect: { ...originalItem.effect, usesRemaining: newUsesRemaining } }, originalItem }]);
    clearRoll('');
  };
  // Consume a diceSwap item and swap the two current roll inputs
  const consumeDiceSwap = (item, owner) => {
    if (!attackerRoll || !defenderRoll) return;
    const livePlayer = players.find(p => String(p.id) === String(owner.id)) || owner;
    const liveItem = (livePlayer.inventory || []).find(it => it.id === item.id);
    if (!liveItem) return;
    const newUsesRemaining = liveItem.effect.uses === 0 ? Infinity : ((liveItem.effect.usesRemaining ?? liveItem.effect.uses ?? 1) - 1);
    const consumed = isFinite(newUsesRemaining) && newUsesRemaining <= 0;
    const newInventory = (livePlayer.inventory || [])
      .map(it => it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: newUsesRemaining } })
      .filter(it => it.id !== item.id ? true : !consumed);
    onUpdatePlayer(livePlayer.id, { inventory: newInventory });
    const tmp = attackerRoll;
    setAttackerRoll(defenderRoll);
    setDefenderRoll(tmp);
  };

  // Consume an attackBonus or defenseBonus item — bonus applies to NEXT roll only, then clears
  const consumeBonusItem = (item, owner, bonusType) => {
    if (!owner) return;
    const livePlayer = players.find(p => String(p.id) === String(owner.id)) || owner;
    const liveItem = (livePlayer.inventory || []).find(it => it.id === item.id);
    if (!liveItem) return;
    const newUsesRemaining = liveItem.effect.uses === 0 ? Infinity : ((liveItem.effect.usesRemaining ?? liveItem.effect.uses ?? 1) - 1);
    const consumed = isFinite(newUsesRemaining) && newUsesRemaining <= 0;
    const newInventory = (livePlayer.inventory || [])
      .map(it => it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: newUsesRemaining } })
      .filter(it => it.id !== item.id ? true : !consumed);
    onUpdatePlayer(livePlayer.id, { inventory: newInventory });
    setConsumedItems(prev => [...prev, { owner: livePlayer, item: { ...liveItem, effect: { ...liveItem.effect, usesRemaining: newUsesRemaining } }, originalItem: liveItem }]);
    if (bonusType === 'attack') setActiveAttackBonus(prev => prev + (liveItem.effect?.value || 0));
    else setActiveDefenseBonus(prev => prev + (liveItem.effect?.value || 0));
  };

  // Consume a Close Call item — negate this entire interaction
  const consumeClosecall = (item) => {
    const ownerSnap = item.closecallOwner || defender;
    if (!ownerSnap) return;
    const livePlayer = players.find(p => String(p.id) === String(ownerSnap.id)) || ownerSnap;
    const liveItem = (livePlayer.inventory || []).find(it => it.id === item.id);
    if (!liveItem) return;
    const newUsesRemaining = liveItem.effect.uses === 0 ? Infinity : ((liveItem.effect.usesRemaining ?? liveItem.effect.uses ?? 1) - 1);
    const consumed = isFinite(newUsesRemaining) && newUsesRemaining <= 0;
    const newInventory = (livePlayer.inventory || [])
      .map(it => it.id !== item.id ? it : { ...it, effect: { ...it.effect, usesRemaining: newUsesRemaining } })
      .filter(it => it.id !== item.id ? true : !consumed);
    onUpdatePlayer(livePlayer.id, { inventory: newInventory });
    setClosecallOwner(livePlayer);
    setShowClosecall(true);
    onAddLog(`🛡️ ${livePlayer.playerName} used Close Call — the attack was completely negated`);
  };

  const allRollsComplete = attackRolls.length === numAttacks;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        top: 0, left: 0, right: 0, bottom: 0,
        background: 'rgba(0,0,0,0.8)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: surfaces.elevated,
          border: `2px solid ${colors.gold}`,
          borderRadius: '12px',
          padding: '1.5rem',
          maxWidth: '95%',
          width: '1200px',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 20px 60px rgba(0,0,0,0.9)',
        }}
      >
        {errorMsg && <p role="alert">{errorMsg}</p>}
        {/* Bonus Prompt */}
        {showBonusPrompt && (
          <div style={{
            background: 'linear-gradient(135deg, rgba(124,58,237,0.15), rgba(76,29,149,0.1))',
            border: '2px solid rgba(167,139,250,0.5)', borderRadius: '10px',
            padding: '1rem', marginBottom: '1.25rem', textAlign: 'center',
          }}>
            <div style={{ fontSize: '1.5rem', marginBottom: '0.4rem' }}>✨</div>
            <div style={{ color: '#e9d5ff', fontWeight: '900', fontSize: '0.95rem', marginBottom: '0.25rem' }}>
              {showBonusPrompt.type === 'attack' ? 'Attack Bonus Available' : 'Defense Bonus Available'}
            </div>
            <div style={{ color: '#a78bfa', fontSize: '0.8rem', marginBottom: '0.85rem' }}>
              +{showBonusPrompt.value} to {showBonusPrompt.type === 'attack' ? 'attack' : 'defense'} rolls this sequence. Use it?
            </div>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
              <button
                onClick={() => {
                  const attacking = showBonusPrompt.type === 'attack';
                  const owner = attacking ? attacker : targetPlayer;
                  const field = attacking ? 'pendingAttackBonus' : 'pendingDefenseBonus';
                  if (!owner) return;
                  const index = attacking ? owner.subUnits?.indexOf(attackingUnit) : defendingUnitIndex;
                  onUpdatePlayer?.(owner.id, { [field]: 0, commanderStats: { ...owner.commanderStats, [field]: 0 },
                    subUnits: (owner.subUnits || []).map((unit, i) => i === index ? { ...unit, [field]: 0 } : unit) });
                  if (attacking) setActiveAttackBonus(showBonusPrompt.value);
                  else setActiveDefenseBonus(showBonusPrompt.value);
                  setShowBonusPrompt(null);
                }}
                style={{
                  padding: '0.5rem 1.25rem',
                  background: 'linear-gradient(135deg, #059669, #047857)',
                  border: '2px solid #10b981', color: '#d1fae5', borderRadius: '8px',
                  cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.85rem',
                }}>✓ Use Bonus</button>
              <button
                onClick={() => setShowBonusPrompt(null)}
                style={{
                  padding: '0.5rem 1.25rem',
                  background: 'rgba(127,29,29,0.3)', border: '2px solid #7f1d1d',
                  color: '#fca5a5', borderRadius: '8px',
                  cursor: 'pointer', fontFamily: fonts.body, fontWeight: '800', fontSize: '0.85rem',
                }}>✗ Save for Later</button>
            </div>
          </div>
        )}

        {/* Active bonus indicators */}
        {/* Shield Wall prominent banner */}
        {targetHasShield && (
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '0.75rem' }}>
            <span style={{ padding: '0.35rem 1rem', background: 'rgba(59,130,246,0.2)', border: '2px solid rgba(59,130,246,0.7)', borderRadius: '6px', color: '#93c5fd', fontSize: '0.78rem', fontWeight: '800', letterSpacing: '0.06em' }}>
              🛡️ SHIELD WALL ACTIVE — ALL DAMAGE IS 0
            </span>
          </div>
        )}

        {/* Other status badges */}
        {(activeAttackBonus > 0 || activeDefenseBonus > 0 || netAtkModifier !== 0 || isMarked || npcIsStunned || liveNpcDefBonus !== 0 || netDefModifier !== 0 || npcAttackerAtkDebuff > 0 || npcAttackerAtkBuff > 0) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.75rem', justifyContent: 'center' }}>
            {activeAttackBonus > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '5px', color: '#86efac', fontSize: '0.72rem', fontWeight: '800' }}>⚔️ +{activeAttackBonus} ATK BONUS</span>}
            {activeDefenseBonus > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.4)', borderRadius: '5px', color: '#93c5fd', fontSize: '0.72rem', fontWeight: '800' }}>🛡️ +{activeDefenseBonus} DEF BONUS</span>}
            {playerAtkBuff > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '5px', color: '#4ade80', fontSize: '0.72rem', fontWeight: '800' }}>⚔️↑ +{playerAtkBuff} Atk Buff</span>}
            {playerAtkDebuff > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '5px', color: '#f87171', fontSize: '0.72rem', fontWeight: '800' }}>⚔️↓ -{playerAtkDebuff} Atk Debuff</span>}
            {npcAttackerAtkBuff > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '5px', color: '#4ade80', fontSize: '0.72rem', fontWeight: '800' }}>⚔️↑ +{npcAttackerAtkBuff} NPC Atk Buff</span>}
            {npcAttackerAtkDebuff > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '5px', color: '#f87171', fontSize: '0.72rem', fontWeight: '800' }}>⚔️↓ -{npcAttackerAtkDebuff} NPC Atk Debuff</span>}
            {isMarked && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.18)', border: '1px solid rgba(239,68,68,0.6)', borderRadius: '5px', color: '#fca5a5', fontSize: '0.72rem', fontWeight: '800' }}>🎯 MARKED — x2 Damage</span>}
            {npcIsStunned && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(251,191,36,0.18)', border: '1px solid rgba(251,191,36,0.5)', borderRadius: '5px', color: '#fbbf24', fontSize: '0.72rem', fontWeight: '800' }}>💫 NPC STUNNED</span>}
            {liveNpcDefBonus > 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '5px', color: '#4ade80', fontSize: '0.72rem', fontWeight: '800' }}>🛡️↑ +{liveNpcDefBonus} NPC Def Buff</span>}
            {liveNpcDefBonus < 0 && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '5px', color: '#f87171', fontSize: '0.72rem', fontWeight: '800' }}>🛡️↓ {liveNpcDefBonus} NPC Def Debuff</span>}
            {netDefModifier > 0 && targetPlayer && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.4)', borderRadius: '5px', color: '#4ade80', fontSize: '0.72rem', fontWeight: '800' }}>🛡️↑ +{netDefModifier} Def Buff</span>}
            {netDefModifier < 0 && targetPlayer && <span style={{ padding: '0.2rem 0.6rem', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: '5px', color: '#f87171', fontSize: '0.72rem', fontWeight: '800' }}>🛡️↓ {netDefModifier} Def Debuff</span>}
          </div>
        )}

        {/* Use Item panel */}
        {(() => {
          const CALC_ITEM_TYPES = ['rerollAttack','rerollDefense','forceAttackReroll','forceDefenseReroll','attackBonus','defenseBonus','diceSwap','closecall'];
          const allCalcItems = [attacker, defender].filter(Boolean).flatMap(p =>
            (p.inventory || [])
              .filter(it => CALC_ITEM_TYPES.includes(it.effect?.type))
              .map(it => {
                const usesLeft = it.effect.uses === 0 ? Infinity : (it.effect.usesRemaining ?? it.effect.uses ?? 1);
                const unitName = it.heldBy === 'commander'
                  ? (p.commanderStats?.customName || p.commander || 'Commander')
                  : it.heldBy === 'special' ? (p.subUnits?.[0]?.name?.trim() || 'Special')
                  : (p.subUnits?.[parseInt(it.heldBy?.replace('soldier',''))]?.name?.trim() || it.heldBy);
                return { ...it, usesLeft, playerName: p.playerName, unitName, owner: p };
              })
              .filter(it => it.usesLeft > 0)
          );
          if (allCalcItems.length === 0) return null;
          return (
            <div style={{ marginBottom: '0.75rem' }}>
              <button onClick={() => setShowItemPanel(s => !s)} style={{
                width: '100%', padding: '0.45rem', background: showItemPanel ? 'rgba(99,102,241,0.15)' : 'rgba(0,0,0,0.3)',
                border: `1px solid ${showItemPanel ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.06)'}`, borderRadius: showItemPanel ? '6px 6px 0 0' : '6px',
                color: showItemPanel ? '#a5b4fc' : colors.textMuted, fontFamily: fonts.body, fontWeight: '800',
                fontSize: '0.72rem', cursor: 'pointer', letterSpacing: '0.05em',
              }}>
                🎒 Use Item ({allCalcItems.length} available) {showItemPanel ? '▲' : '▼'}
              </button>
              {showItemPanel && (
                <div style={{ background: 'rgba(0,0,0,0.45)', border: '1px solid rgba(99,102,241,0.3)', borderTop: 'none', borderRadius: '0 0 6px 6px', padding: '0.5rem' }}>
                  {(() => {
                    // Group items by player
                    const groups = {};
                    const groupOrder = [];
                    allCalcItems.forEach(item => {
                      if (!groups[item.playerName]) { groups[item.playerName] = []; groupOrder.push(item.playerName); }
                      groups[item.playerName].push(item);
                    });
                    return groupOrder.map(playerName => (
                      <div key={playerName} style={{ marginBottom: '0.5rem' }}>
                        {/* Player header */}
                        <div style={{ color: colors.textMuted, fontSize: '0.62rem', fontWeight: '800', letterSpacing: '0.1em', textTransform: 'uppercase', padding: '0.2rem 0.4rem', marginBottom: '0.25rem', borderBottom: '1px solid rgba(90,74,58,0.3)' }}>
                          {playerName}
                        </div>
                        {groups[playerName].map((item, idx) => {
                          const tc = ({ Common: colors.textSecondary, Rare: '#a78bfa', Legendary: '#fbbf24' }[item.tier] || colors.textSecondary);
                          const typeLabel = {
                            rerollAttack: '⟳ Reroll Attack', rerollDefense: '⟳ Reroll Defense',
                            forceAttackReroll: '⚡ Force Attacker Reroll', forceDefenseReroll: '⚡ Force Defender Reroll',
                            attackBonus: `⚔️ +${item.effect?.value} Atk Bonus`, defenseBonus: `🛡️ +${item.effect?.value} Def Bonus`,
                            diceSwap: '⇅ Swap Dice Rolls', closecall: '🛡️ Close Call',
                          }[item.effect?.type] || item.effect?.type;
                          const handleUse = () => {
                            if (item.effect?.type === 'rerollAttack') consumeRerollItem({ ...item, usesLeft: item.usesLeft }, item.owner, setAttackerRoll);
                            else if (item.effect?.type === 'rerollDefense') consumeRerollItem({ ...item, usesLeft: item.usesLeft }, item.owner, setDefenderRoll);
                            else if (item.effect?.type === 'forceAttackReroll') consumeRerollItem({ ...item, usesLeft: item.usesLeft }, item.owner, setAttackerRoll);
                            else if (item.effect?.type === 'forceDefenseReroll') consumeRerollItem({ ...item, usesLeft: item.usesLeft }, item.owner, setDefenderRoll);
                            else if (item.effect?.type === 'attackBonus') consumeBonusItem({ ...item, usesLeft: item.usesLeft }, item.owner, 'attack');
                            else if (item.effect?.type === 'defenseBonus') consumeBonusItem({ ...item, usesLeft: item.usesLeft }, item.owner, 'defense');
                            else if (item.effect?.type === 'diceSwap') consumeDiceSwap({ ...item, usesLeft: item.usesLeft, owner: item.owner, ownerLabel: item.playerName }, item.owner);
                            else if (item.effect?.type === 'closecall') consumeClosecall({ ...item, usesLeft: item.usesLeft, closecallOwner: item.owner });
                            setShowItemPanel(false);
                          };
                          return (
                            <div key={idx} onClick={handleUse} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.6rem', marginBottom: '0.2rem', background: `${tc}10`, border: `1px solid ${tc}25`, borderRadius: '6px', cursor: 'pointer' }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ color: tc, fontWeight: '800', fontSize: '0.78rem' }}>{item.name}</div>
                                <div style={{ color: colors.textMuted, fontSize: '0.62rem' }}>{item.unitName} · {typeLabel}</div>
                              </div>
                              <span style={{ color: colors.textFaint, fontSize: '0.62rem', flexShrink: 0 }}>{item.usesLeft === Infinity ? '∞' : item.usesLeft}✕</span>
                            </div>
                          );
                        })}
                      </div>
                    ));
                  })()}
                </div>
              )}
            </div>
          );
        })()}

        {/* Title */}
        <h3 style={{
          color: colors.gold,
          fontSize: '1.5rem',
          marginBottom: '1rem',
          textAlign: 'center',
          fontFamily: fonts.display,
          textShadow: '2px 2px 4px rgba(0,0,0,1)',
        }}>
          🎲 D20 Combat Roll
        </h3>

        {/* Attacker Info */}
        <div style={{ marginBottom: '1rem', color: colors.gold, fontSize: '0.875rem' }}>
          <strong>Attacker:</strong> {calculatorData.attackerName} - {calculatorData.attackingUnitType}
          {(isAttackerSpecial() || calculatorData.action === 'special') && (
            <span style={{ color: '#fbbf24' }}> (+1 Special)</span>
          )}
        </div>

        {/* Squad Attack Checkbox - Only for non-commanders */}
        {calculatorData.attackingUnitType !== 'commander' && (
          <div style={{ marginBottom: '1rem' }}>
            <label style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              color: colors.gold,
              fontSize: '0.875rem',
              cursor: 'pointer',
            }}>
              <input
                type="checkbox"
                checked={!!calculatorData.attackerIsSquad}
                onChange={(e) => {
                  setCalculatorData({
                    ...calculatorData,
                    attackerIsSquad: e.target.checked,
                    attackerSquadMembers: [],
                  });
                  // Reset rolls when toggling
                  setAttackRolls([]);
                  setCurrentAttackIndex(0);
                  setTotalDamage(0);
                }}
                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
              />
              <strong>Form Attacker Squad?</strong>
            </label>
          </div>
        )}

        {/* Squad Member Selection - Only if Squad Attack is checked */}
        {calculatorData.attackerIsSquad && calculatorData.attackingUnitType !== 'commander' && (
          <div style={{
            background: '#0a0503',
            padding: '0.75rem',
            borderRadius: '6px',
            border: borders.warm,
            marginBottom: '1rem',
          }}>
            <div style={{ color: colors.gold, fontSize: '0.75rem', marginBottom: '0.5rem' }}>
              Select attacking squad members (max 3):
            </div>
            {attacker.subUnits.map((unit, idx) => {
              if (unit.hp === 0) return null;
              const unitType = idx === 0 ? 'special' : `soldier${idx}`;
              const isInitiator = unitType === calculatorData.attackingUnitType;
              const isSelected = isInitiator || calculatorData.attackerSquadMembers?.includes(unitType);
              const canSelect = isSelected || (calculatorData.attackerSquadMembers?.length || 0) < 2; // Max 3 total (initiator + 2 more)

              return (
                <label key={idx} style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0.5rem',
                  marginBottom: '0.25rem',
                  background: isSelected ? '#2a1810' : 'transparent',
                  border: isSelected ? '1px solid ' + colors.gold : '1px solid transparent',
                  borderRadius: '4px',
                  color: colors.textMuted,
                  fontSize: '0.75rem',
                  cursor: isInitiator ? 'not-allowed' : (canSelect ? 'pointer' : 'not-allowed'),
                  opacity: isInitiator ? 0.7 : (canSelect ? 1 : 0.5),
                }}>
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={isInitiator || !canSelect}
                    onChange={(e) => {
                      let newMembers = [...(calculatorData.attackerSquadMembers || [])];
                      if (e.target.checked) {
                        newMembers.push(unitType);
                      } else {
                        newMembers = newMembers.filter(m => m !== unitType);
                      }
                      setCalculatorData({
                        ...calculatorData,
                        attackerSquadMembers: newMembers,
                      });
                      // Reset rolls when changing squad
                      setAttackRolls([]);
                      setCurrentAttackIndex(0);
                      setTotalDamage(0);
                    }}
                    style={{ width: '14px', height: '14px' }}
                  />
                  {unit.name || (idx === 0 ? '⭐ Special' : `🛡️ Soldier ${idx}`)} ({unit.hp}hp)
                  {isInitiator && <span style={{ color: colors.gold }}> (initiator)</span>}
                </label>
              );
            })}
          </div>
        )}

        {/* Target Squad Checkbox */}
        <div style={{ marginBottom: '1rem' }}>
          <label style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            color: colors.gold,
            fontSize: '0.875rem',
            cursor: 'pointer',
          }}>
            <input
              type="checkbox"
              checked={!!calculatorData.targetIsSquad}
              onChange={(e) => {
                setCalculatorData({
                  ...calculatorData,
                  targetIsSquad: e.target.checked,
                  targetSquadMembers: [],
                  targetId: null,
                });
              }}
              style={{ width: '16px', height: '16px', cursor: 'pointer' }}
            />
            <strong>Target Squad?</strong>
          </label>
        </div>

        {/* Target Selection */}
        {!calculatorData.targetIsSquad ? (
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ color: colors.gold, fontSize: '0.875rem', display: 'block', marginBottom: '0.5rem' }}>
              <strong>Select Target:</strong>
            </label>

            {/* Player rows — collapsible */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.5rem' }}>
              {players
                .filter(p => p.id !== calculatorData.attackerId)
                .filter(p => !p.isAbsent)
                .filter(p => p.commanderStats.hp > 0 || p.subUnits.some(u => u.hp > 0))
                .map(p => {
                  const isExpanded = !!expandedPlayers[p.id];
                  const isSelectedPlayer = calculatorData.targetId?.playerId === p.id;
                  const liveUnits = [
                    p.commanderStats.hp > 0 ? { unitType: 'commander', name: p.commanderStats?.customName || p.commander, hp: p.commanderStats.hp, icon: '⚔️' } : null,
                    ...(p.subUnits || []).map((u, idx) => {
                      if (u.hp === 0 || u.revivedOnPlayerId) return null;
                      return { unitType: idx === 0 ? 'special' : `soldier${idx}`, name: u.name || (idx === 0 ? 'Special' : `Soldier ${idx}`), hp: u.hp, icon: idx === 0 ? '⭐' : '🛡️' };
                    }),
                  ].filter(Boolean);

                  return (
                    <div key={p.id}>
                      {/* Player header row */}
                      <div
                        onClick={() => {
                          setExpandedPlayers(prev => ({ ...prev, [p.id]: !prev[p.id] }));
                          // Clear selection if clicking a different player
                          if (calculatorData.targetId?.playerId && calculatorData.targetId.playerId !== p.id) {
                            setCalculatorData({ ...calculatorData, targetId: null, targetNPCIds: [], targetNPCId: null });
                          }
                        }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: '0.6rem',
                          padding: '0.5rem 0.75rem',
                          background: isSelectedPlayer ? 'rgba(201,169,97,0.1)' : 'rgba(0,0,0,0.3)',
                          border: `1px solid ${isSelectedPlayer ? 'rgba(201,169,97,0.4)' : 'rgba(255,255,255,0.06)'}`,
                          borderRadius: isExpanded ? '6px 6px 0 0' : '6px',
                          cursor: 'pointer', userSelect: 'none',
                        }}
                      >
                        <span style={{ color: colors.textMuted, fontSize: '0.7rem', fontWeight: '900', display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.15s' }}>▶</span>
                        <span style={{ color: isSelectedPlayer ? colors.gold : colors.textSecondary, fontWeight: '800', fontSize: '0.85rem', flex: 1 }}>{p.playerName}</span>
                        {isSelectedPlayer && calculatorData.targetId?.unitType && (
                          <span style={{ color: '#a78bfa', fontSize: '0.65rem', fontWeight: '800', background: 'rgba(167,139,250,0.12)', border: '1px solid rgba(167,139,250,0.3)', borderRadius: '20px', padding: '0.1rem 0.45rem' }}>
                            {calculatorData.targetId.unitType === 'commander' ? '⚔️' : calculatorData.targetId.unitType === 'special' ? '⭐' : '🛡️'} selected
                          </span>
                        )}
                      </div>

                      {/* Unit list */}
                      {isExpanded && (
                        <div style={{ background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(90,74,58,0.25)', borderTop: 'none', borderRadius: '0 0 6px 6px', padding: '0.35rem 0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          {liveUnits.map(unit => {
                            const isSel = isSelectedPlayer && calculatorData.targetId?.unitType === unit.unitType;
                            return (
                              <div
                                key={unit.unitType}
                                onClick={() => setCalculatorData({
                                  ...calculatorData,
                                  targetId: { playerId: p.id, unitType: unit.unitType },
                                  targetNPCIds: [], targetNPCId: null,
                                })}
                                style={{
                                  display: 'flex', alignItems: 'center', gap: '0.6rem',
                                  padding: '0.4rem 0.65rem',
                                  background: isSel ? 'rgba(201,169,97,0.12)' : 'rgba(0,0,0,0.3)',
                                  border: `2px solid ${isSel ? colors.gold : 'rgba(255,255,255,0.06)'}`,
                                  borderRadius: '6px', cursor: 'pointer', userSelect: 'none',
                                }}
                              >
                                <div style={{ width: '13px', height: '13px', borderRadius: '50%', flexShrink: 0, border: `2px solid ${isSel ? colors.gold : '#5a4a3a'}`, background: isSel ? colors.gold : 'transparent' }} />
                                <span style={{ color: isSel ? colors.gold : colors.textSecondary, fontWeight: '800', fontSize: '0.82rem', flex: 1 }}>{unit.icon} {unit.name}</span>
                                <span style={{ color: colors.textMuted, fontSize: '0.68rem' }}>{unit.hp}hp</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            {/* ── OR Target NPC ── */}
            {npcs.filter(n => n.active && !n.isDead).length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.6rem' }}>
                  <div style={{ flex: 1, height: '1px', background: 'rgba(201,169,97,0.2)' }} />
                  <span style={{ color: '#5a4a3a', fontSize: '0.75rem', fontWeight: '700', letterSpacing: '0.1em' }}>OR TARGET NPC{(calculatorData.targetNPCIds?.length || 0) > 0 && <span style={{ color: '#ef4444', marginLeft: '0.4rem' }}>({calculatorData.targetNPCIds.length} selected)</span>}</span>
                  <div style={{ flex: 1, height: '1px', background: 'rgba(201,169,97,0.2)' }} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {npcs.filter(n => n.active && !n.isDead).map(npc => {
                    const ids = calculatorData.targetNPCIds || [];
                    const isSelected = ids.includes(npc.id);
                    const hpPct = npc.maxHp > 0 ? (npc.hp / npc.maxHp) * 100 : 0;
                    const hpColor = hpPct > 50 ? '#22c55e' : hpPct > 25 ? '#eab308' : '#ef4444';
                    return (
                      <div key={npc.id} onClick={() => {
                        const newIds = isSelected ? ids.filter(id => id !== npc.id) : [...ids, npc.id];
                        setCalculatorData({ ...calculatorData, targetNPCIds: newIds, targetNPCId: newIds[0] || null, targetId: null, targetSquadMembers: [] });
                      }} style={{
                        display: 'flex', alignItems: 'center', gap: '0.75rem',
                        padding: '0.6rem 0.85rem',
                        background: isSelected ? 'linear-gradient(135deg, rgba(239,68,68,0.15), rgba(185,28,28,0.1))' : 'rgba(0,0,0,0.3)',
                        border: `2px solid ${isSelected ? '#ef4444' : 'rgba(255,255,255,0.06)'}`,
                        borderRadius: '8px', cursor: 'pointer', transition: 'all 0.15s',
                      }}>
                        <div style={{ width: '16px', height: '16px', borderRadius: '4px', flexShrink: 0, border: `2px solid ${isSelected ? '#ef4444' : '#5a4a3a'}`, background: isSelected ? '#ef4444' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.6rem', color: '#fff', fontWeight: '900' }}>{isSelected && '✓'}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ color: isSelected ? '#fca5a5' : colors.gold, fontWeight: '800', fontSize: '0.9rem' }}>{npc.name}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.15rem' }}>
                            <div style={{ flex: 1, height: '4px', background: 'rgba(0,0,0,0.5)', borderRadius: '2px', overflow: 'hidden' }}>
                              <div style={{ width: `${hpPct}%`, height: '100%', background: hpColor, borderRadius: '2px' }} />
                            </div>
                            <span style={{ color: colors.textMuted, fontSize: '0.72rem', fontWeight: '600', flexShrink: 0 }}>{npc.hp}/{npc.maxHp}hp</span>
                          </div>
                        </div>
                        <div style={{ padding: '0.15rem 0.5rem', background: 'rgba(94,234,212,0.1)', border: '1px solid rgba(94,234,212,0.3)', borderRadius: '5px', color: '#5eead4', fontSize: '0.68rem', fontWeight: '800', flexShrink: 0 }}>🛡️{npc.armor}+</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          // Squad Target Selection
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ color: colors.gold, fontSize: '0.875rem', display: 'block', marginBottom: '0.5rem' }}>
              <strong>Select Targets:</strong>
            </label>

            {/* Player rows — collapsible */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.5rem' }}>
              {players
                .filter(p => p.id !== calculatorData.attackerId)
                .filter(p => !p.isAbsent)
                .filter(p => p.commanderStats.hp > 0 || p.subUnits.some(u => u.hp > 0))
                .map(p => {
                  const isExpanded = !!expandedPlayers[`squad-${p.id}`];
                  const selectedCount = (calculatorData.targetSquadMembers || []).filter(m => m.playerId === p.id).length;
                  const liveUnits = [
                    ...(p.subUnits || []).map((u, idx) => {
                      if (u.hp === 0 || u.revivedOnPlayerId) return null;
                      return { unitType: idx === 0 ? 'special' : `soldier${idx}`, name: u.name || (idx === 0 ? 'Special' : `Soldier ${idx}`), hp: u.hp, icon: idx === 0 ? '⭐' : '🛡️', unitIndex: idx };
                    }),
                  ].filter(Boolean);
                  if (liveUnits.length === 0) return null;

                  return (
                    <div key={p.id}>
                      <div
                        onClick={() => setExpandedPlayers(prev => ({ ...prev, [`squad-${p.id}`]: !prev[`squad-${p.id}`] }))}
                        style={{
                          display: 'flex', alignItems: 'center', gap: '0.6rem',
                          padding: '0.5rem 0.75rem',
                          background: selectedCount > 0 ? 'rgba(201,169,97,0.08)' : 'rgba(0,0,0,0.3)',
                          border: `1px solid ${selectedCount > 0 ? 'rgba(201,169,97,0.35)' : 'rgba(255,255,255,0.06)'}`,
                          borderRadius: isExpanded ? '6px 6px 0 0' : '6px',
                          cursor: 'pointer', userSelect: 'none',
                        }}
                      >
                        <span style={{ color: colors.textMuted, fontSize: '0.7rem', fontWeight: '900', display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.15s' }}>▶</span>
                        <span style={{ color: selectedCount > 0 ? colors.gold : colors.textSecondary, fontWeight: '800', fontSize: '0.85rem', flex: 1 }}>{p.playerName}</span>
                        {selectedCount > 0 && (
                          <span style={{ color: '#a78bfa', fontSize: '0.65rem', fontWeight: '800', background: 'rgba(167,139,250,0.12)', border: '1px solid rgba(167,139,250,0.3)', borderRadius: '20px', padding: '0.1rem 0.45rem' }}>
                            {selectedCount} selected
                          </span>
                        )}
                      </div>

                      {isExpanded && (
                        <div style={{ background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(90,74,58,0.25)', borderTop: 'none', borderRadius: '0 0 6px 6px', padding: '0.35rem 0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                          {liveUnits.map(unit => {
                            const isSel = (calculatorData.targetSquadMembers || []).some(m => m.playerId === p.id && m.unitType === unit.unitType);
                            const canSelect = isSel || (calculatorData.targetSquadMembers?.length || 0) < 3;
                            return (
                              <div
                                key={unit.unitType}
                                onClick={() => {
                                  if (!canSelect) return;
                                  let newTargets = [...(calculatorData.targetSquadMembers || [])];
                                  if (isSel) {
                                    newTargets = newTargets.filter(m => !(m.playerId === p.id && m.unitType === unit.unitType));
                                  } else {
                                    newTargets.push({ playerId: p.id, unitType: unit.unitType, unitIndex: unit.unitIndex });
                                  }
                                  setCalculatorData({ ...calculatorData, targetId: { playerId: p.id }, targetSquadMembers: newTargets, targetNPCIds: [], targetNPCId: null });
                                }}
                                style={{
                                  display: 'flex', alignItems: 'center', gap: '0.6rem',
                                  padding: '0.4rem 0.65rem',
                                  background: isSel ? 'rgba(201,169,97,0.12)' : 'rgba(0,0,0,0.3)',
                                  border: `2px solid ${isSel ? colors.gold : 'rgba(255,255,255,0.06)'}`,
                                  borderRadius: '6px', cursor: canSelect ? 'pointer' : 'not-allowed',
                                  opacity: canSelect ? 1 : 0.5, userSelect: 'none',
                                }}
                              >
                                <div style={{ width: '13px', height: '13px', borderRadius: '3px', flexShrink: 0, border: `2px solid ${isSel ? colors.gold : '#5a4a3a'}`, background: isSel ? colors.gold : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.55rem', color: '#000', fontWeight: '900' }}>{isSel ? '✓' : ''}</div>
                                <span style={{ color: isSel ? colors.gold : colors.textSecondary, fontWeight: '800', fontSize: '0.82rem', flex: 1 }}>{unit.icon} {unit.name}</span>
                                <span style={{ color: colors.textMuted, fontSize: '0.68rem' }}>{unit.hp}hp</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            {/* ── OR Target NPC ── */}
            {npcs.filter(n => n.active && !n.isDead).length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.6rem' }}>
                  <div style={{ flex: 1, height: '1px', background: 'rgba(201,169,97,0.2)' }} />
                  <span style={{ color: '#5a4a3a', fontSize: '0.75rem', fontWeight: '700', letterSpacing: '0.1em' }}>OR TARGET NPC{(calculatorData.targetNPCIds?.length || 0) > 0 && <span style={{ color: '#ef4444', marginLeft: '0.4rem' }}>({calculatorData.targetNPCIds.length} selected)</span>}</span>
                  <div style={{ flex: 1, height: '1px', background: 'rgba(201,169,97,0.2)' }} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {npcs.filter(n => n.active && !n.isDead).map(npc => {
                    const ids = calculatorData.targetNPCIds || [];
                    const isSelected = ids.includes(npc.id);
                    const hpPct = npc.maxHp > 0 ? (npc.hp / npc.maxHp) * 100 : 0;
                    const hpColor = hpPct > 50 ? '#22c55e' : hpPct > 25 ? '#eab308' : '#ef4444';
                    return (
                      <div key={npc.id} onClick={() => {
                        const newIds = isSelected ? ids.filter(id => id !== npc.id) : [...ids, npc.id];
                        setCalculatorData({ ...calculatorData, targetNPCIds: newIds, targetNPCId: newIds[0] || null, targetId: null, targetSquadMembers: [] });
                      }} style={{
                        display: 'flex', alignItems: 'center', gap: '0.75rem',
                        padding: '0.6rem 0.85rem',
                        background: isSelected ? 'linear-gradient(135deg, rgba(239,68,68,0.15), rgba(185,28,28,0.1))' : 'rgba(0,0,0,0.3)',
                        border: `2px solid ${isSelected ? '#ef4444' : 'rgba(255,255,255,0.06)'}`,
                        borderRadius: '8px', cursor: 'pointer', transition: 'all 0.15s',
                      }}>
                        <div style={{ width: '16px', height: '16px', borderRadius: '4px', flexShrink: 0, border: `2px solid ${isSelected ? '#ef4444' : '#5a4a3a'}`, background: isSelected ? '#ef4444' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.6rem', color: '#fff', fontWeight: '900' }}>{isSelected && '✓'}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ color: isSelected ? '#fca5a5' : colors.gold, fontWeight: '800', fontSize: '0.9rem' }}>{npc.name}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.15rem' }}>
                            <div style={{ flex: 1, height: '4px', background: 'rgba(0,0,0,0.5)', borderRadius: '2px', overflow: 'hidden' }}>
                              <div style={{ width: `${hpPct}%`, height: '100%', background: hpColor, borderRadius: '2px' }} />
                            </div>
                            <span style={{ color: colors.textMuted, fontSize: '0.72rem', fontWeight: '600', flexShrink: 0 }}>{npc.hp}/{npc.maxHp}hp</span>
                          </div>
                        </div>
                        <div style={{ padding: '0.15rem 0.5rem', background: 'rgba(94,234,212,0.1)', border: '1px solid rgba(94,234,212,0.3)', borderRadius: '5px', color: '#5eead4', fontSize: '0.68rem', fontWeight: '800', flexShrink: 0 }}>🛡️{npc.armor}+</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Dice Info */}
        <div style={{
          background: '#0a0503',
          padding: '1rem',
          borderRadius: '6px',
          border: borders.warm,
          marginBottom: '1rem',
          textAlign: 'center'
        }}>
          <div style={{ color: colors.gold, fontSize: '0.875rem', marginBottom: '0.5rem' }}>
            Roll {currentAttackIndex + 1} of {numAttacks}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-around', fontSize: '0.875rem' }}>
            <div>
              <div style={{ color: colors.textMuted, fontSize: '0.75rem' }}>Attacker</div>
              <div style={{ color: '#3b82f6', fontSize: '1.5rem', fontWeight: 'bold' }}>{attackerDice}</div>
            </div>
            <div style={{ color: colors.textMuted, fontSize: '2rem' }}>VS</div>
            <div>
              <div style={{ color: colors.textMuted, fontSize: '0.75rem' }}>Defender</div>
              <div style={{ color: '#ef4444', fontSize: '1.5rem', fontWeight: 'bold' }}>{defenderDice}</div>
            </div>
          </div>
        </div>

        {/* Close Call + Dice Swap — always visible at top */}
        {(closecallItems.length > 0 || allSwapItems.length > 0) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem', marginBottom: '0.75rem', justifyContent: 'center' }}>
            {allSwapItems.map(item => (
              <button key={item.id} onClick={() => consumeDiceSwap(item, item.owner)}
                style={{
                  padding: '0.35rem 1rem',
                  background: 'rgba(99,102,241,0.12)',
                  border: '2px solid rgba(99,102,241,0.5)',
                  borderRadius: '20px', cursor: 'pointer',
                  color: '#a5b4fc', fontFamily: fonts.body,
                  fontWeight: '900', fontSize: '0.75rem', letterSpacing: '0.05em',
                }}>
                ⇅ Swap Dice
                <span style={{ color: colors.textFaint, marginLeft: '0.3rem', fontSize: '0.62rem' }}>
                  {item.owner?.playerName} · {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                </span>
              </button>
            ))}
            {closecallItems.map(item => (
              <button key={item.id} onClick={() => consumeClosecall(item)}
                style={{
                  padding: '0.35rem 1rem',
                  background: 'rgba(239,68,68,0.12)',
                  border: '2px solid rgba(239,68,68,0.5)',
                  borderRadius: '20px', cursor: 'pointer',
                  color: '#fca5a5', fontFamily: fonts.body,
                  fontWeight: '900', fontSize: '0.75rem', letterSpacing: '0.05em',
                }}>
                🛡️ Close Call
                <span style={{ color: colors.textFaint, marginLeft: '0.3rem', fontSize: '0.62rem' }}>
                  {(item.closecallOwner || defender)?.playerName} · {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Roll Inputs */}
        {!allRollsComplete && (
          <div style={{
            background: '#0a0503',
            padding: '1rem',
            borderRadius: '6px',
            border: '2px solid ' + colors.gold,
            marginBottom: '1rem'
          }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1rem' }}>

              {/* ── ATTACKER COLUMN ── */}
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {/* Reroll / force-reroll chips — above the input */}
                {(() => {
                  const allAtkRerolls = [
                    ...attackerRerollItems.map(it => ({ ...it, label: '⟳ REROLL MY ATTACK', color: '#86efac', owner: attacker })),
                    ...forceAttackRerollItems.map(it => ({ ...it, label: '⚡ FORCE ATTACKER REROLL', color: '#fca5a5', owner: defender })),
                  ];
                  if (allAtkRerolls.length === 0) return null;
                  return (
                    <div style={{ marginBottom: '0.4rem', display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                      {allAtkRerolls.map(item => (
                        <button key={item.id} onClick={() => consumeRerollItem(item, item.owner, setAttackerRoll)}
                          style={{
                            padding: '0.2rem 0.6rem',
                            background: 'rgba(0,0,0,0.35)',
                            border: `1px solid ${item.color}50`,
                            borderRadius: '20px', cursor: 'pointer',
                            color: item.color, fontFamily: fonts.body,
                            fontWeight: '800', fontSize: '0.65rem',
                          }}>
                          {item.label}
                          <span style={{ color: colors.textMuted, marginLeft: '0.3rem', fontSize: '0.58rem', fontStyle: 'italic' }}>
                            {item.owner?.playerName || ''}
                          </span>
                          <span style={{ color: colors.textFaint, marginLeft: '0.25rem', fontSize: '0.58rem' }}>
                            {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                          </span>
                        </button>
                      ))}
                    </div>
                  );
                })()}

                {/* Label */}
                <label style={{ color: colors.gold, fontSize: '0.875rem', display: 'block', marginBottom: '0.5rem' }}>
                  Attacker Roll ({attackerDice}):
                </label>

                {/* Input field */}
                <input
                  type="number"
                  min="1"
                  max={Number(attackerDice.slice(1))}
                  value={attackerRoll}
                  onChange={(e) => setAttackerRoll(e.target.value)}
                  style={{
                    width: '100%',
                    background: '#1a0f0a',
                    color: colors.gold,
                    padding: '0.75rem',
                    borderRadius: '6px',
                    border: borders.warm,
                    fontSize: '1.5rem',
                    textAlign: 'center',
                    fontFamily: fonts.display,
                    fontWeight: 'bold',
                    boxSizing: 'border-box',
                  }}
                />

                {/* Attack bonus item buttons — below the input */}
                {attackBonusItems.length > 0 && (
                  <div style={{ marginTop: '0.4rem', display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                    {attackBonusItems.map(item => (
                      <button key={item.id} onClick={() => consumeBonusItem(item, attacker, 'attack')}
                        style={{
                          padding: '0.2rem 0.6rem',
                          background: activeAttackBonus > 0 ? 'rgba(34,197,94,0.2)' : 'rgba(34,197,94,0.08)',
                          border: `1px solid ${activeAttackBonus > 0 ? 'rgba(34,197,94,0.7)' : 'rgba(34,197,94,0.4)'}`,
                          borderRadius: '20px', cursor: 'pointer',
                          color: '#86efac', fontFamily: fonts.body,
                          fontWeight: '800', fontSize: '0.65rem',
                        }}>
                        ⚔️ +{item.effect?.value} atk
                        <span style={{ color: colors.textMuted, marginLeft: '0.3rem', fontSize: '0.58rem', fontStyle: 'italic' }}>
                          {attacker?.playerName || ''}
                        </span>
                        <span style={{ color: colors.textFaint, marginLeft: '0.25rem', fontSize: '0.58rem' }}>
                          {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* ── DEFENDER COLUMN ── */}
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {/* Reroll / force-reroll chips — above the input */}
                {!isGuyAttack && (() => {
                  const allDefRerolls = [
                    ...defenderRerollItems.map(it => ({ ...it, label: '⟳ REROLL MY DEFENSE', color: '#86efac', owner: defender })),
                    ...forceDefenseRerollItems.map(it => ({ ...it, label: '⚡ FORCE DEFENDER REROLL', color: '#fca5a5', owner: attacker })),
                  ];
                  if (allDefRerolls.length === 0) return null;
                  return (
                    <div style={{ marginBottom: '0.4rem', display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                      {allDefRerolls.map(item => (
                        <button key={item.id} onClick={() => consumeRerollItem(item, item.owner, setDefenderRoll)}
                          style={{
                            padding: '0.2rem 0.6rem',
                            background: 'rgba(0,0,0,0.35)',
                            border: `1px solid ${item.color}50`,
                            borderRadius: '20px', cursor: 'pointer',
                            color: item.color, fontFamily: fonts.body,
                            fontWeight: '800', fontSize: '0.65rem',
                          }}>
                          {item.label}
                          <span style={{ color: colors.textMuted, marginLeft: '0.3rem', fontSize: '0.58rem', fontStyle: 'italic' }}>
                            {item.owner?.playerName || ''}
                          </span>
                          <span style={{ color: colors.textFaint, marginLeft: '0.25rem', fontSize: '0.58rem' }}>
                            {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                          </span>
                        </button>
                      ))}
                    </div>
                  );
                })()}

                {/* Label */}
                <label style={{ color: colors.gold, fontSize: '0.875rem', display: 'block', marginBottom: '0.5rem' }}>
                  Defender Roll ({defenderDice}):
                </label>

                {/* Input field or Guy unblockable placeholder */}
                {isGuyAttack ? (
                  <div style={{ width: '100%', background: 'rgba(249,115,22,0.08)', border: '1px solid rgba(249,115,22,0.4)', borderRadius: '6px', padding: '0.75rem', textAlign: 'center', color: '#f97316', fontWeight: '900', fontSize: '0.85rem', letterSpacing: '0.05em' }}>
                    🎯 UNBLOCKABLE — Armor floor only
                  </div>
                ) : (
                  <input
                    type="number"
                    min="1"
                    max={Number(defenderDice.slice(1))}
                    value={defenderRoll}
                    onChange={(e) => setDefenderRoll(e.target.value)}
                    style={{
                      width: '100%',
                      background: '#1a0f0a',
                      color: colors.gold,
                      padding: '0.75rem',
                      borderRadius: '6px',
                      border: borders.warm,
                      fontSize: '1.5rem',
                      textAlign: 'center',
                      fontFamily: fonts.display,
                      fontWeight: 'bold',
                      boxSizing: 'border-box',
                    }}
                  />
                )}

                {/* Defense bonus item buttons — below the input */}
                {!isGuyAttack && defenseBonusItems.length > 0 && (
                  <div style={{ marginTop: '0.4rem', display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                    {defenseBonusItems.map(item => (
                      <button key={item.id} onClick={() => consumeBonusItem(item, defender, 'defense')}
                        style={{
                          padding: '0.2rem 0.6rem',
                          background: activeDefenseBonus > 0 ? 'rgba(59,130,246,0.2)' : 'rgba(59,130,246,0.08)',
                          border: `1px solid ${activeDefenseBonus > 0 ? 'rgba(59,130,246,0.7)' : 'rgba(59,130,246,0.4)'}`,
                          borderRadius: '20px', cursor: 'pointer',
                          color: '#93c5fd', fontFamily: fonts.body,
                          fontWeight: '800', fontSize: '0.65rem',
                        }}>
                        🛡️ +{item.effect?.value} def
                        <span style={{ color: colors.textMuted, marginLeft: '0.3rem', fontSize: '0.58rem', fontStyle: 'italic' }}>
                          {defender?.playerName || ''}
                        </span>
                        <span style={{ color: colors.textFaint, marginLeft: '0.25rem', fontSize: '0.58rem' }}>
                          {item.usesLeft === Infinity ? '∞' : item.usesLeft}✕
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

            </div>

            <button
              onClick={handleAddRoll}
              disabled={!canAddRoll}
              style={{
                width: '100%',
                background: canAddRoll ? 'linear-gradient(to bottom, #7c3aed, #6d28d9)' : '#1a0f0a',
                color: canAddRoll ? '#e9d5ff' : '#4a3322',
                padding: '0.75rem',
                borderRadius: '6px',
                border: '2px solid',
                borderColor: canAddRoll ? '#a78bfa' : '#4a3322',
                cursor: canAddRoll ? 'pointer' : 'not-allowed',
                fontFamily: fonts.display,
                fontWeight: 'bold',
                fontSize: '1rem',
              }}
            >
              + Add Roll
            </button>
          </div>
        )}

        {/* Roll History */}
        {attackRolls.length > 0 && (
          <div style={{
            background: '#0a0503',
            padding: '1rem',
            borderRadius: '6px',
            border: borders.warm,
            marginBottom: '1rem',
            maxHeight: '200px',
            overflowY: 'auto'
          }}>
            <div style={{ color: colors.gold, fontSize: '0.875rem', marginBottom: '0.5rem', fontWeight: 'bold' }}>
              Roll History:
            </div>
            {attackRolls.map((roll, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.35rem 0.5rem', marginBottom: '0.25rem', background: '#1a0f0a', borderRadius: '4px', fontSize: '0.875rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ color: '#fca5a5', fontWeight: '700', fontSize: '0.82rem' }}>
                    ⚔️ {roll.attackerRoll}
                    {roll.isSpecial && <span style={{ color: '#fbbf24' }}>+1</span>}
                    {roll.isFirstStrike && <span style={{ color: '#f59e0b', fontWeight: 'bold' }}>⚡+2</span>}
                    {roll.attackBonusApplied > 0 && <span style={{ color: '#86efac', fontWeight: 'bold' }}>+{roll.attackBonusApplied}</span>}
                    {roll.playerAtkBuff > 0 && <span style={{ color: '#4ade80', fontWeight: 'bold' }}>+{roll.playerAtkBuff}</span>}
                    {roll.playerAtkDebuff > 0 && <span style={{ color: '#f87171', fontWeight: 'bold' }}>-{roll.playerAtkDebuff}</span>}
                    {roll.npcAtkBuff > 0 && <span style={{ color: '#4ade80', fontWeight: 'bold' }}>+{roll.npcAtkBuff}</span>}
                    {roll.npcAtkDebuff > 0 && <span style={{ color: '#f87171', fontWeight: 'bold' }}>-{roll.npcAtkDebuff}</span>}
                  </span>
                  <span style={{ color: colors.textFaint, fontSize: '0.72rem' }}>vs</span>
                  <span style={{ color: '#86efac', fontWeight: '700', fontSize: '0.82rem' }}>
                    🛡️ {roll.armorFloored ? <><span style={{ textDecoration: 'line-through', opacity: 0.5 }}>{roll.defenderRoll}</span> {roll.effectiveDefenderRoll}<span style={{ color: colors.textDisabled, fontSize: '0.7rem' }}> floor</span></> : roll.defenderRoll}
                    {roll.defenseBonusApplied > 0 && <span style={{ color: '#93c5fd', fontWeight: 'bold' }}>+{roll.defenseBonusApplied}</span>}
                    {roll.defModApplied < 0 && <span style={{ color: '#f87171', fontWeight: 'bold' }}>{roll.defModApplied}</span>}
                    {roll.defModApplied > 0 && <span style={{ color: '#4ade80', fontWeight: 'bold' }}>+{roll.defModApplied}</span>}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ color: roll.isShielded ? '#93c5fd' : roll.isMarked ? '#fca5a5' : roll.damage > 0 ? '#fbbf24' : '#4ade80', fontSize: '0.65rem', fontWeight: '700' }}>
                    {roll.isShielded ? '🛡️ SHIELD WALL' : roll.isMarked ? '🎯 x2 HIT' : roll.damage > 0 ? '💥 HIT' : '🛡️ BLOCKED'}
                  </span>
                  <span style={{ color: roll.isShielded ? '#93c5fd' : roll.damage > 0 ? '#fecaca' : '#4ade80', fontWeight: '900', fontSize: '0.9rem', fontFamily: '"Cinzel",Georgia,serif', minWidth: '48px', textAlign: 'right' }}>
                    {roll.isShielded ? '0hp' : roll.damage > 0 ? roll.damage + 'hp' : '0hp'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Total Damage */}
        <div style={{
          background: '#0a0503',
          padding: '1rem',
          borderRadius: '6px',
          border: '2px solid ' + colors.gold,
          marginBottom: '1rem',
          textAlign: 'center',
        }}>
          <div style={{ color: colors.gold, fontSize: '0.875rem', marginBottom: '0.25rem' }}>
            Total Damage
          </div>
          <div style={{ color: targetHasShield ? '#93c5fd' : '#fecaca', fontSize: '2rem', fontWeight: 'bold', fontFamily: fonts.display }}>
            {totalDamage + 'hp'}
          </div>
          {targetHasShield && <div style={{ color: '#93c5fd', fontSize: '0.75rem', marginTop: '0.2rem' }}>blocked by shield wall</div>}
          {isMarked && !targetHasShield && totalDamage > 0 && <div style={{ color: '#fca5a5', fontSize: '0.72rem', marginTop: '0.2rem' }}>🎯 includes ×2 marked bonus</div>}
        </div>

        {/* Buttons */}
        <div style={{ display: 'flex', gap: '1rem' }}>
          <button
            onClick={handleProceed}
            disabled={!allRollsComplete || (!calculatorData.targetId && !(calculatorData.targetNPCIds?.length > 0) && !calculatorData.targetNPCId && !(calculatorData.targetSquadMembers?.length > 0))}
            style={{
              flex: 1,
              background: (allRollsComplete && (calculatorData.targetId || calculatorData.targetNPCIds?.length > 0 || calculatorData.targetNPCId || calculatorData.targetSquadMembers?.length > 0)) ? 'linear-gradient(to bottom, #15803d, #14532d)' : '#1a0f0a',
              color: (allRollsComplete && (calculatorData.targetId || calculatorData.targetNPCId || calculatorData.targetSquadMembers?.length > 0)) ? '#86efac' : '#4a3322',
              padding: '0.75rem',
              borderRadius: '6px',
              border: '2px solid',
              borderColor: (allRollsComplete && (calculatorData.targetId || calculatorData.targetNPCId || calculatorData.targetSquadMembers?.length > 0)) ? '#16a34a' : '#4a3322',
              cursor: (allRollsComplete && (calculatorData.targetId || calculatorData.targetNPCId || calculatorData.targetSquadMembers?.length > 0)) ? 'pointer' : 'not-allowed',
              fontFamily: fonts.display,
              fontWeight: 'bold',
              fontSize: '1rem',
            }}
          >
            ✓ Proceed
          </button>
          <button
            onClick={onClose}
            style={{
              flex: 1,
              background: 'linear-gradient(to bottom, #7f1d1d, #5f1a1a)',
              color: '#fecaca',
              padding: '0.75rem',
              borderRadius: '6px',
              border: '2px solid #991b1b',
              cursor: 'pointer',
              fontFamily: fonts.display,
              fontWeight: 'bold',
              fontSize: '1rem',
            }}
          >
            ✕ Cancel
          </button>
        </div>
      {/* Close Call epic modal */}
      {showClosecall && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'radial-gradient(ellipse at center, rgba(15,5,2,0.97) 0%, rgba(0,0,0,0.99) 100%)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{ textAlign: 'center', padding: '2rem', maxWidth: '380px', animation: 'fadeIn 0.4s ease' }}>
            <div style={{ fontSize: '4rem', marginBottom: '0.75rem', lineHeight: 1 }}>🛡️</div>
            <div style={{
              fontSize: '2.2rem', fontWeight: '900', letterSpacing: '0.15em',
              fontFamily: fonts.display,
              background: 'linear-gradient(135deg, #fca5a5, #ef4444)',
              WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
              marginBottom: '0.5rem',
            }}>CLOSE CALL</div>
            <div style={{ color: '#fca5a5', fontSize: '1rem', fontWeight: '700', marginBottom: '0.35rem', letterSpacing: '0.08em' }}>
              {(closecallOwner || defender)?.playerName || 'The Defender'} activated
            </div>
            <div style={{ color: colors.textMuted, fontSize: '0.82rem', marginBottom: '2rem', lineHeight: 1.5 }}>
              The attack is completely negated.<br/>No damage. No effect. It never happened.
            </div>
            <div style={{
              display: 'inline-block', padding: '0.4rem 1.5rem',
              background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.4)',
              borderRadius: '8px', color: '#fca5a5', fontSize: '0.72rem',
              fontWeight: '800', letterSpacing: '0.1em', marginBottom: '2rem',
            }}>DAMAGE NEGATED</div>
            <br/>
            <button onClick={() => { setShowClosecall(false); onCloseRaw(); if (onEndTurn) onEndTurn(); }} style={{
              padding: '0.75rem 2.5rem',
              background: 'linear-gradient(135deg, #7f1d1d, #991b1b)',
              border: '2px solid #ef4444', borderRadius: '10px',
              color: '#fecaca', fontFamily: fonts.body, fontWeight: '900',
              fontSize: '0.95rem', cursor: 'pointer', letterSpacing: '0.1em',
            }}>✕ Close</button>
          </div>
        </div>
      )}
      </div>
    </div>
  );
};

export default function CalculatorD20(props) {
  const attacker = props.players.find(player => String(player.id) === String(props.data?.attackerId));
  return attacker ? <AttackCalculator key={attacker.id} {...props} attacker={attacker} /> : null;
}
