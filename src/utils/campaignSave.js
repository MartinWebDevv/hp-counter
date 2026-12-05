// Version 1 also accepts the unversioned JSON files exported by earlier releases.
const PUBLIC_DEFAULTS = {
  saveVersion: 1, players: [], currentRound: 1, gameMode: 'campaign', customModeSettings: null,
  currentPlayerIndex: 0, campaignTurnIndex: 0, currentCampaignTurn: null, currentCampaignPlayerId: null,
  playersWhoActedThisRound: [], npcsWhoActedThisRound: [], gameStarted: false, combatLog: [],
  npcs: [], chests: [], lootPool: [], roundTimers: [], commanderTokens: [], tokensEnabled: false,
  vpStats: {}, sessionCount: 0, firstBloodAwarded: false, vpCeremonyActive: false,
  vpCeremonyFinished: false, vpCeremonySession: '', vpAwardShowcase: null,
};

export function publicGameState(state) {
  return Object.fromEntries(Object.entries(PUBLIC_DEFAULTS).map(([key, fallback]) =>
    [key, state[key] ?? fallback]));
}

export function privateGameState(state) {
  return {
    dmNotes: state.dmNotes ?? [],
    pendingDeathLoot: state.pendingDeathLoot ?? [],
    lastAggressors: state.lastAggressors ?? {},
    lastItemPlayed: state.lastItemPlayed ?? null,
    pastSessionNPCs: state.pastSessionNPCs ?? [],
    pastSessionChests: state.pastSessionChests ?? [],
  };
}

function invalid(path, expected) {
  throw new Error(`Invalid save file: ${path} must be ${expected}.`);
}

function record(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'an object');
  return value;
}

function list(value, path, check = record) {
  if (!Array.isArray(value)) invalid(path, 'a list');
  value.forEach((entry, i) => check(entry, `${path}[${i}]`));
  return value;
}

function count(value, path, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) invalid(path, `a whole number of at least ${minimum}`);
}

function identifier(value, path) {
  if (!(Number.isSafeInteger(value) || (typeof value === 'string' && value.trim()))) invalid(path, 'a player or item ID');
}

function text(value, path) {
  if (typeof value !== 'string') invalid(path, 'text');
}

function optionalFields(object, path, fields, check) {
  for (const field of fields) if (object[field] != null) check(object[field], `${path}.${field}`);
}

function effects(value, path) {
  list(value, path, (effect, key) => {
    record(effect, key);
    text(effect.type, key + '.type');
    optionalFields(effect, key, ['duration'], count);
    if (['poison', 'burn'].includes(effect.type)) optionalFields(effect, key, ['value'], count);
    optionalFields(effect, key, ['sourcePlayerId', 'shieldedPlayerId'], identifier);
  });
}

function health(unit, path) {
  record(unit, path);
  count(unit.hp, path + '.hp');
  count(unit.maxHp, path + '.maxHp', 1);
  if (unit.hp > unit.maxHp) invalid(path + '.hp', 'at most the unit maximum');
  optionalFields(unit, path, ['name', 'customName', 'unitType', 'unitSubType'], text);
  optionalFields(unit, path, ['livesRemaining', 'revives', 'bonusSlots', 'cooldownRounds'], count);
  optionalFields(unit, path, ['statusEffects'], effects);
}

function item(value, path) {
  record(value, path);
  identifier(value.id, path + '.id');
  text(value.name, path + '.name');
  optionalFields(value, path, ['tier', 'description', 'heldBy', 'tag'], text);
  optionalFields(value, path, ['effect'], record);
}

