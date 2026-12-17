import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const archive = resolve(process.argv[2])
const expected = new Set([
  'package/package.json',
  'package/LICENSE',
  'package/README.md',
  'package/dist/index.mjs',
  'package/dist/index.d.ts',
  'package/dist/index.d.mts',
  'package/bin/index.mjs',
  'package/bin/dokploy-host.py',
])
const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
for (const file of files)
  assert(expected.has(file), `Unexpected file: ${file}`)
for (const file of expected)
  assert(files.includes(file), `Missing file: ${file}`)

const root = mkdtempSync(join(tmpdir(), 'deploy-dokploy-check-'))
try {
  const pkg = join(root, 'node_modules/@yunlefun/deploy-dokploy')
  mkdirSync(pkg, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', pkg])
  const meta = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.equal(meta.name, '@yunlefun/deploy-dokploy')
  assert.equal(meta.version, JSON.parse(readFileSync(new URL('../packages/deploy-dokploy/package.json', import.meta.url), 'utf8')).version)
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies'])
    assert.deepEqual(Object.keys(meta[key] ?? {}), [])
  assert.equal(meta.bin['deploy-dokploy'].replace(/^\.\//, ''), 'bin/index.mjs')

  const helpOut = execFileSync(process.execPath, [join(pkg, 'bin/index.mjs'), '--help'], { cwd: root, encoding: 'utf8' })
  assert.match(helpOut, /deploy-dokploy status/)

  const mod = await import(pathToFileURL(join(pkg, 'dist/index.mjs')).href)
  const cfg = mod.defineConfig({
    services: {
      api: {
        composeId: 'cid-1',
        appName: 'app-1',
        composeServices: ['api'],
        localRepo: 'yunlefun/test',
        stateDir: '/etc/yunlefun/test/releases/dokploy',
        lockName: 'test',
      },
    },
  })
  assert.equal(typeof mod.createDokployRemote(cfg.services.api), 'function')
  console.log(meta.name, meta.version, 'pack check OK')
}
finally {
  rmSync(root, { recursive: true, force: true })
}
