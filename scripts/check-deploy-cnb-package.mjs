import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'

const archive = resolve(process.argv[2])
const expected = new Set([
  'package/package.json',
  'package/LICENSE',
  'package/README.md',
  'package/dist/index.mjs',
  'package/dist/index.d.ts',
  'package/dist/index.d.mts',
  'package/bin/index.mjs',
  'package/bin/cnb-build.sh',
])
const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
for (const file of files)
  assert(expected.has(file), `Unexpected file: ${file}`)
const root = mkdtempSync(join(tmpdir(), 'deploy-cnb-check-'))
try {
  const pkg = join(root, 'node_modules/@yunlefun/deploy-cnb')
  mkdirSync(pkg, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', pkg])
  const meta = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.equal(meta.name, '@yunlefun/deploy-cnb')
  assert.equal(meta.version, JSON.parse(readFileSync(new URL('../packages/deploy-cnb/package.json', import.meta.url), 'utf8')).version)
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies'])
    assert.deepEqual(Object.keys(meta[key] ?? {}), [])
  assert.equal(meta.bin['deploy-cnb'].replace(/^\.\//, ''), 'bin/index.mjs')
  assert(files.includes('package/dist/index.d.ts'))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(root, 'Dockerfile'), 'FROM scratch')
  writeFileSync(join(root, 'smoke.sh'), 'exit 0')
  writeFileSync(join(root, 'cnb.config.ts'), `
    import { defineConfig } from '@yunlefun/deploy-cnb'
    export default defineConfig({ github: 'test', services: {
      test: { repo: 'yunlefun/test', dockerfile: 'Dockerfile', inputs: ['smoke.sh'], smoke: 'smoke.sh' }
    } })
  `)
  git('add', 'Dockerfile', 'smoke.sh')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'test: initialize fixture')
  const output = execFileSync(process.execPath, [join(pkg, 'bin/index.mjs'), 'preview', 'test'], { cwd: root, encoding: 'utf8' })
  assert.match(output, /yunlefun\/test [0-9a-f]{40} Dockerfile/)
  console.log(meta.name, meta.version, 'preview OK')
}
finally {
  rmSync(root, { recursive: true, force: true })
}
