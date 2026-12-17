#!/usr/bin/env node

import process from 'node:process'

async function main() {
  if (process.argv.length > 2) {
    console.log('deploy 使用 deploy.config.ts 直接部署。CNB 请使用 @yunlefun/deploy-cnb 的 deploy-cnb 命令。')
    if (!['--help', '-h'].includes(process.argv[2]))
      process.exitCode = 1
    return
  }
  const { run } = await import('../dist/index.mjs')
  await run()
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
