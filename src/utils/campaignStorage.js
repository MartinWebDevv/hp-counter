import { createContext, useContext } from 'react';

// The offline campaign keeps its original keys. Each hosted lobby has its own cache.
export const CampaignStorage = createContext(null);
export function useCampaignStorage() {
  return useContext(CampaignStorage) ?? window.localStorage;
}

export function lobbyStorage(code) {
  const prefix = `bt_lobby:${code}:`;
  return {
    getItem: key => window.localStorage.getItem(prefix + key),
    setItem: (key, value) => window.localStorage.setItem(prefix + key, value),
    removeItem: key => window.localStorage.removeItem(prefix + key),
  };
}
