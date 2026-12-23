# SyncNest Mobile

基于 Expo 的 React Native 客户端，支持登录 SyncNest Server，并把服务器上的同步目录下载到手机本地，供离线查看。

## 开发

需要 Node.js 20+、Expo CLI 和 Android Studio 或 Xcode。

```bash
npm install
npm run start
```

后台任务在 Android 需要 development build 或正式原生构建，Expo Go 不执行系统级后台任务；系统对后台执行时间和频率也可能进行调整。

默认服务器地址为 `http://127.0.0.1:8081`。Android 模拟器访问宿主机服务时通常使用 `http://10.0.2.2:8081`，真机请填写电脑在局域网中的地址。

### 当前范围

- 使用 DesktopAuthService 登录，并用 Expo SecureStore 保存会话令牌
- 通过 `DirectoryService/ListFolders` 列出服务器上的同步目录
- 点选服务器目录后，递归调用 `DesktopService/ListDirectory` 扫描文件，逐个
  `PrepareDownload` 并用 Bearer token 下载到手机的账号隔离目录
- 按 revision / contentHash 做增量同步，重复同步只下载变化的文件，并清理服务器上已删除的文件
- 首次同步后通过 `ListEntryChanges` 保存并消费远端变更游标，后续同步只处理新增、更新、移动和删除记录；游标保存在账号隔离的 `.syncnest/index/<folderId>.json`
- 服务端未提供变更游标接口时自动回退到递归全量扫描
- 已同步目录卡片可展开查看本机文件列表、每个文件的完整 `file://` 路径、目录位置与索引位置，方便调试
- 可通过 `DesktopService/AddFolder` 在服务器上新建空目录
- 受保护请求遇到 access token 过期时，会用 refresh token 刷新并自动重试，并把刷新后的令牌继续保存在 SecureStore
- 登录后会定时探测服务器状态，应用回到前台时立即检查，并显示版本与延迟
- 单个文件下载最多自动重试 3 次，失败项支持单独重试或批量重试；未完成下载保留 `.part` 文件，Android 会按已有字节数使用 HTTP Range 继续下载
- 支持远端目录浏览、搜索、排序、新建子目录、重命名和删除，也支持远端目录重命名与删除确认
- 同步时会计算本地文件 SHA-256，识别本地新增、修改和删除并自动上传或删除远端项目；本地变更与服务器变更冲突时可选择保留本地、保留服务器或另存本地副本
- 另存的本地冲突副本保存在同步目录下的 `.syncnest-conflicts/<时间戳>/`，不会再次参与同步
- 已同步文件可手动上传回服务器，传输记录会持久化保存；上传失败会自动终止服务端上传会话
- 设置页支持修改密码、查看设备会话、退出单个设备或其他设备
- iOS 已开启 `UIFileSharingEnabled` 与 `LSSupportsOpeningDocumentsInPlace`，同步文件可在「文件」App 的 SyncNest 文件夹中查看
- 设置页支持后台自动同步，可选择检查间隔、仅 Wi-Fi 和仅充电，并在后台同步完成或失败时发送通知；应用回到前台时会自动补同步

后续可扩展：Android 公共目录（SAF）写入。
