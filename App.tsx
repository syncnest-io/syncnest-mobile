import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'

import { SyncNestApi } from './src/api'
import {
  clearSession,
  DEFAULT_BACKGROUND_SYNC_SETTINGS,
  loadBackgroundSyncSettings,
  loadDirectories,
  loadSession,
  loadTransferHistory,
  loadUploadQueue,
  saveUploadQueue,
  saveDirectories,
  saveSession,
  saveTransferHistory,
  storageScopeForSession,
} from './src/storage'
import { configureBackgroundSync, requestSyncNotificationPermission, runForegroundCatchUp, unregisterBackgroundSyncTask } from './src/backgroundSync'
import { displayPath, listSyncedFiles, localFolderUri, sanitizeName, syncIndexUri, syncRemoteFolder } from './src/sync'
import type { BackgroundSyncSettings, ConflictResolution, DeviceSession, LinkedDirectory, RemoteEntry, RemoteFolder, Session, SyncedFile, SyncConflict, SyncFailure, SyncProgress, TransferRecord, UploadQueueItem } from './src/types'

const DEFAULT_SERVER = 'http://127.0.0.1:8081'

function friendlyError(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试'
}

function initials(value: string): string {
  return value.trim().slice(0, 1).toUpperCase() || 'S'
}

function formatDate(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

function formatRelative(value?: string): string {
  if (!value) return '尚未同步'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '尚未同步'
  const diff = Date.now() - date.getTime()
  if (diff < 60_000) return '刚刚同步'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前同步`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前同步`
  return `${date.toLocaleDateString()} 同步`
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function safeLocalFolderUri(name: string, scope?: string): string {
  try {
    return localFolderUri(name, scope)
  } catch {
    return displayPath(name)
  }
}

function safeSyncIndexUri(folderId: string, scope?: string): string {
  try {
    return syncIndexUri(folderId, scope)
  } catch {
    return '仅原生平台可用'
  }
}

function progressPercent(progress: SyncProgress | null): number {
  if (!progress) return 0
  if (progress.phase === 'done') return 100
  if (progress.phase === 'scanning') return progress.totalFiles > 0 ? 12 : 6
  if (progress.totalFiles === 0) return 100
  return Math.round((progress.completedFiles / progress.totalFiles) * 100)
}

function progressLabel(progress: SyncProgress | null): string {
  if (!progress) return '准备同步…'
  if (progress.phase === 'incremental') {
    return progress.totalFiles > 0
      ? `正在读取服务器变更… 已发现 ${progress.totalFiles} 条记录`
      : '正在读取服务器变更…'
  }
  if (progress.phase === 'scanning') {
    return progress.totalFiles > 0
      ? `正在扫描服务器目录… 已发现 ${progress.totalFiles} 个文件`
      : '正在扫描服务器目录…'
  }
  if (progress.phase === 'done') return '同步完成'
  const fileProgress = progress.currentFileBytesTotal && progress.currentFileBytesTotal > 0
    ? ` · ${formatBytes(progress.currentFileBytesDownloaded)} / ${formatBytes(progress.currentFileBytesTotal)}`
    : ''
  const attempt = progress.attempt && progress.attempt > 1 ? ` · 第 ${progress.attempt} 次尝试` : ''
  return progress.currentPath
    ? `正在下载 ${progress.completedFiles}/${progress.totalFiles} · ${progress.currentPath}${fileProgress}${attempt}`
    : `正在下载 ${progress.completedFiles}/${progress.totalFiles}${attempt}`
}

export default function App() {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER)
  const [session, setSession] = useState<Session | null>(null)
  const [directories, setDirectories] = useState<LinkedDirectory[]>([])
  const [remoteFolders, setRemoteFolders] = useState<RemoteFolder[]>([])
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [syncTarget, setSyncTarget] = useState<RemoteFolder | null>(null)
  const [syncName, setSyncName] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [syncResult, setSyncResult] = useState('')
  const [syncFailures, setSyncFailures] = useState(0)
  const [syncFailureItems, setSyncFailureItems] = useState<SyncFailure[]>([])
  const [syncConflicts, setSyncConflicts] = useState<SyncConflict[]>([])
  const [conflictResolutions, setConflictResolutions] = useState<Record<string, ConflictResolution>>({})
  const [expandedDirectory, setExpandedDirectory] = useState<string | null>(null)
  const [filesByDirectory, setFilesByDirectory] = useState<Record<string, SyncedFile[]>>({})
  const [loadingFiles, setLoadingFiles] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [booting, setBooting] = useState(true)
  const [message, setMessage] = useState('')
  const [serverState, setServerState] = useState<'checking' | 'online' | 'offline'>('checking')
  const [serverLatency, setServerLatency] = useState<number | null>(null)
  const [serverVersion, setServerVersion] = useState('')
  const [appMode, setAppMode] = useState<'home' | 'browser' | 'transfers' | 'settings'>('home')
  const [browserFolder, setBrowserFolder] = useState<RemoteFolder | null>(null)
  const [browserPath, setBrowserPath] = useState('')
  const [browserCrumbs, setBrowserCrumbs] = useState<Array<{ path: string; id: string; name: string }>>([])
  const [browserEntries, setBrowserEntries] = useState<RemoteEntry[]>([])
  const [browserSearch, setBrowserSearch] = useState('')
  const [browserSort, setBrowserSort] = useState<'name' | 'size' | 'modifiedAt'>('name')
  const [browserLoading, setBrowserLoading] = useState(false)
  const [browserMessage, setBrowserMessage] = useState('')
  const [newRemoteDirectoryName, setNewRemoteDirectoryName] = useState('')
  const [editingFolder, setEditingFolder] = useState<RemoteFolder | null>(null)
  const [editingFolderName, setEditingFolderName] = useState('')
  const [editingEntry, setEditingEntry] = useState<RemoteEntry | null>(null)
  const [editingEntryName, setEditingEntryName] = useState('')
  const [deletingFolderId, setDeletingFolderId] = useState<string | null>(null)
  const [deletingEntryId, setDeletingEntryId] = useState<string | null>(null)
  const [transferHistory, setTransferHistory] = useState<TransferRecord[]>([])
  const [uploadingFile, setUploadingFile] = useState<string | null>(null)
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([])
  const [deviceSessions, setDeviceSessions] = useState<DeviceSession[]>([])
  const [settingsLoading, setSettingsLoading] = useState(false)
  const [settingsMessage, setSettingsMessage] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [backgroundSyncSettings, setBackgroundSyncSettings] = useState<BackgroundSyncSettings>(DEFAULT_BACKGROUND_SYNC_SETTINGS)
  const [backgroundSyncMessage, setBackgroundSyncMessage] = useState('')
  const foregroundSyncRunning = useRef(false)
  const uploadQueueRunning = useRef(false)
  const backgroundConfigKey = useRef('')
  const lastForegroundSyncAt = useRef(0)
  const storageScope = session ? storageScopeForSession(session) : undefined

  const handleSessionRefreshed = useCallback(async (tokens: { accessToken: string; refreshToken: string }) => {
    setSession((current) => {
      if (!current) return current
      const next = { ...current, ...tokens }
      void saveSession(next)
      return next
    })
  }, [])

  const handleSessionExpired = useCallback(async () => {
    await unregisterBackgroundSyncTask().catch(() => undefined)
    await clearSession()
    setSession(null)
    setRemoteFolders([])
    setDirectories([])
    setTransferHistory([])
    setSyncing(false)
    setSyncTarget(null)
    setProgress(null)
    setExpandedDirectory(null)
    setFilesByDirectory({})
    setAppMode('home')
    setSyncResult('')
    setSyncFailures(0)
    setSyncFailureItems([])
    setSyncConflicts([])
    setConflictResolutions({})
    setMessage('登录已过期，请重新登录')
  }, [])

  const api = useMemo(
    () => new SyncNestApi({
      baseUrl: serverUrl,
      accessToken: session?.accessToken,
      refreshToken: session?.refreshToken,
      onSessionRefreshed: handleSessionRefreshed,
      onSessionExpired: handleSessionExpired,
    }),
    [handleSessionExpired, handleSessionRefreshed, serverUrl, session?.accessToken, session?.refreshToken],
  )

  const refreshFolders = useCallback(async () => {
    const folders = await api.listFolders()
    setRemoteFolders(folders)
  }, [api])

  useEffect(() => {
    let mounted = true
    Promise.all([loadSession(), loadBackgroundSyncSettings()])
      .then(async ([storedSession, storedBackgroundSettings]) => {
        if (!mounted) return
        setBackgroundSyncSettings(storedBackgroundSettings)
        if (!storedSession) {
          setDirectories([])
          return
        }
        const storedDirectories = await loadDirectories(storageScopeForSession(storedSession))
        setDirectories(storedDirectories)
        if (storedSession.serverUrl) setServerUrl(storedSession.serverUrl)
        setSession(storedSession)
        try {
          const storedApi = new SyncNestApi({
            baseUrl: storedSession.serverUrl ?? DEFAULT_SERVER,
            accessToken: storedSession.accessToken,
            refreshToken: storedSession.refreshToken,
            onSessionRefreshed: async (tokens) => {
              const next = { ...storedSession, ...tokens }
              await saveSession(next)
              if (mounted) setSession(next)
            },
          })
          await storedApi.currentUser()
        } catch (error) {
          if (error instanceof Error && error.message === '登录已过期，请重新登录') {
            await unregisterBackgroundSyncTask().catch(() => undefined)
            await clearSession()
            if (mounted) setSession(null)
          } else if (mounted) {
            setMessage('暂时无法连接服务器，已保留登录状态')
          }
        }
      })
      .catch(() => undefined)
      .finally(() => mounted && setBooting(false))
    return () => { mounted = false }
  }, [])

  useEffect(() => {
    if (!session) return
    refreshFolders().catch(() => setMessage('无法加载远端目录，检查服务器地址后重试'))
    Promise.all([
      loadDirectories(storageScopeForSession(session)),
      loadTransferHistory(storageScopeForSession(session)),
      loadUploadQueue(storageScopeForSession(session)),
    ]).then(([nextDirectories, nextHistory, nextQueue]) => {
      setDirectories(nextDirectories)
      setTransferHistory(nextHistory)
      setUploadQueue(nextQueue)
      if (nextQueue.some((item) => item.state === 'queued' || item.state === 'running')) void processUploadQueue()
    }).catch(() => undefined)
  }, [session, refreshFolders])

  useEffect(() => {
    if (!session) {
      if (backgroundConfigKey.current) {
        backgroundConfigKey.current = ''
        unregisterBackgroundSyncTask().catch(() => undefined)
      }
      return
    }
    const key = JSON.stringify(backgroundSyncSettings)
    if (backgroundConfigKey.current === key) return
    backgroundConfigKey.current = key
    configureBackgroundSync(backgroundSyncSettings).catch((error) => {
      setBackgroundSyncMessage(friendlyError(error))
    })
  }, [backgroundSyncSettings, session])

  const checkServer = useCallback(async () => {
    if (!session) {
      setServerState('checking')
      setServerLatency(null)
      return
    }
    const startedAt = Date.now()
    setServerState('checking')
    try {
      const status = await api.ping()
      await api.currentUser()
      await refreshFolders()
      setServerLatency(Date.now() - startedAt)
      setServerVersion(status.serverVersion)
      setServerState('online')
    } catch {
      setServerState('offline')
    }
  }, [api, refreshFolders, session])

  useEffect(() => {
    if (!session) return
    void checkServer()
    const interval = setInterval(() => void checkServer(), 30_000)
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      void checkServer()
      if (syncing || foregroundSyncRunning.current || Date.now() - lastForegroundSyncAt.current < 5 * 60_000) return
      foregroundSyncRunning.current = true
      lastForegroundSyncAt.current = Date.now()
      void runForegroundCatchUp(backgroundSyncSettings)
        .then(async (summary) => {
          if (!summary || summary.directories === 0) return
          if (session) setDirectories(await loadDirectories(storageScopeForSession(session)))
          setMessage(summary.failed > 0
            ? `已补同步，${summary.failed} 个目录失败`
            : `已补同步 ${summary.completed} 个目录`)
        })
        .catch((error) => setMessage(`自动同步失败：${friendlyError(error)}`))
        .finally(() => { foregroundSyncRunning.current = false })
    })
    return () => {
      clearInterval(interval)
      subscription.remove()
    }
  }, [backgroundSyncSettings, checkServer, session, syncing])

  async function handleLogin() {
    if (!serverUrl.trim() || !username.trim() || !password) {
      setMessage('请填写服务器地址、用户名和密码')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const nextSession = await api.login(username.trim(), password)
      await saveSession(nextSession)
      setSession(nextSession)
      setDirectories(await loadDirectories(storageScopeForSession(nextSession)))
      setTransferHistory(await loadTransferHistory(storageScopeForSession(nextSession)))
      setPassword('')
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function handleLogout() {
    await api.logout().catch(() => undefined)
    await unregisterBackgroundSyncTask().catch(() => undefined)
    await clearSession()
    setSession(null)
    setRemoteFolders([])
    setDirectories([])
    setTransferHistory([])
    setExpandedDirectory(null)
    setFilesByDirectory({})
    setSyncing(false)
    setSyncTarget(null)
    setProgress(null)
    setSyncResult('')
    setSyncFailures(0)
    setSyncFailureItems([])
    setSyncConflicts([])
    setConflictResolutions({})
    setMessage('')
    setServerState('checking')
  }

  async function handleCreateRemoteFolder() {
    const name = newFolderName.trim()
    if (!name) {
      setMessage('请填写服务器目录名称')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const remote = await api.addFolder(name)
      setNewFolderName('')
      setShowCreate(false)
      await refreshFolders()
      setMessage(`已在服务器创建目录「${remote.name || name}」`)
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function loadBrowserDirectory(folder: RemoteFolder, path: string, crumbs: Array<{ path: string; id: string; name: string }>) {
    setBrowserLoading(true)
    setBrowserMessage('')
    try {
      const entries = await api.listDirectory(folder.id, path)
      setBrowserFolder(folder)
      setBrowserPath(path)
      setBrowserCrumbs(crumbs)
      setBrowserEntries(entries)
    } catch (error) {
      setBrowserMessage(friendlyError(error))
    } finally {
      setBrowserLoading(false)
    }
  }

  function openBrowser(folder: RemoteFolder) {
    setAppMode('browser')
    setBrowserSearch('')
    setNewRemoteDirectoryName('')
    void loadBrowserDirectory(folder, '', [{ path: '', id: '', name: folder.name }])
  }

  function openBrowserEntry(entry: RemoteEntry) {
    if (entry.kind !== 'directory' || !browserFolder) return
    void loadBrowserDirectory(browserFolder, entry.relativePath, [
      ...browserCrumbs,
      { path: entry.relativePath, id: entry.id, name: entry.name },
    ])
  }

  function openBrowserCrumb(index: number) {
    if (!browserFolder) return
    const crumb = browserCrumbs[index]
    void loadBrowserDirectory(browserFolder, crumb.path, browserCrumbs.slice(0, index + 1))
  }

  async function handleCreateRemoteDirectory() {
    const name = newRemoteDirectoryName.trim()
    if (!browserFolder || !name) {
      setBrowserMessage('请填写目录名称')
      return
    }
    try {
      const parent = browserCrumbs[browserCrumbs.length - 1]
      await api.addDirectory(browserFolder.id, parent?.id || undefined, name)
      setNewRemoteDirectoryName('')
      await loadBrowserDirectory(browserFolder, browserPath, browserCrumbs)
      setMessage(`已创建远端目录「${name}」`)
    } catch (error) {
      setBrowserMessage(friendlyError(error))
    }
  }

  async function handleRenameFolder() {
    const name = editingFolderName.trim()
    if (!editingFolder || !name) return
    setBusy(true)
    try {
      const renamed = await api.renameFolder(editingFolder.id, name, editingFolder.revision)
      setRemoteFolders((current) => current.map((folder) => folder.id === renamed.id ? renamed : folder))
      if (browserFolder?.id === renamed.id) {
        setBrowserFolder(renamed)
        setBrowserCrumbs((current) => current.map((crumb, index) => index === 0 ? { ...crumb, name: renamed.name } : crumb))
      }
      setEditingFolder(null)
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteFolder(folder: RemoteFolder) {
    const confirmed = await new Promise<boolean>((resolve) => {
      Alert.alert('删除服务器目录', `确定删除「${folder.name}」吗？目录中的远端文件也会被删除。`, [
        { text: '取消', style: 'cancel', onPress: () => resolve(false) },
        { text: '删除', style: 'destructive', onPress: () => resolve(true) },
      ], { onDismiss: () => resolve(false) })
    })
    if (!confirmed) return
    setDeletingFolderId(folder.id)
    try {
      await api.deleteFolder(folder.id, folder.revision)
      setRemoteFolders((current) => current.filter((item) => item.id !== folder.id))
      setDirectories((current) => current.filter((item) => item.remoteId !== folder.id))
      if (browserFolder?.id === folder.id) {
        setBrowserFolder(null)
        setAppMode('home')
      }
      setMessage(`已删除远端目录「${folder.name}」`)
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setDeletingFolderId(null)
    }
  }

  async function handleRenameRemoteEntry() {
    const name = editingEntryName.trim()
    if (!browserFolder || !editingEntry || !name) return
    try {
      await api.moveEntry(browserFolder.id, editingEntry.id, editingEntry.revision, editingEntry.parentId, name)
      setEditingEntry(null)
      await loadBrowserDirectory(browserFolder, browserPath, browserCrumbs)
    } catch (error) {
      setBrowserMessage(friendlyError(error))
    }
  }

  async function handleDeleteRemoteEntry(entry: RemoteEntry) {
    if (!browserFolder) return
    const confirmed = await new Promise<boolean>((resolve) => {
      Alert.alert('删除远端项目', `确定删除「${entry.name}」吗？`, [
        { text: '取消', style: 'cancel', onPress: () => resolve(false) },
        { text: '删除', style: 'destructive', onPress: () => resolve(true) },
      ], { onDismiss: () => resolve(false) })
    })
    if (!confirmed) return
    setDeletingEntryId(entry.id)
    try {
      await api.deleteEntry(browserFolder.id, entry.id, entry.revision)
      await loadBrowserDirectory(browserFolder, browserPath, browserCrumbs)
    } catch (error) {
      setBrowserMessage(friendlyError(error))
    } finally {
      setDeletingEntryId(null)
    }
  }

  async function addTransferRecord(record: TransferRecord): Promise<void> {
    setTransferHistory((current) => {
      const next = [record, ...current].slice(0, 100)
      void saveTransferHistory(next, storageScope)
      return next
    })
  }

  async function processUploadQueue(): Promise<void> {
    if (uploadQueueRunning.current || !session) return
    uploadQueueRunning.current = true
    try {
      while (true) {
        const currentQueue = await loadUploadQueue(storageScope)
        const item = currentQueue.find((candidate) => candidate.state === 'queued' || candidate.state === 'running')
        if (!item) {
          setUploadQueue(currentQueue)
          break
        }
        const startedAt = item.updatedAt
        const running = { ...item, state: 'running' as const, updatedAt: new Date().toISOString(), error: undefined }
        const runningQueue = currentQueue.map((candidate) => candidate.id === item.id ? running : candidate)
        await saveUploadQueue(runningQueue, storageScope)
        setUploadQueue(runningQueue)
        setUploadingFile(item.relativePath)
        let uploadId = ''
        try {
          const prepared = await api.prepareUpload({
            folderId: item.folderId,
            parentId: item.parentId,
            name: item.relativePath.split('/').pop() || item.relativePath,
            size: item.size,
            contentHash: item.contentHash,
            expectedRevision: item.revision,
            expectedEntryId: item.entryId,
            expectedContentHash: item.expectedContentHash,
          })
          uploadId = prepared.uploadId
          if (!prepared.uploadSkipped) await api.uploadFile(prepared.uploadUrl, item.fileUri, session.accessToken, item.size, prepared.receivedSize)
          await api.completeUpload(prepared.uploadId)
          const completed = { ...running, state: 'completed' as const, updatedAt: new Date().toISOString() }
          const nextQueue = (await loadUploadQueue(storageScope)).map((candidate) => candidate.id === item.id ? completed : candidate)
          await saveUploadQueue(nextQueue, storageScope)
          setUploadQueue(nextQueue)
          await addTransferRecord({
            id: `${Date.now()}-${item.relativePath}`,
            direction: 'upload',
            name: item.relativePath.split('/').pop() || item.relativePath,
            path: item.relativePath,
            size: item.size,
            state: 'success',
            detail: '上传完成',
            startedAt,
            finishedAt: new Date().toISOString(),
          })
          setMessage(`已上传「${item.relativePath}」`)
        } catch (error) {
          if (uploadId) await api.abortUpload(uploadId).catch(() => undefined)
          const detail = friendlyError(error)
          const failed = { ...running, state: 'error' as const, error: detail, updatedAt: new Date().toISOString() }
          const nextQueue = (await loadUploadQueue(storageScope)).map((candidate) => candidate.id === item.id ? failed : candidate)
          await saveUploadQueue(nextQueue, storageScope)
          setUploadQueue(nextQueue)
          await addTransferRecord({
            id: `${Date.now()}-${item.relativePath}`,
            direction: 'upload',
            name: item.relativePath.split('/').pop() || item.relativePath,
            path: item.relativePath,
            size: item.size,
            state: 'error',
            detail,
            startedAt,
            finishedAt: new Date().toISOString(),
          })
          setMessage(`上传失败：${detail}`)
        } finally {
          setUploadingFile(null)
        }
      }
    } finally {
      uploadQueueRunning.current = false
    }
  }

  async function handleUploadFile(directory: LinkedDirectory, file: SyncedFile) {
    const contentHash = file.localContentHash ?? file.contentHash
    if (!session || !file.exists || !contentHash) return
    const folder = remoteFolders.find((item) => item.id === directory.remoteId)
    if (!folder) {
      setMessage('服务器上已不存在这个目录')
      return
    }
    const now = new Date().toISOString()
    const item: UploadQueueItem = {
      id: `${Date.now()}-${file.relativePath}`,
      folderId: folder.id,
      folderName: folder.name,
      fileUri: file.fileUri,
      relativePath: file.relativePath,
      size: file.size,
      contentHash,
      parentId: file.parentId,
      entryId: file.entryId,
      revision: file.revision,
      expectedContentHash: file.contentHash,
      state: 'queued',
      createdAt: now,
      updatedAt: now,
    }
    const nextQueue = [...(await loadUploadQueue(storageScope)), item]
    await saveUploadQueue(nextQueue, storageScope)
    setUploadQueue(nextQueue)
    void processUploadQueue()
  }

  async function updateUploadQueueState(id: string, state: UploadQueueItem['state']) {
    const next = (await loadUploadQueue(storageScope)).map((item) => item.id === id
      ? { ...item, state, updatedAt: new Date().toISOString(), error: state === 'queued' ? undefined : item.error }
      : item)
    await saveUploadQueue(next, storageScope)
    setUploadQueue(next)
    if (state === 'queued') void processUploadQueue()
  }

  async function handleUploadDirectory(directory: LinkedDirectory, files: SyncedFile[]) {
    for (const file of files) {
      if (!file.exists || !file.contentHash) continue
      await handleUploadFile(directory, file)
    }
  }

  useEffect(() => {
    if (session && uploadQueue.some((item) => item.state === 'queued' || item.state === 'running')) void processUploadQueue()
  }, [session])

  async function loadDeviceSessions() {
    setSettingsLoading(true)
    setSettingsMessage('')
    try {
      setDeviceSessions(await api.listSessions())
    } catch (error) {
      setSettingsMessage(friendlyError(error))
    } finally {
      setSettingsLoading(false)
    }
  }

  async function handleChangePassword() {
    if (!currentPassword || !newPassword) {
      setSettingsMessage('请填写当前密码和新密码')
      return
    }
    setSettingsLoading(true)
    setSettingsMessage('')
    try {
      const next = await api.changePassword(currentPassword, newPassword)
      await saveSession(next)
      setSession(next)
      setCurrentPassword('')
      setNewPassword('')
      setSettingsMessage('密码已更新，其他登录会话已失效')
      await loadDeviceSessions()
    } catch (error) {
      setSettingsMessage(friendlyError(error))
    } finally {
      setSettingsLoading(false)
    }
  }

  async function handleRevokeSession(sessionId: string) {
    try {
      await api.revokeSession(sessionId)
      setDeviceSessions((current) => current.filter((item) => item.id !== sessionId))
    } catch (error) {
      setSettingsMessage(friendlyError(error))
    }
  }

  async function handleRevokeOtherSessions() {
    try {
      await api.revokeOtherSessions()
      await loadDeviceSessions()
      setSettingsMessage('已退出其他设备')
    } catch (error) {
      setSettingsMessage(friendlyError(error))
    }
  }

  async function handleBackgroundSyncSettingsChange(patch: Partial<BackgroundSyncSettings>) {
    const next = { ...backgroundSyncSettings, ...patch }
    setBackgroundSyncMessage('')
    if (next.enabled && !backgroundSyncSettings.enabled) {
      const granted = await requestSyncNotificationPermission()
      if (!granted) setBackgroundSyncMessage('通知权限未开启，同步仍会执行，但不会显示完成通知')
    }
    setBackgroundSyncSettings(next)
  }

  function handleOpenSync(folder: RemoteFolder) {
    if (syncing) return
    const existing = directories.find((directory) => directory.remoteId === folder.id)
    setSyncTarget(folder)
    setSyncName(existing?.name ?? folder.name)
    setProgress(null)
    setSyncResult('')
    setSyncFailures(0)
    setSyncFailureItems([])
    setSyncConflicts([])
    setConflictResolutions({})
    setMessage('')
  }

  function handleCloseSync() {
    if (syncing) return
    setSyncTarget(null)
    setProgress(null)
    setSyncResult('')
    setSyncFailures(0)
    setSyncFailureItems([])
    setSyncConflicts([])
    setConflictResolutions({})
  }

  async function loadFilesFor(directory: LinkedDirectory) {
    setLoadingFiles(directory.id)
    try {
      const files = await listSyncedFiles(directory.remoteId, directory.name, storageScope)
      setFilesByDirectory((previous) => ({ ...previous, [directory.id]: files }))
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setLoadingFiles((current) => (current === directory.id ? null : current))
    }
  }

  async function handleToggleFiles(directory: LinkedDirectory) {
    if (expandedDirectory === directory.id) {
      setExpandedDirectory(null)
      return
    }
    setExpandedDirectory(directory.id)
    if (!filesByDirectory[directory.id] && loadingFiles !== directory.id) {
      await loadFilesFor(directory)
    }
  }

  function handleResync(directory: LinkedDirectory) {
    const folder = remoteFolders.find((item) => item.id === directory.remoteId)
    if (!folder) {
      setMessage('服务器上已不存在这个目录，可能已被删除')
      return
    }
    handleOpenSync(folder)
  }

  async function handleStartSync(retryPaths?: string[], resolutions?: Record<string, ConflictResolution>) {
    if (!syncTarget || !session || syncing) return
    const name = sanitizeName(syncName)
    if (!syncName.trim()) {
      setMessage('请填写手机上的保存目录名')
      return
    }
    const clash = directories.find((directory) => directory.remoteId !== syncTarget.id && directory.name === name)
    if (clash) {
      setMessage(`已存在同名同步目录「${name}」，请换一个名称`)
      return
    }

    setSyncing(true)
    setMessage('')
    setSyncResult('')
    setSyncFailures(0)
    setSyncFailureItems([])
    if (resolutions) setConflictResolutions(resolutions)
    else setConflictResolutions({})
    const startedAt = new Date().toISOString()
    try {
      const result = await syncRemoteFolder({
        api,
        accessToken: session.accessToken,
        folder: syncTarget,
        folderName: name,
        retryPaths,
        conflictResolutions: resolutions,
        storageScope,
        onProgress: setProgress,
      })
      const activeSession = await loadSession()
      if (!activeSession || storageScopeForSession(activeSession) !== storageScope) return
      const existing = directories.find((directory) => directory.remoteId === syncTarget.id)
      const linked: LinkedDirectory = {
        id: existing?.id ?? `${syncTarget.id || Date.now()}`,
        remoteId: syncTarget.id,
        name,
        localPath: displayPath(name),
        localUri: localFolderUri(name, storageScope),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        lastSyncedAt: result.index.lastSyncedAt,
        fileCount: Object.keys(result.index.entries).length,
        totalBytes: result.totalBytes,
      }
      const nextDirectories = [linked, ...directories.filter((directory) => directory.remoteId !== linked.remoteId)]
      setDirectories(nextDirectories)
      await saveDirectories(nextDirectories, storageScope)
      setExpandedDirectory(linked.id)
      await loadFilesFor(linked)

      const parts = [`下载 ${result.downloadedFiles} 个文件`]
      if (result.uploadedFiles > 0) parts.push(`上传本地 ${result.uploadedFiles} 个文件`)
      if (result.skippedFiles > 0) parts.push(`跳过未变化 ${result.skippedFiles} 个`)
      if (result.deletedFiles > 0) parts.push(`清理本地 ${result.deletedFiles} 个`)
      if (result.localDeletedFiles > 0) parts.push(`删除远端 ${result.localDeletedFiles} 个`)
      if (result.failures.length > 0) parts.push(`${result.failures.length} 个失败（${result.failures[0].path}）`)
      if (result.conflicts.length > 0) parts.push(`${result.conflicts.length} 个冲突待处理`)
      setSyncResult(result.conflicts.length > 0 ? `同步暂停：${parts.join('，')}` : `同步完成：${parts.join('，')}`)
      setSyncFailures(result.failures.length)
      setSyncFailureItems(result.failures)
      setSyncConflicts(result.conflicts)
      if (result.conflicts.length === 0) setConflictResolutions({})
      await addTransferRecord({
        id: `${Date.now()}-download-${syncTarget.id}`,
        direction: 'download',
        name: syncTarget.name,
        path: displayPath(name),
        size: result.totalBytes,
        state: result.failures.length > 0 || result.conflicts.length > 0 ? 'error' : 'success',
        detail: result.conflicts.length > 0
          ? `${result.conflicts.length} 个冲突待处理：${result.conflicts.slice(0, 3).map((conflict) => conflict.path).join('、')}`
          : result.failures.length > 0 ? `${result.downloadedFiles} 个文件完成，${result.failures.length} 个失败` : `下载完成，共 ${result.downloadedFiles} 个文件`,
        startedAt,
        finishedAt: new Date().toISOString(),
        conflictPaths: result.conflicts.map((conflict) => conflict.path),
      })
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setSyncing(false)
    }
  }

  function handleResolveConflict(conflict: SyncConflict, resolution: ConflictResolution) {
    const next = { ...conflictResolutions, [conflict.path]: resolution }
    setConflictResolutions(next)
    void handleStartSync(undefined, next)
  }

  useEffect(() => {
    if (session && appMode === 'settings') void loadDeviceSessions()
  }, [appMode, session])

  const visibleBrowserEntries = browserEntries
    .filter((entry) => entry.name.toLocaleLowerCase().includes(browserSearch.trim().toLocaleLowerCase()))
    .sort((left, right) => {
      if (browserSort === 'size') return right.size - left.size
      if (browserSort === 'modifiedAt') return (right.modifiedAt ?? '').localeCompare(left.modifiedAt ?? '')
      if (left.kind !== right.kind) return left.kind === 'directory' ? -1 : 1
      return left.name.localeCompare(right.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
    })

  if (booting) {
    return <View style={styles.center}><ActivityIndicator color={colors.accent} /><Text style={styles.loadingText}>正在准备 SyncNest</Text></View>
  }

  if (!session) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <StatusBar barStyle="dark-content" />
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={styles.loginContainer} keyboardShouldPersistTaps="handled">
            <View style={styles.brandMark}><Ionicons name="sync-outline" size={25} color={colors.accent} /></View>
            <Text style={styles.eyebrow}>SYNCNEST MOBILE</Text>
            <Text style={styles.title}>把重要目录，带在身边</Text>
            <Text style={styles.subtitle}>登录 SyncNest 服务器，把目录下载到手机，离线也能查看。</Text>
            <View style={styles.formBlock}>
              <Text style={styles.label}>服务器地址</Text>
              <TextInput autoCapitalize="none" autoCorrect={false} keyboardType="url" value={serverUrl} onChangeText={setServerUrl} placeholder="http://127.0.0.1:8081" placeholderTextColor={colors.muted} style={styles.input} />
              <Text style={styles.label}>用户名</Text>
              <TextInput autoCapitalize="none" autoCorrect={false} value={username} onChangeText={setUsername} placeholder="输入用户名" placeholderTextColor={colors.muted} style={styles.input} />
              <Text style={styles.label}>密码</Text>
              <TextInput secureTextEntry value={password} onChangeText={setPassword} placeholder="输入密码" placeholderTextColor={colors.muted} style={styles.input} onSubmitEditing={handleLogin} />
              {!!message && <Text style={styles.errorText}>{message}</Text>}
              <Pressable disabled={busy} onPress={handleLogin} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, busy && styles.disabled]}>
                {busy ? <ActivityIndicator color={colors.white} /> : <><Text style={styles.primaryButtonText}>登录 SyncNest</Text><Ionicons name="arrow-forward" size={18} color={colors.white} /></>}
              </Pressable>
            </View>
            <Text style={styles.footerText}>你的令牌仅保存在本机安全存储中</Text>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    )
  }

  const percent = progressPercent(progress)

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View><Text style={styles.eyebrow}>SYNCNEST MOBILE</Text><Text style={styles.pageTitle}>我的目录</Text></View>
          <Pressable onPress={handleLogout} accessibilityLabel="退出登录" hitSlop={10} style={styles.avatar}><Text style={styles.avatarText}>{initials(session.user.displayName || session.user.username)}</Text></Pressable>
        </View>
        <Pressable onPress={() => void checkServer()} style={({ pressed }) => [styles.profileLine, pressed && styles.pressed]} accessibilityLabel="检查服务器状态">
          <View style={[styles.onlineDot, serverState === 'offline' && styles.offlineDot, serverState === 'checking' && styles.checkingDot]} />
          <Text style={styles.profileText}>
            {session.user.displayName || session.user.username} · {serverState === 'online' ? '已连接' : serverState === 'checking' ? '检查中' : '服务器离线'}
          </Text>
          <Text style={styles.serverText}>
            {serverUrl.replace(/^https?:\/\//, '')}{serverVersion ? ` · v${serverVersion}` : ''}{serverLatency !== null ? ` · ${serverLatency}ms` : ''}
          </Text>
        </Pressable>
        <View style={styles.navBar}>
          <Pressable onPress={() => setAppMode('home')} style={[styles.navButton, appMode === 'home' && styles.navButtonActive]} accessibilityLabel="我的目录"><Ionicons name="folder-outline" size={16} color={appMode === 'home' ? colors.white : colors.accent} /><Text style={[styles.navButtonText, appMode === 'home' && styles.navButtonTextActive]}>目录</Text></Pressable>
          <Pressable onPress={() => setAppMode('browser')} style={[styles.navButton, appMode === 'browser' && styles.navButtonActive]} accessibilityLabel="远端浏览器"><Ionicons name="search-outline" size={16} color={appMode === 'browser' ? colors.white : colors.accent} /><Text style={[styles.navButtonText, appMode === 'browser' && styles.navButtonTextActive]}>浏览</Text></Pressable>
          <Pressable onPress={() => setAppMode('transfers')} style={[styles.navButton, appMode === 'transfers' && styles.navButtonActive]} accessibilityLabel="传输记录"><Ionicons name="swap-vertical-outline" size={16} color={appMode === 'transfers' ? colors.white : colors.accent} /><Text style={[styles.navButtonText, appMode === 'transfers' && styles.navButtonTextActive]}>传输</Text></Pressable>
          <Pressable onPress={() => setAppMode('settings')} style={[styles.navButton, appMode === 'settings' && styles.navButtonActive]} accessibilityLabel="账号设置"><Ionicons name="settings-outline" size={16} color={appMode === 'settings' ? colors.white : colors.accent} /><Text style={[styles.navButtonText, appMode === 'settings' && styles.navButtonTextActive]}>设置</Text></Pressable>
        </View>
        {appMode === 'transfers' ? (
          <View style={styles.featurePanel}>
            <View style={styles.featureHeader}><View><Text style={styles.sectionTitle}>传输</Text><Text style={styles.sectionHint}>上传和下载记录{uploadQueue.some((item) => item.state === 'queued' || item.state === 'running') ? ` · 队列 ${uploadQueue.filter((item) => item.state === 'queued' || item.state === 'running').length}` : ''}</Text></View><Pressable onPress={() => setAppMode('home')} accessibilityLabel="返回目录"><Ionicons name="close" size={20} color={colors.muted} /></Pressable></View>
            {uploadingFile && <View style={styles.transferActive}><ActivityIndicator color={colors.accent} /><Text style={styles.transferActiveText}>正在上传 {uploadingFile}</Text></View>}
            {uploadQueue.filter((item) => ['queued', 'running', 'paused', 'error'].includes(item.state)).map((item) => (
              <View key={item.id} style={styles.transferRow}>
                <Ionicons name="cloud-upload-outline" size={18} color={item.state === 'error' ? colors.error : colors.accent} />
                <View style={styles.failureCopy}><Text style={styles.fileName} numberOfLines={1}>{item.relativePath}</Text><Text style={styles.fileUri}>{item.state === 'error' ? item.error : item.state === 'running' ? '上传中' : item.state === 'paused' ? '已暂停' : '排队中'}</Text></View>
                {item.state === 'paused' || item.state === 'error' ? <Pressable onPress={() => void updateUploadQueueState(item.id, 'queued')} accessibilityLabel={`恢复 ${item.relativePath}`}><Ionicons name="play-outline" size={18} color={colors.accent} /></Pressable> : <Pressable onPress={() => void updateUploadQueueState(item.id, 'canceled')} accessibilityLabel={`取消 ${item.relativePath}`}><Ionicons name="close-circle-outline" size={18} color={colors.error} /></Pressable>}
                {item.state === 'queued' && <Pressable onPress={() => void updateUploadQueueState(item.id, 'paused')} accessibilityLabel={`暂停 ${item.relativePath}`}><Ionicons name="pause-circle-outline" size={18} color={colors.accent} /></Pressable>}
              </View>
            ))}
            {transferHistory.length === 0 ? <Text style={styles.fileEmpty}>还没有传输记录。</Text> : transferHistory.map((record) => (
              <View key={record.id} style={styles.transferRow}>
                <Ionicons name={record.direction === 'upload' ? 'cloud-upload-outline' : 'cloud-download-outline'} size={18} color={record.state === 'success' ? colors.accent : colors.error} />
                <View style={styles.failureCopy}><Text style={styles.fileName} numberOfLines={1}>{record.name}</Text><Text style={styles.fileUri} numberOfLines={2}>{record.detail} · {formatDate(record.finishedAt)}</Text></View>
                <Text style={styles.fileSize}>{formatBytes(record.size)}</Text>
              </View>
            ))}
            {transferHistory.length > 0 && <Pressable onPress={() => { setTransferHistory([]); void saveTransferHistory([], storageScope) }} style={styles.secondaryButton}><Ionicons name="trash-outline" size={16} color={colors.error} /><Text style={styles.secondaryButtonTextDanger}>清空记录</Text></Pressable>}
          </View>
        ) : appMode === 'settings' ? (
          <View style={styles.featurePanel}>
            <View style={styles.featureHeader}><View><Text style={styles.sectionTitle}>账号与设置</Text><Text style={styles.sectionHint}>{session.user.displayName || session.user.username}</Text></View><Pressable onPress={() => setAppMode('home')} accessibilityLabel="返回目录"><Ionicons name="close" size={20} color={colors.muted} /></Pressable></View>
            <Text style={styles.panelTitle}>账号</Text>
            <Text style={styles.settingsValue}>@{session.user.username} · {session.user.role || 'user'}</Text>
            <Text style={styles.label}>当前密码</Text><TextInput secureTextEntry value={currentPassword} onChangeText={setCurrentPassword} placeholder="输入当前密码" placeholderTextColor={colors.muted} style={styles.input} />
            <Text style={styles.label}>新密码</Text><TextInput secureTextEntry value={newPassword} onChangeText={setNewPassword} placeholder="输入新密码" placeholderTextColor={colors.muted} style={styles.input} />
            <Pressable disabled={settingsLoading} onPress={() => void handleChangePassword()} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, settingsLoading && styles.disabled]}><Text style={styles.primaryButtonText}>修改密码</Text><Ionicons name="lock-closed-outline" size={17} color={colors.white} /></Pressable>
            {settingsMessage && <Text style={styles.settingsMessage}>{settingsMessage}</Text>}
            <View style={styles.settingsDivider} />
            <View style={styles.featureHeader}><Text style={styles.panelTitle}>设备会话</Text><Pressable onPress={() => void loadDeviceSessions()} accessibilityLabel="刷新设备会话"><Ionicons name="refresh" size={18} color={colors.accent} /></Pressable></View>
            {deviceSessions.length === 0 ? <Text style={styles.fileEmpty}>{settingsLoading ? '正在读取设备会话…' : '暂无设备会话'}</Text> : deviceSessions.map((device) => (
              <View key={device.id} style={styles.deviceRow}><View style={styles.failureCopy}><Text style={styles.fileName}>{device.deviceName || device.platform}{device.current ? ' · 当前设备' : ''}</Text><Text style={styles.fileUri}>{device.platform} · {formatDate(device.lastSeenAt)}</Text></View>{!device.current && <Pressable onPress={() => void handleRevokeSession(device.id)} accessibilityLabel={`退出 ${device.deviceName}`}><Text style={styles.retryText}>退出</Text></Pressable>}</View>
            ))}
            {deviceSessions.some((device) => !device.current) && <Pressable onPress={() => void handleRevokeOtherSessions()} style={styles.secondaryButton}><Ionicons name="log-out-outline" size={16} color={colors.error} /><Text style={styles.secondaryButtonTextDanger}>退出其他设备</Text></Pressable>}
            <View style={styles.settingsDivider} />
            <Text style={styles.panelTitle}>后台同步</Text>
            <View style={styles.settingRow}><View style={styles.failureCopy}><Text style={styles.fileName}>定时同步</Text><Text style={styles.fileUri}>应用关闭后按计划检查已关联目录。{Platform.OS === 'ios' ? '系统会自行调整执行时间。' : ''}</Text></View><Switch value={backgroundSyncSettings.enabled} onValueChange={(value) => void handleBackgroundSyncSettingsChange({ enabled: value })} trackColor={{ false: colors.line, true: '#A9D8C4' }} thumbColor={backgroundSyncSettings.enabled ? colors.accent : '#FFFFFF'} /></View>
            <Text style={styles.label}>检查间隔</Text>
            <View style={styles.intervalChoices}>{[15, 30, 60, 180, 360].map((minutes) => <Pressable key={minutes} onPress={() => void handleBackgroundSyncSettingsChange({ intervalMinutes: minutes })} style={[styles.intervalChoice, backgroundSyncSettings.intervalMinutes === minutes && styles.intervalChoiceActive]}><Text style={[styles.intervalChoiceText, backgroundSyncSettings.intervalMinutes === minutes && styles.intervalChoiceTextActive]}>{minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}</Text></Pressable>)}</View>
            <View style={styles.settingRow}><View style={styles.failureCopy}><Text style={styles.fileName}>仅 Wi-Fi</Text><Text style={styles.fileUri}>移动网络下跳过自动同步</Text></View><Switch value={backgroundSyncSettings.wifiOnly} onValueChange={(value) => void handleBackgroundSyncSettingsChange({ wifiOnly: value })} trackColor={{ false: colors.line, true: '#A9D8C4' }} thumbColor={backgroundSyncSettings.wifiOnly ? colors.accent : '#FFFFFF'} /></View>
            <View style={styles.settingRow}><View style={styles.failureCopy}><Text style={styles.fileName}>仅充电</Text><Text style={styles.fileUri}>未接入电源时跳过自动同步</Text></View><Switch value={backgroundSyncSettings.chargingOnly} onValueChange={(value) => void handleBackgroundSyncSettingsChange({ chargingOnly: value })} trackColor={{ false: colors.line, true: '#A9D8C4' }} thumbColor={backgroundSyncSettings.chargingOnly ? colors.accent : '#FFFFFF'} /></View>
            {!!backgroundSyncMessage && <Text style={styles.errorText}>{backgroundSyncMessage}</Text>}
          </View>
        ) : appMode === 'browser' ? (
          <View style={styles.featurePanel}>
            <View style={styles.featureHeader}><View><Text style={styles.sectionTitle}>{browserFolder?.name || '远端浏览器'}</Text><Text style={styles.sectionHint}>查看和管理服务器文件</Text></View><Pressable onPress={() => setAppMode('home')} accessibilityLabel="返回目录"><Ionicons name="close" size={20} color={colors.muted} /></Pressable></View>
            {!browserFolder ? <View>{remoteFolders.length === 0 ? <Text style={styles.fileEmpty}>服务器上还没有目录。</Text> : <><Text style={styles.fileEmpty}>选择一个服务器目录开始浏览。</Text><FlatList data={remoteFolders} keyExtractor={(folder) => folder.id} scrollEnabled={false} renderItem={({ item: folder }) => <Pressable onPress={() => openBrowser(folder)} style={styles.browserFolderChoice}><Ionicons name="folder-outline" size={18} color={colors.accent} /><Text style={styles.fileName}>{folder.name}</Text></Pressable>} /></>}</View> : <>
              <View style={styles.breadcrumbs}>{browserCrumbs.map((crumb, index) => <Pressable key={crumb.path || 'root'} onPress={() => openBrowserCrumb(index)}><Text style={styles.breadcrumbText}>{index > 0 ? ' / ' : ''}{crumb.name}</Text></Pressable>)}</View>
              <TextInput value={browserSearch} onChangeText={setBrowserSearch} placeholder="搜索当前目录" placeholderTextColor={colors.muted} style={styles.input} />
              <View style={styles.browserTools}><TextInput value={newRemoteDirectoryName} onChangeText={setNewRemoteDirectoryName} placeholder="新建子目录" placeholderTextColor={colors.muted} style={[styles.input, styles.browserNameInput]} /><Pressable onPress={() => void handleCreateRemoteDirectory()} style={styles.smallAction}><Ionicons name="add" size={17} color={colors.white} /><Text style={styles.smallActionText}>新建</Text></Pressable><Pressable onPress={() => setBrowserSort((sort) => sort === 'name' ? 'size' : sort === 'size' ? 'modifiedAt' : 'name')} style={styles.sortButton}><Ionicons name="swap-vertical" size={16} color={colors.accent} /><Text style={styles.sortButtonText}>{browserSort === 'name' ? '名称' : browserSort === 'size' ? '大小' : '日期'}</Text></Pressable></View>
              {!!browserMessage && <Text style={styles.errorText}>{browserMessage}</Text>}
              {browserLoading ? <ActivityIndicator color={colors.accent} style={styles.fileLoading} /> : visibleBrowserEntries.length === 0 ? <Text style={styles.fileEmpty}>当前目录没有匹配项目。</Text> : <FlatList
                data={visibleBrowserEntries}
                keyExtractor={(entry) => entry.id || entry.relativePath}
                scrollEnabled={false}
                renderItem={({ item: entry }) => (
                  <View style={styles.remoteEntryRow}>
                    <Pressable onPress={() => openBrowserEntry(entry)} style={styles.remoteEntryMain}><Ionicons name={entry.kind === 'directory' ? 'folder-outline' : 'document-outline'} size={20} color={colors.accent} /><View style={styles.failureCopy}><Text style={styles.fileName}>{entry.name}</Text><Text style={styles.fileUri}>{entry.kind === 'directory' ? '目录' : `${formatBytes(entry.size)} · ${formatDate(entry.modifiedAt)}`}</Text></View></Pressable>
                    <Pressable onPress={() => { setEditingEntry(entry); setEditingEntryName(entry.name) }} accessibilityLabel={`重命名 ${entry.name}`}><Ionicons name="pencil-outline" size={16} color={colors.accent} /></Pressable>
                    <Pressable onPress={() => void handleDeleteRemoteEntry(entry)} disabled={deletingEntryId === entry.id} accessibilityLabel={`删除 ${entry.name}`}><Ionicons name="trash-outline" size={16} color={colors.error} /></Pressable>
                  </View>
                )}
              />}
              {editingEntry && <View style={styles.inlineEdit}><TextInput value={editingEntryName} onChangeText={setEditingEntryName} style={[styles.input, styles.browserNameInput]} /><Pressable onPress={() => void handleRenameRemoteEntry()} style={styles.smallAction}><Text style={styles.smallActionText}>保存</Text></Pressable><Pressable onPress={() => setEditingEntry(null)}><Text style={styles.retryText}>取消</Text></Pressable></View>}
            </>}
          </View>
        ) : (
        <>
        <View style={styles.summary}>
          <View><Text style={styles.summaryLabel}>已同步目录</Text><Text style={styles.summaryValue}>{directories.length}</Text></View>
          <View style={styles.summaryDivider} />
          <View><Text style={styles.summaryLabel}>服务器目录</Text><Text style={styles.summaryValue}>{remoteFolders.length}</Text></View>
          <View style={styles.summaryIcon}><Ionicons name="cloud-download-outline" size={23} color={colors.accent} /></View>
        </View>
        {!!message && <View style={styles.notice}><Ionicons name="information-circle-outline" size={18} color={colors.accent} /><Text style={styles.noticeText}>{message}</Text></View>}

        <View style={styles.sectionHeader}>
          <View><Text style={styles.sectionTitle}>服务器目录</Text><Text style={styles.sectionHint}>点选一个目录，下载到手机</Text></View>
          <Pressable onPress={() => { setShowCreate(!showCreate); setMessage('') }} accessibilityLabel="新建服务器目录" style={styles.addButton}><Ionicons name={showCreate ? 'close' : 'add'} size={20} color={colors.white} /></Pressable>
        </View>

        {showCreate && (
          <View style={styles.addPanel}>
            <Text style={styles.panelTitle}>在服务器新建目录</Text>
            <Text style={styles.label}>目录名称</Text>
            <TextInput value={newFolderName} onChangeText={setNewFolderName} placeholder="例如：工作资料" placeholderTextColor={colors.muted} style={styles.input} />
            <Pressable disabled={busy} onPress={handleCreateRemoteFolder} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, busy && styles.disabled]}>
              {busy ? <ActivityIndicator color={colors.white} /> : <><Text style={styles.primaryButtonText}>创建目录</Text><Ionicons name="add-circle-outline" size={18} color={colors.white} /></>}
            </Pressable>
          </View>
        )}

        {syncTarget && (
          <View style={styles.addPanel}>
            <View style={styles.panelHeader}>
              <Text style={styles.panelTitle}>同步「{syncTarget.name}」</Text>
              <Pressable disabled={syncing} onPress={handleCloseSync} hitSlop={10} accessibilityLabel="关闭同步面板"><Ionicons name="close" size={18} color={colors.muted} /></Pressable>
            </View>
            <Text style={styles.label}>手机上的目录名</Text>
            <TextInput value={syncName} onChangeText={setSyncName} editable={!syncing} placeholder="例如：工作资料" placeholderTextColor={colors.muted} style={styles.input} />
            <Text style={styles.pathHint}>保存位置：{displayPath(syncName || syncTarget.name)}</Text>
            {syncing && progress && (
              <View style={styles.progressBlock}>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { flex: Math.max(percent, 2) }]} />
                  <View style={{ flex: Math.max(100 - percent, 0) }} />
                </View>
                <Text style={styles.progressText} numberOfLines={2}>{progressLabel(progress)}</Text>
              </View>
            )}
            {!syncing && !!syncResult && (
              <View>
                <View style={styles.resultBox}>
                  <Ionicons name={syncFailures > 0 || syncConflicts.length > 0 ? 'alert-circle-outline' : 'checkmark-circle'} size={17} color={syncFailures > 0 || syncConflicts.length > 0 ? colors.error : colors.accent} />
                  <Text style={[styles.resultText, (syncFailures > 0 || syncConflicts.length > 0) && styles.resultTextError]}>{syncResult}</Text>
                </View>
                {syncFailureItems.length > 0 && (
                  <View style={styles.failureList}>
                    <View style={styles.failureHeader}>
                      <Text style={styles.failureTitle}>失败文件</Text>
                      <Pressable onPress={() => void handleStartSync(syncFailureItems.map((item) => item.path))} disabled={syncing} accessibilityLabel="重试全部失败文件">
                        <Text style={styles.retryText}>重试全部</Text>
                      </Pressable>
                    </View>
                    {syncFailureItems.map((failure) => (
                      <View key={failure.path} style={styles.failureRow}>
                        <View style={styles.failureCopy}>
                          <Text style={styles.failurePath} numberOfLines={1}>{failure.path}</Text>
                          <Text style={styles.failureMessage} numberOfLines={2}>{failure.message}</Text>
                        </View>
                        <Pressable onPress={() => void handleStartSync([failure.path])} disabled={syncing} accessibilityLabel={`重试 ${failure.path}`}>
                          <Text style={styles.retryText}>重试</Text>
                        </Pressable>
                      </View>
                    ))}
                  </View>
                )}
                {syncConflicts.length > 0 && (
                  <View style={styles.conflictList}>
                    <Text style={styles.failureTitle}>同步冲突</Text>
                    {syncConflicts.map((conflict) => (
                      <View key={`${conflict.path}-${conflict.remote.sequence}`} style={styles.conflictRow}>
                        <View style={styles.failureCopy}>
                          <Text style={styles.failurePath} numberOfLines={1}>{conflict.path}</Text>
                          <Text style={styles.failureMessage}>本地{conflict.local.kind === 'deleted' ? '已删除' : '已修改'}，服务器{conflict.remote.kind === 'deleted' ? '已删除' : conflict.remote.kind === 'moved' ? '已移动' : '已修改'}</Text>
                        </View>
                        <View style={styles.conflictActions}>
                          <Pressable onPress={() => handleResolveConflict(conflict, 'keep-local')} disabled={syncing} accessibilityLabel={`保留本地 ${conflict.path}`}><Text style={styles.retryText}>本地</Text></Pressable>
                          <Pressable onPress={() => handleResolveConflict(conflict, 'keep-server')} disabled={syncing} accessibilityLabel={`保留服务器 ${conflict.path}`}><Text style={styles.retryText}>服务器</Text></Pressable>
                          <Pressable onPress={() => handleResolveConflict(conflict, 'save-copy')} disabled={syncing} accessibilityLabel={`另存副本 ${conflict.path}`}><Text style={styles.retryText}>副本</Text></Pressable>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}
            <Pressable disabled={syncing} onPress={() => void handleStartSync()} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, syncing && styles.disabled]}>
              {syncing ? <ActivityIndicator color={colors.white} /> : <><Text style={styles.primaryButtonText}>{syncResult ? '再次同步' : '开始同步'}</Text><Ionicons name="cloud-download-outline" size={18} color={colors.white} /></>}
            </Pressable>
          </View>
        )}

        <View style={styles.directoryList}>
          <FlatList
            data={remoteFolders}
            keyExtractor={(folder) => folder.id}
            scrollEnabled={false}
            renderItem={({ item: folder }) => {
              const linked = directories.find((directory) => directory.remoteId === folder.id)
              return (
              <Pressable key={folder.id} onPress={() => handleOpenSync(folder)} style={({ pressed }) => [styles.directoryCard, pressed && styles.pressed]}>
                <View style={styles.folderIcon}><Ionicons name="cloud-download-outline" size={22} color={colors.accent} /></View>
                <View style={styles.directoryInfo}>
                  <Text style={styles.directoryName}>{folder.name}</Text>
                  <Text style={styles.directoryPath}>版本 {folder.revision}{folder.modifiedAt ? ` · ${formatDate(folder.modifiedAt)}` : ''}</Text>
                  {linked ? (
                    <View style={styles.statusLine}>
                      <Ionicons name="checkmark-circle" size={13} color={colors.accent} />
                      <Text style={styles.statusText}>{formatRelative(linked.lastSyncedAt)} · {linked.fileCount ?? 0} 个文件</Text>
                    </View>
                  ) : (
                    <View style={styles.statusLine}>
                      <Text style={styles.statusMuted}>未同步 · 点击开始下载</Text>
                    </View>
                  )}
                </View>
                <View style={styles.folderActions}>
                  <Pressable onPress={(event) => { event.stopPropagation(); openBrowser(folder) }} accessibilityLabel={`浏览 ${folder.name}`}><Ionicons name="search-outline" size={16} color={colors.accent} /></Pressable>
                  <Pressable onPress={(event) => { event.stopPropagation(); setEditingFolder(folder); setEditingFolderName(folder.name) }} accessibilityLabel={`重命名 ${folder.name}`}><Ionicons name="pencil-outline" size={16} color={colors.accent} /></Pressable>
                  <Pressable onPress={(event) => { event.stopPropagation(); void handleDeleteFolder(folder) }} disabled={deletingFolderId === folder.id} accessibilityLabel={`删除 ${folder.name}`}><Ionicons name="trash-outline" size={16} color={colors.error} /></Pressable>
                </View>
              </Pressable>
              )
            }}
          />
        </View>
        {remoteFolders.length === 0 && (
          <View style={styles.emptyInline}>
            <Text style={styles.emptyText}>服务器上还没有目录，点右上角 + 新建一个。</Text>
          </View>
        )}

        {editingFolder && (
          <View style={styles.addPanel}>
            <View style={styles.panelHeader}><Text style={styles.panelTitle}>重命名「{editingFolder.name}」</Text><Pressable onPress={() => setEditingFolder(null)} accessibilityLabel="取消重命名"><Ionicons name="close" size={18} color={colors.muted} /></Pressable></View>
            <TextInput value={editingFolderName} onChangeText={setEditingFolderName} style={styles.input} placeholder="新的目录名称" placeholderTextColor={colors.muted} />
            <Pressable disabled={busy} onPress={() => void handleRenameFolder()} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, busy && styles.disabled]}><Text style={styles.primaryButtonText}>保存名称</Text><Ionicons name="checkmark" size={18} color={colors.white} /></Pressable>
          </View>
        )}

        <View style={styles.sectionHeader}>
          <View><Text style={styles.sectionTitle}>已同步目录</Text><Text style={styles.sectionHint}>手机上的离线副本</Text></View>
        </View>

        {directories.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIcon}><Ionicons name="folder-open-outline" size={29} color={colors.accent} /></View>
            <Text style={styles.emptyTitle}>还没有同步目录</Text>
            <Text style={styles.emptyText}>在上方选择一个服务器目录，文件会下载到手机的 SyncNest 文件夹。</Text>
          </View>
        ) : (
          <View style={styles.directoryList}>
            <FlatList
              data={directories}
              keyExtractor={(directory) => directory.id}
              scrollEnabled={false}
              renderItem={({ item: directory }) => {
                const expanded = expandedDirectory === directory.id
                const files = filesByDirectory[directory.id]
                return (
                <View key={directory.id} style={styles.syncedCard}>
                  <View style={styles.syncedHeader}>
                    <Pressable onPress={() => handleToggleFiles(directory)} style={({ pressed }) => [styles.cardInfoButton, pressed && styles.pressed]}>
                      <View style={styles.folderIcon}><Ionicons name="folder-open-outline" size={22} color={colors.accent} /></View>
                      <View style={styles.directoryInfo}>
                        <Text style={styles.directoryName}>{directory.name}</Text>
                        <Text style={styles.directoryPath} numberOfLines={1}>{directory.localPath}</Text>
                        <View style={styles.statusLine}>
                          <View style={styles.syncedDot} />
                          <Text style={styles.statusText}>{formatRelative(directory.lastSyncedAt)}{typeof directory.fileCount === 'number' ? ` · ${directory.fileCount} 个文件` : ''}</Text>
                        </View>
                      </View>
                      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={17} color={colors.muted} />
                    </Pressable>
                    <Pressable onPress={() => handleResync(directory)} disabled={syncing} hitSlop={8} accessibilityLabel={`重新同步 ${directory.name}`} style={({ pressed }) => [styles.cardAction, pressed && styles.pressed, syncing && styles.disabled]}>
                      <Ionicons name="refresh" size={17} color={colors.accent} />
                    </Pressable>
                  </View>
                  {expanded && (
                    <View style={styles.filePanel}>
                      <Text style={styles.filePanelTitle}>本机文件{files ? ` · ${files.length}` : ''}</Text>
                      {files && files.some((file) => file.exists && file.contentHash) && <Pressable onPress={() => void handleUploadDirectory(directory, files)} disabled={Boolean(uploadingFile)} style={styles.uploadAllButton}><Ionicons name="cloud-upload-outline" size={15} color={colors.accent} /><Text style={styles.retryText}>上传本地文件</Text></Pressable>}
                      {loadingFiles === directory.id && <ActivityIndicator color={colors.accent} style={styles.fileLoading} />}
                      {loadingFiles !== directory.id && files && files.length === 0 && <Text style={styles.fileEmpty}>同步索引里还没有文件。</Text>}
                      <FlatList
                        data={files?.slice(0, 200) ?? []}
                        keyExtractor={(file) => file.relativePath}
                        scrollEnabled={false}
                        renderItem={({ item: file }) => (
                          <View style={styles.fileRow}>
                            <Ionicons name={file.exists ? 'document-outline' : 'alert-circle-outline'} size={15} color={file.exists ? colors.accent : colors.error} />
                            <View style={styles.fileInfo}>
                              <Text style={styles.fileName} numberOfLines={1}>{file.relativePath}</Text>
                              <Text style={styles.fileUri} numberOfLines={1} selectable>{file.fileUri}</Text>
                            </View>
                            <Text style={styles.fileSize}>{formatBytes(file.size)}</Text>
                            {file.exists && file.contentHash && <Pressable onPress={() => void handleUploadFile(directory, file)} disabled={Boolean(uploadingFile)} accessibilityLabel={`上传 ${file.relativePath}`}><Ionicons name="cloud-upload-outline" size={15} color={colors.accent} /></Pressable>}
                          </View>
                        )}
                      />
                      {files && files.length > 200 && <Text style={styles.fileEmpty}>仅显示前 200 个文件</Text>}
                      <View style={styles.storageBox}>
                        <Text style={styles.storageTitle}>存储位置</Text>
                        <Text style={styles.storageLabel}>目录</Text>
                        <Text style={styles.storagePath} numberOfLines={3} selectable>{directory.localUri ?? safeLocalFolderUri(directory.name, storageScope)}</Text>
                        <Text style={styles.storageLabel}>同步索引</Text>
                        <Text style={styles.storagePath} numberOfLines={2} selectable>{safeSyncIndexUri(directory.remoteId, storageScope)}</Text>
                      </View>
                    </View>
                  )}
                </View>
                )
              }}
            />
          </View>
        )}

        <Text style={styles.footerText}>
          {Platform.OS === 'ios'
            ? `文件保存在「文件」App › 我的 iPhone › SyncNest\n${syncTarget ? displayPath(syncName || syncTarget.name) : '选择目录后开始下载'}`
            : '文件保存在应用专属存储的 SyncNest 目录中'}
        </Text>
        </>
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

const colors = {
  accent: '#2F8F6B',
  accentDark: '#1F6B4F',
  ink: '#13251D',
  muted: '#6B7A73',
  line: '#E3EAE6',
  panel: '#FFFFFF',
  white: '#FFFFFF',
  error: '#B3453A',
  background: '#F6F8F7',
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { backgroundColor: colors.background, flex: 1 },
  center: { alignItems: 'center', backgroundColor: colors.background, flex: 1, justifyContent: 'center' },
  loadingText: { color: colors.muted, fontSize: 14, marginTop: 12 },
  loginContainer: { flexGrow: 1, justifyContent: 'center', padding: 26 },
  container: { padding: 22, paddingBottom: 44 },
  brandMark: { alignItems: 'center', alignSelf: 'flex-start', borderRadius: 17, backgroundColor: '#DDF0E8', height: 54, justifyContent: 'center', width: 54 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.2 },
  title: { color: colors.ink, fontSize: 32, fontWeight: '800', lineHeight: 39, marginTop: 13, maxWidth: 330 },
  subtitle: { color: colors.muted, fontSize: 15, lineHeight: 23, marginTop: 14, maxWidth: 330 },
  formBlock: { marginTop: 35 },
  label: { color: colors.ink, fontSize: 13, fontWeight: '700', marginBottom: 8, marginTop: 17 },
  input: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 12, borderWidth: 1, color: colors.ink, fontSize: 15, minHeight: 50, paddingHorizontal: 15 },
  errorText: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 14 },
  primaryButton: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 12, flexDirection: 'row', gap: 9, justifyContent: 'center', marginTop: 22, minHeight: 52, paddingHorizontal: 18 },
  primaryButtonText: { color: colors.white, fontSize: 15, fontWeight: '800' },
  pressed: { opacity: 0.82 },
  disabled: { opacity: 0.55 },
  footerText: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 28, textAlign: 'center' },
  header: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingTop: 12 },
  pageTitle: { color: colors.ink, fontSize: 30, fontWeight: '800', marginTop: 7 },
  avatar: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 20, height: 40, justifyContent: 'center', width: 40 },
  avatarText: { color: colors.white, fontSize: 16, fontWeight: '800' },
  profileLine: { alignItems: 'center', flexDirection: 'row', marginTop: 12 },
  onlineDot: { backgroundColor: '#42A67A', borderRadius: 4, height: 8, marginRight: 7, width: 8 },
  offlineDot: { backgroundColor: colors.error },
  checkingDot: { backgroundColor: '#C49A3A' },
  profileText: { color: colors.muted, fontSize: 13 },
  serverText: { color: colors.muted, flex: 1, fontSize: 12, marginLeft: 10, textAlign: 'right' },
  navBar: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 12, borderWidth: 1, flexDirection: 'row', gap: 7, marginTop: 16, padding: 5 },
  navButton: { alignItems: 'center', borderRadius: 8, flex: 1, flexDirection: 'row', gap: 5, justifyContent: 'center', minHeight: 36 },
  navButtonActive: { backgroundColor: colors.accent },
  navButtonText: { color: colors.accentDark, fontSize: 12, fontWeight: '700' },
  navButtonTextActive: { color: colors.white },
  featurePanel: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 16, borderWidth: 1, marginTop: 20, padding: 17 },
  featureHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  transferActive: { alignItems: 'center', backgroundColor: '#F1F7F4', borderRadius: 10, flexDirection: 'row', gap: 8, marginTop: 15, padding: 12 },
  transferActiveText: { color: colors.accentDark, flex: 1, fontSize: 12 },
  transferRow: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: 1, flexDirection: 'row', gap: 9, paddingVertical: 12 },
  secondaryButton: { alignItems: 'center', borderColor: '#F1D7D3', borderRadius: 10, borderWidth: 1, flexDirection: 'row', gap: 7, justifyContent: 'center', marginTop: 15, minHeight: 42, paddingHorizontal: 12 },
  secondaryButtonTextDanger: { color: colors.error, fontSize: 12, fontWeight: '800' },
  settingsValue: { color: colors.muted, fontSize: 13, marginTop: 7 },
  settingsMessage: { color: colors.accentDark, fontSize: 12, lineHeight: 18, marginTop: 12 },
  settingsDivider: { backgroundColor: colors.line, height: 1, marginVertical: 22 },
  settingRow: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: 1, flexDirection: 'row', gap: 10, paddingVertical: 12 },
  intervalChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  intervalChoice: { backgroundColor: '#F6F8F7', borderColor: colors.line, borderRadius: 9, borderWidth: 1, minHeight: 36, paddingHorizontal: 10, justifyContent: 'center' },
  intervalChoiceActive: { backgroundColor: '#E9F4EF', borderColor: colors.accent },
  intervalChoiceText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  intervalChoiceTextActive: { color: colors.accentDark },
  deviceRow: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: 1, flexDirection: 'row', gap: 8, paddingVertical: 12 },
  breadcrumbs: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 16 },
  breadcrumbText: { color: colors.accentDark, fontSize: 12, fontWeight: '700' },
  browserTools: { alignItems: 'center', flexDirection: 'row', gap: 7, marginTop: 10 },
  browserNameInput: { flex: 1, minHeight: 42 },
  browserFolderChoice: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: 1, flexDirection: 'row', gap: 10, paddingVertical: 13 },
  smallAction: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 9, flexDirection: 'row', gap: 4, minHeight: 42, paddingHorizontal: 10 },
  smallActionText: { color: colors.white, fontSize: 12, fontWeight: '800' },
  sortButton: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 9, flexDirection: 'row', gap: 4, minHeight: 42, paddingHorizontal: 10 },
  sortButtonText: { color: colors.accentDark, fontSize: 11, fontWeight: '800' },
  remoteEntryRow: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: 1, flexDirection: 'row', gap: 12, paddingVertical: 12 },
  remoteEntryMain: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 9, minWidth: 0 },
  inlineEdit: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 12 },
  summary: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 16, flexDirection: 'row', marginTop: 24, minHeight: 96, paddingHorizontal: 20 },
  summaryLabel: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  summaryValue: { color: colors.ink, fontSize: 27, fontWeight: '800', marginTop: 5 },
  summaryDivider: { backgroundColor: '#C9DFD4', height: 42, marginHorizontal: 28, width: 1 },
  summaryIcon: { alignItems: 'flex-end', flex: 1 },
  notice: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 10, flexDirection: 'row', gap: 8, marginTop: 16, padding: 12 },
  noticeText: { color: colors.accentDark, flex: 1, fontSize: 13, lineHeight: 18 },
  sectionHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', marginTop: 32 },
  sectionTitle: { color: colors.ink, fontSize: 20, fontWeight: '800' },
  sectionHint: { color: colors.muted, fontSize: 12, marginTop: 5 },
  addButton: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 12, height: 42, justifyContent: 'center', width: 42 },
  addPanel: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 16, borderWidth: 1, marginTop: 17, padding: 17 },
  panelHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  panelTitle: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: '800' },
  pathHint: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 10 },
  progressBlock: { marginTop: 16 },
  progressTrack: { backgroundColor: '#E3EFE9', borderRadius: 4, flexDirection: 'row', height: 8, overflow: 'hidden' },
  progressFill: { backgroundColor: colors.accent, borderRadius: 4 },
  progressText: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 9 },
  resultBox: { alignItems: 'flex-start', backgroundColor: '#F1F7F4', borderRadius: 10, flexDirection: 'row', gap: 7, marginTop: 16, padding: 12 },
  resultText: { color: colors.accentDark, flex: 1, fontSize: 12, lineHeight: 18 },
  resultTextError: { color: colors.error },
  failureList: { backgroundColor: '#FFF8F7', borderColor: '#F1D7D3', borderRadius: 10, borderWidth: 1, marginTop: 10, padding: 11 },
  failureHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  failureTitle: { color: colors.error, fontSize: 12, fontWeight: '800' },
  failureRow: { alignItems: 'center', borderTopColor: '#F1D7D3', borderTopWidth: 1, flexDirection: 'row', gap: 8, marginTop: 9, paddingTop: 9 },
  failureCopy: { flex: 1, minWidth: 0 },
  failurePath: { color: colors.ink, fontSize: 11, fontWeight: '700' },
  failureMessage: { color: colors.error, fontSize: 10, lineHeight: 15, marginTop: 3 },
  conflictList: { backgroundColor: '#FFF8F7', borderColor: '#F1D7D3', borderRadius: 10, borderWidth: 1, marginTop: 10, padding: 11 },
  conflictRow: { borderTopColor: '#F1D7D3', borderTopWidth: 1, marginTop: 9, paddingTop: 9 },
  conflictActions: { alignItems: 'center', flexDirection: 'row', gap: 14, marginTop: 8 },
  retryText: { color: colors.accentDark, fontSize: 12, fontWeight: '800' },
  directoryList: { gap: 12, marginTop: 18 },
  folderActions: { alignItems: 'center', flexDirection: 'row', gap: 10, marginLeft: 8 },
  directoryCard: { alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 15, borderWidth: 1, flexDirection: 'row', minHeight: 86, padding: 15 },
  folderIcon: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 13, height: 48, justifyContent: 'center', marginRight: 13, width: 48 },
  directoryInfo: { flex: 1, minWidth: 0 },
  directoryName: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  directoryPath: { color: colors.muted, fontSize: 12, marginTop: 5 },
  statusLine: { alignItems: 'center', flexDirection: 'row', gap: 5, marginTop: 8 },
  statusText: { color: colors.accent, fontSize: 11, fontWeight: '700' },
  statusMuted: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  syncedDot: { backgroundColor: '#42A67A', borderRadius: 3, height: 6, width: 6 },
  cardAction: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 10, height: 34, justifyContent: 'center', marginLeft: 8, width: 34 },
  syncedCard: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 15, borderWidth: 1, padding: 15 },
  syncedHeader: { alignItems: 'center', flexDirection: 'row' },
  cardInfoButton: { alignItems: 'center', flex: 1, flexDirection: 'row', minWidth: 0 },
  filePanel: { borderTopColor: colors.line, borderTopWidth: 1, marginTop: 13, paddingTop: 13 },
  filePanelTitle: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  uploadAllButton: { alignItems: 'center', alignSelf: 'flex-start', flexDirection: 'row', gap: 6, marginTop: 10 },
  fileLoading: { marginTop: 12 },
  fileEmpty: { color: colors.muted, fontSize: 12, marginTop: 10 },
  fileRow: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 11 },
  fileInfo: { flex: 1, minWidth: 0 },
  fileName: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  fileUri: { color: colors.muted, fontSize: 10, marginTop: 3 },
  fileSize: { color: colors.muted, fontSize: 11, marginLeft: 4 },
  storageBox: { backgroundColor: '#F6F8F7', borderRadius: 10, marginTop: 14, padding: 11 },
  storageTitle: { color: colors.ink, fontSize: 12, fontWeight: '800', marginBottom: 4 },
  storageLabel: { color: colors.muted, fontSize: 10, fontWeight: '700', marginTop: 7 },
  storagePath: { color: colors.accentDark, fontSize: 10, lineHeight: 15, marginTop: 3 },
  emptyInline: { backgroundColor: '#F1F7F4', borderRadius: 12, marginTop: 18, padding: 16 },
  emptyState: { alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 16, borderWidth: 1, marginTop: 18, padding: 30 },
  emptyIcon: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 17, height: 58, justifyContent: 'center', width: 58 },
  emptyTitle: { color: colors.ink, fontSize: 17, fontWeight: '800', marginTop: 17 },
  emptyText: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 8, maxWidth: 300, textAlign: 'center' },
})
