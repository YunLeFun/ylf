import type { Argv } from 'yargs'
import { bootstrapReleaseEnvironments, parseReleasePlatforms } from '../../release'

export function registerReleaseCommand(args: Argv): void {
  args.command('release', '客户端多端发版与分发初始化工具', releaseArgs => releaseArgs
    .command('bootstrap', '为目标仓库创建受保护 GitHub Environments、分支/tag 策略与可选 R2 Secrets', subArgs => subArgs
      .option('repo', {
        type: 'string',
        demandOption: true,
        description: '目标 GitHub 仓库（owner/repo），例如 YunLeFun/pad',
      })
      .option('platforms', {
        type: 'string',
        demandOption: true,
        description: '逗号分隔的平台列表：macos,windows,android,linux,ios',
      })
      .option('prefix', {
        type: 'string',
        description: '可选的 dl.yunle.fun 产品前缀校验（例如 pad）',
      })
      .option('sync-r2-env', {
        type: 'boolean',
        default: false,
        description: '从当前环境变量通过 stdin 同步 RELEASE_S3_* Secrets（跳过 apple-verify）',
      })
      .option('require-r2', {
        type: 'boolean',
        default: false,
        description: '写入仓库 Variable RELEASE_REQUIRE_R2=true',
      })
      .option('dry-run', {
        type: 'boolean',
        default: false,
        description: '仅打印将创建的 Environments 与策略，不调用 gh',
      }), async (argv) => {
      const platforms = parseReleasePlatforms(argv.platforms)
      const result = await bootstrapReleaseEnvironments({
        repo: argv.repo,
        platforms,
        prefix: argv.prefix,
        syncR2Env: argv.syncR2Env,
        requireR2: argv.requireR2,
        dryRun: argv.dryRun,
      })

      if (argv.dryRun) {
        console.log(`[dry-run] ${argv.repo} (${platforms.join(', ')})`)
        for (const spec of result.plan) {
          const policyText = spec.policies.length > 0
            ? spec.policies.map(p => `${p.type}=${p.name}`).join(', ')
            : '无限制'
          console.log(`  - ${spec.name}: ${policyText}`)
        }
        return
      }

      console.log(`✓ 已初始化 ${result.plan.length} 个 Environment（${argv.repo}）`)
      if (result.createdPolicies.length > 0)
        console.log(`  新增策略：${result.createdPolicies.map(p => `${p.environment}:${p.type}=${p.name}`).join(', ')}`)
      if (result.skippedPolicies.length > 0)
        console.log(`  跳过已存在策略：${result.skippedPolicies.length} 条`)
      if (result.syncedSecrets.length > 0)
        console.log(`  已同步 R2 Secrets：${result.syncedSecrets.length} 项`)
      if (result.setVariables.length > 0)
        console.log(`  已设置 Variables：${result.setVariables.join(', ')}`)
    })
    .demandCommand(1, '请指定 release 子命令'), () => {})
}