function player(value, path) {
  record(value, path);
  identifier(value.id, path + '.id');
  if (typeof value.id === 'string' && (/[.~/[\]*]/.test(value.id) ||
      ['__proto__', 'constructor', 'prototype'].includes(value.id))) invalid(path + '.id', 'a valid roster ID');
  let stats = value.commanderStats === undefined && value.hp != null
    ? { hp: value.hp, maxHp: value.maxHp ?? Math.max(20, value.hp) } : value.commanderStats;
  // An older revive could halve a one-HP unit's maximum to zero.
  if (stats?.maxHp === 0 && stats.hp === 0) stats = { ...stats, maxHp: 1 };
  health(stats, path + '.commanderStats');
  optionalFields(value, path, ['playerName', 'faction', 'commander', 'playerColor', 'selectedUnit', 'uid'], text);
  const result = { playerName: 'Player', commander: 'Lord Fantastic', faction: 'Red Rovers',
    playerColor: '#3b82f6', selectedUnit: 'commander', inventory: [], subUnits: [], squadMembers: [],
    actionHistory: [], reviveQueue: [], ...value, commanderStats: stats };
  list(result.subUnits, path + '.subUnits');
  result.subUnits = result.subUnits.map((unit, i) => {
    const normalized = unit.maxHp === 0 && unit.hp === 0 ? { ...unit, maxHp: 1 } : unit;
    health(normalized, `${path}.subUnits[${i}]`);
    return normalized;
  });
  list(result.inventory, path + '.inventory', item);
  // Older builds gave separate copies of a loot template the same item ID.
  const used = new Set();
  const reserved = new Set(result.inventory.map(it => String(it.id)));
  result.inventory = result.inventory.map(it => {
    let id = it.id;
    if (used.has(String(id))) {
      do { id = 'copy_' + id; } while (used.has(String(id)) || reserved.has(String(id)));
    }
    used.add(String(id));
    return id === it.id ? it : { ...it, id };
  });
  list(result.squadMembers, path + '.squadMembers');
  list(result.actionHistory, path + '.actionHistory');
  list(result.reviveQueue, path + '.reviveQueue', (index, key) => {
    count(index, key);
    if (index >= result.subUnits.length) invalid(key, 'an existing squad index');
  });
  return result;
}

function npc(value, path) {
  health(value, path);
  identifier(value.id, path + '.id');
  for (const group of ['attacks', 'phases', 'evolutions']) {
    optionalFields(value, path, [group], (rows, key) => list(rows, key, (row, rowKey) => {
      record(row, rowKey);
      optionalFields(row, rowKey, ['name', 'label', 'walk', 'run'], text);
      optionalFields(row, rowKey, ['attacks', 'spawnPresets'], list);
    }));
  }
  optionalFields(value, path, ['lootTable'], (rows, key) => list(rows, key, item));
  if (value.hasPhases) list(value.phases, path + '.phases');
}

function chest(value, path, archived = false) {
  record(value, path);
  identifier(value.id, path + '.id');
  optionalFields(value, path, ['name', 'description', 'requiredKeyName'], text);
  optionalFields(value, path, ['droppedItems'], (rows, key) => list(rows, key, item));
  if (archived) return;
  if (value.mode === 'preloaded') list(value.preloadedItems, path + '.preloadedItems', identifier);
  else record(value.tierWeights, path + '.tierWeights');
}

