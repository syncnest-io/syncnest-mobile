import type { DeviceSession, EntryChange, RemoteEntry, RemoteFolder, Session, User } from './types'
import * as FileSystem from 'expo-file-system'
import { Platform } from 'react-native'

export type SyncNestApiOptions = {
  baseUrl: string
  accessToken?: string
  refreshToken?: string
  onSessionRefreshed?: (tokens: SessionTokens) => void | Promise<void>
  onSessionExpired?: () => void | Promise<void>
}

export type SessionTokens = Pick<Session, 'accessToken' | 'refreshToken'>

type JsonRecord = Record<string, unknown>
const API_REQUEST_TIMEOUT_MS = 15_000

export class ApiRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
  }
}

export function isUnsupportedApiError(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === 404 || error.status === 501)
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/$/, '')
}

function absoluteUrl(baseUrl: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url
  return `${baseUrl}${url.startsWith('/') ? '' : '/'}${url}`
}

function asUser(value: unknown): User {
  const user = (value ?? {}) as JsonRecord
  return {
    id: String(user.id ?? ''),
    username: String(user.username ?? ''),
    displayName: String(user.displayName ?? user.username ?? ''),
    role: String(user.role ?? ''),
  }
}

function asFolder(value: unknown): RemoteFolder {
  const folder = (value ?? {}) as JsonRecord
  return {
    id: String(folder.id ?? ''),
    name: String(folder.name ?? ''),
    revision: String(folder.revision ?? '0'),
    modifiedAt: typeof folder.modifiedAt === 'string' ? folder.modifiedAt : undefined,
  }
}

function asEntry(value: unknown, parentPath: string): RemoteEntry {
  const entry = (value ?? {}) as JsonRecord
  const name = String(entry.name ?? '')
  return {
    id: String(entry.id ?? ''),
    parentId: typeof entry.parentId === 'string' ? entry.parentId : undefined,
    name,
    relativePath: parentPath ? `${parentPath}/${name}` : name,
    kind: entry.kind === 'directory' ? 'directory' : 'file',
    size: Number(entry.size ?? 0),
    revision: String(entry.revision ?? '0'),
    mediaType: typeof entry.mediaType === 'string' ? entry.mediaType : undefined,
    contentHash: typeof entry.contentHash === 'string' ? entry.contentHash : undefined,
    modifiedAt: typeof entry.modifiedAt === 'string' ? entry.modifiedAt : undefined,
  }
}

export class SyncNestApi {
  private readonly baseUrl: string
  private accessToken?: string
  private refreshToken?: string
  private readonly onSessionRefreshed?: (tokens: SessionTokens) => void | Promise<void>
  private readonly onSessionExpired?: () => void | Promise<void>
  private refreshPromise: Promise<SessionTokens> | null = null

  constructor(options: SyncNestApiOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.accessToken = options.accessToken
    this.refreshToken = options.refreshToken
    this.onSessionRefreshed = options.onSessionRefreshed
    this.onSessionExpired = options.onSessionExpired
  }

  setAccessToken(accessToken?: string): void {
    this.accessToken = accessToken
  }

  getAccessToken(): string | undefined {
    return this.accessToken
  }

  async refreshSession(): Promise<SessionTokens> {
    if (this.refreshPromise) return this.refreshPromise
    if (!this.refreshToken) throw new Error('登录已过期，请重新登录')

    const refreshToken = this.refreshToken
    this.refreshPromise = this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/RefreshToken',
      { refreshToken },
      false,
    ).then(async (response) => {
      const tokens = {
        accessToken: String(response.accessToken ?? ''),
        refreshToken: String(response.refreshToken ?? ''),
      }
      if (!tokens.accessToken || !tokens.refreshToken) {
        throw new Error('服务器未返回有效的刷新令牌')
      }
      this.accessToken = tokens.accessToken
      this.refreshToken = tokens.refreshToken
      await this.onSessionRefreshed?.(tokens)
      return tokens
    }).catch(async (error) => {
      if (error instanceof ApiRequestError && error.status === 401) {
        await this.onSessionExpired?.()
        throw new Error('登录已过期，请重新登录')
      }
      throw error
    }).finally(() => {
      this.refreshPromise = null
    })

