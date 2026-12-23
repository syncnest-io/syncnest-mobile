import * as SecureStore from 'expo-secure-store'

import type { BackgroundSyncSettings, LinkedDirectory, Session, TransferRecord, UploadQueueItem } from './types'

const SESSION_KEY = 'syncnest.session.v1'
const DIRECTORIES_KEY = 'syncnest.directories.v1'
const TRANSFER_HISTORY_KEY = 'syncnest.transfer-history.v1'
const BACKGROUND_SYNC_SETTINGS_KEY = 'syncnest.background-sync.v1'
const UPLOAD_QUEUE_KEY = 'syncnest.upload-queue.v1'
const BACKGROUND_CONFLICTS_KEY = 'syncnest.background-conflicts.v1'

export type StorageScope = string

function hashScope(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `s${(hash >>> 0).toString(16)}`
}

export function storageScopeForSession(session: Pick<Session, 'serverUrl' | 'user'>): StorageScope {
  const serverUrl = (session.serverUrl ?? '').trim().replace(/\/$/, '').toLowerCase()
  const userKey = session.user.id || `username:${session.user.username}`
  return hashScope(`${serverUrl}|${userKey}`)
}

function scopedKey(key: string, scope?: StorageScope): string {
  return scope ? `${key}.${scope}` : key
}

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

export async function loadDirectories(scope?: StorageScope): Promise<LinkedDirectory[]> {
  const value = await SecureStore.getItemAsync(scopedKey(DIRECTORIES_KEY, scope))
  if (!value) return []
  try {
    const directories = JSON.parse(value) as unknown
    return Array.isArray(directories) ? (directories as LinkedDirectory[]) : []
  } catch {
    return []
  }
}

export async function saveDirectories(directories: LinkedDirectory[], scope?: StorageScope): Promise<void> {
  await SecureStore.setItemAsync(scopedKey(DIRECTORIES_KEY, scope), JSON.stringify(directories))
}

export async function loadTransferHistory(scope?: StorageScope): Promise<TransferRecord[]> {
  const value = await SecureStore.getItemAsync(scopedKey(TRANSFER_HISTORY_KEY, scope))
  if (!value) return []
  try {
    const records = JSON.parse(value) as unknown
    return Array.isArray(records) ? records as TransferRecord[] : []
  } catch {
    return []
  }
}

export async function saveTransferHistory(records: TransferRecord[], scope?: StorageScope): Promise<void> {
  await SecureStore.setItemAsync(scopedKey(TRANSFER_HISTORY_KEY, scope), JSON.stringify(records.slice(0, 100)))
}

export async function loadUploadQueue(scope?: StorageScope): Promise<UploadQueueItem[]> {
  const value = await SecureStore.getItemAsync(scopedKey(UPLOAD_QUEUE_KEY, scope))
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed as UploadQueueItem[] : []
  } catch {
    return []
  }
}

export async function saveUploadQueue(items: UploadQueueItem[], scope?: StorageScope): Promise<void> {
  await SecureStore.setItemAsync(scopedKey(UPLOAD_QUEUE_KEY, scope), JSON.stringify(items.slice(0, 500)))
}

export async function loadBackgroundConflicts(scope?: StorageScope): Promise<Array<{ path: string; detail: string; occurredAt: string }>> {
  const value = await SecureStore.getItemAsync(scopedKey(BACKGROUND_CONFLICTS_KEY, scope))
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed as Array<{ path: string; detail: string; occurredAt: string }> : []
  } catch {
    return []
  }
}

export async function saveBackgroundConflicts(
  conflicts: Array<{ path: string; detail: string; occurredAt: string }>,
  scope?: StorageScope,
): Promise<void> {
  await SecureStore.setItemAsync(scopedKey(BACKGROUND_CONFLICTS_KEY, scope), JSON.stringify(conflicts.slice(0, 100)))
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
