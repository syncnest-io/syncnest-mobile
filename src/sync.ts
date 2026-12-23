import { Platform } from 'react-native'
import * as FileSystem from 'expo-file-system'
import { File as NativeFile } from 'expo-file-system/next'

import { isUnsupportedApiError } from './api'
import type { SyncNestApi } from './api'
import type { StorageScope } from './storage'
import type {
  EntryChange,
  ConflictResolution,
  LocalChange,
  RemoteEntry,
  RemoteFolder,
  SyncedFile,
  SyncFailure,
  SyncIndex,
  SyncIndexEntry,
  SyncProgress,
  SyncResult,
  SyncConflict,
  SyncJournal,
} from './types'

export const SYNC_ROOT_DISPLAY = 'Documents/SyncNest'
const STATE_DIR_NAME = '.syncnest'

function documentsDirectory(): string {
  const directory = FileSystem.documentDirectory
  if (!directory) throw new Error('当前平台不支持本地文件同步')
  return directory
}

export function sanitizeName(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+$/, '')
    .trim()
  return cleaned || 'SyncNest'
}

export function syncRootUri(scope?: StorageScope): string {
  return `${documentsDirectory()}SyncNest${scope ? `/${sanitizeName(scope)}` : ''}`
}

export function localFolderUri(folderName: string, scope?: StorageScope): string {
  return `${syncRootUri(scope)}/${sanitizeName(folderName)}`
}

export function displayPath(folderName: string): string {
  return `${SYNC_ROOT_DISPLAY}/${sanitizeName(folderName)}`
}

export function syncIndexUri(folderId: string, scope?: StorageScope): string {
  return indexUri(folderId, scope)
}

function indexUri(folderId: string, scope?: StorageScope): string {
  return `${documentsDirectory()}${STATE_DIR_NAME}/index${scope ? `/${sanitizeName(scope)}` : ''}/${sanitizeName(folderId)}.json`
}

export function syncJournalUri(folderId: string, scope?: StorageScope): string {
  return `${documentsDirectory()}${STATE_DIR_NAME}/journal${scope ? `/${sanitizeName(scope)}` : ''}/${sanitizeName(folderId)}.json`
}

async function ensureDir(uri: string): Promise<void> {
  try {
    await FileSystem.makeDirectoryAsync(uri, { intermediates: true })
  } catch {
    // Directory already exists.
  }
}

async function saveSyncJournal(folderId: string, scope: StorageScope | undefined, journal: SyncJournal): Promise<void> {
  const uri = syncJournalUri(folderId, scope)
  await ensureDir(parentUri(uri))
  await FileSystem.writeAsStringAsync(uri, JSON.stringify(journal))
}

async function clearSyncJournal(folderId: string, scope?: StorageScope): Promise<void> {
  await FileSystem.deleteAsync(syncJournalUri(folderId, scope), { idempotent: true })
}

async function recoverSyncJournal(folderId: string, scope?: StorageScope): Promise<void> {
  const uri = syncJournalUri(folderId, scope)
  try {
    const journal = JSON.parse(await FileSystem.readAsStringAsync(uri)) as Partial<SyncJournal>
    if (journal.tempPath) await FileSystem.deleteAsync(journal.tempPath, { idempotent: true })
  } catch {
    // No journal or a partially written journal. The regular scan will repair state.
  }
  await FileSystem.deleteAsync(uri, { idempotent: true })
}

async function beginJournal(
  folderId: string,
  folderName: string,
  scope: StorageScope | undefined,
  operation: SyncJournal['operation'],
  path: string,
  tempPath?: string,
): Promise<SyncJournal> {
  const now = new Date().toISOString()
  const journal: SyncJournal = {
    folderId,
    folderName,
    operationId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    phase: 'prepare',
    operation,
    path,
    tempPath,
    startedAt: now,
    updatedAt: now,
  }
  await saveSyncJournal(folderId, scope, journal)
  journal.phase = 'executing'
  journal.updatedAt = new Date().toISOString()
  await saveSyncJournal(folderId, scope, journal)
  return journal
}

async function commitJournal(folderId: string, scope: StorageScope | undefined, journal: SyncJournal): Promise<void> {
  journal.phase = 'commit'
  journal.updatedAt = new Date().toISOString()
  await saveSyncJournal(folderId, scope, journal)
  await clearSyncJournal(folderId, scope)
}

async function pathExists(uri: string): Promise<boolean> {
  try {
    const info = await FileSystem.getInfoAsync(uri)
    return info.exists
  } catch {
    return false
  }
}

async function localModifiedAt(uri: string): Promise<number | undefined> {
  try {
    const info = await FileSystem.getInfoAsync(uri)
    return info.exists && typeof info.modificationTime === 'number' ? info.modificationTime : undefined
  } catch {
    return undefined
  }
}

function compareCursor(left: string, right: string): number {
  try {
    const a = BigInt(left)
    const b = BigInt(right)
    return a < b ? -1 : a > b ? 1 : 0
  } catch {
    if (left.length !== right.length) return left.length < right.length ? -1 : 1
    return left < right ? -1 : left > right ? 1 : 0
  }
}

function normalizeCursor(value: unknown): string | undefined {
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return String(Math.trunc(value))
  return undefined
}

function parentUri(uri: string): string {
  return uri.slice(0, uri.lastIndexOf('/'))
}

function safeRelativePath(relativePath: string): string {
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0 || segments.some((segment) => segment === '..' || segment === '.')) {
    throw new Error('服务器返回了非法的文件路径')
  }
  return segments.join('/')
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

