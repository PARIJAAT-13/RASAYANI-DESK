'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { isValidUiMode, type UiMode } from '@rasayani/shared/uxHelpers';

const STORAGE_KEY = 'rasayani_ui_mode';

interface UiModeContextValue {
  mode: UiMode;
  isSimple: boolean;
  isAdmin: boolean;
  setMode: (next: UiMode) => void;
  toggleMode: () => void;
}

const UiModeContext = createContext<UiModeContextValue>({
  mode: 'simple',
  isSimple: true,
  isAdmin: false,
  setMode: () => {},
  toggleMode: () => {},
});

export function UiModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<UiMode>('simple');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (isValidUiMode(saved)) {
        setModeState(saved);
      }
    } catch {
      // Default cleanly to 'simple' when localStorage is unavailable
    }
  }, []);

  const setMode = useCallback((next: UiMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const toggleMode = useCallback(() => {
    setModeState((prev) => {
      const next: UiMode = prev === 'simple' ? 'admin' : 'simple';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  }, []);

  return (
    <UiModeContext.Provider
      value={{
        mode,
        isSimple: mode === 'simple',
        isAdmin: mode === 'admin',
        setMode,
        toggleMode,
      }}
    >
      {children}
    </UiModeContext.Provider>
  );
}

export function useUiMode() {
  return useContext(UiModeContext);
}
