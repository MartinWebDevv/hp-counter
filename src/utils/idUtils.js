// On local-network HTTP, browsers expose getRandomValues but may omit randomUUID.
export function createUUID() {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  if (typeof crypto?.getRandomValues !== 'function') {
    throw new Error('This browser cannot generate secure IDs. Open the tracker in a current browser.');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

/**
 * Generate a prefixed unique ID.
 * @param {string} prefix  e.g. 'npc' | 'loot' | 'timer'
 * @returns {string}       e.g. 'npc_lp4j2t_a8f3k2mn'
 */
export const generateId = (prefix = 'id') =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
