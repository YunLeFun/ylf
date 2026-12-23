# 云乐坊 Apple App Store 上线与审核清单

> 本清单**不包含任何个人隐私联系方式或账号密码**。敏感审核联系人统一存放在本机仓库外的 `~/.config/yunlefun/apple-review-contact.json`（权限 `0600`），建议同时备份到飞书私密知识库（仅自己可见）。

## 一、官方统一链接

| 用途            | URL                                           |
| :-------------- | :-------------------------------------------- |
| 隐私政策        | `https://www.yunle.fun/docs/privacy-policy`   |
| 服务条款        | `https://www.yunle.fun/docs/terms-of-service` |
| 技术支持        | `https://support.yunle.fun`                   |
| 官网 / 营销网址 | `https://www.yunle.fun`                       |
| 版权模板        | `© 2026 云乐坊 YunLeFun`                      |

## 二、构建与上传（社区工具 + `@yunlefun/deploy-apple`）

本机优先使用 Homebrew 安装的 [`asc`](https://github.com/rudrankriyam/App-Store-Connect-CLI) CLI（App Store Connect API，无需 Ruby/fastlane 环境）。`@yunlefun/deploy-apple` 封装了以下跨项目通用护栏：

1. 自动读取忽略提交的 `apps/ios/Config/Local.xcconfig` 中的 `DEVELOPMENT_TEAM`。
2. `xcodebuild -exportArchive` 自动隔离 `PATH=/usr/bin:/bin:/usr/sbin:/sbin`，避免 Homebrew GNU `rsync` 触发 `--extended-attributes: unknown option`。
3. 复用 `asc` 执行状态查询、构建挂载、校验与脱敏审核信息同步。

```sh
# 1) 归档并上传 TestFlight
deploy-apple testflight \
  --spec apps/ios/project.yml \
  --project apps/ios/YunBot.xcodeproj \
  --scheme YunBot \
  --app 6832057985

# 2) 从已有 App 复制审核联系人（或使用本机 ~/.config/yunlefun/apple-review-contact.json），可选同步模拟账号与备注（不打印任何明文）
deploy-apple review-sync \
  --to-version-id <TARGET_VERSION_ID> \
  --from-version-id <SOURCE_VERSION_ID> \
  --save-contact \
  --demo-file ~/.config/yunlefun/ylf_test_bot_1.json \
  --notes-file docs/review-notes.txt

# 3) 挂载构建版本并执行提交前校验
asc versions attach-build --version-id <TARGET_VERSION_ID> --build-id <BUILD_ID>
deploy-apple validate --app 6832057985 --version-id <TARGET_VERSION_ID>
```

## 三、提审前合规核对

- [ ] **应用图标**：`AppIcon-1024.png` 为 `1024×1024` 无透明通道 RGB PNG（`hasAlpha: no`）。
- [ ] **多语言**：使用 Apple 官方 `Localizable.xcstrings` + `InfoPlist.xcstrings`；`project.yml` 声明 `knownRegions: [zh-Hans, en]`。
- [ ] **隐私清单与标签**：`PrivacyInfo.xcprivacy`（含主 App 与所有 Extension）与 App Store Connect「App 隐私」已发布状态完全一致。
- [ ] **账号注销**：支持应用内完整注销账号（Guideline 5.1.1(v)）。
- [ ] **AI 能力合规**：如含 AI 对话，提供消息举报/反馈入口与免责声明；中国大陆上架前确认 AIGC 备案与安全评估要求。
- [ ] **App 信息完整**：主分类、内容版权声明、年龄分级、价格与销售范围已配置完毕。
- [ ] **审核测试账号**：通过 Admin `模拟手机号` 申请（复用开放平台客户端目录），执行 `node scripts/simulated-login.mjs apply <traceId> --confirm-production` 后，实测完整 OAuth 密码登录链路并在 Review Notes 中写明入口（**切换到「密码登录」tab，无需短信验证码**）。
- [ ] **审核联系人**：通过 `deploy-apple review-sync` 从 `~/.config/yunlefun/apple-review-contact.json`（`0600`）填入，**禁止写入仓库、日志或聊天记录**。
