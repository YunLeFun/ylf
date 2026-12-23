# @yunlefun/deploy-apple

零运行时依赖的 YunLeFun Apple 发布与 App Store Connect 辅助 CLI，配合社区开源的 [`asc`](https://github.com/rudrankriyam/App-Store-Connect-CLI) 使用（无需 Ruby / fastlane）。

## 解决的问题

- 统一封装 `xcodegen` + `xcodebuild archive` + `xcodebuild -exportArchive`。
- 自动在 `-exportArchive` 时将 `PATH` 隔离为 `/usr/bin:/bin:/usr/sbin:/sbin`，避免 Homebrew GNU `rsync` 引发 `IDEDistributionCreateIPAStep` 失败。
- 自动从本地忽略文件 `apps/ios/Config/Local.xcconfig` 读取 `DEVELOPMENT_TEAM`。
- `review-sync` 从已有 App Store 版本或本机私密文件 `~/.config/yunlefun/apple-review-contact.json`（`0600`）复用审核联系人与模拟测试账号，**全程不打印任何隐私信息或密码**。

## 使用

```sh
deploy-apple testflight --spec apps/ios/project.yml --project apps/ios/YunBot.xcodeproj --scheme YunBot --app 6832057985
deploy-apple status --app 6832057985
deploy-apple validate --app 6832057985 --version-id <VERSION_ID>
deploy-apple review-sync --to-version-id <TARGET_VERSION_ID> --contact-file ~/.config/yunlefun/apple-review-contact.json
```

上线核对清单见 [`docs/app-store-review-checklist.md`](docs/app-store-review-checklist.md)。
