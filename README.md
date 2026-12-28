# ylf

YunLeFun 的公共 SDK 与 CLI monorepo，统一维护 `@yunlefun/*` 包。各包独立版本、独立发布，源码使用 MIT 许可；业务服务和生产凭据由各应用独立管理。

| 包                                                                        | 用途                                                                                      |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`@yunlefun/sso`](packages/sso)                                           | 跨站 SSO 客户端和协议                                                                     |
| [`@yunlefun/server-session`](packages/server-session)                     | 服务端会话和 H3 帮助函数                                                                  |
| [`@yunlefun/server-session-cloudbase`](packages/server-session-cloudbase) | CloudBase 会话存储适配器                                                                  |
| [`@yunlefun/support-client`](packages/support-client)                     | 支持入口、私密反馈提交和可选飞书工单镜像                                                  |
| [`@yunlefun/auth`](packages/auth)                                         | OAuth 2.0 + PKCE Web 登录与 Edge/Server 验签 SDK                                          |
| [`YunleAuth` / `YunleAuthBrowser`](packages/apple-auth)                   | iOS/macOS OAuth 2.0 + PKCE 客户端与 Keychain 会话状态机                                   |
| [`fun.yunle:auth`](packages/android-auth)                                 | Android OAuth 2.0 + PKCE 客户端与 KeyStore 会话状态机                                     |
| [`fun.yunle:updater`](packages/android-updater)                           | Android 应用内更新检测、SHA-256 校验与系统安装器 SDK                                      |
| [`fun.yunle:support-ui`](packages/android-support)                        | Android Compose 作品推荐、离线图标与社交媒体分组                                          |
| [`publish-android-r2`](.github/actions/publish-android-r2)                | 可复用 Android APK 发布至 `dl.yunle.fun` (R2) Composite Action                            |
| [`publish-release-r2`](.github/actions/publish-release-r2)                | 可复用多端安装包发布至 `dl.yunle.fun/<product>/clients-latest.json` (R2) Composite Action |
| [`release-notes`](.github/actions/release-notes)                          | 多端单 `CHANGELOG.md` 只读解析与受管区块合并 Composite Action                             |
| [`Yunle.Auth` / `Yunle.Auth.WinUI`](packages/windows-auth)                | Windows (.NET 10) OAuth 2.0 + PKCE、DPAPI 与桌面 DPoP SDK                                 |
| [`YunleSupportUI`](packages/apple-support)                                | iOS/macOS 推荐作品、反馈菜单与 TestFlight 指引                                            |
| [`@yunlefun/deploy-apple`](packages/deploy-apple)                         | Apple TestFlight 上传（`rsync` 隔离）、校验与审核信息复用 CLI                             |
| [`ylf`](packages/ylf)                                                     | 云乐坊 CLI                                                                                |

```sh
pnpm add @yunlefun/support-client@^0.4.0
```

SDK 发布使用 GitHub Actions 和 npm Trusted Publishing（OIDC），见[发布指南](.github/workflows/RELEASING.md)。Support 主服务与业务数据继续由私有仓库管理。

SDK 在线文档见 [docs.yunle.fun/sdk](https://docs.yunle.fun/sdk/)：

- 推荐作品接入与目录维护：[在线文档](https://docs.yunle.fun/sdk/support/recommendations) · [源文件](docs/guide/apple-recommendations.md)
- 原生支持中心接入：[在线文档](https://docs.yunle.fun/sdk/support/native-support) · [源文件](docs/guide/native-support.md)
- 多端发布日志 Action：[源文件](docs/guide/release-notes.md)

CLI 用户文档见 [`packages/ylf/README.md`](packages/ylf/README.md)，Pages 完整指南见 <https://wiki.yunle.fun/technical/frontend/cloud-storage/pages-hosting>。

## Todo

GitHub Actions CI for cargo publish & release.

- pnpm monorepo