/** Incremental SHA-256 used with expo-file-system's native file handle. */
class Sha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  private readonly words = new Uint32Array(64)
  private buffer = new Uint8Array(0)
  private bytes = 0

  update(input: Uint8Array): void {
    this.bytes += input.length
    if (this.buffer.length > 0) {
      const needed = 64 - this.buffer.length
      if (input.length < needed) {
        const next = new Uint8Array(this.buffer.length + input.length)
        next.set(this.buffer)
        next.set(input, this.buffer.length)
        this.buffer = next
        return
      }
      const block = new Uint8Array(64)
      block.set(this.buffer)
      block.set(input.subarray(0, needed), this.buffer.length)
      this.compress(block)
      this.buffer = new Uint8Array(0)
      input = input.subarray(needed)
    }
    let offset = 0
    while (offset + 64 <= input.length) {
      this.compress(input.subarray(offset, offset + 64))
      offset += 64
    }
    this.buffer = input.slice(offset)
  }

  digest(): Uint8Array {
    const bitLength = this.bytes * 8
    const paddingLength = this.buffer.length < 56 ? 64 : 128
    const finalBlock = new Uint8Array(paddingLength)
    finalBlock.set(this.buffer)
    finalBlock[this.buffer.length] = 0x80
    const view = new DataView(finalBlock.buffer)
    view.setUint32(paddingLength - 8, Math.floor(bitLength / 0x100000000), false)
    view.setUint32(paddingLength - 4, bitLength >>> 0, false)
    this.compress(finalBlock.subarray(0, 64))
    if (paddingLength === 128) this.compress(finalBlock.subarray(64, 128))
    const output = new Uint8Array(32)
    const outView = new DataView(output.buffer)
    this.state.forEach((word, index) => outView.setUint32(index * 4, word, false))
    return output
  }

  private compress(block: Uint8Array): void {
    for (let i = 0; i < 16; i += 1) {
      const offset = i * 4
      this.words[i] = ((block[offset] << 24) | (block[offset + 1] << 16) | (block[offset + 2] << 8) | block[offset + 3]) >>> 0
    }
    for (let i = 16; i < 64; i += 1) {
      const value = this.words[i - 15]
      const sigma0 = ((value >>> 7) | (value << 25)) ^ ((value >>> 18) | (value << 14)) ^ (value >>> 3)
      const previous = this.words[i - 2]
      const sigma1 = ((previous >>> 17) | (previous << 15)) ^ ((previous >>> 19) | (previous << 13)) ^ (previous >>> 10)
      this.words[i] = (this.words[i - 16] + sigma0 + this.words[i - 7] + sigma1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = this.state
    for (let i = 0; i < 64; i += 1) {
      const sum1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choice + SHA256_K[i] + this.words[i]) >>> 0
      const sum0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    this.state[0] = (this.state[0] + a) >>> 0
    this.state[1] = (this.state[1] + b) >>> 0
    this.state[2] = (this.state[2] + c) >>> 0
    this.state[3] = (this.state[3] + d) >>> 0
    this.state[4] = (this.state[4] + e) >>> 0
    this.state[5] = (this.state[5] + f) >>> 0
    this.state[6] = (this.state[6] + g) >>> 0
    this.state[7] = (this.state[7] + h) >>> 0
  }
}

async function sha256File(uri: string): Promise<string> {
  const file = new NativeFile(uri)
  const handle = file.open()
  const hasher = new Sha256()
  try {
    const chunkSize = 1024 * 1024
    while (handle.offset === null || handle.size === null || handle.offset < handle.size) {
      const remaining = handle.size === null || handle.offset === null ? chunkSize : Math.min(chunkSize, handle.size - handle.offset)
      if (remaining <= 0) break
      const chunk = handle.readBytes(remaining)
      if (chunk.length === 0) break
      hasher.update(chunk)
    }
  } finally {
    handle.close()
  }
  return Array.from(hasher.digest(), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function scanLocalFiles(
  rootUri: string,
  relativePath = '',
  files: Record<string, { uri: string; size: number; contentHash: string; modifiedAt?: number }> = {},
  knownEntries: Record<string, SyncIndexEntry> = {},
): Promise<typeof files> {
  let children: string[]
  try {
    children = await FileSystem.readDirectoryAsync(rootUri)
  } catch {
    return files
  }
  for (const child of children) {
    if (child.endsWith('.part') || child === '.syncnest' || child === '.syncnest-conflicts') continue
    const childUri = `${rootUri}/${child}`
    const childPath = relativePath ? `${relativePath}/${child}` : child
    const info = await FileSystem.getInfoAsync(childUri, { size: true })
    if (!info.exists) continue
    if (info.isDirectory) {
      await scanLocalFiles(childUri, childPath, files, knownEntries)
      continue
    }
    const size = typeof info.size === 'number' ? info.size : 0
    const modifiedAt = typeof info.modificationTime === 'number' ? info.modificationTime : undefined
    const known = knownEntries[childPath]
    const contentHash = known && known.size === size && known.modifiedAt === modifiedAt && known.contentHash
      ? known.contentHash
      : await sha256File(childUri)
    files[childPath] = { uri: childUri, size, contentHash, modifiedAt }
  }
  return files
}

export async function scanLocalChanges(folderId: string, folderName: string, scope?: StorageScope): Promise<LocalChange[]> {
  const index = await loadIndex(folderId, scope)
  const root = localFolderUri(folderName, scope)
  const rootModifiedAt = await localModifiedAt(root)
  // Directory modification time is a cheap local snapshot signal. When it is
  // unchanged we can skip a recursive walk and all file hashing work.
  if (rootModifiedAt !== undefined && index.localRootModifiedAt === rootModifiedAt) return []
  const files = await scanLocalFiles(root, '', {}, index.entries)
  const changes: LocalChange[] = []
  for (const [relativePath, file] of Object.entries(files)) {
    const baseline = index.entries[relativePath]
    if (!baseline) {
      changes.push({ kind: 'created', relativePath, fileUri: file.uri, size: file.size, contentHash: file.contentHash, modifiedAt: file.modifiedAt })
      continue
    }
    if (baseline.size !== file.size || !baseline.contentHash || baseline.contentHash !== file.contentHash) {
      changes.push({ kind: 'updated', relativePath, fileUri: file.uri, size: file.size, contentHash: file.contentHash, modifiedAt: file.modifiedAt, baseline })
    }
  }
  for (const [relativePath, baseline] of Object.entries(index.entries)) {
    if (!files[relativePath]) changes.push({ kind: 'deleted', relativePath, size: baseline.size, baseline })
  }
  return changes
}

async function loadIndex(folderId: string, scope?: StorageScope): Promise<SyncIndex> {
  try {
    const raw = await FileSystem.readAsStringAsync(indexUri(folderId, scope))
    const parsed = JSON.parse(raw) as Partial<SyncIndex>
    if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
      return {
        folderId,
        folderName: typeof parsed.folderName === 'string' ? parsed.folderName : '',
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : undefined,
        changeCursor: normalizeCursor(parsed.changeCursor),
        localRootModifiedAt: typeof parsed.localRootModifiedAt === 'number' && Number.isFinite(parsed.localRootModifiedAt)
          ? parsed.localRootModifiedAt
          : undefined,
        entries: parsed.entries as Record<string, SyncIndexEntry>,
      }
    }
  } catch {
    // No previous index; treat as first sync.
  }
  return { folderId, folderName: '', entries: {} }
}

async function scanRemoteFolder(
  api: SyncNestApi,
  folderId: string,
  relativePath: string,
  files: RemoteEntry[],
  onScan: (foundFiles: number) => void,
  depth = 0,
): Promise<void> {
  if (depth > 64) return
  let pageToken = ''
  while (true) {
    const page = typeof api.listDirectoryPage === 'function'
      ? await api.listDirectoryPage(folderId, relativePath, pageToken)
      : { entries: await api.listDirectory(folderId, relativePath), nextPageToken: undefined, hasMore: false }
    for (const entry of page.entries) {
      if (entry.kind === 'directory') {
        await scanRemoteFolder(api, folderId, entry.relativePath, files, onScan, depth + 1)
      } else {
        files.push(entry)
        onScan(files.length)
      }
    }
    if (!page.nextPageToken || !page.hasMore || page.nextPageToken === pageToken) break
    pageToken = page.nextPageToken
  }
}

export type SyncRemoteFolderOptions = {
  api: SyncNestApi
  accessToken: string
  folder: RemoteFolder
  folderName: string
  onProgress?: (progress: SyncProgress) => void
  retryPaths?: string[]
  conflictResolutions?: Record<string, ConflictResolution>
  storageScope?: StorageScope
}

const MAX_DOWNLOAD_ATTEMPTS = 3

function retryDelay(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 500 * (2 ** (attempt - 1))))
}

