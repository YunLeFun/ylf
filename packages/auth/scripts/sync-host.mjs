// Temporary source distribution for independent deployments until the first
// @yunlefun/auth/host release. Run with --check to detect consumer drift.
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'

const source = await readFile(new URL('../src/host.ts', import.meta.url), 'utf8')
const contents = `// Generated from @yunlefun/auth/host by packages/auth/scripts/sync-host.mjs. Do not edit.\n${source}`
const targets = [
  '../../../../admin/shared/ylf-host.generated.ts',
  '../../../../support/apps/web/app/utils/ylf-host.generated.ts',
]
for (const target of targets) {
  const url = new URL(target, import.meta.url)
  const previous = await readFile(url, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT')
      throw error
  })
  if (previous === contents)
    continue
  if (!process.argv.includes('--write') || (previous && !previous.startsWith('// Generated from @yunlefun/auth/host ')))
    throw new Error(`Host SDK mismatch: ${target}`)
  await writeFile(url, contents)
}

const pkce = await readFile(new URL('../src/host-pkce.ts', import.meta.url), 'utf8')
const adapter = `// Generated from @yunlefun/auth by packages/auth/scripts/sync-host.mjs. Do not edit.\n${pkce.replaceAll('from \'./client\'', 'from \'@yunlefun/auth/client\'')}`
for (const dir of ['drive/apps/web/utils', 'cms/apps/web/app/utils', 'home/utils']) {
  const url = new URL(`../../../../${dir}/ylf-host-pkce.generated.ts`, import.meta.url)
  const previous = await readFile(url, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT')
      throw error
  })
  if (previous === adapter)
    continue
  if (!process.argv.includes('--write') || (previous && !previous.startsWith('// Generated from @yunlefun/auth ')))
    throw new Error(`Host PKCE mismatch: ${dir}`)
  await writeFile(url, adapter)
}
