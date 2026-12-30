# 多端发布日志 Action（`release-notes`）

`YunLeFun/ylf/.github/actions/release-notes` 提供零依赖的 Composite Action 与本地发布准备脚本，用于在**单一根 `CHANGELOG.md` + CI 对 `CHANGELOG.md` 与 `main` 只读**的架构下，解决多端独立发版（Android / Windows / iOS / macOS / Web）时的更新日志校验、提取、受管区块合并与并发冲突问题。

## 分层语言规范

- **Git Commit 与 PR 标题**：统一使用英文 Conventional Commits（`feat(scope): ...`、`fix(scope): ...`）。
- **中文 C 端产品（如 `YunLeFun/todo`）**：根目录单一 `CHANGELOG.md` 维护面向用户的简体中文条目；发版前由开发者或 AI 依据英文提交历史预整理并审阅后提交，CI 仅做确定性提取与严格校验，**不在 CI 内调用 LLM 翻译**。
- **开源工具 / SDK（如 `YunLeFun/ylf` npm 包、`el-bot`）**：以英文发布记录为准，面向中文社群的通知单独整理中文摘要。

## 核心能力与安全契约

- **单一 `CHANGELOG.md`**：通过标题显式声明平台（例如 `## web-v0.1.11 (2026-12-30)`、`## 未发布 · iOS 1.0 (28) 与 macOS 1.0 (8)`）及可选行内前缀 `[Android]` / `[iOS]` / `[macOS]` / `[Apple]` / `[Windows]` / `[Web]` 隔离各端条目。
- **可配置缺失策略（`missing-changelog`）**：
  - `git-log`（共享 Action 默认，向后兼容）：未命中合规区块时输出告警并回退至上一平台 tag 以来的 Conventional Commits（保留 `(#123)` 引用便于追溯）。
  - `fallback`：跳过 `git log` 读取，输出告警并直接降级为 `fallbackBullet`（确保原始提交文本不会泄露到用户群通知）。
  - `error`（C 端正式发版推荐）：缺少合规区块、存在 `<!-- TODO: ... -->` 草稿标记、平台筛选后为空、通用 `## 未发布` 不匹配显式版本，或标题版本 / 构建号与请求冲突时直接失败阻断发版。
- **草稿标记保护**：`prepare-release.mjs` 未提供 `--notes-file` 时会写入 `<!-- TODO: curate-release-notes -->` 草稿标记；`parseChangelogSections` 在剔除 HTML 注释时仍保留草稿状态，严格模式会拒绝发布未整理草稿。
- **严格身份校验**：Apple 平台（`ios` / `macos`）校验 `version` + `build` 一致性（例如 `macos-v1.0.4` 携带 `build 99` 时拒绝匹配 `macOS 1.0 (9) · macos-v1.0.4`）；非 Apple 平台归一化 Windows 3/4 段版本号并禁止前缀误匹配（如 `v0.1.1` 不匹配 `v0.1.10`）。
- **受管区块幂等合并**：`merge-body` 使用 `<!-- <marker>:start -->` / `<!-- <marker>:end -->` 局部更新 GitHub Release 正文，保留人工备注。
- **安全输出与限长**：通过 `crypto.randomBytes(12).toString('hex')` 生成随机 heredoc 分隔符写入 `GITHUB_OUTPUT`；支持 `--max-length` 按行安全截断（例如 iOS TestFlight 4000 字符限制）。

## Action 接入示例

生产工作流建议固定到 **完整 40 位 Commit SHA**（并附带版本注释，例如 `release-notes-v0.2.0`）：

### Web / Android / Windows（严格校验模式）

```yaml
- name: Generate Web release notes
  id: notes
  if: steps.meta.outputs.should_promote == 'true'
  uses: YunLeFun/ylf/.github/actions/release-notes@<commit-sha> # release-notes-v0.2.0
  with:
    platform: web
    tag: ${{ startsWith(steps.meta.outputs.release_label, 'web-v') && steps.meta.outputs.release_label || '' }}
    format: markdown
    missing-changelog: ${{ startsWith(steps.meta.outputs.release_label, 'web-v') && 'error' || 'fallback' }}
```

