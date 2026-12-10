# SyncNest Mobile

基于 Expo 的 React Native 客户端首版，支持登录 SyncNest Server、选择（或手动输入）本机目录，并通过 `DesktopService/AddFolder` 将目录关联到服务器。

## 开发

需要 Node.js 20+、Expo CLI 和 Android Studio 或 Xcode。

```bash
npm install
npm run start
```

默认服务器地址为 `http://127.0.0.1:8081`。Android 模拟器访问宿主机服务时通常使用 `http://10.0.2.2:8081`，真机请填写电脑在局域网中的地址。

### 当前范围

- 使用 DesktopAuthService 登录，并用 Expo SecureStore 保存会话令牌
- 读取服务器上的同步根目录
- 通过原生系统目录选择器（支持时）或手动路径关联本机目录
- 将本地关联记录保存到设备安全存储，重启后仍可查看

后续可在 `src/api.ts` 扩展目录内容列表、变更游标和文件传输接口；首版特意把 API 层独立出来，避免 UI 与同步实现耦合。
