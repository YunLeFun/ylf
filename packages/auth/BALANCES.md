# 只读账户余额

登录后使用 fetchAccountBalances（Web）、YunleAccountClient.fetchBalances（Apple、Android）或 FetchBalancesAsync（Windows）。传入有效的访问令牌和当前 UID。仅限平台令牌或受信任的官方应用授权。不要将自建服务的令牌发送到平台。

GET /v1/account/balances 返回 uid、coin（云币整数）和 availableMicroPoints（可用 AI 点数的千分之一，不含预留）。余额查询不会创建账户或扣款。切换账号或会话时取消查询并清空界面。失败时允许重试，不能用 0 代替未知余额。

完整流水在 https://www.yunle.fun/wallet?view=history&asset=ai-points 查看，网页独立登录，链接不附带令牌或用户标识。
