import { Platform } from 'react-native'
import * as BackgroundFetch from 'expo-background-fetch'
import * as Battery from 'expo-battery'
import * as Network from 'expo-network'
import * as Notifications from 'expo-notifications'
import * as TaskManager from 'expo-task-manager'

import { SyncNestApi } from './api'
import {
  DEFAULT_BACKGROUND_SYNC_SETTINGS,
  loadBackgroundSyncSettings,
  loadDirectories,
  loadSession,
  loadTransferHistory,
  saveBackgroundSyncSettings,
  loadBackgroundConflicts,
  saveBackgroundConflicts,
  saveDirectories,
  saveSession,
  saveTransferHistory,
  storageScopeForSession,
} from './storage'
import { displayPath, localFolderUri, syncRemoteFolder } from './sync'
import type { BackgroundSyncSettings, LinkedDirectory, Session } from './types'

export const BACKGROUND_SYNC_TASK = 'syncnest-background-sync'
const ALLOWED_INTERVALS = [15, 30, 60, 180, 360]

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
})

function normalizeSettings(settings: BackgroundSyncSettings): BackgroundSyncSettings {
  const intervalMinutes = ALLOWED_INTERVALS.includes(settings.intervalMinutes)
    ? settings.intervalMinutes
    : DEFAULT_BACKGROUND_SYNC_SETTINGS.intervalMinutes
  return {
    enabled: settings.enabled === true,
    intervalMinutes,
    wifiOnly: settings.wifiOnly === true,
    chargingOnly: settings.chargingOnly === true,
  }
}

function friendlyError(error: unknown): string {
  return error instanceof Error ? error.message : '同步失败'
}

async function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync('sync', {
    name: 'SyncNest 同步',
    importance: Notifications.AndroidImportance.DEFAULT,
    vibrationPattern: [0, 250],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  })
}

export async function requestSyncNotificationPermission(): Promise<boolean> {
  try {
    await ensureNotificationChannel()
    const current = await Notifications.getPermissionsAsync()
    if (current.granted) return true
    const requested = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: false, allowBadge: false },
    })
    return requested.granted
  } catch {
    return false
  }
}

async function notifySync(title: string, body: string): Promise<void> {
  try {
    await ensureNotificationChannel()
    const permissions = await Notifications.getPermissionsAsync()
    if (!permissions.granted) return
    await Notifications.scheduleNotificationAsync({
      content: { title, body, ...(Platform.OS === 'android' ? { channelId: 'sync' } : {}) },
      trigger: null,
    })
  } catch {
    // Notifications are best effort and should never fail a sync task.
  }
}

async function canRunWithConstraints(settings: BackgroundSyncSettings): Promise<boolean> {
  const network = await Network.getNetworkStateAsync()
  if (!network.isConnected || network.isInternetReachable === false) return false
  if (settings.wifiOnly) {
    if (network.type !== Network.NetworkStateType.WIFI) return false
  }
  if (settings.chargingOnly) {
    const batteryState = await Battery.getBatteryStateAsync()
    if (batteryState !== Battery.BatteryState.CHARGING && batteryState !== Battery.BatteryState.FULL) {
      return false
    }
  }
  return true
}

function createApi(session: Session): SyncNestApi {
  return new SyncNestApi({
    baseUrl: session.serverUrl ?? 'http://127.0.0.1:8081',
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    onSessionRefreshed: async (tokens) => {
      await saveSession({ ...session, ...tokens })
    },
    onSessionExpired: async () => {
      await unregisterBackgroundSyncTask().catch(() => undefined)
    },
  })
}

export type AutomaticSyncSummary = {
  directories: number
  completed: number
  failed: number
  skipped: number
  downloadedFiles: number
  uploadedFiles: number
  deletedFiles: number
  localDeletedFiles: number
}

export type AutomaticSyncOptions = {
  notify?: boolean
  onDirectoryProgress?: (directory: LinkedDirectory, progress: Parameters<NonNullable<Parameters<typeof syncRemoteFolder>[0]['onProgress']>>[0]) => void
}

