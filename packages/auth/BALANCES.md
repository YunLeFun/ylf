# 只读账户余额

登录后使用 fetchAccountBalances（Web）、YunleAccountClient.fetchBalances（Apple、Android）或 FetchBalancesAsync（Windows）。传入有效的访问令牌和当前 UID。仅限平台令牌或受信任的官方应用授权。不要将自建服务的令牌发送到平台。

GET /v1/account/balances 返回 uid、coin（云币整数）和 availableMicroPoints（可用 AI 点数的千分之一，不含预留）。余额查询不会创建账户或扣款。切换账号或会话时取消查询并清空界面。失败时允许重试，不能用 0 代替未知余额。

完整流水在 https://www.yunle.fun/wallet?view=history&asset=ai-points 查看，网页独立登录，链接不附带令牌或用户标识。

## 平台账户流水

已有账务读取权限的产品可使用 TypeScript 子路径 `@yunlefun/auth/ledger` 或 Swift、Kotlin 的 `YunleLedger`。宿主注入当前会话的认证 GET 方法，保留原有令牌刷新、沙箱选择、网络错误处理。只允许向受信任的平台服务发起请求。余额权限不会自动获得流水权限。

- `listCoinTransactions` 使用当前用户 ID 校验记录归属，分页参数为 skip 和 limit（默认 20，上限 100）。原样传入返回的 nextSkip，null 表示结束。
- `listAiPointTransactions` 使用 schemaVersion 2，limit 默认 20，上限 50。nextCursor 为不透明游标，null 表示结束。服务端按令牌确定用户，返回值没有用户 ID。
- 两者均检查重复记录、数值范围和翻页进度。宿主在切换身份时清空列表，丢弃前一会话的异步响应。只在同一身份的同一次分页中复用游标。不要跨会话缓存账务数据。

`fetchUsageSummary({ accessToken, expectedUid, business: 'todo', signal })` returns Shanghai monthly totals in aiPoints. `listUsageTransactions({ accessToken, expectedUid, business: 'todo', cursor, limit: 20, signal })` returns finalized items and nextCursor (null at end). Display -chargedMicroPoints / 1000, including positive credits for refunds. Abort and discard pages when sessions change. Platform callers may omit business for all usage. Todo tokens are always restricted by the server.