async function downloadFileWithRetry(
  api: SyncNestApi,
  accessToken: string,
  folderId: string,
  file: RemoteEntry,
  tempUri: string,
  onProgress: (downloadedBytes: number, totalBytes: number, attempt: number) => void,
  preparedDownloadUrl?: string,
): Promise<void> {
  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const downloadUrl = preparedDownloadUrl ?? (await api.prepareDownload(folderId, file.relativePath)).downloadUrl
      let partialBytes = 0
      try {
        const info = await FileSystem.getInfoAsync(tempUri, { size: true })
        if (info.exists && typeof info.size === 'number') partialBytes = info.size
      } catch {
        partialBytes = 0
      }

      if (partialBytes >= file.size && file.size > 0) {
        await FileSystem.deleteAsync(tempUri, { idempotent: true })
        partialBytes = 0
      }

      // Android's resumable implementation accepts the existing byte count as
      // resume data. iOS requires opaque URLSession resume data, so a failed
      // task is restarted there while retaining the .part file for retries.
      const resumeData = Platform.OS === 'android' && partialBytes > 0
        ? String(partialBytes)
        : undefined
      if (Platform.OS !== 'android' && partialBytes > 0) {
        await FileSystem.deleteAsync(tempUri, { idempotent: true })
        partialBytes = 0
      }

      const resumable = FileSystem.createDownloadResumable(
        downloadUrl,
        tempUri,
        { headers: { Authorization: `Bearer ${api.getAccessToken() ?? accessToken}` } },
        (data) => onProgress(
          data.totalBytesWritten,
          data.totalBytesExpectedToWrite > 0 ? data.totalBytesExpectedToWrite : file.size,
          attempt,
        ),
        resumeData,
      )
      const result = resumeData ? await resumable.resumeAsync() : await resumable.downloadAsync()
      if (!result) throw new Error('下载任务已取消')
      if (resumeData && result.status === 200) {
        // Some proxies strip Range. Restart once so Android does not append a
        // complete response to the existing partial file.
        await FileSystem.deleteAsync(tempUri, { idempotent: true })
        if (attempt < MAX_DOWNLOAD_ATTEMPTS) continue
      }
      if (result.status < 200 || result.status >= 300) {
        // Non-success responses may have written an error body into .part.
        await FileSystem.deleteAsync(tempUri, { idempotent: true })
        if (result.status === 401) await api.refreshSession()
        throw new Error(`HTTP ${result.status}`)
      }
      const info = await FileSystem.getInfoAsync(tempUri, { size: true })
      if (file.size > 0 && (!info.exists || info.size !== file.size)) {
        throw new Error('下载文件大小与服务器记录不一致')
      }
      onProgress(file.size, file.size, attempt)
      return
    } catch (error) {
      lastError = error
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      if (attempt < MAX_DOWNLOAD_ATTEMPTS) await retryDelay(attempt)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('下载失败')
}

class IncrementalSyncNeedsBaselineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IncrementalSyncNeedsBaselineError'
  }
}

function indexPathMatches(relativePath: string, prefix: string): boolean {
  return relativePath === prefix || relativePath.startsWith(`${prefix}/`)
}

function sumIndexBytes(entries: Record<string, SyncIndexEntry>): number {
  return Object.values(entries).reduce((total, entry) => total + (entry.size > 0 ? entry.size : 0), 0)
}