export async function syncLinkedDirectories(options: AutomaticSyncOptions = {}): Promise<AutomaticSyncSummary> {
  const session = await loadSession()
  const scope = session ? storageScopeForSession(session) : undefined
  const directories = await loadDirectories(scope)
  if (!session || directories.length === 0) {
    return { directories: 0, completed: 0, failed: 0, skipped: 0, downloadedFiles: 0, uploadedFiles: 0, deletedFiles: 0, localDeletedFiles: 0 }
  }

  const api = createApi(session)
  const folders = await api.listFolders()
  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const nextDirectories = [...directories]
  const history = await loadTransferHistory(scope)
  const backgroundConflicts = await loadBackgroundConflicts(scope)
  let completed = 0
  let failed = 0
  let skipped = 0
  let downloadedFiles = 0
  let uploadedFiles = 0
  let deletedFiles = 0
  let localDeletedFiles = 0

  for (const directory of directories) {
    const folder = folderById.get(directory.remoteId)
    if (!folder) {
      skipped += 1
      continue
    }
    const startedAt = new Date().toISOString()
    try {
      const result = await syncRemoteFolder({
        api,
        accessToken: session.accessToken,
        folder,
        folderName: directory.name,
        storageScope: scope,
        onProgress: (progress) => options.onDirectoryProgress?.(directory, progress),
      })
      const updated: LinkedDirectory = {
        ...directory,
        localPath: displayPath(directory.name),
        localUri: localFolderUri(directory.name, scope),
        lastSyncedAt: result.index.lastSyncedAt,
        fileCount: Object.keys(result.index.entries).length,
        totalBytes: result.totalBytes,
      }
      const index = nextDirectories.findIndex((item) => item.id === directory.id)
      if (index >= 0) nextDirectories[index] = updated
      completed += 1
      downloadedFiles += result.downloadedFiles
      uploadedFiles += result.uploadedFiles
      deletedFiles += result.deletedFiles
      localDeletedFiles += result.localDeletedFiles
      history.unshift({
        id: `${Date.now()}-background-download-${directory.id}`,
        direction: 'download',
        name: folder.name,
        path: displayPath(directory.name),
        size: result.totalBytes,
        state: result.failures.length > 0 || result.conflicts.length > 0 ? 'error' : 'success',
        detail: result.conflicts.length > 0
          ? `${result.conflicts.length} 个冲突待处理：${result.conflicts.slice(0, 3).map((conflict) => conflict.path).join('、')}`
          : result.failures.length > 0
          ? `${result.downloadedFiles} 个文件完成，${result.failures.length} 个失败`
          : `下载 ${result.downloadedFiles} 个文件，上传 ${result.uploadedFiles} 个文件`,
        startedAt,
        finishedAt: new Date().toISOString(),
        conflictPaths: result.conflicts.map((conflict) => conflict.path),
      })
      if (result.conflicts.length > 0) {
        backgroundConflicts.unshift(...result.conflicts.map((conflict) => ({
          path: conflict.path,
          detail: `本地${conflict.local.kind === 'deleted' ? '已删除' : '已修改'}，服务器${conflict.remote.kind === 'deleted' ? '已删除' : conflict.remote.kind === 'moved' ? '已移动' : '已修改'}`,
          occurredAt: new Date().toISOString(),
        })))
      }
      if (result.failures.length > 0 || result.conflicts.length > 0) failed += 1
    } catch (error) {
      if (friendlyError(error) === '登录已过期，请重新登录') throw error
      failed += 1
      history.unshift({
        id: `${Date.now()}-background-download-${directory.id}`,
        direction: 'download',
        name: folder.name,
        path: displayPath(directory.name),
        size: directory.totalBytes ?? 0,
        state: 'error',
        detail: friendlyError(error),
        startedAt,
        finishedAt: new Date().toISOString(),
      })
    }
  }

  await saveDirectories(nextDirectories, scope)
  await saveTransferHistory(history.slice(0, 100), scope)
  await saveBackgroundConflicts(backgroundConflicts.slice(0, 100), scope)
  const summary = { directories: directories.length, completed, failed, skipped, downloadedFiles, uploadedFiles, deletedFiles, localDeletedFiles }
  if (options.notify && summary.directories > 0) {
    if (summary.failed > 0) {
      await notifySync('SyncNest 同步失败', `${summary.completed} 个目录完成，${summary.failed} 个目录失败`)
    } else if (summary.completed > 0) {
      await notifySync('SyncNest 同步完成', `已检查 ${summary.completed} 个同步目录，下载 ${summary.downloadedFiles} 个文件`)
    }
  }
  return summary
}

TaskManager.defineTask(BACKGROUND_SYNC_TASK, async () => {
  const settings = normalizeSettings(await loadBackgroundSyncSettings())
  if (!settings.enabled || !(await canRunWithConstraints(settings))) {
    return BackgroundFetch.BackgroundFetchResult.NoData
  }
  try {
    const summary = await syncLinkedDirectories({ notify: true })
    if (summary.failed > 0) return BackgroundFetch.BackgroundFetchResult.Failed
    return summary.downloadedFiles > 0 || summary.deletedFiles > 0
      ? BackgroundFetch.BackgroundFetchResult.NewData
      : BackgroundFetch.BackgroundFetchResult.NoData
  } catch (error) {
    if (friendlyError(error) === '登录已过期，请重新登录') await unregisterBackgroundSyncTask().catch(() => undefined)
    await notifySync('SyncNest 同步失败', friendlyError(error))
    return BackgroundFetch.BackgroundFetchResult.Failed
  }
})

export async function configureBackgroundSync(settings: BackgroundSyncSettings): Promise<void> {
  const normalized = normalizeSettings(settings)
  await saveBackgroundSyncSettings(normalized)
  if (Platform.OS === 'web') return
  const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK).catch(() => false)
  if (!normalized.enabled) {
    if (registered) await BackgroundFetch.unregisterTaskAsync(BACKGROUND_SYNC_TASK)
    return
  }
  if (registered) await BackgroundFetch.unregisterTaskAsync(BACKGROUND_SYNC_TASK)
  await BackgroundFetch.registerTaskAsync(BACKGROUND_SYNC_TASK, {
    minimumInterval: normalized.intervalMinutes * 60,
    stopOnTerminate: false,
    startOnBoot: true,
  })
}

export async function unregisterBackgroundSyncTask(): Promise<void> {
  if (Platform.OS === 'web') return
  const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK).catch(() => false)
  if (registered) await BackgroundFetch.unregisterTaskAsync(BACKGROUND_SYNC_TASK)
}

export async function runForegroundCatchUp(settings: BackgroundSyncSettings): Promise<AutomaticSyncSummary | null> {
  const normalized = normalizeSettings(settings)
  if (!normalized.enabled || !(await canRunWithConstraints(normalized))) return null
  return syncLinkedDirectories({ notify: false })
}
