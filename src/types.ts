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
  name: string
  relativePath: string
  kind: RemoteEntryKind
  size: number
  revision: string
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
  revision: string
  size: number
  contentHash?: string
}

export type SyncIndex = {
  folderId: string
  folderName: string
  lastSyncedAt?: string
  entries: Record<string, SyncIndexEntry>
}

export type SyncPhase = 'scanning' | 'downloading' | 'done'

export type SyncProgress = {
  phase: SyncPhase
  totalFiles: number
  completedFiles: number
  downloadedFiles: number
  skippedFiles: number
  currentPath?: string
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
}

export type SyncResult = {
  index: SyncIndex
  downloadedFiles: number
  skippedFiles: number
  deletedFiles: number
  totalBytes: number
  failures: SyncFailure[]
}
