#!/usr/bin/env node
import { existsSync } from 'node:fs'
import process from 'node:process'

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(`deploy-dokploy status <service>
deploy-dokploy stage <service> --digest sha256:<digest> --image-id sha256:<id> --revision <sha1> [--remote-image <repo> | --local-ref <ref>] [--registry-token-env <VAR>] [--source <label>] [--actor <label>]
deploy-dokploy promote|rollback <service> --confirm sha256:<id> [--actor <label>]`)
    return
  }
  const source = new URL('../src/index.ts', import.meta.url)
  const { runDokploy } = await import(existsSync(source) ? source.href : '../dist/index.mjs')
  await runDokploy(args)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
