

const TokenNotificationToast = ({ notifications }) => {
  if (notifications.length === 0) return null;
  const n = notifications[0];
  return (
    <div style={{ position: 'fixed', bottom: '5.5rem', right: '1.5rem', zIndex: 9999, pointerEvents: 'none' }}>
      <div style={{ background: 'linear-gradient(135deg,#1a0f0a,#0f0805)', border: '2px solid rgba(201,169,97,0.5)', borderRadius: '10px', padding: '0.75rem 1.1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.8)', minWidth: '220px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: '1.1rem' }}>{n.icon}</span>
          <div>
            <div style={{ color: '#c9a961', fontWeight: '900', fontSize: '0.8rem', letterSpacing: '0.05em' }}>COMMANDER TOKEN</div>
            <div style={{ color: '#e8dcc4', fontWeight: '700', fontSize: '0.82rem' }}>{n.message}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ── TimerExpiredToast ─────────────────────────────────────────────────────────

const TimerExpiredToast = ({ notifications }) => {
  if (notifications.length === 0) return null;
  const n = notifications[0];
  return (
    <div style={{ position: 'fixed', bottom: '1.5rem', right: '1.5rem', zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '0.5rem', pointerEvents: 'none' }}>
      <div style={{ background: 'linear-gradient(135deg,#1a0f0a,#0f0805)', border: '2px solid rgba(99,102,241,0.6)', borderRadius: '10px', padding: '0.75rem 1.1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.8)', minWidth: '220px', animation: 'fadeInUp 0.3s ease' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: '1.1rem' }}>⏱</span>
          <div>
            <div style={{ color: '#a5b4fc', fontWeight: '900', fontSize: '0.8rem', letterSpacing: '0.05em' }}>TIMER ENDED</div>
            <div style={{ color: '#c9a961', fontWeight: '800', fontSize: '0.9rem' }}>{n.name}</div>
          </div>
        </div>
      </div>
    </div>
  );
};


export { TokenNotificationToast, TimerExpiredToast };
