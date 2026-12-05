import { resolvePlayerAttack } from '../utils/resolvePlayerAttack';
import { unitNameByType } from '../utils/unitUtils';
import { useState } from "react";
import { calculateTotalAvailableDamage } from "../utils/statsUtils";

/**
 * Custom hook for managing damage calculation and distribution
 */
export const useDamageCalculation = (players, addLog, npcs = []) => {
  const [showCalculator, setShowCalculator] = useState(false);
  const [showDamageDistribution, setShowDamageDistribution] = useState(false);
  const [calculatorData, setCalculatorData] = useState(null);
  const [damageDistribution, setDamageDistribution] = useState({});

  const openCalculator = (
    attackerId,
    action,
    attackingUnitType = "commander",
  ) => {
    const attacker = players.find((p) => String(p.id) === String(attackerId));
    if (!attacker) return;

    setCalculatorData({
      attackerId,
      attackerName: attacker.playerName,
      attackingUnitType,
      attackerIsSquad: false,
      attackerSquadMembers: [],
      action,
      targetId: null,
      squadMemberHits: {},
      soloHits: 0,
      targetSquadMembers: [],
      targetIsSquad: false,
      npcs,
    });
    setShowCalculator(true);
  };

  const setCalculatorDataDirect = (data) => {
    setCalculatorData(data);
    setShowCalculator(true);
  };

  const closeCalculator = () => {
    setShowCalculator(false);
    setShowDamageDistribution(false);
    setCalculatorData(null);
    setDamageDistribution({});
  };

  // Closes the roll calculator but keeps distribution state intact for the distribution modal
  const closeCalculatorKeepDistribution = () => {
    setShowCalculator(false);
  };

  const updateCalculatorHits = (updates) => {
    setCalculatorData((prev) => ({
      ...prev,
      ...updates,
    }));
  };

  const updateDamageDistribution = (targetKey, damage) => {
    setDamageDistribution((prev) => ({
      ...prev,
      [targetKey]: damage,
    }));
  };

  const applyDamage = (onPlayersUpdate, distributionOverride = null, onGuyCloseCall = null) => {
    if (!calculatorData) return;

    const dist = distributionOverride || damageDistribution;

    let totalAvailable;
    if (calculatorData.totalDamage !== undefined) {
      totalAvailable = calculatorData.totalDamage;
    } else {
      totalAvailable = calculateTotalAvailableDamage(
        calculatorData,
        calculatorData.squadMemberHits,
        players,
      );
    }

    const targetKeys = new Set(calculatorData.targetSquadMembers.map(t => t.isNPC
      ? `npc-${t.npcId}` : `${t.playerId}-${t.unitType}`));
    if (Object.entries(dist).some(([key, value]) => !Number.isSafeInteger(value) || value < 0 || (value && !targetKeys.has(key)))) {
      alert('Choose a valid damage amount for each target.');
      return;
    }
    const totalDistributed = Object.values(dist).reduce(
      (sum, val) => sum + val,
      0,
    );

    if (totalDistributed !== totalAvailable) {
      alert("Please distribute all damage before applying!");
      return;
    }

    const result = resolvePlayerAttack(players, calculatorData, dist);
    for (const call of result.closeCalls) onGuyCloseCall?.(call);
    const npcHits = calculatorData.targetSquadMembers.filter(t => t.isNPC).flatMap(t => {
      const npc = npcs.find(n => String(n.id) === String(t.npcId));
      if (!npc || npc.isDead) return [];
      const assigned = dist[`npc-${t.npcId}`] || 0;
      const marked = calculatorData.applyMarksAfterDistribution && npc.statusEffects?.some(ef => ef.type === 'marked');
      const damage = Math.min(npc.hp, marked ? assigned * 2 : assigned);
      return [{ npc, damage }];
    });
    onPlayersUpdate?.(result.players, result.hits, npcHits);
    const attacker = players.find(p => String(p.id) === String(calculatorData.attackerId));
    const details = result.hits.map(h => {
      const target = players.find(p => p.id === h.targetId);
      return `${target.playerName}'s ${unitNameByType(target, h.unitType)} for ${h.damage}hp${h.reflected ? ' (Counter Strike)' : ''}`;
    });
    for (const { npc, damage } of npcHits) if (damage) details.push(`${npc.name} for ${damage}hp`);
    addLog(`${attacker?.playerName || 'Unknown'}'s ${unitNameByType(attacker, calculatorData.attackingUnitType)} used ${calculatorData.action}: ${details.join(', ') || 'no HP lost'}`, 'combat');

    closeCalculator();
  };

  return {
    showCalculator,
    showDamageDistribution,
    calculatorData,
    damageDistribution,
    openCalculator,
    setCalculatorDataDirect,
    closeCalculator,
    closeCalculatorKeepDistribution,
    updateCalculatorHits,
    updateDamageDistribution,
    setShowDamageDistribution,
    setCalculatorData,
    applyDamage,
  };
};