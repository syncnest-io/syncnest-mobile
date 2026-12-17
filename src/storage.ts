import * as SecureStore from 'expo-secure-store'

import type { LinkedDirectory, Session, TransferRecord } from './types'

const SESSION_KEY = 'syncnest.session.v1'
const DIRECTORIES_KEY = 'syncnest.directories.v1'
const TRANSFER_HISTORY_KEY = 'syncnest.transfer-history.v1'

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
