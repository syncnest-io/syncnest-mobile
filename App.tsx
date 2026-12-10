import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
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
import { pickDirectory } from './src/directoryPicker'
import { clearSession, loadDirectories, loadSession, saveDirectories, saveSession } from './src/storage'
import type { LinkedDirectory, RemoteFolder, Session } from './src/types'

const DEFAULT_SERVER = 'http://127.0.0.1:8081'

function friendlyError(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试'
}

function initials(value: string): string {
  return value.trim().slice(0, 1).toUpperCase() || 'S'
}

export default function App() {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER)
  const [session, setSession] = useState<Session | null>(null)
  const [directories, setDirectories] = useState<LinkedDirectory[]>([])
  const [remoteFolders, setRemoteFolders] = useState<RemoteFolder[]>([])
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [localPath, setLocalPath] = useState('')
  const [folderName, setFolderName] = useState('')
  const [showForm, setShowForm] = useState(false)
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
    setMessage('')
  }

  async function handlePickDirectory() {
    try {
      const picked = await pickDirectory()
      if (!picked) {
        setMessage('当前设备没有可用的目录选择器，请直接输入目录路径')
        return
      }
      setLocalPath(picked.uri)
      if (!folderName) setFolderName(picked.name)
      setMessage('')
    } catch (error) {
      setMessage(friendlyError(error))
    }
  }

  async function handleLinkDirectory() {
    const path = localPath.trim()
    const name = folderName.trim()
    if (!path || !name) {
      setMessage('请先选择目录，并填写关联名称')
      return
    }
    if (directories.some((directory) => directory.localPath === path)) {
      setMessage('这个目录已经关联过了')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const remote = await api.addFolder(name)
      const linked: LinkedDirectory = {
        id: `${remote.id || Date.now()}`,
        remoteId: remote.id,
        name: remote.name || name,
        localPath: path,
        createdAt: new Date().toISOString(),
      }
      const nextDirectories = [linked, ...directories]
      setDirectories(nextDirectories)
      await saveDirectories(nextDirectories)
      setLocalPath('')
      setFolderName('')
      setShowForm(false)
      await refreshFolders()
    } catch (error) {
      setMessage(friendlyError(error))
    } finally {
      setBusy(false)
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
            <Text style={styles.subtitle}>登录你的 SyncNest 服务器，随时查看并关联同步目录。</Text>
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

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View><Text style={styles.eyebrow}>SYNCNEST MOBILE</Text><Text style={styles.pageTitle}>我的目录</Text></View>
          <Pressable onPress={handleLogout} accessibilityLabel="退出登录" hitSlop={10} style={styles.avatar}><Text style={styles.avatarText}>{initials(session.user.displayName || session.user.username)}</Text></Pressable>
        </View>
        <View style={styles.profileLine}><View style={styles.onlineDot} /><Text style={styles.profileText}>{session.user.displayName || session.user.username} · 已连接</Text><Text style={styles.serverText}>{serverUrl.replace(/^https?:\/\//, '')}</Text></View>
        <View style={styles.summary}><View><Text style={styles.summaryLabel}>已关联目录</Text><Text style={styles.summaryValue}>{directories.length}</Text></View><View style={styles.summaryDivider} /><View><Text style={styles.summaryLabel}>服务器目录</Text><Text style={styles.summaryValue}>{remoteFolders.length}</Text></View><View style={styles.summaryIcon}><Ionicons name="cloud-done-outline" size={23} color={colors.accent} /></View></View>
        {!!message && <View style={styles.notice}><Ionicons name="information-circle-outline" size={18} color={colors.accent} /><Text style={styles.noticeText}>{message}</Text></View>}
        <View style={styles.sectionHeader}><View><Text style={styles.sectionTitle}>关联目录</Text><Text style={styles.sectionHint}>选择本机目录并同步到服务器</Text></View><Pressable onPress={() => { setShowForm(!showForm); setMessage('') }} accessibilityLabel="添加关联目录" style={styles.addButton}><Ionicons name={showForm ? 'close' : 'add'} size={20} color={colors.white} /></Pressable></View>
        {showForm && <View style={styles.addPanel}><Text style={styles.panelTitle}>新建关联</Text><Text style={styles.label}>本机目录</Text><View style={styles.pathRow}><TextInput value={localPath} onChangeText={setLocalPath} placeholder="/Documents/SyncNest" placeholderTextColor={colors.muted} style={[styles.input, styles.pathInput]} autoCapitalize="none" /><Pressable onPress={handlePickDirectory} style={styles.pickButton}><Ionicons name="folder-open-outline" size={18} color={colors.accent} /><Text style={styles.pickText}>选择</Text></Pressable></View><Text style={styles.label}>关联名称</Text><TextInput value={folderName} onChangeText={setFolderName} placeholder="例如：工作资料" placeholderTextColor={colors.muted} style={styles.input} /><Pressable disabled={busy} onPress={handleLinkDirectory} style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed, busy && styles.disabled]}>{busy ? <ActivityIndicator color={colors.white} /> : <><Text style={styles.primaryButtonText}>确认关联</Text><Ionicons name="link-outline" size={18} color={colors.white} /></>}</Pressable></View>}
        {directories.length === 0 && !showForm ? <View style={styles.emptyState}><View style={styles.emptyIcon}><Ionicons name="folder-open-outline" size={29} color={colors.accent} /></View><Text style={styles.emptyTitle}>还没有关联目录</Text><Text style={styles.emptyText}>关联一个本机目录后，它会出现在你的 SyncNest 服务器中。</Text><Pressable onPress={() => setShowForm(true)} style={styles.secondaryButton}><Ionicons name="add" size={18} color={colors.accent} /><Text style={styles.secondaryButtonText}>添加第一个目录</Text></Pressable></View> : <View style={styles.directoryList}>{directories.map((directory) => <View key={directory.id} style={styles.directoryCard}><View style={styles.folderIcon}><Ionicons name="folder" size={22} color={colors.accent} /></View><View style={styles.directoryInfo}><Text style={styles.directoryName}>{directory.name}</Text><Text numberOfLines={1} style={styles.directoryPath}>{directory.localPath}</Text><View style={styles.statusLine}><View style={styles.onlineDot} /><Text style={styles.statusText}>已关联</Text></View></View><Ionicons name="chevron-forward" size={19} color={colors.muted} /></View>)}</View>}
      </ScrollView>
    </SafeAreaView>
  )
}

