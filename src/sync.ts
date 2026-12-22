import { Platform } from 'react-native'
import * as FileSystem from 'expo-file-system'

import { isUnsupportedApiError } from './api'
import type { SyncNestApi } from './api'
import type {
  EntryChange,
  RemoteEntry,
  RemoteFolder,
  SyncedFile,
  SyncFailure,
  SyncIndex,
  SyncIndexEntry,
  SyncProgress,
  SyncResult,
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

export function syncRootUri(): string {
  return `${documentsDirectory()}SyncNest`
}

export function localFolderUri(folderName: string): string {
  return `${syncRootUri()}/${sanitizeName(folderName)}`
}

export function displayPath(folderName: string): string {
  return `${SYNC_ROOT_DISPLAY}/${sanitizeName(folderName)}`
}

export function syncIndexUri(folderId: string): string {
  return indexUri(folderId)
}

function indexUri(folderId: string): string {
  return `${documentsDirectory()}${STATE_DIR_NAME}/index/${sanitizeName(folderId)}.json`
}

async function ensureDir(uri: string): Promise<void> {
  try {
    await FileSystem.makeDirectoryAsync(uri, { intermediates: true })
  } catch {
    // Directory already exists.
  }
}

async function pathExists(uri: string): Promise<boolean> {
  try {
    const info = await FileSystem.getInfoAsync(uri)
    return info.exists
  } catch {
    return false
  }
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

async function loadIndex(folderId: string): Promise<SyncIndex> {
  try {
    const raw = await FileSystem.readAsStringAsync(indexUri(folderId))
    const parsed = JSON.parse(raw) as Partial<SyncIndex>
    if (parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object') {
      return {
        folderId,
        folderName: typeof parsed.folderName === 'string' ? parsed.folderName : '',
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : undefined,
        changeCursor: typeof parsed.changeCursor === 'number' && Number.isFinite(parsed.changeCursor)
          ? parsed.changeCursor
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
  const entries = await api.listDirectory(folderId, relativePath)
  for (const entry of entries) {
    if (entry.kind === 'directory') {
      await scanRemoteFolder(api, folderId, entry.relativePath, files, onScan, depth + 1)
    } else {
      files.push(entry)
      onScan(files.length)
    }
  }
}

export type SyncRemoteFolderOptions = {
  api: SyncNestApi
  accessToken: string
  folder: RemoteFolder
  folderName: string
  onProgress?: (progress: SyncProgress) => void
  retryPaths?: string[]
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

async function syncIncrementalFolder(
  options: SyncRemoteFolderOptions,
  previous: SyncIndex,
): Promise<SyncResult> {
  const { api, accessToken, folder, folderName, onProgress } = options
  if (previous.changeCursor === undefined) {
    throw new IncrementalSyncNeedsBaselineError('缺少增量同步游标')
  }
  const name = sanitizeName(folderName)
  const localRoot = localFolderUri(name)
  const changes: EntryChange[] = []
  let cursor = previous.changeCursor
  let pages = 0

  while (true) {
    pages += 1
    if (pages > 10_000) throw new IncrementalSyncNeedsBaselineError('服务器返回了过多变更页')
    const page = await api.listEntryChanges(folder.id, cursor, 200)
    if (page.nextSequence < cursor || (page.hasMore && page.nextSequence === cursor)) {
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

  const nextEntries: Record<string, SyncIndexEntry> = { ...previous.entries }
  const failures: SyncFailure[] = []
  let completedFiles = 0
  let downloadedFiles = 0
  let deletedFiles = 0
  const totalFiles = changes.length
  onProgress?.({ phase: 'incremental', totalFiles, completedFiles: 0, downloadedFiles: 0, skippedFiles: 0 })

  for (const change of changes) {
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
    try {
      const relativePath = safeRelativePath(change.relativePath)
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
        }
        downloadedFiles += 1
      }
    } catch (error) {
      if (error instanceof Error && error.message === '登录已过期，请重新登录') throw error
      failures.push({ path: displayChangePath, message: error instanceof Error ? error.message : '增量同步失败' })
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

  const index: SyncIndex = {
    folderId: folder.id,
    folderName: name,
    lastSyncedAt: new Date().toISOString(),
    changeCursor: failures.length > 0 ? previous.changeCursor : cursor,
    entries: nextEntries,
  }
  await FileSystem.writeAsStringAsync(indexUri(folder.id), JSON.stringify(index))
  onProgress?.({ phase: 'done', totalFiles, completedFiles, downloadedFiles, skippedFiles: 0 })
  return {
    index,
    downloadedFiles,
    skippedFiles: 0,
    deletedFiles,
    totalBytes: sumIndexBytes(nextEntries),
    failures,
  }
}

async function syncFullRemoteFolder(options: SyncRemoteFolderOptions, previous: SyncIndex): Promise<SyncResult> {
  const { api, accessToken, folder, folderName, onProgress, retryPaths } = options
  const retrySet = retryPaths && retryPaths.length > 0 ? new Set(retryPaths) : null
  const name = sanitizeName(folderName)
  const localRoot = localFolderUri(name)

  await ensureDir(syncRootUri())
  await ensureDir(localRoot)
  await ensureDir(`${documentsDirectory()}${STATE_DIR_NAME}/index`)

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

    if (unchanged && (await pathExists(targetUri))) {
      nextEntries[relativePath] = {
        entryId: file.id,
        parentId: file.parentId,
        revision: file.revision,
        size: file.size,
        contentHash: file.contentHash,
      }
      skippedFiles += 1
      completedFiles += 1
      continue
    }

    const tempUri = `${targetUri}.part`
    try {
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
      }
      downloadedFiles += 1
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
    const targetUri = `${localRoot}/${relativePath}`
    await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => undefined)
    deletedFiles += 1
    let dir = parentUri(targetUri)
    while (dir.length > localRoot.length) {
      touchedDirs.add(dir)
      dir = parentUri(dir)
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
  await FileSystem.writeAsStringAsync(indexUri(folder.id), JSON.stringify(index))

  onProgress?.({
    phase: 'done',
    totalFiles,
    completedFiles,
    downloadedFiles,
    skippedFiles,
  })

  return { index, downloadedFiles, skippedFiles, deletedFiles, totalBytes, failures }
}

export async function syncRemoteFolder(options: SyncRemoteFolderOptions): Promise<SyncResult> {
  const name = sanitizeName(options.folderName)
  await ensureDir(syncRootUri())
  await ensureDir(localFolderUri(name))
  await ensureDir(`${documentsDirectory()}${STATE_DIR_NAME}/index`)
  const folderIndex = await loadIndex(options.folder.id)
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

function safeRelativeOrNull(relativePath: string): string {
  try {
    return safeRelativePath(relativePath)
  } catch {
    return relativePath
  }
}

export async function listSyncedFiles(folderId: string, folderName: string): Promise<SyncedFile[]> {
  const index = await loadIndex(folderId)
  const root = localFolderUri(folderName)
  const files: SyncedFile[] = []

  for (const relativePath of Object.keys(index.entries).sort((a, b) => a.localeCompare(b))) {
    const entry = index.entries[relativePath]
    const fileUri = `${root}/${relativePath}`
    let exists = false
    let size = entry.size
    try {
      const info = await FileSystem.getInfoAsync(fileUri, { size: true })
      exists = info.exists
      if (info.exists && typeof info.size === 'number') size = info.size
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
    })
  }

  return files
}
