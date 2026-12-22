import * as SecureStore from 'expo-secure-store'

import type { BackgroundSyncSettings, LinkedDirectory, Session, TransferRecord } from './types'

const SESSION_KEY = 'syncnest.session.v1'
const DIRECTORIES_KEY = 'syncnest.directories.v1'
const TRANSFER_HISTORY_KEY = 'syncnest.transfer-history.v1'
const BACKGROUND_SYNC_SETTINGS_KEY = 'syncnest.background-sync.v1'

export const DEFAULT_BACKGROUND_SYNC_SETTINGS: BackgroundSyncSettings = {
  enabled: false,
  intervalMinutes: 60,
  wifiOnly: true,
  chargingOnly: false,
}

export async function loadSession(): Promise<Session | null> {
  const value = await SecureStore.getItemAsync(SESSION_KEY)
  if (!value) return null
  try {
    return JSON.parse(value) as Session
  } catch {
    await SecureStore.deleteItemAsync(SESSION_KEY)
    return null
  }
}

export async function saveSession(session: Session): Promise<void> {
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session))
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_KEY)
}

export async function loadDirectories(): Promise<LinkedDirectory[]> {
  const value = await SecureStore.getItemAsync(DIRECTORIES_KEY)
  if (!value) return []
  try {
    const directories = JSON.parse(value) as unknown
    return Array.isArray(directories) ? (directories as LinkedDirectory[]) : []
  } catch {
    return []
  }
}

export async function saveDirectories(directories: LinkedDirectory[]): Promise<void> {
  await SecureStore.setItemAsync(DIRECTORIES_KEY, JSON.stringify(directories))
}

export async function loadTransferHistory(): Promise<TransferRecord[]> {
  const value = await SecureStore.getItemAsync(TRANSFER_HISTORY_KEY)
  if (!value) return []
  try {
    const records = JSON.parse(value) as unknown
    return Array.isArray(records) ? records as TransferRecord[] : []
  } catch {
    return []
  }
}

export async function saveTransferHistory(records: TransferRecord[]): Promise<void> {
  await SecureStore.setItemAsync(TRANSFER_HISTORY_KEY, JSON.stringify(records.slice(0, 100)))
}

export async function loadBackgroundSyncSettings(): Promise<BackgroundSyncSettings> {
  const value = await SecureStore.getItemAsync(BACKGROUND_SYNC_SETTINGS_KEY)
  if (!value) return { ...DEFAULT_BACKGROUND_SYNC_SETTINGS }
  try {
    const parsed = JSON.parse(value) as Partial<BackgroundSyncSettings>
    return {
      enabled: parsed.enabled === true,
      intervalMinutes: [15, 30, 60, 180, 360].includes(Number(parsed.intervalMinutes))
        ? Number(parsed.intervalMinutes)
        : DEFAULT_BACKGROUND_SYNC_SETTINGS.intervalMinutes,
      wifiOnly: parsed.wifiOnly !== false,
      chargingOnly: parsed.chargingOnly === true,
    }
  } catch {
    return { ...DEFAULT_BACKGROUND_SYNC_SETTINGS }
  }
}

export async function saveBackgroundSyncSettings(settings: BackgroundSyncSettings): Promise<void> {
  await SecureStore.setItemAsync(BACKGROUND_SYNC_SETTINGS_KEY, JSON.stringify(settings))
}
