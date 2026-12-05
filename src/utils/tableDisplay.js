import { unitNameByType } from './unitUtils';
import { totalVictoryPoints } from './statsUtils';

// Only these presentation fields cross into the projector window.
export function tableSnapshot(state, attack) {
  const show = state.vpAwardShowcase;
  const award = show?.awards?.[show.index];
  if (state.vpCeremonyActive && (award || state.vpCeremonyFinished)) {
    return {
      scene: 'awards', session: state.vpCeremonySession || show?.sessionName,
      award: award ? { number: show.index + 1, total: show.awards.length, label: award.label,
        recipient: award.playerName, points: award.pts, icon: award.icon } : null,
      standings: !award && state.vpCeremonyFinished ? state.players.filter(p => !p.isAbsent)
        .map(p => ({ name: p.playerName, points: totalVictoryPoints(state.vpStats[p.id]) }))
        .sort((a, b) => b.points - a.points) : undefined,
    };
  }
  const players = state.players.filter(p => !p.isAbsent);
  const npcs = state.npcs.filter(n => n.active && !n.isDead);
  const turn = state.currentCampaignTurn;
  const current = state.gameMode === 'campaign'
    ? (turn?.type === 'npc' ? npcs : players).find(p => String(p.id) === String(turn?.id))
    : state.players[state.currentPlayerIndex];
  const health = (name, stats) => ({ name, hp: stats.hp, max: stats.maxHp });
  return {
    scene: 'battle', round: state.currentRound, attack,
    turn: state.gameStarted && !current?.isAbsent ? current?.playerName || current?.name || null : null,
    players: players.map(p => ({
      name: p.playerName, units: [health(unitNameByType(p, 'commander'), p.commanderStats),
        ...p.subUnits.map((u, i) => health(u.name || (i ? 'Soldier ' + i : 'Special'), u))],
    })),
    enemies: npcs.map(n => health(n.name, n)),
    timers: state.roundTimers.filter(t => t.showOnTable === true).map(t => ({ name: t.name, remaining: t.remaining })),
  };
}
