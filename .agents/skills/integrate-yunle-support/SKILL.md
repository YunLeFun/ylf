---
name: integrate-yunle-support
description: 将云乐坊产品（Web、服务端、Apple iOS/macOS、Windows WinUI/.NET）快速接入 YunLeFun Support（support.yunle.fun）。当需要接入意见反馈入口、私密工单、schema v1/v2 脱敏诊断日志上传，或避免重复手写访客会话/CSRF HTTP 客户端时使用。
---

# 接入 YunLeFun Support

不要在各应用仓库重复手写 `__Host-ylf-support-guest`、`x-csrf-token`、`ticketUrl` 安全校验或诊断上传状态机。统一复用 `YunLeFun/ylf` 提供的共享客户端包。

## 1. 按平台选择共享包

| 平台 / 场景                    | 使用包                                                                                          | 严禁                                         |
| ------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Web 无密钥入口**             | `@yunlefun/support-client` → `buildSupportUrl(...)`                                             | 在 URL 里塞正文、token 或未脱敏路径          |
| **服务端代理提交**             | `@yunlefun/support-client/server` → `createSupportServerClient(...)`                            | 把 ES256 私钥放入前端/客户端包               |
| **Apple（iOS / macOS）**       | `YunleFeedback`（SwiftPM，位于 `YunLeFun/ylf`）→ `YunleFeedbackView` 或 `SupportFeedbackClient` | 在业务 App 里另写 `SupportFeedbackService`   |
| **Windows（WinUI / .NET 10）** | `Yunle.Support`（`packages/windows-support`）→ `SupportFeedbackClient`                          | 在业务 App 里另写 `SupportFeedbackClient.cs` |

## 2. 使用 `yunle-support` CLI 快速生成与校验

```bash
# 查看已注册产品 ID 与意图
npx yunle-support products --json

# 生成规范跳转 URL
npx yunle-support url --product saier --intent ticket --source saier-web --version 0.4.0

# 生成各平台标准接入代码片段（web | server | apple | windows）
npx yunle-support snippet --product saier --platform apple --app-name 云绘

# 端到端合成验收（不输出 cookie / CSRF / #access=... 私密链接；验收后需由维护者清理合成工单）
npx yunle-support verify --product saier --diagnostics v2
```

## 3. 随单诊断协议选择

- **`schema: 1`**（`YunleDiagnostics`）：强类型事件白名单时间线（适合 iOS / 轻量端），上限 64 条事件。
- **`schema: 2`**：运行期诊断包（`environment` / `events` / `logs` / `crashSummary`），上限 **64 KiB**。
  - 客户端采集阶段应先脱敏本机路径与凭据；Support 服务端在入库前会再次执行正则脱敏（Windows/macOS/Linux 用户路径、Bearer/JWT、敏感键、URL query、邮箱、手机号）。
  - 附件保留 7 天，过期自动清理；上传失败不得回滚已创建的工单，应允许用户单独「重试上传诊断日志」。

## 4. 新增产品前核对

如果目标 `productId` 不在 `npx yunle-support products` 中，先在 `YunLeFun/support` 与 `YunLeFun/ylf` 完成产品登记与维护者上线授权（参考 `YunLeFun/support/.agents/skills/integrate-yunle-support/SKILL.md`）。