function moveIndexEntries(
  entries: Record<string, SyncIndexEntry>,
  previousPath: string,
  nextPath: string,
): number {
  const affected = Object.entries(entries)
    .filter(([relativePath]) => indexPathMatches(relativePath, previousPath))
    .map(([relativePath, entry]) => ({
      relativePath,
      nextPath: `${nextPath}${relativePath.slice(previousPath.length)}`,
      entry,
    }))
  for (const item of affected) delete entries[item.relativePath]
  for (const item of affected) entries[item.nextPath] = item.entry
  return affected.length
}

function removeIndexEntries(entries: Record<string, SyncIndexEntry>, relativePath: string): number {
  const affected = Object.keys(entries).filter((path) => indexPathMatches(path, relativePath))
  for (const path of affected) delete entries[path]
  return affected.length
}

function pathsOverlap(left: string, right: string): boolean {
  return indexPathMatches(left, right) || indexPathMatches(right, left)
}

function remoteChangeOverlaps(change: EntryChange, path: string): boolean {
  return pathsOverlap(change.relativePath, path) || (change.kind === 'moved' && !!change.previousRelativePath && pathsOverlap(change.previousRelativePath, path))
}

async function ensureRemoteParentId(api: SyncNestApi, folderId: string, relativePath: string): Promise<string | undefined> {
  const parts = relativePath.split('/')
  parts.pop()
  if (parts.length === 0) return undefined
  let parentId: string | undefined
  let parentPath = ''
  for (const part of parts) {
    const entries = await api.listDirectory(folderId, parentPath)
    const existing = entries.find((entry) => entry.kind === 'directory' && entry.name === part)
    if (existing) {
      parentId = existing.id
    } else {
      const created = await api.addDirectory(folderId, parentId, part)
      parentId = created.id
    }
    parentPath = parentPath ? `${parentPath}/${part}` : part
  }
  return parentId
}

async function uploadLocalChange(
  api: SyncNestApi,
  accessToken: string,
  folder: RemoteFolder,
  change: LocalChange,
): Promise<RemoteEntry | null> {
  if (change.kind === 'deleted') {
    if (change.baseline?.entryId) {
      await api.deleteEntry(folder.id, change.baseline.entryId, change.baseline.revision)
    }
    return null
  }
  if (!change.fileUri || !change.contentHash) throw new Error('无法读取本地文件内容')
  const pathParts = change.relativePath.split('/')
  const name = pathParts[pathParts.length - 1]
  const parentId = await ensureRemoteParentId(api, folder.id, change.relativePath)
  const prepared = await api.prepareUpload({
    folderId: folder.id,
    parentId,
    name,
    size: change.size,
    contentHash: change.contentHash,
    expectedRevision: change.baseline?.revision,
    expectedEntryId: change.baseline?.entryId,
    expectedContentHash: change.baseline?.contentHash,
  })
  if (!prepared.uploadSkipped) {
    await api.uploadFile(prepared.uploadUrl, change.fileUri, accessToken, change.size, prepared.receivedSize)
  }
  return api.completeUpload(prepared.uploadId)
}

async function saveConflictCopy(localRoot: string, change: LocalChange): Promise<void> {
  if (!change.fileUri) return
  const target = `${localRoot}/.syncnest-conflicts/${Date.now()}/${change.relativePath}`
  await ensureDir(parentUri(target))
  await FileSystem.copyAsync({ from: change.fileUri, to: target })
}

