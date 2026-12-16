# SyncNest Mobile

基于 Expo 的 React Native 客户端，支持登录 SyncNest Server，并把服务器上的同步目录下载到手机本地，供离线查看。

## 开发

需要 Node.js 20+、Expo CLI 和 Android Studio 或 Xcode。

```bash
npm install
npm run start
```

默认服务器地址为 `http://127.0.0.1:8081`。Android 模拟器访问宿主机服务时通常使用 `http://10.0.2.2:8081`，真机请填写电脑在局域网中的地址。

### 当前范围

- 使用 DesktopAuthService 登录，并用 Expo SecureStore 保存会话令牌
- 通过 `DirectoryService/ListFolders` 列出服务器上的同步目录
- 点选服务器目录后，递归调用 `DesktopService/ListDirectory` 扫描文件，逐个
  `PrepareDownload` 并用 Bearer token 下载到手机 `Documents/SyncNest/<目录名>`
- 按 revision / contentHash 做增量同步，重复同步只下载变化的文件，并清理服务器上已删除的文件
- 本地同步索引保存在应用文档目录的 `.syncnest/index/<folderId>.json`，关联记录保存在 SecureStore
- 已同步目录卡片可展开查看本机文件列表、每个文件的完整 `file://` 路径、目录位置与索引位置，方便调试
- 可通过 `DesktopService/AddFolder` 在服务器上新建空目录
- iOS 已开启 `UIFileSharingEnabled` 与 `LSSupportsOpeningDocumentsInPlace`，同步文件可在「文件」App 的 SyncNest 文件夹中查看

后续可扩展：后台自动同步、`ListEntryChanges` 游标增量、上传（手机 → 服务器）以及 Android 公共目录（SAF）写入。
