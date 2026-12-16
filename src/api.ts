import type { RemoteEntry, RemoteFolder, Session, User } from './types'

export type SyncNestApiOptions = {
  baseUrl: string
  accessToken?: string
}

type JsonRecord = Record<string, unknown>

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
    name,
    relativePath: parentPath ? `${parentPath}/${name}` : name,
    kind: entry.kind === 'directory' ? 'directory' : 'file',
    size: Number(entry.size ?? 0),
    revision: String(entry.revision ?? '0'),
    contentHash: typeof entry.contentHash === 'string' ? entry.contentHash : undefined,
    modifiedAt: typeof entry.modifiedAt === 'string' ? entry.modifiedAt : undefined,
  }
}

export class SyncNestApi {
  private readonly baseUrl: string
  private accessToken?: string

  constructor(options: SyncNestApiOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl)
    this.accessToken = options.accessToken
  }

  setAccessToken(accessToken?: string): void {
    this.accessToken = accessToken
  }

  async login(username: string, password: string): Promise<Session> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopAuthService/Login',
      { username, password },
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

  async listFolders(): Promise<RemoteFolder[]> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DirectoryService/ListFolders',
      { pageSize: 100 },
    )
    return Array.isArray(response.folders) ? response.folders.map(asFolder) : []
  }

  async listDirectory(folderId: string, relativePath = ''): Promise<RemoteEntry[]> {
    const response = await this.call<JsonRecord>(
      'syncnest.desktop.v1.DesktopService/ListDirectory',
      { folderId, relativePath },
    )
    return Array.isArray(response.entries)
      ? response.entries.map((entry) => asEntry(entry, relativePath))
      : []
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

  private async call<T>(procedure: string, body: JsonRecord): Promise<T> {
    const response = await fetch(`${this.baseUrl}/${procedure}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    })

    const text = await response.text()
    let payload: JsonRecord = {}
    if (text) {
      try {
        payload = JSON.parse(text) as JsonRecord
      } catch {
        throw new Error(`服务器返回了无法解析的响应 (${response.status})`)
      }
    }
    if (!response.ok) {
      const message = typeof payload.message === 'string' ? payload.message : `请求失败 (${response.status})`
      throw new Error(message)
    }
    return payload as T
  }
}
