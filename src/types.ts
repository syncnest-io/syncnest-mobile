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

export type LinkedDirectory = {
  id: string
  remoteId: string
  name: string
  localPath: string
  createdAt: string
}
