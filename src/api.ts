import type { RemoteFolder, Session, User } from './types'

export type SyncNestApiOptions = {
  baseUrl: string
  accessToken?: string
}

type JsonRecord = Record<string, unknown>

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/$/, '')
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
