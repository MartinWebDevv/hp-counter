import React, { useEffect, useState } from 'react';
import '../styles/tableDisplay.css';

function Health({ unit }) {
  return <div className="table-unit">
    <div><span>{unit.name}</span><strong>{unit.hp} / {unit.max} HP</strong></div>
    <div className="table-meter" aria-hidden="true">
      <i style={{ transform: 'scaleX(' + Math.min(1, unit.hp / (unit.max || 1)) + ')' }} />
    </div>
  </div>;
}

export default function TableDisplay({ token }) {
  const [view, setView] = useState(null);
  const [full, setFull] = useState(false);
  const [fullError, setFullError] = useState('');
  useEffect(() => {
    if (!/^[\da-f-]{36}$/i.test(token) || !window.BroadcastChannel) return;
    const channel = new BroadcastChannel('battle-table-' + token);
    let lastContact = 0;
    channel.onmessage = ({ data }) => {
      if (typeof data?.frame === 'string') {
        lastContact = Date.now();
        setView(JSON.parse(data.frame));
      } else if (data === 'connected' && lastContact) lastContact = Date.now();
    };
    channel.postMessage('ready');
    const heartbeat = window.setInterval(() => {
      if (Date.now() - lastContact > 12000) { lastContact = 0; setView(null); }
      channel.postMessage(lastContact ? 'ping' : 'ready');
    }, 3000);
    // Re-request the latest public frame when the browser restores a cached page.
    const resume = () => channel.postMessage('ready');
    window.addEventListener('pageshow', resume);
    return () => { clearInterval(heartbeat); window.removeEventListener('pageshow', resume); channel.close(); };
  }, [token]);
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      setFullError('');
    } catch { setFullError('Use your browser’s full-screen command.'); }
  }

  return <main className="table-display">
    <header><span>Battle Tracker</span>
      <button onClick={fullscreen}>{full ? 'Exit full screen' : 'Full screen'}</button>
    </header>
    {fullError && <p role="status">{fullError}</p>}
    {!view ? <section className="table-stage"><h1>Waiting for the GM</h1>
      <p>Open Table Display from the GM screen on this computer.</p></section>
    : view.scene === 'awards' ? <section className="table-stage" aria-live="polite">
      <p>{view.session} · {view.award ? 'Award ' + view.award.number + ' of ' + view.award.total : 'Session awards'}</p>
      {view.award ? <article key={view.award.number} className="table-award">
        <span aria-hidden="true">{view.award.icon}</span><h1>{view.award.label}</h1>
        <h2>{view.award.recipient}</h2><strong>+{view.award.points} VP</strong>
      </article> : <><h1>Final standings</h1><p>Awards complete</p>
        <ol className="table-standings">{view.standings.map((p, i) =>
          <li key={i}><span>{p.name}</span><strong>{p.points} VP</strong></li>)}</ol></>}
    </section> : <>
      <section className="table-turn"><p>Round {view.round}</p><h1>{view.turn ? view.turn + '’s turn' : 'Waiting for a turn'}</h1></section>
      {view.attack && <section className="table-attack" key={view.attack.number} aria-live="polite">
        <b>Latest attack</b> <strong>{view.attack.actor}</strong> · {view.attack.action}
        <div>{view.attack.result}</div>
      </section>}
      <div className="table-roster">
        {view.players.map((p, i) => <section key={i}><h2>{p.name}</h2>
          {p.units.map((u, j) => <Health key={j} unit={u} />)}</section>)}
        {view.enemies.length > 0 && <section className="table-enemies"><h2>Active enemies</h2>
          {view.enemies.map((n, i) => <Health key={i} unit={n} />)}</section>}
      </div>
      {view.timers.length > 0 && <section className="table-timers"><h2>Round timers</h2>
        {view.timers.map((t, i) => <span key={i}>{t.name} · {t.remaining} {t.remaining === 1 ? 'round' : 'rounds'}</span>)}</section>}
    </>}
  </main>;
}
