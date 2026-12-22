export type User = {
  id: string
  username: string
  displayName: string
  role: string
}

export type Session = {
  user: User
  accessToken: string
  refreshToken: string
  serverUrl?: string
}

export type RemoteFolder = {
  id: string
  name: string
  revision: string
  modifiedAt?: string
}

export type RemoteEntryKind = 'file' | 'directory'

export type RemoteEntry = {
  id: string
  parentId?: string
  name: string
  relativePath: string
  kind: RemoteEntryKind
  size: number
  revision: string
  mediaType?: string
  contentHash?: string
  modifiedAt?: string
}

export type LinkedDirectory = {
  id: string
  remoteId: string
  name: string
  localPath: string
  localUri?: string
  createdAt: string
  lastSyncedAt?: string
  fileCount?: number
  totalBytes?: number
}

export type SyncIndexEntry = {
  entryId: string
  parentId?: string
  revision: string
  size: number
  contentHash?: string
}

export type SyncIndex = {
  folderId: string
  folderName: string
  lastSyncedAt?: string
  changeCursor?: number
  entries: Record<string, SyncIndexEntry>
}

export type EntryChange = {
  sequence: number
  entryId: string
  relativePath: string
  kind: 'created' | 'updated' | 'moved' | 'deleted' | string
  entryKind: RemoteEntryKind
  revision: string
  changedAt?: string
  previousRelativePath?: string
}

export type SyncPhase = 'scanning' | 'incremental' | 'downloading' | 'done'

export type SyncProgress = {
  phase: SyncPhase
  totalFiles: number
  completedFiles: number
  downloadedFiles: number
  skippedFiles: number
  currentPath?: string
  currentFileBytesDownloaded?: number
  currentFileBytesTotal?: number
  attempt?: number
}

export type SyncFailure = {
  path: string
  message: string
}

export type SyncedFile = {
  relativePath: string
  fileUri: string
  size: number
  exists: boolean
  entryId?: string
  parentId?: string
  revision?: string
  contentHash?: string
}

export type TransferRecord = {
  id: string
  direction: 'upload' | 'download'
  name: string
  path: string
  size: number
  state: 'success' | 'error'
  detail: string
  startedAt: string
  finishedAt: string
}

export type BackgroundSyncSettings = {
  enabled: boolean
  intervalMinutes: number
  wifiOnly: boolean
  chargingOnly: boolean
}

export type DeviceSession = {
  id: string
  deviceName: string
  platform: string
  appVersion: string
  createdAt: string
  lastSeenAt: string
  expiresAt: string
  current: boolean
}

export type SyncResult = {
  index: SyncIndex
  downloadedFiles: number
  skippedFiles: number
  deletedFiles: number
  totalBytes: number
  failures: SyncFailure[]
}
