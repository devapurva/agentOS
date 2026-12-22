'use client'

import { createContext, useContext } from 'react'

type AppShellContextValue = {
  activePage: string
  displayName: string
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
