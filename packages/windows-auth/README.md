# Yunle.Auth & Yunle.Auth.WinUI (Windows / .NET 10 LTS)

YunLeFun Windows 原生应用认证 SDK（.NET 10 LTS），与 `@yunlefun/auth`、`YunleAuth`、`fun.yunle:auth` 共享同一套 `packages/auth-conformance` 协议向量，同时提供面向桌面工具的 Device Grant + DPoP 抽象，供 `todo-windows` 与未来原生 Windows 客户端（如原生版 `skykeeper`）复用。

## 模块分层

- **`Yunle.Auth`**（`net10.0`，纯平台无关 .NET）：
  - `OAuthProtocol` & `PkceUtils`：RFC 7636（PKCE S256）、RFC 8252（Native Apps）、RFC 9207（`iss` 严格校验）、OIDC UserInfo 校验与头像 URL 净化。
  - `YunleAuthClient`：单写者会话状态机，串行化刷新、先落盘轮换后 `refresh_token` 再唤醒等待者、`sessionGeneration` 围栏防止退出后回写。
  - `YunleAccountClient`：统一账号注销与 RFC 9470 Step-Up 授权（禁止 `offline_access`）。
  - `DesktopDeviceGrantClient`：`POST /desktop-auth`（`startDeviceAuth` / `pollDeviceToken` / `refreshEntitlement` / `revokeEntitlement`）+ `IDpopProofSigner` 抽象，供 Skykeeper 等桌面权益客户端复用。
- **`Yunle.Auth.WinUI`**（`net10.0-windows10.0.22621.0`）：
  - `DpapiAuthSessionStorage`：基于本机用户态 DPAPI（`ProtectedData` + `%LOCALAPPDATA%` 原子落盘），避免 `PasswordVault` 跨机漫游触发刷新令牌重放吊销。
  - `WinUiProtocolAuthBroker`：拉起系统默认浏览器并接收单实例协议激活回调 URI。

## 本地与 CI 校验

```bash
# macOS / Linux / Windows 均可直接运行 Core 与 Conformance 校验
dotnet test packages/windows-auth/tests/Yunle.Auth.Tests/Yunle.Auth.Tests.csproj --configuration Release

# Windows 上完整构建（含 Yunle.Auth.WinUI）
dotnet build packages/windows-auth/Yunle.WindowsAuth.slnx --configuration Release
```