    return this.refreshPromise
  }

  async login(username: string, password: string): Promise<Session> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/Login',
      {
        username,
        password,
        deviceName: 'SyncNest Mobile',
        platform: Platform.OS,
        appVersion: '0.1.0',
      },
    )
    const accessToken = String(response.accessToken ?? '')
    const refreshToken = String(response.refreshToken ?? '')
    if (!accessToken || !refreshToken) throw new Error('服务器未返回有效的登录令牌')
    return { user: asUser(response.user), accessToken, refreshToken, serverUrl: this.baseUrl }
  }

  async currentUser(): Promise<User> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/GetCurrentUser',
      {},
    )
    return asUser(response.user)
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<Session> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/ChangePassword',
      { currentPassword, newPassword },
    )
    const accessToken = String(response.accessToken ?? '')
    const refreshToken = String(response.refreshToken ?? '')
    if (!accessToken || !refreshToken) throw new Error('服务器未返回有效的登录令牌')
    return { user: asUser(response.user), accessToken, refreshToken, serverUrl: this.baseUrl }
  }

  async listSessions(): Promise<DeviceSession[]> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/ListSessions',
      {},
    )
    return Array.isArray(response.sessions)
      ? response.sessions.map((value) => {
          const item = (value ?? {}) as JsonRecord
          return {
            id: String(item.id ?? ''),
            deviceName: String(item.deviceName ?? ''),
            platform: String(item.platform ?? ''),
            appVersion: String(item.appVersion ?? ''),
            createdAt: String(item.createdAt ?? ''),
            lastSeenAt: String(item.lastSeenAt ?? ''),
            expiresAt: String(item.expiresAt ?? ''),
            current: item.current === true,
          }
        })
      : []
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.call('syncnest.desktop.v1.DesktopAuthService/RevokeSession', { sessionId })
  }

  async revokeOtherSessions(): Promise<SessionTokens> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/RevokeOtherSessions',
      {},
    )
    const accessToken = String(response.accessToken ?? '')
    const refreshToken = String(response.refreshToken ?? '')
    if (!accessToken || !refreshToken) throw new Error('服务器未返回有效的登录令牌')
    this.accessToken = accessToken
    this.refreshToken = refreshToken
    await this.onSessionRefreshed?.({ accessToken, refreshToken })
    return { accessToken, refreshToken }
  }

  async logout(refreshToken = this.refreshToken): Promise<void> {
    await this.call('syncnest.desktop.v1.DesktopAuthService/Logout', { refreshToken: refreshToken ?? '' })
  }

  async ping(): Promise<{ serverName: string; serverVersion: string; serverTime?: string }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/Ping',
      { clientVersion: 'syncnest-mobile/0.1.0' },
    )
    return {
      serverName: String(response.serviceName ?? ''),
      serverVersion: String(response.serverVersion ?? ''),
      serverTime: typeof response.serverTime === 'string' ? response.serverTime : undefined,
    }
  }

  async listFolders(): Promise<RemoteFolder[]> {
    const folders: RemoteFolder[] = []
    let pageToken = ''
    for (let page = 0; page < 10_000; page += 1) {
      const pageResult = await this.listFoldersPage(pageToken)
      folders.push(...pageResult.folders)
      if (!pageResult.nextPageToken || !pageResult.hasMore || pageResult.nextPageToken === pageToken) break
      pageToken = pageResult.nextPageToken
    }
    return folders
  }

  async listFoldersPage(pageToken = ''): Promise<{ folders: RemoteFolder[]; nextPageToken?: string; hasMore: boolean }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DirectoryService/ListFolders',
      { pageSize: 100, ...(pageToken ? { pageToken } : {}) },
    )
    const nextPageToken = String(response.nextPageToken ?? response.next_page_token ?? '') || undefined
    return {
      folders: Array.isArray(response.folders) ? response.folders.map(asFolder) : [],
      nextPageToken,
      hasMore: response.hasMore !== false && response.has_more !== false,
    }
  }

  async listDirectory(folderId: string, relativePath = ''): Promise<RemoteEntry[]> {
    const entries: RemoteEntry[] = []
    let pageToken = ''
    for (let page = 0; page < 10_000; page += 1) {
      const pageResult = await this.listDirectoryPage(folderId, relativePath, pageToken)
      entries.push(...pageResult.entries)
      if (!pageResult.nextPageToken || !pageResult.hasMore || pageResult.nextPageToken === pageToken) break
      pageToken = pageResult.nextPageToken
    }
    return entries
  }

  async listDirectoryPage(folderId: string, relativePath = '', pageToken = ''): Promise<{
    entries: RemoteEntry[]
    nextPageToken?: string
    hasMore: boolean
  }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/ListDirectory',
      { folderId, relativePath, pageSize: 200, ...(pageToken ? { pageToken } : {}) },
    )
    const nextPageToken = String(response.nextPageToken ?? response.next_page_token ?? '') || undefined
    return {
      entries: Array.isArray(response.entries) ? response.entries.map((entry) => asEntry(entry, relativePath)) : [],
      nextPageToken,
      hasMore: response.hasMore !== false && response.has_more !== false,
    }
  }

  async getEntryChangeCursor(folderId: string): Promise<string> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/GetEntryChangeCursor',
      { folderId },
    )
    return String(response.sequence ?? '0')
  }

  async listEntryChanges(folderId: string, afterSequence: string, pageSize = 200): Promise<{
    changes: EntryChange[]
    nextSequence: string
    hasMore: boolean
  }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/ListEntryChanges',
      { folderId, afterSequence, pageSize },
    )
    const changes = Array.isArray(response.changes)
      ? response.changes.map((value) => {
          const change = (value ?? {}) as JsonRecord
          return {
            sequence: String(change.sequence ?? '0'),
            entryId: String(change.entryId ?? change.entry_id ?? ''),
            relativePath: String(change.relativePath ?? change.relative_path ?? ''),
            kind: String(change.kind ?? ''),
            entryKind: change.entryKind === 'directory' || change.entry_kind === 'directory' ? 'directory' : 'file',
            revision: String(change.revision ?? '0'),
            changedAt: typeof change.changedAt === 'string' ? change.changedAt : undefined,
            previousRelativePath: typeof change.previousRelativePath === 'string'
              ? change.previousRelativePath
              : typeof change.previous_relative_path === 'string'
                ? change.previous_relative_path
                : undefined,
          } satisfies EntryChange
        })
      : []
    return {
      changes,
      nextSequence: String(response.nextSequence ?? response.next_sequence ?? afterSequence),
      hasMore: response.hasMore === true || response.has_more === true,
    }
  }

  async prepareDownload(
    folderId: string,
    relativePath: string,
  ): Promise<{ entry: RemoteEntry; downloadUrl: string }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/PrepareDownload',
      { folderId, relativePath },
    )
    const downloadUrl = String(response.downloadUrl ?? '')
    if (!downloadUrl) throw new Error('服务器未返回下载地址')
    const parentPath = relativePath.split('/').slice(0, -1).join('/')
    return {
      entry: asEntry(response.entry, parentPath),
      downloadUrl: absoluteUrl(this.baseUrl, downloadUrl),
    }
  }

  async addFolder(name: string): Promise<RemoteFolder> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/AddFolder',
      { name, modifiedAt: new Date().toISOString() },
    )
    return asFolder(response.folder)
  }

  async renameFolder(folderId: string, name: string, expectedRevision: string): Promise<RemoteFolder> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DirectoryService/RenameFolder',
      { folderId, name, expectedRevision: Number(expectedRevision) },
    )
    return asFolder(response.folder)
  }

  async deleteFolder(folderId: string, expectedRevision: string): Promise<void> {
    await this.call('syncnest.desktop.v1.DesktopService/DeleteFolder', {
      folderId,
      expectedRevision: Number(expectedRevision),
    })
  }

  async addDirectory(folderId: string, parentId: string | undefined, name: string): Promise<RemoteEntry> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/AddDirectory',
      { folderId, parentId: parentId ?? '', name, modifiedAt: new Date().toISOString() },
    )
    return asEntry(response.entry, '')
  }

  async moveEntry(folderId: string, entryId: string, expectedRevision: string, parentId: string | undefined, name: string): Promise<RemoteEntry> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/MoveEntry',
      {
        folderId,
        entryId,
        expectedRevision: Number(expectedRevision),
        parentId: parentId ?? '',
        name,
      },
    )
    return asEntry(response.entry, '')
  }

  async deleteEntry(folderId: string, entryId: string, expectedRevision: string): Promise<void> {
    await this.call('syncnest.desktop.v1.DesktopService/DeleteEntry', {
      folderId,
      entryId,
      expectedRevision: Number(expectedRevision),
    })
  }

  async prepareUpload(options: {
    folderId: string
    parentId?: string
    name: string
    size: number
    contentHash: string
    mediaType?: string
    modifiedAt?: string
    expectedRevision?: string
    expectedEntryId?: string
    expectedContentHash?: string
  }): Promise<{ uploadId: string; uploadUrl: string; uploadSkipped: boolean; receivedSize: number }> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/PrepareUpload',
      {
        folderId: options.folderId,
        parentId: options.parentId ?? '',
        name: options.name,
        size: options.size,
        contentHash: options.contentHash,
        mediaType: options.mediaType ?? 'application/octet-stream',
        modifiedAt: options.modifiedAt ?? new Date().toISOString(),
        expectedRevision: Number(options.expectedRevision ?? 0),
        expectedEntryId: options.expectedEntryId ?? '',
        expectedContentHash: options.expectedContentHash ?? '',
      },
    )
    return {
      uploadId: String(response.uploadId ?? ''),
      uploadUrl: absoluteUrl(this.baseUrl, String(response.uploadUrl ?? '')),
      uploadSkipped: response.uploadSkipped === true,
      receivedSize: Number(response.receivedSize ?? 0),
    }
  }

  async completeUpload(uploadId: string): Promise<RemoteEntry> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/CompleteUpload',
      { uploadId },
    )
    return asEntry(response.entry, '')
  }

  async abortUpload(uploadId: string): Promise<void> {
    await this.call('syncnest.desktop.v1.DesktopService/AbortUpload', { uploadId })
  }

  async uploadFile(uploadUrl: string, fileUri: string, accessToken: string, size: number, receivedSize = 0): Promise<void> {
    if (receivedSize >= size) return
    if (receivedSize > 0) {
      throw new Error('当前平台暂不支持从本地文件中间位置继续上传')
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const result = await FileSystem.uploadAsync(uploadUrl, fileUri, {
        httpMethod: 'PUT',
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${this.accessToken ?? accessToken}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(size),
        },
      })
      if (result.status >= 200 && result.status < 300) return
      if (result.status === 401 && attempt === 1 && this.refreshToken) {
        await this.refreshSession()
        continue
      }
      throw new Error(`上传失败 (HTTP ${result.status})`)
    }
  }

  private async call<T>(procedure: string, body: JsonRecord, allowRefresh = true): Promise<T> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}/${procedure}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(this.accessToken && !procedure.endsWith('/RefreshToken')
            ? { Authorization: `Bearer ${this.accessToken}` }
            : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('服务器请求超时')
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }

    const text = await response.text()
    let payload: JsonRecord = {}
    if (text) {
      try {
        payload = JSON.parse(text) as JsonRecord
      } catch {
        if (response.ok) throw new Error(`服务器返回了无法解析的响应 (${response.status})`)
      }
    }
    if (!response.ok) {
      const message = typeof payload.message === 'string' ? payload.message : `请求失败 (${response.status})`
      if (allowRefresh && response.status === 401 && this.refreshToken && !procedure.endsWith('/RefreshToken')) {
        await this.refreshSession()
        return this.call<T>(procedure, body, false)
      }
      throw new ApiRequestError(message, response.status)
    }
    return payload as T
  }
}
