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
  modifiedAt?: number
}

export type SyncIndex = {
  folderId: string
  folderName: string
  lastSyncedAt?: string
  /** uint64 sequence encoded as a decimal string to avoid JS precision loss. */
  changeCursor?: string
  localRootModifiedAt?: number
  entries: Record<string, SyncIndexEntry>
}

export type EntryChange = {
  sequence: string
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

export type LocalChangeKind = 'created' | 'updated' | 'deleted'

export type LocalChange = {
  kind: LocalChangeKind
  relativePath: string
  fileUri?: string
  size: number
  contentHash?: string
  modifiedAt?: number
  baseline?: SyncIndexEntry
}

export type ConflictResolution = 'keep-local' | 'keep-server' | 'save-copy'

export type SyncConflict = {
  path: string
  local: LocalChange
  remote: EntryChange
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
  localContentHash?: string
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
  conflictPaths?: string[]
}

export type UploadQueueState = 'queued' | 'running' | 'paused' | 'canceled' | 'completed' | 'error'

export type UploadQueueItem = {
  id: string
  folderId: string
  folderName: string
  fileUri: string
  relativePath: string
  size: number
  contentHash: string
  parentId?: string
  entryId?: string
  revision?: string
  expectedContentHash?: string
  state: UploadQueueState
  error?: string
  createdAt: string
  updatedAt: string
}

export type SyncJournalPhase = 'prepare' | 'executing' | 'commit'

export type SyncJournal = {
  folderId: string
  folderName: string
  operationId: string
  phase: SyncJournalPhase
  operation: 'download' | 'upload' | 'delete' | 'move'
  path: string
  tempPath?: string
  startedAt: string
  updatedAt: string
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
  uploadedFiles: number
  skippedFiles: number
  deletedFiles: number
  localDeletedFiles: number
  totalBytes: number
  failures: SyncFailure[]
  conflicts: SyncConflict[]
}