export function readCampaignSave(state) {
  record(state, 'campaign');
  if (state.saveVersion != null && state.saveVersion !== 1) throw new Error('Unsupported campaign save version.');
  if (!Array.isArray(state.players)) invalid('players', 'a list');
  const saved = { ...publicGameState(state), ...privateGameState(state), savedAt: state.savedAt ?? null };
  const seen = new Set();
  saved.players = state.players.map((entry, i) => {
    const p = player(entry, `players[${i}]`);
    if (seen.has(String(p.id))) invalid(`players[${i}].id`, 'unique');
    seen.add(String(p.id));
    return p;
  });
  count(saved.currentRound, 'currentRound', 1);
  for (const key of ['currentPlayerIndex', 'campaignTurnIndex', 'sessionCount']) count(saved[key], key);
  for (const key of ['gameStarted', 'tokensEnabled', 'firstBloodAwarded', 'vpCeremonyActive', 'vpCeremonyFinished']) {
    if (typeof saved[key] !== 'boolean') invalid(key, 'true or false');
  }
  text(saved.gameMode, 'gameMode');
  if (saved.gameMode === 'custom' || saved.customModeSettings != null) {
    const settings = record(saved.customModeSettings, 'customModeSettings');
    for (const key of ['commanderHP', 'squadHP', 'squadLives']) count(settings[key], 'customModeSettings.' + key, 1);
    for (const key of ['commanderRevives', 'squadRevives']) count(settings[key], 'customModeSettings.' + key);
  }
  text(saved.vpCeremonySession, 'vpCeremonySession');
  for (const key of ['playersWhoActedThisRound', 'npcsWhoActedThisRound']) list(saved[key], key, identifier);
  list(saved.lootPool, 'lootPool', item);
  list(saved.npcs, 'npcs', npc);
  list(saved.chests, 'chests', chest);
  saved.chests = saved.chests.map(c => ({ ...c, requiredKeyName: c.requiredKeyName ?? '' }));
  if (saved.currentCampaignTurn != null) {
    const turn = record(saved.currentCampaignTurn, 'currentCampaignTurn');
    if (!['player', 'npc'].includes(turn.type)) invalid('currentCampaignTurn.type', 'player or npc');
    identifier(turn.id, 'currentCampaignTurn.id');
  }
  for (const [key, field, validate] of [['pastSessionNPCs','npcs', npc], ['pastSessionChests','chests', (value, path) => chest(value, path, true)]]) {
    list(saved[key], key, (entry, path) => {
      record(entry, path);
      list(entry[field], path + '.' + field, validate);
    });
  }
  list(saved.pendingDeathLoot, 'pendingDeathLoot', (entry, path) => {
    identifier(record(entry, path).playerId, path + '.playerId');
    text(entry.unitLabel, path + '.unitLabel');
    list(entry.items, path + '.items', item);
  });
  list(saved.dmNotes, 'dmNotes', (entry, path) => text(record(entry, path).text, path + '.text'));
  const noteIds = new Set();
  const reservedIds = new Set(saved.dmNotes.map(note => String(note.id)));
  saved.dmNotes = saved.dmNotes.map((note, index) => {
    let id = note.id;
    if (id == null || noteIds.has(String(id))) {
      id = 'note_' + index;
      while (reservedIds.has(id) || noteIds.has(id)) id += '_';
    }
    noteIds.add(String(id));
    return id === note.id ? note : { ...note, id };
  });
  list(saved.combatLog, 'combatLog', (entry, path) => text(record(entry, path).message, path + '.message'));
  list(saved.roundTimers, 'roundTimers', (entry, path) => {
    identifier(record(entry, path).id, path + '.id');
    optionalFields(entry, path, ['remaining', 'duration'], count);
    optionalFields(entry, path, ['name'], text);
    if (entry.showOnTable != null && typeof entry.showOnTable !== 'boolean') invalid(path + '.showOnTable', 'true or false');
    optionalFields(entry, path, ['targets'], (rows, field) => list(rows, field, (target, key) => {
      record(target, key);
      if (target.type === 'npc') identifier(target.npcId, key + '.npcId');
      else if (target.type === 'player') {
        identifier(target.playerId, key + '.playerId');
        text(target.unitType, key + '.unitType');
      } else invalid(key + '.type', 'player or npc');
    }));
  });
  saved.roundTimers = saved.roundTimers.map(t => ({ remaining: 1, targets: [], ...t }));
  list(saved.commanderTokens, 'commanderTokens', (entry, path) => identifier(record(entry, path).id, path + '.id'));
  record(saved.lastAggressors, 'lastAggressors');
  if (saved.lastItemPlayed) item(record(saved.lastItemPlayed, 'lastItemPlayed').item, 'lastItemPlayed.item');
  for (const [id, stats] of Object.entries(record(saved.vpStats, 'vpStats'))) {
    record(stats, 'vpStats.' + id);
    optionalFields(stats, 'vpStats.' + id, ['manualAwards', 'sessionAwards'], list);
    optionalFields(stats, 'vpStats.' + id, ['npcDamage','pvpDamage','damageTaken','revivesUsed','finalBossKill',
      'warmonger','firstBlood','itemsObtained'], count);
  }
  if (saved.vpAwardShowcase != null) {
    const show = record(saved.vpAwardShowcase, 'vpAwardShowcase');
    list(show.awards, 'vpAwardShowcase.awards', (award, key) => {
      record(award, key);
      optionalFields(award, key, ['label', 'icon', 'desc', 'categoryId', 'playerName', 'playerColor'], text);
    });
    count(show.index, 'vpAwardShowcase.index');
    if (show.index >= show.awards.length) invalid('vpAwardShowcase.index', 'an existing award index');
  }
  if (state.campaignTurnIndex == null && state.currentCampaignPlayerId != null) {
    saved.campaignTurnIndex = Math.max(0, saved.players.filter(p => !p.isAbsent)
      .findIndex(p => String(p.id) === String(state.currentCampaignPlayerId)));
  }
  return saved;
}

export function parseCampaignFile(contents) {
  let state;
  try { state = JSON.parse(contents); }
  catch { throw new Error('The file does not contain valid JSON.'); }
  return readCampaignSave(state);
}
