// The caller selects the clock (target's turn, source's turn, or round).
// Apply each hit independently so a boss phase can change HP between two effects.
export function tickEffects(effects, shouldTick, hit, expire) {
  return effects.flatMap(effect => {
    if (!shouldTick(effect)) return [effect];
    if (effect.type === 'poison' || effect.type === 'burn') {
      hit(effect, Math.max(0, Number(effect.value ?? 2) || 0));
    }
    if (effect.permanent) return [effect];
    const duration = (effect.duration ?? 1) - 1;
    if (duration > 0) return [{ ...effect, duration }];
    expire?.(effect);
    return [];
  });
}

export function tickPlayerEffects(player, turnId) {
  const ownerTurn = String(player.id) === String(turnId);
  const hits = [], expired = [];
  let changed = false;
  let reviveQueue = player.reviveQueue || [];
  function tick(unit, type, index) {
    if (ownerTurn && unit.revivedOnPlayerId != null && String(unit.revivedOnPlayerId) === String(turnId)) {
      unit = { ...unit, revivedOnPlayerId: null };
      changed = true;
    }
    if (!unit.statusEffects?.length) return unit;
    const due = effect => effect.type === 'shieldWall' && effect.shieldedPlayerId != null
      ? String(effect.shieldedPlayerId) === String(turnId) : ownerTurn;
    if (!unit.statusEffects.some(due)) return unit;
    changed = true;
    let hp = unit.hp;
    const remaining = unit.statusEffects.filter(effect => {
      if (effect.type === 'shieldWall' && effect.shieldedPlayerId != null && due(effect)) {
        expired.push({ type, effect });
        return false;
      }
      return true;
    });
    const statusEffects = tickEffects(remaining, due, (effect, amount) => {
      const damage = Math.min(hp, amount);
      if (!damage) return;
      hp -= damage;
      hits.push({ type, effect, damage, killed: hp === 0 });
      if (!hp && index >= 0 && (unit.livesRemaining ?? unit.revives ?? 1) > 0)
        reviveQueue = [...new Set([...reviveQueue, index])];
    }, effect => expired.push({ type, effect }));
    return { ...unit, hp, statusEffects, ...(type === 'commander' && unit.hp > 0 && !hp ? { isDead: true } : {}) };
  }
  const commanderStats = tick(player.commanderStats, 'commander', -1);
  let subUnits = player.subUnits.map((unit, i) => tick(unit, i ? 'soldier' + i : 'special', i));
  if (hits.some(h => h.killed && h.type !== 'commander') && subUnits.every(u => !u.hp)) {
    reviveQueue = [];
    subUnits = subUnits.map(u => ({ ...u, livesRemaining: 0, revives: 0 }));
  }
  return { changes: changed ? { commanderStats, subUnits, reviveQueue } : null, hits, expired };
}