```yaml
- name: Generate Android release notes
  uses: YunLeFun/ylf/.github/actions/release-notes@<commit-sha> # release-notes-v0.2.0
  with:
    platform: android
    tag: ${{ steps.meta.outputs.tag }}
    format: markdown
    missing-changelog: error
    output: ${{ runner.temp }}/android-changelog.md
```

### Apple（iOS TestFlight / macOS DMG）

```yaml
- name: Resolve Apple release notes
  id: notes
  if: inputs.mode == 'publish'
  uses: YunLeFun/ylf/.github/actions/release-notes@<commit-sha> # release-notes-v0.2.0
  with:
    platform: ${{ inputs.platform }}
    tag: ${{ inputs.tag }}
    version: ${{ steps.meta.outputs.version }}
    build: ${{ steps.meta.outputs.build }}
    format: ${{ inputs.platform == 'ios' && 'plain' || 'markdown' }}
    missing-changelog: error
    max-length: ${{ inputs.platform == 'ios' && '4000' || '' }}
    override-notes: ${{ inputs.notes }}
```

注：`override-notes` 仅用于维护者显式填写的手动说明，会跳过 `CHANGELOG.md` 校验。

## 自定义配置（`.github/release-notes.json`）

可通过 `.github/release-notes.json`（或 `--config`）覆盖默认路径、tag 规则与缺失策略：

```json
{
  "changelog": "CHANGELOG.md",
  "fallbackBullet": "例行维护与稳定性优化。",
  "missingChangelog": "error",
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

## 本地发版准备三步工作流（`prepare-release.mjs`）

运行前请确认本地 `../ylf` 检出版本与目标仓库 workflow 固定的 `release-notes` SHA/tag 一致。

```sh
# 1. 只读检视提交范围（stdout 为纯净 JSON，诊断信息走 stderr）
node ../ylf/.github/actions/release-notes/prepare-release.mjs \
  --platform web --version 0.1.12 --dry-run --json

# Apple 无独立 ios-v* tag 时可用 --prev-ref 显式指定基线
node ../ylf/.github/actions/release-notes/prepare-release.mjs \
  --platform apple --prev-ref macos-v1.0.4 --dry-run --json

# 2. 写入已润色的简体中文更新说明（支持文件或 - 从 stdin 读取）
node ../ylf/.github/actions/release-notes/prepare-release.mjs \
  --platform web --version 0.1.12 --notes-file /tmp/notes.md

# Apple 若已手动或经草稿递增过 build，可加 --keep-build 避免重复递增
node ../ylf/.github/actions/release-notes/prepare-release.mjs \
  --platform apple --keep-build --notes-file /tmp/notes.md

# 3. 发版前严格校验
node ../ylf/.github/actions/release-notes/release-notes.mjs resolve \
  --platform web --tag web-v0.1.12 --missing-changelog error --json
```

安全保护：

- 若匹配的 `CHANGELOG.md` 标题涉及多个平台（如五端共享版本区块），默认**拒绝覆盖**（除非显式传入 `--allow-shared-replace`）。
- 若单端区块已存在且无 `TODO` 草稿标记，再次以草稿模式运行时默认**保留既有人工内容**（除非显式传入 `--notes-file` 或 `--replace`）。
- 未知 CLI 参数、空/缺失 `--notes-file` 或含 `TODO` 标记的 `--notes-file` 会在写入任何文件前直接失败退出。
- `formatCommitSubjectToBullet` 会保留 `(#123)` 引用；面向用户的中文润色阶段可按需移除。

## 输出变量（`command: resolve`）

| 输出       | 说明                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------- |
| `notes`    | 解析并格式化后的更新说明文本                                                             |
| `source`   | 来源：`override` / `changelog-version` / `changelog-unreleased` / `git-log` / `fallback` |
| `prev_tag` | 回退到 git commit 时使用的上一平台 tag（其他来源为空）                                   |