async function syncIncrementalFolder(
  options: SyncRemoteFolderOptions,
  previous: SyncIndex,
): Promise<SyncResult> {
  const { api, accessToken, folder, folderName, onProgress } = options
  if (previous.changeCursor === undefined) {
    throw new IncrementalSyncNeedsBaselineError('缺少增量同步游标')
  }
  const name = sanitizeName(folderName)
  const localRoot = localFolderUri(name, options.storageScope)
  const localChanges = await scanLocalChanges(folder.id, name, options.storageScope)
  const changes: EntryChange[] = []
  let cursor = previous.changeCursor
  let pages = 0

  while (true) {
    pages += 1
    if (pages > 10_000) throw new IncrementalSyncNeedsBaselineError('服务器返回了过多变更页')
    const page = await api.listEntryChanges(folder.id, cursor, 200)
    if (compareCursor(page.nextSequence, cursor) < 0 || (page.hasMore && compareCursor(page.nextSequence, cursor) === 0)) {
      throw new IncrementalSyncNeedsBaselineError('服务器返回了无效的变更游标')
    }
    changes.push(...page.changes)
    cursor = page.nextSequence
    if (!page.hasMore) break
  }

  for (const change of changes) {
    if (!change.relativePath || (change.kind === 'moved' && !change.previousRelativePath)) {
      throw new IncrementalSyncNeedsBaselineError('服务器返回了不完整的变更记录')
    }
    if (!['created', 'updated', 'moved', 'deleted'].includes(change.kind)) {
      throw new IncrementalSyncNeedsBaselineError(`不支持的远端变更类型：${change.kind}`)
    }
  }

  const conflicts: SyncConflict[] = []
  for (const localChange of localChanges) {
    for (const remoteChange of changes) {
      if (!remoteChangeOverlaps(remoteChange, localChange.relativePath)) continue
      if (localChange.kind === 'deleted' && remoteChange.kind === 'deleted') break
      if (!options.conflictResolutions?.[localChange.relativePath]) {
        conflicts.push({ path: localChange.relativePath, local: localChange, remote: remoteChange })
      }
      break
    }
  }
  if (conflicts.length > 0) {
    return {
      index: previous,
      downloadedFiles: 0,
      uploadedFiles: 0,
      skippedFiles: 0,
      deletedFiles: 0,
      localDeletedFiles: 0,
      totalBytes: sumIndexBytes(previous.entries),
      failures: [],
      conflicts,
    }
  }

  const resolutionByPath = options.conflictResolutions ?? {}
  const resolvedConflicts = localChanges
    .map((localChange) => ({
      localChange,
      remoteChanges: changes.filter((remoteChange) => remoteChangeOverlaps(remoteChange, localChange.relativePath)),
    }))
    .filter((item) => item.remoteChanges.length > 0)
  for (const item of resolvedConflicts) {
    const resolution = resolutionByPath[item.localChange.relativePath]
    if (resolution === 'save-copy') await saveConflictCopy(localRoot, item.localChange)
    if (resolution !== 'keep-local') continue
    for (const remoteChange of item.remoteChanges) {
      if (remoteChange.kind === 'moved' && remoteChange.entryId) {
        const parentId = await ensureRemoteParentId(api, folder.id, item.localChange.relativePath)
        await api.moveEntry(
          folder.id,
          remoteChange.entryId,
          remoteChange.revision,
          parentId,
          item.localChange.relativePath.split('/').pop() ?? item.localChange.relativePath,
        )
      }
      if (remoteChange.kind === 'deleted') {
        item.localChange.baseline = undefined
      } else {
        try {
          const current = await api.prepareDownload(folder.id, item.localChange.relativePath)
          item.localChange.baseline = {
            entryId: current.entry.id,
            parentId: current.entry.parentId,
            revision: current.entry.revision,
            size: current.entry.size,
            contentHash: current.entry.contentHash,
          }
        } catch {
          item.localChange.baseline = undefined
        }
      }
    }
  }
  const resolvedRemoteChanges = new Set(
    resolvedConflicts
      .filter((item) => resolutionByPath[item.localChange.relativePath] === 'keep-local')
      .flatMap((item) => item.remoteChanges),
  )
  const changesToApply = changes.filter((change) => !resolvedRemoteChanges.has(change))
  const localChangesToUpload = localChanges.filter((change) => {
    if (change.kind === 'deleted' && changes.some((remoteChange) => remoteChange.kind === 'deleted' && remoteChangeOverlaps(remoteChange, change.relativePath))) return false
    const resolution = resolutionByPath[change.relativePath]
    return !resolution || resolution === 'keep-local'
  })

  const nextEntries: Record<string, SyncIndexEntry> = { ...previous.entries }
  const failures: SyncFailure[] = []
  let completedFiles = 0
  let downloadedFiles = 0
  let deletedFiles = 0
  const totalFiles = changesToApply.length + localChangesToUpload.length
  let appliedCursor = previous.changeCursor
  const persistIncrementalIndex = async (): Promise<void> => {
    await FileSystem.writeAsStringAsync(indexUri(folder.id, options.storageScope), JSON.stringify({
      folderId: folder.id,
      folderName: name,
      lastSyncedAt: new Date().toISOString(),
      changeCursor: appliedCursor,
      localRootModifiedAt: await localModifiedAt(localRoot),
      entries: nextEntries,
    } satisfies SyncIndex))
  }
  onProgress?.({ phase: 'incremental', totalFiles, completedFiles: 0, downloadedFiles: 0, skippedFiles: 0 })

  for (const change of changesToApply) {
    const displayChangePath = change.relativePath
    onProgress?.({
      phase: 'downloading',
      totalFiles,
      completedFiles,
      downloadedFiles,
      skippedFiles: 0,
      currentPath: displayChangePath,
      attempt: 1,
    })
    let journal: SyncJournal | undefined
    try {
      const relativePath = safeRelativePath(change.relativePath)
      journal = await beginJournal(
        folder.id,
        name,
        options.storageScope,
        change.kind === 'deleted' ? 'delete' : change.kind === 'moved' ? 'move' : 'download',
        relativePath,
        change.kind === 'created' || change.kind === 'updated' ? `${localRoot}/${relativePath}.part` : undefined,
      )
      if (change.kind === 'deleted') {
        const targetUri = `${localRoot}/${relativePath}`
        await FileSystem.deleteAsync(targetUri, { idempotent: true })
        await FileSystem.deleteAsync(`${targetUri}.part`, { idempotent: true })
        deletedFiles += Math.max(removeIndexEntries(nextEntries, relativePath), 1)
      } else if (change.kind === 'moved') {
        const previousPath = safeRelativePath(change.previousRelativePath ?? '')
        if (indexPathMatches(relativePath, previousPath)) {
          throw new Error('服务器返回了循环移动路径')
        }
        const previousUri = `${localRoot}/${previousPath}`
        const targetUri = `${localRoot}/${relativePath}`
        await ensureDir(parentUri(targetUri))
        if (await pathExists(previousUri)) {
          await FileSystem.deleteAsync(targetUri, { idempotent: true })
          await FileSystem.moveAsync({ from: previousUri, to: targetUri })
        }
        const movedEntries = Object.entries(nextEntries)
          .filter(([entryPath]) => indexPathMatches(entryPath, previousPath))
        moveIndexEntries(nextEntries, previousPath, relativePath)
        if (change.entryKind === 'file' && movedEntries.length > 0) {
          const prepared = await api.prepareDownload(folder.id, relativePath)
          const movedEntry = nextEntries[relativePath]
          if (movedEntry) {
            nextEntries[relativePath] = {
              entryId: prepared.entry.id,
              parentId: prepared.entry.parentId,
              revision: prepared.entry.revision,
              size: prepared.entry.size,
              contentHash: prepared.entry.contentHash,
            }
          }
        }
      } else if (change.entryKind === 'directory') {
        await ensureDir(`${localRoot}/${relativePath}`)
      } else {
        const prepared = await api.prepareDownload(folder.id, relativePath)
        const file = prepared.entry
        if (file.kind !== 'file') throw new Error('服务器返回的变更类型与文件内容不一致')
        const targetUri = `${localRoot}/${relativePath}`
        const tempUri = `${targetUri}.part`
        await ensureDir(parentUri(targetUri))
        await downloadFileWithRetry(
          api,
          accessToken,
          folder.id,
          file,
          tempUri,
          (downloadedBytes, totalBytesForFile, attempt) => onProgress?.({
            phase: 'downloading',
            totalFiles,
            completedFiles,
            downloadedFiles,
            skippedFiles: 0,
            currentPath: displayChangePath,
            currentFileBytesDownloaded: downloadedBytes,
            currentFileBytesTotal: totalBytesForFile,
            attempt,
          }),
          prepared.downloadUrl,
        )
        await FileSystem.deleteAsync(targetUri, { idempotent: true })
        await FileSystem.moveAsync({ from: tempUri, to: targetUri })
        nextEntries[relativePath] = {
          entryId: file.id,
          parentId: file.parentId,
          revision: file.revision,
          size: file.size,
          contentHash: file.contentHash,
          modifiedAt: await localModifiedAt(targetUri),
        }
        downloadedFiles += 1
      }
      if (compareCursor(change.sequence, appliedCursor) > 0) appliedCursor = change.sequence
      await persistIncrementalIndex()
      if (journal) await commitJournal(folder.id, options.storageScope, journal)
    } catch (error) {
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      failures.push({ path: displayChangePath, message: error instanceof Error ? error.message : '增量同步失败' })
      break
    } finally {
      completedFiles += 1
      onProgress?.({
        phase: 'downloading',
        totalFiles,
        completedFiles,
        downloadedFiles,
        skippedFiles: 0,
        currentPath: displayChangePath,
      })
    }
  }

  let uploadedFiles = 0
  let localDeletedFiles = 0
  for (const change of localChangesToUpload) {
    onProgress?.({
      phase: 'downloading',
      totalFiles,
      completedFiles,
      downloadedFiles,
      skippedFiles: 0,
      currentPath: change.relativePath,
      attempt: 1,
    })
    let journal: SyncJournal | undefined
    try {
      journal = await beginJournal(folder.id, name, options.storageScope, change.kind === 'deleted' ? 'delete' : 'upload', change.relativePath)
      const remoteEntry = await uploadLocalChange(api, accessToken, folder, change)
      if (change.kind === 'deleted') {
        removeIndexEntries(nextEntries, change.relativePath)
        localDeletedFiles += 1
      } else if (remoteEntry) {
        nextEntries[change.relativePath] = {
          entryId: remoteEntry.id,
          parentId: remoteEntry.parentId,
          revision: remoteEntry.revision,
          size: change.size,
          contentHash: change.contentHash,
          modifiedAt: change.modifiedAt,
        }
        uploadedFiles += 1
      }
      if (journal) await commitJournal(folder.id, options.storageScope, journal)
    } catch (error) {
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      failures.push({ path: change.relativePath, message: error instanceof Error ? error.message : '上传本地变更失败' })
    } finally {
      completedFiles += 1
      onProgress?.({
        phase: 'downloading',
        totalFiles,
        completedFiles,
        downloadedFiles,
        skippedFiles: 0,
        currentPath: change.relativePath,
      })
    }
  }

  const index: SyncIndex = {
    folderId: folder.id,
    folderName: name,
    lastSyncedAt: new Date().toISOString(),
    changeCursor: appliedCursor,
    localRootModifiedAt: await localModifiedAt(localRoot),
    entries: nextEntries,
  }
  if (failures.length === 0) {
    try {
      index.changeCursor = await api.getEntryChangeCursor(folder.id)
    } catch (error) {
      if (!isUnsupportedApiError(error)) throw error
      index.changeCursor = cursor
    }
  }
  await FileSystem.writeAsStringAsync(indexUri(folder.id, options.storageScope), JSON.stringify(index))
  onProgress?.({ phase: 'done', totalFiles, completedFiles, downloadedFiles, skippedFiles: 0 })
  return {
    index,
    downloadedFiles,
    uploadedFiles,
    skippedFiles: 0,
    deletedFiles,
    localDeletedFiles,
    totalBytes: sumIndexBytes(nextEntries),
    failures,
    conflicts: [],
  }
}

