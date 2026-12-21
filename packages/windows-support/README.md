# Yunle.Support (Windows / .NET 10 LTS)

YunLeFun Support 私密工单与脱敏诊断（`schema: 1` / `schema: 2`）原生 .NET 10 SDK，与 `YunleFeedback`（Apple Swift）和 `@yunlefun/support-client`（Web / Node）共享同一套协议约束，供 `saier` 等原生 Windows 客户端复用。

## 模块说明

- **`Yunle.Support`**（`net10.0`，纯平台无关 .NET）：
  - `SupportFeedbackClient`：隔离的临时 `CookieContainer`、`AllowAutoRedirect = false`、`Origin` / `x-csrf-token` / `idempotency-key` 校验、`schema: 1/2` 诊断 JSON 字节上限（64 KiB）校验。
  - `SupportFeedbackClient.BuildWebSupportUrl(...)`：构建统一的 `/contact?v=1&product=...` 回退链接。
  - `SupportFeedbackClient.IsSafeTicketUrl(...)`：严格校验返回的私密工单链接域名、路径、无 query/userinfo 及可选 `#access=...` 凭据段。
  - `SupportFeedbackSubmission` / `SupportFeedbackContact` / `SupportFeedbackContext` / `SupportFeedbackReceipt` / `SupportFeedbackException`。

## 消费方接入示例

在 `.csproj` 中按同级仓库或 `.vendor/ylf` 回退路径引用：

```xml
<PropertyGroup>
  <YunleWindowsSupportDir Condition="'$(YunleWindowsSupportDir)' == '' And Exists('$(MSBuildThisFileDirectory)..\..\..\..\YunLeFun\ylf\packages\windows-support\src\Yunle.Support\Yunle.Support.csproj')">$(MSBuildThisFileDirectory)..\..\..\..\YunLeFun\ylf\packages\windows-support</YunleWindowsSupportDir>
  <YunleWindowsSupportDir Condition="'$(YunleWindowsSupportDir)' == ''">$(MSBuildThisFileDirectory)..\..\.vendor\ylf\packages\windows-support</YunleWindowsSupportDir>
</PropertyGroup>

<ItemGroup>
  <ProjectReference Include="$(YunleWindowsSupportDir)\src\Yunle.Support\Yunle.Support.csproj" />
</ItemGroup>
```

## 本地与 CI 校验

```bash
dotnet test packages/windows-support/tests/Yunle.Support.Tests/Yunle.Support.Tests.csproj --configuration Release
dotnet build packages/windows-support/Yunle.WindowsSupport.slnx --configuration Release
```
