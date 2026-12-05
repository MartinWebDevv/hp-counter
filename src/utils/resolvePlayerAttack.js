import { unitTypeToIndex } from './unitUtils';

export function resolvePlayerAttack(players, attack, distribution) {
  const roster = new Map(players.map(p => [String(p.id), p]));
  const hits = [];
  const closeCalls = [];
  const attackerId = attack.attackerId;
  const attackerUnit = attack.attackingUnitType || 'commander';
  const attacker = roster.get(String(attackerId));
  if (attacker && attack.action === 'special' && attackerUnit === 'commander') {
    roster.set(String(attackerId), { ...attacker, commanderStats: { ...attacker.commanderStats, cooldownRounds: 2 } });
  }

  function hit(sourceId, sourceUnit, targetId, unitType, amount, reflected = false) {
    const player = roster.get(String(targetId));
    if (!player || player.isAbsent) return;
    const commander = unitType === 'commander';
    const index = commander ? -1 : unitTypeToIndex(unitType);
    const unit = commander ? player.commanderStats : player.subUnits[index];
    if (!unit || unit.revivedOnPlayerId != null || unit.hp <= 0 || amount <= 0 || unit.statusEffects?.some(ef => ef.type === 'shieldWall')) return;
    const marked = !reflected && attack.applyMarksAfterDistribution && unit.statusEffects?.some(ef => ef.type === 'marked');
    const damage = Math.min(unit.hp, marked ? amount * 2 : amount);
    const updated = { ...unit, hp: unit.hp - damage };
    const killed = updated.hp === 0;
    const next = { ...player };
    if (commander) next.commanderStats = { ...updated, isDead: killed };
    else {
      next.subUnits = player.subUnits.map((u, i) => i === index ? updated : u);
      if (killed && (unit.livesRemaining ?? unit.revives ?? 1) > 0) {
        next.reviveQueue = [...new Set([...(player.reviveQueue || []), index])];
      }
      if (killed && next.subUnits.every(u => u.hp === 0)) {
        next.reviveQueue = [];
        next.subUnits = next.subUnits.map(u => ({ ...u, livesRemaining: 0, revives: 0 }));
      }
    }
    roster.set(String(targetId), next);
    hits.push({ sourceId, sourceUnit, targetId: player.id, unitType, damage, killed, reflected,
      counterStrike: !reflected && unit.statusEffects?.some(ef => ef.type === 'counterStrike') });
  }

  const targets = attack.targetSquadMembers.filter(t => !t.isNPC);
  for (const player of roster.values()) {
    if (player.isAbsent) continue;
    const assigned = targets.filter(t => String(t.playerId) === String(player.id));
    const incoming = assigned.reduce((n, t) => n + (distribution[`${player.id}-${t.unitType}`] || 0), 0);
    if (!incoming) continue;
    const effects = player.commanderStats.statusEffects || [];
    if (effects.some(ef => ef.type === 'closeCall')) {
      roster.set(String(player.id), { ...player, commanderStats: { ...player.commanderStats,
        statusEffects: effects.filter(ef => ef.type !== 'closeCall') } });
      closeCalls.push({ playerName: player.playerName, damage: incoming });
      continue;
    }
    for (const t of assigned) hit(attackerId, attackerUnit, player.id, t.unitType, distribution[`${player.id}-${t.unitType}`] || 0);
  }
  for (const h of hits.filter(h => h.counterStrike)) {
    hit(h.targetId, h.unitType, attackerId, attackerUnit, Math.ceil(h.damage / 2), true);
  }
  return { players: [...roster.values()], hits, closeCalls };
}
