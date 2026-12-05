import React from 'react';
import HomeScreen from './components/HomeScreen';
import { createUUID } from './utils/idUtils';
import { clearSession, lastLobbySession, loadSession, navigatePlayerPortal, playerPortalCode, saveSession } from './utils/lobbySession';
import './styles/fullscreen.css';
import './styles/scrollbar.css';
import './styles/mobileResponsive.css';

const HPCounter = React.lazy(() => import('./components/HPCounter'));
const CreateLobby = React.lazy(() => import('./components/CreateLobby'));
const LoadGameLobby = React.lazy(() => import('./components/LoadGameLobby'));
const CharacterCreator = React.lazy(() => import('./components/CharacterCreator'));
const PlayerCharacterSelect = React.lazy(() => import('./components/PlayerCharacterSelect'));
const PlayerWaitingRoom = React.lazy(() => import('./components/PlayerWaitingRoom'));
const PlayerGameView = React.lazy(() => import('./components/PlayerGameView'));
const loadLobbyService = () => import('./services/lobbyService');

async function loadGMState(code, campaign, uid) {
  const { readGMState } = await import('./services/gameStateService');
  return readGMState(code, campaign, uid);
}

async function readOpenLobby(code) {
  const { joinLobby } = await loadLobbyService();
  const result = await joinLobby(code);
  if (result.data.gameEnded) throw new Error('This game has ended.');
  return result;
}

