import { useEffect, useRef, useState } from 'react';

export function useDeathFlash(commanderHP, subUnits) {
  const previous = useRef({});
  const [flashing, setFlashing] = useState({});
  useEffect(() => {
    const health = { commander: commanderHP };
    (subUnits || []).forEach((unit, index) => { health['unit_' + index] = unit.hp; });
    const fallen = Object.keys(health).filter(key => previous.current[key] > 0 && health[key] === 0);
    previous.current = health;
    if (fallen.length) setFlashing(Object.fromEntries(fallen.map(key => [key, true])));
  }, [commanderHP, subUnits]);
  useEffect(() => {
    if (!Object.keys(flashing).length) return;
    const timeout = setTimeout(() => setFlashing({}), 750);
    return () => clearTimeout(timeout);
  }, [flashing]);
  return flashing;
}