const colors = { background: '#F6F8F7', panel: '#FFFFFF', ink: '#17231F', muted: '#71807A', line: '#E3EAE6', accent: '#1D7A5E', accentDark: '#125640', white: '#FFFFFF', error: '#B64C48' }

const styles = StyleSheet.create({
  flex: { flex: 1 }, safeArea: { flex: 1, backgroundColor: colors.background }, center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }, loadingText: { color: colors.muted, marginTop: 12, fontSize: 14 }, loginContainer: { flexGrow: 1, padding: 28, paddingTop: 62 }, brandMark: { width: 52, height: 52, borderRadius: 17, backgroundColor: '#DDF0E8', alignItems: 'center', justifyContent: 'center', marginBottom: 28 }, eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.2 }, title: { color: colors.ink, fontSize: 32, fontWeight: '800', lineHeight: 39, marginTop: 13, maxWidth: 330 }, subtitle: { color: colors.muted, fontSize: 15, lineHeight: 23, marginTop: 14, maxWidth: 330 }, formBlock: { marginTop: 35 }, label: { color: colors.ink, fontSize: 13, fontWeight: '700', marginBottom: 8, marginTop: 17 }, input: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, borderRadius: 12, color: colors.ink, fontSize: 15, minHeight: 50, paddingHorizontal: 15 }, errorText: { color: colors.error, fontSize: 13, lineHeight: 19, marginTop: 14 }, primaryButton: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 12, flexDirection: 'row', gap: 9, justifyContent: 'center', minHeight: 52, marginTop: 22, paddingHorizontal: 18 }, primaryButtonText: { color: colors.white, fontSize: 15, fontWeight: '800' }, pressed: { opacity: 0.82 }, disabled: { opacity: 0.55 }, footerText: { color: colors.muted, fontSize: 12, marginTop: 28, textAlign: 'center' }, container: { padding: 22, paddingBottom: 44 }, header: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingTop: 12 }, pageTitle: { color: colors.ink, fontSize: 30, fontWeight: '800', marginTop: 7 }, avatar: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 20, height: 40, justifyContent: 'center', width: 40 }, avatarText: { color: colors.white, fontSize: 16, fontWeight: '800' }, profileLine: { alignItems: 'center', flexDirection: 'row', marginTop: 12 }, onlineDot: { backgroundColor: '#42A67A', borderRadius: 4, height: 8, marginRight: 7, width: 8 }, profileText: { color: colors.muted, fontSize: 13 }, serverText: { color: colors.muted, flex: 1, fontSize: 12, marginLeft: 10, textAlign: 'right' }, summary: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 16, flexDirection: 'row', marginTop: 24, minHeight: 96, paddingHorizontal: 20 }, summaryLabel: { color: colors.muted, fontSize: 12, fontWeight: '600' }, summaryValue: { color: colors.ink, fontSize: 27, fontWeight: '800', marginTop: 5 }, summaryDivider: { backgroundColor: '#C9DFD4', height: 42, marginHorizontal: 28, width: 1 }, summaryIcon: { alignItems: 'flex-end', flex: 1 }, notice: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 10, flexDirection: 'row', gap: 8, marginTop: 16, padding: 12 }, noticeText: { color: colors.accentDark, flex: 1, fontSize: 13, lineHeight: 18 }, sectionHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', marginTop: 32 }, sectionTitle: { color: colors.ink, fontSize: 20, fontWeight: '800' }, sectionHint: { color: colors.muted, fontSize: 12, marginTop: 5 }, addButton: { alignItems: 'center', backgroundColor: colors.accent, borderRadius: 12, height: 42, justifyContent: 'center', width: 42 }, addPanel: { backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 16, borderWidth: 1, marginTop: 17, padding: 17 }, panelTitle: { color: colors.ink, fontSize: 16, fontWeight: '800' }, pathRow: { alignItems: 'center', flexDirection: 'row', gap: 9 }, pathInput: { flex: 1 }, pickButton: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 11, flexDirection: 'row', gap: 5, height: 50, justifyContent: 'center', paddingHorizontal: 13 }, pickText: { color: colors.accent, fontSize: 13, fontWeight: '800' }, emptyState: { alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 16, borderWidth: 1, marginTop: 18, padding: 30 }, emptyIcon: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 17, height: 58, justifyContent: 'center', width: 58 }, emptyTitle: { color: colors.ink, fontSize: 17, fontWeight: '800', marginTop: 17 }, emptyText: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 8, maxWidth: 280, textAlign: 'center' }, secondaryButton: { alignItems: 'center', borderColor: '#BBDCCD', borderRadius: 11, borderWidth: 1, flexDirection: 'row', gap: 6, marginTop: 20, minHeight: 44, paddingHorizontal: 16 }, secondaryButtonText: { color: colors.accent, fontSize: 13, fontWeight: '800' }, directoryList: { gap: 12, marginTop: 18 }, directoryCard: { alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.line, borderRadius: 15, borderWidth: 1, flexDirection: 'row', minHeight: 90, padding: 15 }, folderIcon: { alignItems: 'center', backgroundColor: '#E9F4EF', borderRadius: 13, height: 48, justifyContent: 'center', marginRight: 13, width: 48 }, directoryInfo: { flex: 1, minWidth: 0 }, directoryName: { color: colors.ink, fontSize: 15, fontWeight: '800' }, directoryPath: { color: colors.muted, fontSize: 12, marginTop: 5 }, statusLine: { alignItems: 'center', flexDirection: 'row', marginTop: 8 }, statusText: { color: colors.accent, fontSize: 11, fontWeight: '700' },
})