// screens: 'home'|'offline'|'create'|'load-game'|'character-create'|'character-select'|'player-waiting'|'gm-game'|'player-game'|'restoring'
function App() {
  const [screen,       setScreen]       = React.useState('restoring');
  const [lobbyCode,    setLobbyCode]    = React.useState(null);
  const [playerData,   setPlayerData]   = React.useState(null);
  const [initialState, setInitialState] = React.useState(null);
  const [joinError,    setJoinError]    = React.useState('');
  const [restoreAttempt, setRestoreAttempt] = React.useState(0);
  const [joining,      setJoining]      = React.useState(false);
  const [waitingLobby, setWaitingLobby] = React.useState(null);
  const [myUid,        setMyUid]        = React.useState(null);

  // ── Shared helpers ────────────────────────────────────────────────────────

  const goHome = React.useCallback(() => {
    clearSession();
    if (playerPortalCode()) { navigatePlayerPortal(null); return; }
    setLobbyCode(null); setPlayerData(null);
    setInitialState(null); setMyUid(null);
    setWaitingLobby(null);
    setJoinError('');
    setScreen('home');
  }, []);

  React.useEffect(() => {
    if (!lobbyCode) return;
    let cancelled = false;
    let unsubscribe;
    loadLobbyService().then(({ subscribeGameEnded }) => {
      if (!cancelled) unsubscribe = subscribeGameEnded(lobbyCode, goHome);
    });
    return () => { cancelled = true; unsubscribe?.(); };
  }, [lobbyCode, goHome]);

  const openWaitingLobby = React.useCallback(async (code, uid, data) => {
    const { readWaitingSave } = await loadLobbyService();
    const save = data.isLoadedGame ? await readWaitingSave(code, uid) : null;
    setWaitingLobby({ code, uid, data, save });
    setLobbyCode(code);
    saveSession({ screen: 'gm-waiting', lobbyCode: code, gmUid: uid });
    setScreen(data.isLoadedGame ? 'load-game' : 'create');
  }, []);

  const openGMLobby = React.useCallback(async (code, uid, data) => {
    if (data.gmId !== uid) throw new Error('Only the browser session that created this lobby can resume as GM.');
    if (!data.gameStarted) return openWaitingLobby(code, uid, data);
    const state = await loadGMState(code, data, uid);
    setInitialState(state);
    setLobbyCode(code);
    saveSession({ screen: 'gm-game', lobbyCode: code, gmUid: uid });
    setScreen('gm-game');
  }, [openWaitingLobby]);

  const openPlayerLobby = React.useCallback((code, uid, data, previousScreen) => {
    const registration = data.players?.[uid];
    const roster = data.gameState?.players || [];
    const active = roster.find(p => p.uid === uid && !p.isAbsent);
    const registered = active || (registration && !roster.some(p => p.uid === uid && p.isAbsent) &&
      (!data.isLoadedGame || registration.newCharacter ||
        Object.values(data.saveSlots || {}).some(slot => slot.claimedByUid === uid)));
    const pd = registered ? { ...registration, ...(active && {id:active.id, playerName:active.playerName}), uid } : null;
    let next;
    if (registered) next = data.gameStarted && active ? 'player-game' : 'player-waiting';
    else if (data.isLoadedGame && previousScreen !== 'character-create') next = 'character-select';
    else next = 'character-create';
    setMyUid(uid);
    setLobbyCode(code);
    setPlayerData(pd);
    saveSession({ screen: next, lobbyCode: code, myUid: uid, playerData: pd });
    setScreen(next);
  }, []);

  // ── Session restore on mount ──────────────────────────────────────────────
  React.useEffect(() => {
    const restore = async () => {
      const session = loadSession();
      const portal = playerPortalCode();
      const code = portal || session?.lobbyCode;
      if (!code) { setScreen('home'); return; }

      try {
        const { joinLobby } = await loadLobbyService();
        const { uid, data } = await joinLobby(code);
        if (data.gameEnded) { goHome(); return; }
        if (portal) {
          openPlayerLobby(code, uid, data, session?.lobbyCode === code ? session.screen : undefined);
          return;
        }
        if (session.screen === 'gm-waiting' || session.screen === 'gm-game') {
          if (data.gmId !== uid || (session.gmUid && session.gmUid !== uid)) { goHome(); return; }
          await openGMLobby(session.lobbyCode, uid, data);
          return;
        }
        const savedUid = session.myUid || session.playerData?.uid;
        if ((savedUid && savedUid !== uid) || data.gmId === uid) { goHome(); return; }
        openPlayerLobby(session.lobbyCode, uid, data, session.screen);
      } catch (err) {
        setJoinError(err.message);
        const disconnected = navigator.onLine === false || ['unavailable','deadline-exceeded','auth/network-request-failed'].includes(err.code);
        setScreen(disconnected ? 'restore-offline' : portal ? 'player-join-error' : 'home');
      }
    };
    restore();
  }, [goHome, openGMLobby, openPlayerLobby, restoreAttempt]);

  const retryRestore = React.useCallback(() => {
    setScreen('restoring');
    setRestoreAttempt(n => n + 1);
  }, []);
  React.useEffect(() => {
    if (screen !== 'restore-offline') return;
    window.addEventListener('online', retryRestore);
    return () => window.removeEventListener('online', retryRestore);
  }, [screen, retryRestore]);

  // ── End game handlers ─────────────────────────────────────────────────────

  const handleEndGame = React.useCallback(async () => {
    try {
      const { endGame } = await loadLobbyService();
      await endGame(lobbyCode);
      goHome();
    } catch (err) { window.alert('Could not end the game: ' + err.message); }
  }, [lobbyCode, goHome]);

  // ── Join lobby handler ────────────────────────────────────────────────────

  const handleJoinLobby = async code => {
    setJoinError('');
    setJoining(true);
    try {
      const { uid, code: validCode, data } = await readOpenLobby(code);
      if (data.gmId === uid) {
        navigatePlayerPortal(validCode);
        return;
      }
      openPlayerLobby(validCode, uid, data);
    } catch (err) {
      setJoinError(err.message);
    } finally {
      setJoining(false);
    }
  };
  const resumeAsGM = async code => {
    setJoinError('');
    try {
      const lobby = await readOpenLobby(code);
      await openGMLobby(lobby.code, lobby.uid, lobby.data);
    } catch (err) { setJoinError(err.message); }
  };

  // ── Screens ───────────────────────────────────────────────────────────────

  if (screen === 'restoring' || screen === 'restore-offline' || screen === 'player-join-error') {
    return (
      <div style={{ minHeight: '100vh', background: 'linear-gradient(145deg,#0a0505,#100808)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#c9a961', fontFamily: '"Cinzel",Georgia,serif', fontWeight: '900', fontSize: '1rem', letterSpacing: '0.15em' }}>
          {screen === 'restoring' ? '⚔️ Reconnecting...' : <>
            <p>{screen === 'player-join-error' ? joinError : 'Waiting to reconnect to your lobby.'}</p>
            <button onClick={retryRestore}>Retry connection</button>
            <button onClick={goHome}>Back to home</button>
          </>}
        </div>
      </div>
    );
  }

  if (screen === 'home') {
    const last = lastLobbySession();
    return (
      <HomeScreen
        onCreateLobby={() => setScreen('create')}
        onLoadGame={() => setScreen('load-game')}
        onJoinLobby={handleJoinLobby}
        continueCode={last?.tabScoped ? last.lobbyCode : null}
        onContinue={() => { saveSession(last); retryRestore(); }}
        onPlayOffline={() => setScreen('offline')}
        joinError={joinError}
        joining={joining}
      />
    );
  }

  if (screen === 'offline') return <HPCounter />;

  if (screen === 'create') {
    return (
      <CreateLobby
        onBack={goHome}
        onCreated={(code, uid) => { setLobbyCode(code); saveSession({ screen: 'gm-waiting', lobbyCode: code, gmUid: uid }); }}
        waitingLobby={waitingLobby}
        onResume={resumeAsGM}
        resumeError={joinError}
        onGameStart={({ lobbyCode: code, gmUid: uid, initialState: state }) => {
          setLobbyCode(code); setInitialState(state);
          saveSession({ screen: 'gm-game', lobbyCode: code, gmUid: uid });
          setScreen('gm-game');
        }}
      />
    );
  }

  if (screen === 'load-game') {
    return (
      <LoadGameLobby
        onBack={goHome}
        onCreated={(code, uid) => { setLobbyCode(code); saveSession({ screen: 'gm-waiting', lobbyCode: code, gmUid: uid }); }}
        waitingLobby={waitingLobby}
        onResume={resumeAsGM}
        resumeError={joinError}
        onGameStart={({ lobbyCode: code, gmUid: uid, initialState: state }) => {
          setLobbyCode(code); setInitialState(state);
          saveSession({ screen: 'gm-game', lobbyCode: code, gmUid: uid });
          setScreen('gm-game');
        }}
      />
    );
  }

  if (screen === 'character-select') {
    return (
      <PlayerCharacterSelect
        lobbyCode={lobbyCode}
        myUid={myUid}
        onClaimCharacter={async (claimed) => {
          const { addPlayerToLobby } = await loadLobbyService();
          await addPlayerToLobby(lobbyCode, myUid, {
            playerName:    claimed.playerName,
            commanderName: claimed.playerName,
            faction:       claimed.faction,
            commander:     claimed.commander,
            playerColor:   claimed.playerColor,
          });
          const pd = { ...claimed, uid: myUid };
          setPlayerData(pd);
          saveSession({ screen: 'player-waiting', lobbyCode, myUid, playerData: pd });
          setScreen('player-waiting');
        }}
        onCreateNew={() => {
          saveSession({ screen: 'character-create', lobbyCode, myUid });
          setScreen('character-create');
        }}
      />
    );
  }

  if (screen === 'character-create') {
    return (
      <CharacterCreator
        lobbyCode={lobbyCode}
        onBack={() => setScreen('character-select')}
        onComplete={async (charData) => {
          const { ensureAuth, addPlayerToLobby } = await loadLobbyService();
          const { uid } = await ensureAuth();
          const admissionId = createUUID();
          await addPlayerToLobby(lobbyCode, uid, { ...charData, newCharacter: true, admissionId });
          const pd = { ...charData, uid };
          setPlayerData(pd);
          saveSession({ screen: 'player-waiting', lobbyCode, myUid: uid, playerData: pd });
          setScreen('player-waiting');
        }}
      />
    );
  }

  if (screen === 'player-waiting') {
    return (
      <PlayerWaitingRoom
        lobbyCode={lobbyCode}
        playerData={playerData}
        onGameStart={() => {
          saveSession({ screen: 'player-game', lobbyCode, myUid, playerData });
          setScreen('player-game');
        }}
      />
    );
  }

  if (screen === 'gm-game') {
    return (
      <HPCounter
        lobbyCode={lobbyCode}
        isMultiplayer
        initialGameState={initialState}
        onEndGame={handleEndGame}
      />
    );
  }

  if (screen === 'player-game') {
    return (
      <PlayerGameView
        lobbyCode={lobbyCode}
        playerData={playerData}
        onLeaveGame={goHome}
      />
    );
  }

  return null;
}

export default function BattleTracker() {
  return <React.Suspense fallback={<div role="status">Loading Battle Tracker…</div>}><App /></React.Suspense>;
}
