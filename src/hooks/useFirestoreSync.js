import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { publicGameState, privateGameState } from '../utils/campaignSave';
import { writeGameState } from '../services/gameStateService';
import { createUUID } from '../utils/idUtils';

export function recoverLobbyDraft(code, meta) {
  if (!code || !meta) return {};
  const key = 'bt_pending:' + JSON.stringify([code, meta.owner, meta.instance]);
  try {
    const draft = JSON.parse(sessionStorage.getItem(key));
    if (!draft?.payload) return { key };
    // A commit can reach the server just before a refresh cancels its acknowledgement.
    const revision = draft.writeId === meta.revision ? meta.revision : draft.revision;
    return { key, revision, ...JSON.parse(draft.payload) };
  } catch { return { key }; }
}

export default function useFirestoreSync({ lobbyCode, gameState, acknowledgements, onAcknowledged, meta, initialState, recovery = {} }) {
  const payload = gameState && JSON.stringify({ gameState, acknowledgements });
  const acknowledged = useEffectEvent(onAcknowledged);
  const [status, setStatus] = useState('Saving…');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [attempt, setAttempt] = useState(0);
  const [draftFailed, setDraftFailed] = useState(false);
  const queue = useRef(null);
  if (!queue.current) queue.current = { revision: recovery.gameState ? recovery.revision : meta?.revision ?? null,
    key: recovery.key, online, busy: false, latest: null, saved: null, timer: null,
    initial: meta && initialState && !recovery.gameState ? JSON.stringify({ ...publicGameState(initialState), ...privateGameState(initialState) }) : null };

  function persist(q) {
    if (!q.key) return;
    try {
      if (q.latest && q.latest !== q.saved) {
        sessionStorage.setItem(q.key, JSON.stringify({ revision: q.revision, writeId: q.writeId, payload: q.latest }));
      } else sessionStorage.removeItem(q.key);
      setDraftFailed(false);
    } catch { setDraftFailed(true); }
  }

  const flush = useEffectEvent(async function saveLatest() {
    const q = queue.current;
    if (!q.active || !q.online || q.busy || q.conflict || !q.latest || q.latest === q.saved) return;
    clearTimeout(q.timer);
    const sending = q.writeId ? q.sending : q.latest;
    const { gameState: state, acknowledgements: acks } = JSON.parse(sending);
    // Reuse the ID after an ambiguous write failure until its result is known.
    if (!q.writeId) {
      q.sending = sending;
      q.writeId = createUUID();
    }
    q.busy = true;
    setStatus('Saving…');
    persist(q);
    try {
      await writeGameState(lobbyCode, state, acks, { revision: q.revision, instance: meta?.instance, writeId: q.writeId });
      q.revision = q.writeId;
      q.saved = sending;
      q.savedState = JSON.stringify(state);
      q.cleared = new Set(acks.map(a => a.id));
      q.writeId = null;
      if (!q.active) return;
      persist(q);
      if (acks.length) acknowledged(new Set(acks.map(a => a.id)));
      if (q.latest === sending) setStatus('Saved to lobby');
    } catch (error) {
      if (!q.active) return;
      if (error.code === 'campaign-conflict') {
        q.conflict = true;
        setStatus('Another GM tab saved. Export your draft or use the server copy.');
      } else if (['permission-denied', 'unauthenticated'].includes(error.code)) {
        setStatus('Save failed — check GM access');
      } else if (['invalid-argument', 'resource-exhausted'].includes(error.code)) {
        setStatus('Save failed — storage limit or invalid data. Export your draft.');
      } else {
        setStatus('Save failed — retrying');
        q.timer = setTimeout(saveLatest, 2000);
      }
      return;
    } finally { q.busy = false; }
    if (q.latest !== sending) void saveLatest();
  });

  useEffect(() => {
    const q = queue.current;
    q.active = true;
    const connected = () => { q.online = true; setOnline(true); };
    const disconnected = () => { q.online = false; setOnline(false); };
    window.addEventListener('online', connected);
    window.addEventListener('offline', disconnected);
    return () => {
      q.active = false;
      clearTimeout(q.timer);
      window.removeEventListener('online', connected);
      window.removeEventListener('offline', disconnected);
    };
  }, []);
  useEffect(() => {
    if (!lobbyCode || !payload) return;
    const q = queue.current;
    q.latest = payload;
    if (q.initial) {
      const { gameState, acknowledgements } = JSON.parse(payload);
      const normalized = JSON.stringify({ ...publicGameState(gameState), ...privateGameState(gameState) });
      if (normalized === q.initial && !acknowledgements.length) {
        q.saved = payload;
        setStatus('Saved to lobby');
      }
      q.initial = null;
    }
    if (!q.conflict && !q.busy && !q.writeId && q.savedState) {
      const next = JSON.parse(payload);
      if (q.savedState === JSON.stringify(next.gameState) && next.acknowledgements.every(a => q.cleared.has(a.id))) {
        q.saved = payload;
        setStatus('Saved to lobby');
      }
    }
    persist(q);
    if (online) void flush();
  }, [lobbyCode, payload, online, attempt]);

  return { status: draftFailed ? 'Local recovery unavailable — export your draft' : online ? status : 'Offline — waiting to sync',
    canExport: draftFailed || status.includes('Export'), canRetry: online && status.startsWith('Save failed'),
    conflict: status.startsWith('Another GM'), useServerCopy: () => {
      if (queue.current.key) sessionStorage.removeItem(queue.current.key);
      window.location.reload();
    }, retry: () => setAttempt(n => n + 1) };
}
