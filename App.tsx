import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'

import { SyncNestApi } from './src/api'
import { clearSession, loadDirectories, loadSession, saveDirectories, saveSession } from './src/storage'
import { displayPath, listSyncedFiles, localFolderUri, sanitizeName, syncIndexUri, syncRemoteFolder } from './src/sync'
import type { LinkedDirectory, RemoteFolder, Session, SyncedFile, SyncProgress } from './src/types'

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

function safeLocalFolderUri(name: string): string {
  try {
    return localFolderUri(name)
  } catch {
    return displayPath(name)
  }
}

function safeSyncIndexUri(folderId: string): string {
  try {
    return syncIndexUri(folderId)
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
  if (progress.phase === 'scanning') {
    return progress.totalFiles > 0
      ? `正在扫描服务器目录… 已发现 ${progress.totalFiles} 个文件`
      : '正在扫描服务器目录…'
  }
  if (progress.phase === 'done') return '同步完成'
  return progress.currentPath
    ? `正在下载 ${progress.completedFiles}/${progress.totalFiles} · ${progress.currentPath}`
    : `正在下载 ${progress.completedFiles}/${progress.totalFiles}`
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
  const [expandedDirectory, setExpandedDirectory] = useState<string | null>(null)
  const [filesByDirectory, setFilesByDirectory] = useState<Record<string, SyncedFile[]>>({})
  const [loadingFiles, setLoadingFiles] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [booting, setBooting] = useState(true)
  const [message, setMessage] = useState('')

  const api = useMemo(
    () => new SyncNestApi({ baseUrl: serverUrl, accessToken: session?.accessToken }),
    [serverUrl, session?.accessToken],
  )

  const refreshFolders = useCallback(async () => {
    const folders = await api.listFolders()
    setRemoteFolders(folders)
  }, [api])

  useEffect(() => {
    let mounted = true
    Promise.all([loadSession(), loadDirectories()])
      .then(async ([storedSession, storedDirectories]) => {
        if (!mounted) return
        setDirectories(storedDirectories)
        if (!storedSession) return
        if (storedSession.serverUrl) setServerUrl(storedSession.serverUrl)
        setSession(storedSession)
        try {
          const storedApi = new SyncNestApi({ baseUrl: storedSession.serverUrl ?? DEFAULT_SERVER, accessToken: storedSession.accessToken })
          await storedApi.currentUser()
        } catch {
          await clearSession()
          if (mounted) setSession(null)
        }
      })
      .catch(() => undefined)
      .finally(() => mounted && setBooting(false))
    return () => { mounted = false }
  }, [])

  useEffect(() => {
    if (!session) return
    refreshFolders().catch(() => setMessage('无法加载远端目录，检查服务器地址后重试'))
  }, [session, refreshFolders])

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
      setPassword('')
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  async function handleLogout() {
    await clearSession()
    setSession(null)
    setRemoteFolders([])
    setExpandedDirectory(null)
    setFilesByDirectory({})
    setSyncTarget(null)
    setProgress(null)
    setSyncResult('')
    setMessage('')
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

  function handleOpenSync(folder: RemoteFolder) {
    if (syncing) return
    const existing = directories.find((directory) => directory.remoteId === folder.id)
    setSyncTarget(folder)
    setSyncName(existing?.name ?? folder.name)
    setProgress(null)
    setSyncResult('')
    setSyncFailures(0)
    setMessage('')
  }

  function handleCloseSync() {
    if (syncing) return
    setSyncTarget(null)
    setProgress(null)
    setSyncResult('')
    setSyncFailures(0)
  }

  async function loadFilesFor(directory: LinkedDirectory) {
    setLoadingFiles(directory.id)
    try {
      const files = await listSyncedFiles(directory.remoteId, directory.name)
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

  async function handleStartSync() {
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
    try {
      const result = await syncRemoteFolder({
        api,
        accessToken: session.accessToken,
        folder: syncTarget,
        folderName: name,
        onProgress: setProgress,
      })
      const existing = directories.find((directory) => directory.remoteId === syncTarget.id)
      const linked: LinkedDirectory = {
        id: existing?.id ?? `${syncTarget.id || Date.now()}`,
        remoteId: syncTarget.id,
        name,
        localPath: displayPath(name),
        localUri: localFolderUri(name),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        lastSyncedAt: result.index.lastSyncedAt,
        fileCount: Object.keys(result.index.entries).length,
        totalBytes: result.totalBytes,
      }
      const nextDirectories = [linked, ...directories.filter((directory) => directory.remoteId !== linked.remoteId)]
      setDirectories(nextDirectories)
      await saveDirectories(nextDirectories)
      setExpandedDirectory(linked.id)
      await loadFilesFor(linked)

      const parts = [`下载 ${result.downloadedFiles} 个文件`]
      if (result.skippedFiles > 0) parts.push(`跳过未变化 ${result.skippedFiles} 个`)
      if (result.deletedFiles > 0) parts.push(`清理本地 ${result.deletedFiles} 个`)
      if (result.failures.length > 0) parts.push(`${result.failures.length} 个失败（${result.failures[0].path}）`)
      setSyncResult(`同步完成：${parts.join('，')}`)
      setSyncFailures(result.failures.length)
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setSyncing(false)
    }
  }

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
        <View style={styles.profileLine}><View style={styles.onlineDot} /><Text style={styles.profileText}>{session.user.displayName || session.user.username} · 已连接</Text><Text style={styles.serverText}>{serverUrl.replace(/^https?:\/\//, '')}</Text></View>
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
              <View style={styles.resultBox}>
                <Ionicons name={syncFailures > 0 ? 'alert-circle-outline' : 'checkmark-circle'} size={17} color={syncFailures > 0 ? colors.error : colors.accent} />
                <Text style={[styles.resultText, syncFailures > 0 && styles.resultTextError]}>{syncResult}</Text>
              </View>
            )}
            <Pressable disabled={syncing} onPress={handleStartSync} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, syncing && styles.disabled]}>
              {syncing ? <ActivityIndicator color={colors.white} /> : <><Text style={styles.primaryButtonText}>{syncResult ? '再次同步' : '开始同步'}</Text><Ionicons name="cloud-download-outline" size={18} color={colors.white} /></>}
            </Pressable>
          </View>
        )}

        <View style={styles.directoryList}>
          {remoteFolders.map((folder) => {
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
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            )
          })}
        </View>
        {remoteFolders.length === 0 && (
          <View style={styles.emptyInline}>
            <Text style={styles.emptyText}>服务器上还没有目录，点右上角 + 新建一个。</Text>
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
            {directories.map((directory) => {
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
                      {loadingFiles === directory.id && <ActivityIndicator color={colors.accent} style={styles.fileLoading} />}
                      {loadingFiles !== directory.id && files && files.length === 0 && <Text style={styles.fileEmpty}>同步索引里还没有文件。</Text>}
                      {files?.slice(0, 200).map((file) => (
                        <View key={file.relativePath} style={styles.fileRow}>
                          <Ionicons name={file.exists ? 'document-outline' : 'alert-circle-outline'} size={15} color={file.exists ? colors.accent : colors.error} />
                          <View style={styles.fileInfo}>
                            <Text style={styles.fileName} numberOfLines={1}>{file.relativePath}</Text>
                            <Text style={styles.fileUri} numberOfLines={1} selectable>{file.fileUri}</Text>
                          </View>
                          <Text style={styles.fileSize}>{formatBytes(file.size)}</Text>
                        </View>
                      ))}
                      {files && files.length > 200 && <Text style={styles.fileEmpty}>仅显示前 200 个文件</Text>}
                      <View style={styles.storageBox}>
                        <Text style={styles.storageTitle}>存储位置</Text>
                        <Text style={styles.storageLabel}>目录</Text>
                        <Text style={styles.storagePath} numberOfLines={3} selectable>{directory.localUri ?? safeLocalFolderUri(directory.name)}</Text>
                        <Text style={styles.storageLabel}>同步索引</Text>
                        <Text style={styles.storagePath} numberOfLines={2} selectable>{safeSyncIndexUri(directory.remoteId)}</Text>
                      </View>
                    </View>
                  )}
                </View>
              )
            })}
          </View>
        )}

        <Text style={styles.footerText}>
          {Platform.OS === 'ios'
            ? `文件保存在「文件」App › 我的 iPhone › SyncNest\n${syncTarget ? displayPath(syncName || syncTarget.name) : '选择目录后开始下载'}`
            : '文件保存在应用专属存储的 SyncNest 目录中'}
        </Text>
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
  profileText: { color: colors.muted, fontSize: 13 },
  serverText: { color: colors.muted, flex: 1, fontSize: 12, marginLeft: 10, textAlign: 'right' },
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
  directoryList: { gap: 12, marginTop: 18 },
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