async function syncFullRemoteFolder(options: SyncRemoteFolderOptions, previous: SyncIndex): Promise<SyncResult> {
  const { api, accessToken, folder, folderName, onProgress, retryPaths } = options
  const retrySet = retryPaths && retryPaths.length > 0 ? new Set(retryPaths) : null
  const name = sanitizeName(folderName)
  const localRoot = localFolderUri(name, options.storageScope)

  await ensureDir(syncRootUri(options.storageScope))
  await ensureDir(localRoot)
  await ensureDir(`${documentsDirectory()}${STATE_DIR_NAME}/index${options.storageScope ? `/${sanitizeName(options.storageScope)}` : ''}`)

  const localChanges = retrySet ? [] : await scanLocalChanges(folder.id, name, options.storageScope)
  const localChangesByPath = new Map(localChanges.map((change) => [change.relativePath, change]))
  const localChangesToUpload = new Map<string, LocalChange>()
  const fullConflicts: SyncConflict[] = []
  const files: RemoteEntry[] = []

  onProgress?.({ phase: 'scanning', totalFiles: 0, completedFiles: 0, downloadedFiles: 0, skippedFiles: 0 })
  await scanRemoteFolder(api, folder.id, '', files, (foundFiles) => {
    onProgress?.({
      phase: 'scanning',
      totalFiles: foundFiles,
      completedFiles: 0,
      downloadedFiles: 0,
      skippedFiles: 0,
    })
  })

  const totalFiles = files.length
  const nextEntries: Record<string, SyncIndexEntry> = {}
  const failures: SyncFailure[] = []
  let completedFiles = 0
  let downloadedFiles = 0
  let skippedFiles = 0
  let totalBytes = 0

  for (const file of files) {
    totalBytes += file.size
    onProgress?.({
      phase: 'downloading',
      totalFiles,
      completedFiles,
      downloadedFiles,
      skippedFiles,
      currentPath: file.relativePath,
      attempt: 1,
    })

    let relativePath: string
    try {
      relativePath = safeRelativePath(file.relativePath)
    } catch (error) {
      failures.push({
        path: file.relativePath,
        message: error instanceof Error ? error.message : '非法路径',
      })
      completedFiles += 1
      continue
    }

    const targetUri = `${localRoot}/${relativePath}`
    const prior = previous.entries[relativePath]
    const localChange = localChangesByPath.get(relativePath)
    if (retrySet && !retrySet.has(relativePath)) {
      if (prior) {
        nextEntries[relativePath] = prior
      } else {
        failures.push({ path: relativePath, message: '等待重试' })
      }
      skippedFiles += 1
      completedFiles += 1
      continue
    }
    const unchanged =
      !!prior &&
      prior.revision === file.revision &&
      prior.size === file.size &&
      (!file.contentHash || !prior.contentHash || prior.contentHash === file.contentHash)

    if (localChange) {
      const resolution = options.conflictResolutions?.[relativePath]
      if (!unchanged && !resolution) {
        fullConflicts.push({
          path: relativePath,
          local: localChange,
          remote: {
            sequence: '0',
            entryId: file.id,
            relativePath,
            kind: prior ? 'updated' : 'created',
            entryKind: file.kind,
            revision: file.revision,
          },
        })
        if (prior) nextEntries[relativePath] = prior
        skippedFiles += 1
        completedFiles += 1
        continue
      }
      if (resolution === 'keep-local' || (!resolution && unchanged)) {
        if (resolution === 'keep-local') {
          localChange.baseline = {
            entryId: file.id,
            parentId: file.parentId,
            revision: file.revision,
            size: file.size,
            contentHash: file.contentHash,
          }
        }
        if (prior) nextEntries[relativePath] = prior
        localChangesToUpload.set(relativePath, localChange)
        skippedFiles += 1
        completedFiles += 1
        continue
      }
      if (resolution === 'save-copy') await saveConflictCopy(localRoot, localChange)
    }

    if (unchanged && (await pathExists(targetUri)) && options.conflictResolutions?.[relativePath] !== 'keep-server' && options.conflictResolutions?.[relativePath] !== 'save-copy') {
      nextEntries[relativePath] = {
        entryId: file.id,
        parentId: file.parentId,
        revision: file.revision,
        size: file.size,
        contentHash: file.contentHash,
        modifiedAt: await localModifiedAt(targetUri),
      }
      skippedFiles += 1
      completedFiles += 1
      continue
    }

    const tempUri = `${targetUri}.part`
    let journal: SyncJournal | undefined
    try {
      journal = await beginJournal(folder.id, name, options.storageScope, 'download', relativePath, tempUri)
      await ensureDir(parentUri(targetUri))
      await downloadFileWithRetry(
        api,
        accessToken,
        folder.id,
        file,
        tempUri,
        (downloadedBytes, totalBytesForFile, attempt) => onProgress?.({
          phase: 'downloading',
          totalFiles,
          completedFiles,
          downloadedFiles,
          skippedFiles,
          currentPath: file.relativePath,
          currentFileBytesDownloaded: downloadedBytes,
          currentFileBytesTotal: totalBytesForFile,
          attempt,
        }),
      )
      await FileSystem.deleteAsync(targetUri, { idempotent: true })
      await FileSystem.moveAsync({ from: tempUri, to: targetUri })
      nextEntries[relativePath] = {
        entryId: file.id,
        parentId: file.parentId,
        revision: file.revision,
        size: file.size,
        contentHash: file.contentHash,
        modifiedAt: await localModifiedAt(targetUri),
      }
      downloadedFiles += 1
      await commitJournal(folder.id, options.storageScope, journal)
    } catch (error) {
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      failures.push({
        path: relativePath,
        message: error instanceof Error ? error.message : '下载失败',
      })
      // Keep the partial file so the next sync can resume it on Android.
      if (prior) nextEntries[relativePath] = prior
    } finally {
      completedFiles += 1
      onProgress?.({
        phase: 'downloading',
        totalFiles,
        completedFiles,
        downloadedFiles,
        skippedFiles,
        currentPath: file.relativePath,
      })
    }
  }

  const remotePaths = new Set(files.map((file) => safeRelativeOrNull(file.relativePath)))
  let deletedFiles = 0
  const touchedDirs = new Set<string>()

  for (const relativePath of Object.keys(previous.entries)) {
    if (remotePaths.has(relativePath)) continue
    const localChange = localChangesByPath.get(relativePath)
    const resolution = options.conflictResolutions?.[relativePath]
    if (localChange?.kind === 'deleted') {
      continue
    }
    if (localChange && !resolution) {
      fullConflicts.push({
        path: relativePath,
        local: localChange,
        remote: {
          sequence: '0',
          entryId: previous.entries[relativePath].entryId,
          relativePath,
          kind: 'deleted',
          entryKind: 'file',
          revision: previous.entries[relativePath].revision,
        },
      })
      continue
    }
    if (localChange && resolution === 'keep-local') {
      localChange.baseline = undefined
      localChangesToUpload.set(relativePath, localChange)
      continue
    }
    if (localChange && resolution === 'save-copy') await saveConflictCopy(localRoot, localChange)
    const targetUri = `${localRoot}/${relativePath}`
    await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => undefined)
    deletedFiles += 1
    let dir = parentUri(targetUri)
    while (dir.length > localRoot.length) {
      touchedDirs.add(dir)
      dir = parentUri(dir)
    }
  }

  for (const localChange of localChanges) {
    const resolution = options.conflictResolutions?.[localChange.relativePath]
    if (remotePaths.has(localChange.relativePath)) continue
    if (localChange.baseline && !resolution) continue
    if (resolution === 'keep-server' || resolution === 'save-copy') continue
    if (localChange.kind !== 'deleted') localChangesToUpload.set(localChange.relativePath, localChange)
  }

  if (fullConflicts.length > 0) {
    return {
      index: previous,
      downloadedFiles,
      uploadedFiles: 0,
      skippedFiles,
      deletedFiles,
      localDeletedFiles: 0,
      totalBytes: sumIndexBytes(previous.entries),
      failures: [],
      conflicts: fullConflicts,
    }
  }

  let uploadedFiles = 0
  let localDeletedFiles = 0
  for (const localChange of localChangesToUpload.values()) {
    let journal: SyncJournal | undefined
    try {
      journal = await beginJournal(folder.id, name, options.storageScope, localChange.kind === 'deleted' ? 'delete' : 'upload', localChange.relativePath)
      const remoteEntry = await uploadLocalChange(api, accessToken, folder, localChange)
      if (localChange.kind === 'deleted') {
        removeIndexEntries(nextEntries, localChange.relativePath)
        localDeletedFiles += 1
      } else if (remoteEntry) {
        nextEntries[localChange.relativePath] = {
          entryId: remoteEntry.id,
          parentId: remoteEntry.parentId,
          revision: remoteEntry.revision,
          size: localChange.size,
          contentHash: localChange.contentHash,
          modifiedAt: localChange.modifiedAt,
        }
        uploadedFiles += 1
      }
      await commitJournal(folder.id, options.storageScope, journal)
    } catch (error) {
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      failures.push({ path: localChange.relativePath, message: error instanceof Error ? error.message : '上传本地变更失败' })
    }
  }

  // Remove directories that became empty after cleaning deleted files.
  for (const dir of Array.from(touchedDirs).sort((a, b) => b.length - a.length)) {
    try {
      const children = await FileSystem.readDirectoryAsync(dir)
      if (children.length === 0) await FileSystem.deleteAsync(dir, { idempotent: true })
    } catch {
      // Directory is already gone.
    }
  }

  const index: SyncIndex = {
    folderId: folder.id,
    folderName: name,
    lastSyncedAt: new Date().toISOString(),
    changeCursor: undefined,
    localRootModifiedAt: await localModifiedAt(localRoot),
    entries: nextEntries,
  }
  if (failures.length === 0) {
    try {
      index.changeCursor = await api.getEntryChangeCursor(folder.id)
    } catch (error) {
      if (!isUnsupportedApiError(error)) throw error
    }
  } else {
    index.changeCursor = previous.changeCursor
  }
  await FileSystem.writeAsStringAsync(indexUri(folder.id, options.storageScope), JSON.stringify(index))

  onProgress?.({
    phase: 'done',
    totalFiles,
    completedFiles,
    downloadedFiles,
    skippedFiles,
  })

  return {
    index,
    downloadedFiles,
    uploadedFiles,
    skippedFiles,
    deletedFiles,
    localDeletedFiles,
    totalBytes,
    failures,
    conflicts: [],
  }
}

