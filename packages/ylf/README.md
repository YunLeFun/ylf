# ylf

YunLeFun CLI，需要 Node.js 20.19 或更高版本。无需全局安装时可直接运行：

```bash
pnpm dlx ylf [command]
```

## 管理自己的应用

```bash
ylf app login
ylf app list --json
ylf app get http --json
ylf app icon set http ./logo.png --dry-run --json
ylf app icon set http ./logo.png
ylf app icon set http ./logo-dark.png --dark
ylf app icon set http ./mark.png --mark
ylf app logout
```

在本机浏览器打开终端打印的链接，确认授权后返回终端。应用命令使用独立的短期云乐坊账号会话，过期后重新登录。Pages 的 `ylf auth login` 保持独立。系统凭据存储不可用时使用权限为 0600 的 `ylf/apps-auth.json`。自动化可通过受保护的环境变量 `YLF_APP_ACCESS_TOKEN` 注入平台 API 访问令牌，优先于本地会话。退出只清除本地应用会话，不撤销已签发令牌，也不清除环境变量。

`list` 和 `get` 仅读取当前账号的应用。用应用 slug 定位，不能使用市场短名替代。权限与归属由服务端验证。使用 `--json` 时，成功结果写入标准输出，错误写入标准错误并以非零状态退出。

`icon set` 接受静态 PNG、JPEG、WebP（最多 4000 万像素），等比缩放并透明补边到 1024 × 1024，输出 PNG 不超过 4 MiB。默认更新浅色完整图标，`--mark` 选择主体图案，`--dark` 选择对应深色版本。先设置对应浅色版本。`--dry-run` 会读取应用并检查图片，不上传或保存，也不保证服务端最终接受写入。

保存会创建应用版本，保留其他可编辑字段，不执行公开市场投稿。上传与保存分两步，保存失败时可能已产生未引用的图片。遇到 HTTP 412 或连接中断，先运行 `get` 检查当前版本，再决定是否重试。

面向 Agent 的操作说明随包提供，见 [ylf-app Skill](skills/ylf-app/SKILL.md)。

### 源码联调

在仓库根目录运行 `pnpm --filter @yunlefun/auth build` 和 `pnpm --filter ylf build`，再用 `node packages/ylf/bin/index.js app --help`。上线登录功能前须由认证服务发布 `ylf-apps-cli` 原生客户端配置，回调为 `http://127.0.0.1:43822/oauth/callback`，资源为 `https://api.yunle.fun`，使用 PKCE S256 和显式授权。

## YunLeFun Pages

将静态构建目录部署到 `pages.yunle.fun/<project>/`：

```bash
pnpm add -g ylf
ylf auth login
ylf pages init --workspace yunlefun --project demo --output dist
pnpm build
ylf pages deploy --dry-run
ylf pages deploy
```

项目 `demo` 的 Vite、Nuxt 或 VitePress base path 应设置为 `/demo/`；CLI 会提示，但不会修改构建配置。`ylf.pages.json` 只记录工作区、不可变项目路径和输出目录，公开/分享/private 权限仍由 [Admin Pages](https://admin.yunle.fun/pages) 管理。

CLI 默认清理上一份受管清单中的旧文件；可以用 `--no-clean` 保留，用 `--allow-large-delete` 明确确认大规模删除。也可以跳过配置文件直接运行：

```bash
ylf pages deploy ./dist --workspace yunlefun --project demo
```

GitHub Actions 使用 `permissions: { contents: read, id-token: write }` 和 Admin 中的精确 repository/ref OIDC 绑定，不需要长期云密钥。完整权限模型、配置示例、CI 工作流和排障见 [YunLeFun Pages 指南](https://wiki.yunle.fun/technical/frontend/cloud-storage/pages-hosting)。

## EdgeOne 缓存刷新

`tc teo purge` 使用腾讯云 Node.js SDK 的 `CreatePurgeTask` 提交刷新任务。先配置最小权限的腾讯云凭据：

```bash
export TENCENT_CLOUD_SECRET_ID=...
export TENCENT_CLOUD_SECRET_KEY=...
```

Hostname 刷新：

```bash
bunx ylf tc teo purge \
  --zoneId zone-abc123 \
  --type purge_host \
  --targets cdn.example.com static.example.com
```

URL 或目录刷新必须传完整 HTTP(S) URL。`--method delete` 会直接删除节点缓存；不传时由 EdgeOne 使用默认的 `invalidate`：

```bash
bunx ylf tc teo purge \
  --zoneId zone-abc123 \
  --type purge_prefix \
  --method invalidate \
  --targets https://cdn.example.com/assets/
```

全站刷新影响最大，必须省略 `--targets` 并通过 `--confirmAll` 精确重复 ZoneId：

```bash
bunx ylf tc teo purge \
  --zoneId zone-abc123 \
  --type purge_all \
  --confirmAll zone-abc123
```

Cache-Tag 刷新需要同时指定标签和受影响域名：

```bash
bunx ylf tc teo purge \
  --zoneId zone-abc123 \
  --type purge_cache_tag \
  --targets release-42 \
  --cacheTagDomains www.example.com
```

CI 接入前先用 `--dryRun --json` 校验请求；dry-run 不读取凭据、不访问腾讯云。实际提交配合 `--json` 会输出稳定的单行结果：

```text
{"jobId":"job-42","requestId":"request-42"}
```

命令会拒绝空 ZoneId、空目标、不带协议的 URL、通配 Hostname、未确认的全站刷新、部分失败和缺少 JobId 的异常响应。腾讯云参数与清除语义见 [CreatePurgeTask](https://cloud.tencent.com/document/api/1552/80703) 和 [清除缓存](https://cloud.tencent.com/document/product/1552/70759)。
