#!/usr/bin/env node
import { existsSync } from 'node:fs'
import process from 'node:process'

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(`deploy-cnb preview <service>
deploy-cnb prepare <service> --free-only [--repo-id <id>] [--force-rebuild] [--actor <label>]
deploy-cnb status <service>
deploy-cnb promote|rollback <service> --confirm sha256:<id> [--actor <label>]
--free-only 表示已人工核实免费额度及组织未绑定预算`)
    return
  }
  const source = new URL('../src/index.ts', import.meta.url)
  const { runCnb } = await import(existsSync(source) ? source.href : '../dist/index.mjs')
  await runCnb(args)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
