# 多端发布日志 Action（`release-notes`）

`YunLeFun/ylf/.github/actions/release-notes` 提供零依赖的 Composite Action 与本地发布准备脚本，用于在**单一根 `CHANGELOG.md` + 只读 CI** 架构下，解决多端独立发版（Android / Windows / iOS / macOS / Web）时的更新日志提取、受管区块合并与并发冲突问题。

## 设计原则

- **单一 `CHANGELOG.md`**：不拆分为多个平台/版本日志文件。通过标题显式声明平台（例如 `## 未发布 · iOS 1.0 (27) 与 macOS 1.0 (7)`）及可选行内前缀 `[Android]` / `[iOS]` / `[macOS]` / `[Apple]` / `[Windows]` / `[Web]` 隔离各端条目。
- **CI 全程只读**：发布 workflow 只读取 `CHANGELOG.md`（若无匹配区块则按平台路径回退到上一平台 tag 以来的 Conventional Commits，再兜底为默认文案），**永不**在 CI 中 `git push` 回 `main`。
- **受管区块幂等合并**：`merge-body` 命令使用 `<!-- <marker>:start -->` / `<!-- <marker>:end -->` 标记局部替换 GitHub Release 正文，保留人工补充内容。
- **安全输出与限长**：通过 `crypto.randomBytes(12).toString('hex')` 生成随机 heredoc 分隔符写入 `GITHUB_OUTPUT`；支持 `--max-length` 按行安全截断（例如 iOS TestFlight 4000 字符限制）。

## Action 接入示例

固定到已验证的 tag（当前为 `release-notes-v0.1.0`）：

### Apple（iOS TestFlight / macOS DMG）

```yaml
- name: Resolve Apple release notes
  id: notes
  if: inputs.mode == 'publish'
  uses: YunLeFun/ylf/.github/actions/release-notes@release-notes-v0.1.0
  with:
    platform: ${{ inputs.platform }}
    tag: ${{ inputs.tag }}
    version: ${{ steps.meta.outputs.version }}
    build: ${{ steps.meta.outputs.build }}
    format: ${{ inputs.platform == 'ios' && 'plain' || 'markdown' }}
    max-length: ${{ inputs.platform == 'ios' && '4000' || '' }}
    override-notes: ${{ inputs.notes }}
```

### Android（解析 + 受管区块合并）

```yaml
- name: Generate Android release notes
  uses: YunLeFun/ylf/.github/actions/release-notes@release-notes-v0.1.0
  with:
    platform: android
    tag: ${{ steps.meta.outputs.tag }}
    format: markdown
    output: ${{ runner.temp }}/android-changelog.md

- name: Merge Android release body
  uses: YunLeFun/ylf/.github/actions/release-notes@release-notes-v0.1.0
  with:
    command: merge-body
    existing-file: ${{ runner.temp }}/android-existing-body.md
    changelog-marker: android-changelog
    changelog-file: ${{ runner.temp }}/android-changelog.md
    assets-marker: android-assets
    assets-file: ${{ runner.temp }}/android-assets-notes.md
    output: ${{ runner.temp }}/android-release-notes.md
```

### Windows / Web

```yaml
- name: Resolve Windows release notes
  id: notes
  uses: YunLeFun/ylf/.github/actions/release-notes@release-notes-v0.1.0
  with:
    platform: windows
    tag: ${{ steps.meta.outputs.tag }}
    version: ${{ steps.meta.outputs.version }}
    format: markdown
    cwd: todo
```

```yaml
- name: Resolve Web release notes
  id: notes
  continue-on-error: true
  uses: YunLeFun/ylf/.github/actions/release-notes@release-notes-v0.1.0
  with:
    platform: web
    tag: ${{ steps.meta.outputs.release_label }}
    format: markdown
```

## 自定义配置（`.github/release-notes.json`）

如果业务仓库的目录结构或 tag 规则与默认五端布局不同，可在目标仓库放置 `.github/release-notes.json`（或通过 `config` 参数指定路径）：

```json
{
  "changelog": "CHANGELOG.md",
  "fallbackBullet": "例行维护与稳定性优化。",
  "platforms": {
    "android": {
      "paths": ["apps/android"],
      "tagGlobs": ["v[0-9]*.[0-9]*.[0-9]*"],
      "tagRegex": "^v(\\d+\\.\\d+\\.\\d+)$"
    }
  },
  "versionFiles": {
    "androidGradle": "apps/android/app/build.gradle.kts",
    "iosProject": "apps/ios/project.yml",
    "macosProject": "apps/macos/project.yml",
    "appleReleaseDoc": "docs/apple-release.md"
  }
}
```

## 本地发版准备脚本（`prepare-release.mjs`）

在发版前可本地运行脚本预填 `CHANGELOG.md` 并同步版本号（不会自动提交或推送）：

```sh
# 预览 Apple 下一轮 build 与日志
node ../ylf/.github/actions/release-notes/prepare-release.mjs --platform apple --dry-run

# 准备 Android 新版本（同版本重复执行保持 versionCode 幂等）
node ../ylf/.github/actions/release-notes/prepare-release.mjs --platform android --version 0.1.8
```

## 输出变量（`command: resolve`）

| 输出       | 说明                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------- |
| `notes`    | 解析并格式化后的更新说明文本                                                             |
| `source`   | 来源：`override` / `changelog-version` / `changelog-unreleased` / `git-log` / `fallback` |
| `prev_tag` | 回退到 git commit 时使用的上一平台 tag（其他来源为空）                                   |
