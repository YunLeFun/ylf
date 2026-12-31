# `@yunlefun/mcp-server`

框架无关的云乐坊 Streamable HTTP Remote MCP 服务端 SDK，基于 Web 标准 `Request` / `Response`，可直接挂载到 Hono、h3、Cloudflare Workers 或 Node HTTP 适配器。

## 导出入口

- `@yunlefun/mcp-server`：无状态 Streamable HTTP MCP 处理器（兼容 `2025-03-26` 与 `2025-06-18`；`2025-06-18` 自动拒绝 JSON-RPC batch），内置 `Origin`、`Content-Type`、`Accept`、流式请求体上限与 `tools/list` / `tools/call` 校验。
- `@yunlefun/mcp-server/auth`（可选依赖 `@yunlefun/auth/server`）：RFC 9728 `/.well-known/oauth-protected-resource` 元数据处理器、RFC 6750 `WWW-Authenticate` 构造器、`filterToolsByScopes` 与带 `assertActiveAccount` 钩子的 Bearer 验签器。
- `@yunlefun/mcp-server/cards`：版本化 `yunleCard`（`schemaVersion: 1`）构造器与安全边界裁剪，严格对齐小云 Bot `mcp-card-adapter` 契约；动作签名（HMAC `actionRef`）始终只留在 Bot 服务端执行。