let syncLockTail: Promise<void> = Promise.resolve()

async function withSyncLock<T>(operation: () => Promise<T>): Promise<T> {
  const previous = syncLockTail
  let release: (() => void) | undefined
  syncLockTail = new Promise<void>((resolve) => { release = resolve })
  await previous
  try {
    return await operation()
  } finally {
    release?.()
  }
}

async function syncRemoteFolderUnlocked(options: SyncRemoteFolderOptions): Promise<SyncResult> {
  const name = sanitizeName(options.folderName)
  await recoverSyncJournal(options.folder.id, options.storageScope)
  await ensureDir(syncRootUri(options.storageScope))
  await ensureDir(localFolderUri(name, options.storageScope))
  await ensureDir(`${documentsDirectory()}${STATE_DIR_NAME}/index${options.storageScope ? `/${sanitizeName(options.storageScope)}` : ''}`)
  const folderIndex = await loadIndex(options.folder.id, options.storageScope)
  const shouldTryIncremental = folderIndex.changeCursor !== undefined && (!options.retryPaths || options.retryPaths.length === 0)
  if (shouldTryIncremental) {
    try {
      return await syncIncrementalFolder(options, folderIndex)
    } catch (error) {
      if (!isUnsupportedApiError(error) && !(error instanceof IncrementalSyncNeedsBaselineError)) throw error
    }
  }
  return syncFullRemoteFolder(options, folderIndex)
}

