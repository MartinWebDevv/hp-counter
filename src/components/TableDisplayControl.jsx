import React, { useEffect, useState } from 'react';
import { tableSnapshot } from '../utils/tableDisplay';
import { createUUID } from '../utils/idUtils';
import { styles } from './gmPanelStyles';

export default function TableDisplayControl({ state, attack }) {
  const [link, setLink] = useState(null);
  const [error, setError] = useState('');
  const frame = link ? JSON.stringify(tableSnapshot(state, attack)) : null;
  const sendCurrent = React.useEffectEvent(() => link.channel.postMessage({ frame }));

  useEffect(() => {
    if (!link) return;
    const receive = ({ data }) => {
      if (data === 'ready') sendCurrent();
      if (data === 'ping') link.channel.postMessage('connected');
    };
    link.channel.addEventListener('message', receive);
    const close = () => {
      link.channel.removeEventListener('message', receive);
      link.channel.close();
      if (!link.popup.closed) link.popup.close();
    };
    const leave = () => { close(); setLink(null); };
    const check = window.setInterval(() => {
      if (link.popup.closed) setLink(null);
    }, 1000);
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(check);
      window.removeEventListener('pagehide', leave);
      close();
    };
  }, [link]);

  useEffect(() => {
    if (link) link.channel.postMessage({ frame });
  }, [link, frame]);

  function open() {
    if (link && !link.popup.closed) { link.popup.focus(); return; }
    if (!window.BroadcastChannel) {
      setError('This browser cannot connect the two windows. Open the table display in a browser that supports BroadcastChannel.');
      return;
    }
    let token;
    try { token = createUUID(); }
    catch (err) { setError(err.message); return; }
    const popup = window.open('about:blank', '_blank', 'popup,width=1100,height=720');
    if (!popup) { setError('Allow pop-ups for Battle Tracker, then open the table display again.'); return; }
    popup.opener = null;
    const channel = new BroadcastChannel('battle-table-' + token);
    const url = new URL('table.html', document.baseURI);
    url.hash = token;
    popup.location.replace(url.href);
    setLink({ popup, channel });
    setError('');
  }

  return <div>
    <button type="button" onClick={open} style={styles.statsBtn}
      title="Use Extend in display settings, then move the table window onto the projector">
      {link ? 'Focus Table Display' : 'Open Table Display'}
    </button>
    {link && <small style={{ display: 'block', marginTop: '0.35rem', color: '#ded2b8' }}>
      On Windows, press Win + P and choose Extend. Move the table window to the projector.
    </small>}
    {error && <div role="alert">{error}</div>}
  </div>;
}
