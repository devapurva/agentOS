'use client'

import { createContext, useContext } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'

type AppShellContextValue = {
  activePage: string
  userId: string | null
  displayName: string
  email: string | null
  themeMode: ThemeMode
  setThemeMode: (themeMode: ThemeMode) => void
  updateDisplayName: (userId: string, displayName: string) => void
  navigate: (page: string) => void
}

export const AppShellContext = createContext<AppShellContextValue | null>(null)

export function useAppShell() {
  const context = useContext(AppShellContext)
  if (!context) {
    throw new Error('useAppShell must be used within the AppShell.')
  }
  return context
}