export async function syncRemoteFolder(options: SyncRemoteFolderOptions): Promise<SyncResult> {
  return withSyncLock(() => syncRemoteFolderUnlocked(options))
}

function safeRelativeOrNull(relativePath: string): string {
  try {
    return safeRelativePath(relativePath)
  } catch {
    return relativePath
  }
}

export async function listSyncedFiles(folderId: string, folderName: string, scope?: StorageScope): Promise<SyncedFile[]> {
  const index = await loadIndex(folderId, scope)
  const root = localFolderUri(folderName, scope)
  const files: SyncedFile[] = []

  for (const relativePath of Object.keys(index.entries).sort((a, b) => a.localeCompare(b))) {
    const entry = index.entries[relativePath]
    const fileUri = `${root}/${relativePath}`
    let exists = false
    let size = entry.size
    let localContentHash: string | undefined
    try {
      const info = await FileSystem.getInfoAsync(fileUri, { size: true })
      exists = info.exists
      if (info.exists && typeof info.size === 'number') size = info.size
      if (info.exists) {
        const modifiedAt = info.exists && typeof info.modificationTime === 'number' ? info.modificationTime : undefined
        localContentHash = entry.modifiedAt === modifiedAt && entry.size === size && entry.contentHash
          ? entry.contentHash
          : await sha256File(fileUri)
      }
    } catch {
      exists = false
    }
    files.push({
      relativePath,
      fileUri,
      size,
      exists,
      entryId: entry.entryId,
      parentId: entry.parentId,
      revision: entry.revision,
      contentHash: entry.contentHash,
      localContentHash,
    })
  }

  return files
}
