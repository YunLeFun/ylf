import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from '../src/build.ts'
import { createPnpmMonorepoInputs, defineCnbConfig } from '../src/config.ts'
import { candidate, verifyManifest, verifyTicket } from '../src/registry.ts'
import { parseResponse } from '../src/shared.ts'
import { context, snapshot, verifyRepo, writePayload } from '../src/snapshot.ts'

const rev = 'a'.repeat(40)
const repo = 'yunlefun/test'
const id = '9007199254740993123'
const cli = fileURLToPath(new URL('../bin/index.mjs', import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cnb-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ctx = join(root, 'ctx')
  mkdirSync(ctx)
  writeFileSync(join(ctx, 'Dockerfile'), 'FROM scratch')
  const service = { repo, dockerfile: 'Dockerfile', smoke: join(root, 'smoke') }
  writeFileSync(service.smoke, 'exit 0')
  return { root, ctx, service }
}

test('requires free budget confirmation and explicit target before remote operations', (t) => {
  const { root } = fixture(t)
  writeFileSync(join(root, 'cnb.config.ts'), 'export default { github: \'test\', services: { server: { remote() { throw Error(\'unexpected\') } } } }')
  for (const [action, message] of [['prepare', /free-only/], ['promote', /完整目标/], ['rollback', /完整目标/], ['stage', /不支持/]]) {
    const p = spawnSync(process.execPath, [cli, action, 'server'], { cwd: root, encoding: 'utf8' })
    assert.equal(p.status, 1)
    assert.match(p.stderr, message)
  }
})

test('compares exact large IDs and private repository paths', () => {
  const data = parseResponse(`{"status":200,"data":{"id":${id},"visibility_level":"Private","path":"${repo}"}}`)
  verifyRepo({ repo }, id, data)
  for (const bad of [{ id: '10' }, { path: 'yunlefun/other' }, { visibility_level: 'Public' }])
    assert.throws(() => verifyRepo({ repo }, id, { ...data, ...bad }))
})

test('rejects credentials, links and changed examples', (t) => {
  for (const name of ['.env', '.env.example', '.npmrc', 'secret.key', '.git', 'link']) {
    const { ctx, service } = fixture(t)
    const file = join(ctx, name)
    if (name === 'link')
      symlinkSync('Dockerfile', file)
    else
      writeFileSync(file, 'secret')
    assert.throws(() => writePayload(ctx, { ...service, exampleSha256: '0'.repeat(64) }, rev))
  }
})

test('push requires successful smoke', (t) => {
  for (const status of [0, 1]) {
    const { root, ctx, service } = fixture(t)
    writeFileSync(join(root, 'docker'), '#!/bin/sh\necho "$1" >> calls\nif [ "$1" = image ]; then echo linux/amd64; fi\n', { mode: 0o700 })
    writeFileSync(service.smoke, `exit ${status}`)
    writePayload(ctx, service, rev)
    const env = { PATH: `${root}:/bin:/usr/bin`, CNB_REPO_SLUG_LOWERCASE: repo, CNB_DOCKER_REGISTRY: 'docker.cnb.cool' }
    assert.equal(spawnSync('sh', ['.cnb/build.sh'], { cwd: ctx, env }).status, status)
    assert.equal(readFileSync(join(ctx, 'calls'), 'utf8').includes('push'), status === 0)
  }
})

test('sync is idempotent with a local Git remote', (t) => {
  const { root, ctx, service } = fixture(t)
  const dir = join(root, 'remote')
  mkdirSync(dir)
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), 'seed')
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'docs: initialize fixture')
  git('config', 'receive.denyCurrentBranch', 'updateInstead')
  const env = { GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${pathToFileURL(dir).href}.insteadOf`, GIT_CONFIG_VALUE_0: `https://cnb.cool/${repo}` }
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key]
    t.after(() => {
      if (before === undefined)
        delete process.env[key]
      else
        process.env[key] = before
    })
    process.env[key] = value
  }
  writePayload(ctx, service, rev)
  const sync = () => snapshot(service, 'test', rev, ctx, mkdtempSync(join(root, 'clone-'))).sha
  assert.equal(sync(), sync())
  assert.equal(git('show', 'HEAD:.cnb/revision'), rev)
  assert.doesNotMatch(git('show', 'HEAD:.cnb.yml'), /push:/)
})

test('reuse success only when event, snapshot, and candidate artifact still match', async () => {
  const job = { status: 'success', sha: rev, sn: 'existing', event: 'api_trigger_candidate' }
  const validTag = {
    name: `candidate-${rev}`,
    annotations: { sn: 'existing', revision: rev },
    has_provenance: true,
    images: [{ os: 'linux', arch: 'amd64', digest: `sha256:${'d'.repeat(64)}` }],
  }
  const request = (_, action) => {
    assert.notEqual(action, 'start-build')
    if (action === 'list-package-tags')
      return { docker: [validTag] }
    return { ...job, data: [{ ...job, event: 'push', sn: 'wrong' }, job] }
  }
  assert.equal(await build({ repo }, rev, rev, request), job.sn)

  let started = 0
  const expiredRequest = (_, action) => {
    if (action === 'get-build-logs')
      return { data: started ? [{ status: 'success', sha: rev, sn: 'rebuilt', event: 'api_trigger_candidate' }] : [job] }
    if (action === 'list-package-tags')
      return { docker: [] }
    if (action === 'start-build') {
      started++
      return { sn: 'rebuilt' }
    }
    return { status: 'success' }
  }
  assert.equal(await build({ repo }, rev, rev, expiredRequest), 'rebuilt')
  assert.equal(started, 1)

  started = 0
  const forceRequest = (_, action) => {
    if (action === 'get-build-logs')
      return { data: started ? [{ status: 'success', sha: rev, sn: 'forced', event: 'api_trigger_candidate' }] : [job] }
    if (action === 'list-package-tags')
      return { docker: [validTag] }
    if (action === 'start-build') {
      started++
      return { sn: 'forced' }
    }
    return { status: 'success' }
  }
  assert.equal(await build({ repo }, rev, rev, forceRequest, { forceRebuild: true }), 'forced')
  assert.equal(started, 1)
})

test('ticket only permits pull for this repository', () => {
  const token = actions => `a.${Buffer.from(JSON.stringify({ access: [{ actions, type: 'repository', name: '42/42' }] })).toString('base64url')}.b`
  verifyTicket(token(['pull']), '42')
  assert.throws(() => verifyTicket(token(['pull', 'push']), '42'))
  assert.throws(() => verifyTicket(token(['pull']), '43'))
})

test('checks provenance, build, architecture and manifest bytes', () => {
  const imageId = `sha256:${'b'.repeat(64)}`
  const body = Buffer.from(JSON.stringify({ config: { digest: imageId } }))
  const digest = `sha256:${createHash('sha256').update(body).digest('hex')}`
  const item = { name: `candidate-${rev}`, annotations: { sn: 'job', revision: rev }, has_provenance: true, images: [{ os: 'linux', arch: 'amd64', digest }] }
  assert.equal(verifyManifest(body, candidate([item], rev, rev, 'job')), imageId)
  assert.throws(() => verifyManifest(Buffer.from('changed'), digest))
  assert.throws(() => candidate([item], rev, rev, 'other'))
  assert.throws(() => candidate([{ ...item, has_provenance: false }], rev, rev, 'job'))
  item.images[0].arch = 'arm64'
  assert.throws(() => candidate([item], rev, rev, 'job'))
})

test('rejects unknown commands before loading any deployment config', (t) => {
  const { root } = fixture(t)
  for (const args of [['cnbb'], ['invalid', 'server'], ['--version'], ['status', 'server', '--free-only'], ['status', 'server', '--force-rebuild'], ['preview', 'server', '--confirm', rev]]) {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(p.status, 1)
    assert.match(p.stderr, /deploy-cnb|不支持|仅允许|Unknown option/)
  }
  for (const args of [['--help'], ['-h']]) {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(p.status, 0)
    assert.match(p.stdout, /--free-only/)
  }
})

test('validates build inputs and allows remote without a pinned repoId', () => {
  const valid = { repo, dockerfile: 'Dockerfile', smoke: 'check.sh', inputs: ['src'] }
  const config = service => defineCnbConfig({ github: 'test', services: { server: service } })
  assert.equal(config(valid).services.server, valid)
  const withRemote = { ...valid, remote() {} }
  assert.equal(config(withRemote).services.server, withRemote)
  for (const invalid of [{ inputs: [] }, { context: 'other.sh' }, { smoke: '../foreign' }, { repoId: Number(id) }, { remote: 'not-a-fn' }])
    assert.throws(() => config({ ...valid, ...invalid }))
})

test('remote status works without repoId while prepare still requires numeric repoId', (t) => {
  const { root } = fixture(t)
  writeFileSync(join(root, 'cnb.config.ts'), `export default { github: 'test', services: { server: {
    repo: 'yunlefun/test', dockerfile: 'Dockerfile', smoke: 'check.sh', inputs: ['check.sh'],
    remote(action, data) { console.log(JSON.stringify({ action, data })) }
  } } }`)
  const okStatus = spawnSync(process.execPath, [cli, 'status', 'server'], { cwd: root, encoding: 'utf8' })
  assert.equal(okStatus.status, 0)
  assert.match(okStatus.stdout, /"action":"status"/)
  const badPrepare = spawnSync(process.execPath, [cli, 'prepare', 'server', '--free-only'], { cwd: root, encoding: 'utf8' })
  assert.equal(badPrepare.status, 1)
  assert.match(badPrepare.stderr, /CNB 私有仓库数字 ID/)
})

test('candidate-only services cannot switch traffic and remote failures propagate', (t) => {
  const { root } = fixture(t)
  const config = join(root, 'cnb.config.ts')
  const args = [cli, 'promote', 'server', '--confirm', `sha256:${'b'.repeat(64)}`]
  for (const [hook, message] of [['', /不支持此操作/], [`repoId: '42', async remote() { throw Error('host rejected') }`, /host rejected/]]) {
    writeFileSync(config, `export default { github: 'test', services: { server: {
      repo: 'yunlefun/test', dockerfile: 'Dockerfile', smoke: 'check.sh', inputs: ['src'], ${hook}
    } } }`)
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  }
})

test('GitHub revision mismatch stops prepare before CNB and cleans the context', (t) => {
  const { root } = fixture(t)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(root, 'Dockerfile'), 'FROM scratch')
  writeFileSync(join(root, 'check.sh'), 'exit 0')
  git('add', 'Dockerfile', 'check.sh')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'test: create fixture')
  const bare = join(root, 'empty.git')
  git('init', '--bare', '-q', bare)
  git('config', `url.${pathToFileURL(bare).href}.insteadOf`, 'https://github.com/YunLeFun/test.git')
  writeFileSync(join(root, 'cnb.config.ts'), `export default { github: 'test', services: { server: {
    repo: 'yunlefun/test', dockerfile: 'Dockerfile', smoke: 'check.sh', inputs: ['check.sh']
  } } }`)
  const result = spawnSync(process.execPath, [cli, 'prepare', 'server', '--repo-id', '42', '--free-only'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: root, GIT_ALLOW_PROTOCOL: 'file', PATH: '/usr/bin:/bin' },
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /GitHub main/)
  assert.deepEqual(readdirSync(root).filter(name => name.startsWith('cnb-')), [])
})

test('context verifies committed smoke and context scripts and enables BuildKit', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cnb-m4-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  writeFileSync(join(root, 'Dockerfile'), 'FROM scratch\n')
  writeFileSync(join(root, 'scripts/smoke.sh'), 'echo committed-smoke\n')
  writeFileSync(join(root, 'scripts/ctx.sh'), 'mkdir -p "$1" && cp Dockerfile "$1/"\n')
  git('add', 'Dockerfile', 'scripts/smoke.sh', 'scripts/ctx.sh')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'test: m4 fixture')
  const head = git('rev-parse', 'HEAD')

  const origCwd = process.cwd()
  process.chdir(root)
  t.after(() => process.chdir(origCwd))

  const svc = { repo, dockerfile: 'Dockerfile', smoke: 'scripts/smoke.sh', context: 'scripts/ctx.sh' }
  const outDir = mkdtempSync(join(root, 'out-'))
  const built = context(svc, head, outDir)
  assert.equal(readFileSync(join(built, '.cnb/smoke.sh'), 'utf8'), 'echo committed-smoke\n')
  assert.match(readFileSync(join(built, '.cnb/build.sh'), 'utf8'), /export DOCKER_BUILDKIT=1/)
  assert.match(readFileSync(join(built, '.cnb/tool'), 'utf8'), /^@yunlefun\/deploy-cnb@/)

  writeFileSync(join(root, 'scripts/smoke.sh'), 'echo dirty\n')
  assert.throws(() => context(svc, head, mkdtempSync(join(root, 'dirty1-'))))
  git('checkout', '--', 'scripts/smoke.sh')

  writeFileSync(join(root, 'scripts/ctx.sh'), 'echo tampered\n')
  assert.throws(() => context(svc, head, mkdtempSync(join(root, 'dirty2-'))))
})

test('builds deduplicated pnpm monorepo inputs and validates paths', () => {
  assert.deepEqual(createPnpmMonorepoInputs(), ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'])
  assert.deepEqual(
    createPnpmMonorepoInputs({
      npmrc: true,
      dockerignore: true,
      nodeVersion: true,
      tsconfig: ['tsconfig.base.json', 'tsconfig.json'],
      extra: ['package.json', 'apps/server/src', 'apps/server/src'],
    }),
    [
      'package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      '.npmrc',
      '.dockerignore',
      '.node-version',
      'tsconfig.base.json',
      'tsconfig.json',
      'apps/server/src',
    ],
  )
  assert.throws(() => createPnpmMonorepoInputs({ extra: ['/abs'] }), /非法构建白名单路径/)
  assert.throws(() => createPnpmMonorepoInputs({ tsconfig: '../escape.json' }), /非法构建白名单路径/)
})

test('validates and forwards --actor to remote callback on promote and rollback', (t) => {
  const { root } = fixture(t)
  const capture = join(root, 'remote-call.json')
  writeFileSync(
    join(root, 'cnb.config.ts'),
    `import { writeFileSync } from 'node:fs'
export default {
  github: 'test',
  services: {
    server: {
      repo: 'yunlefun/test',
      dockerfile: 'Dockerfile',
      smoke: 'scripts/smoke.sh',
      inputs: ['package.json'],
      remote(action, data) {
        writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ action, data }))
      },
    },
  },
}
`,
  )
  const confirm = `sha256:${'d'.repeat(64)}`

  const badPreview = spawnSync(process.execPath, [cli, 'preview', 'server', '--actor', 'ai:codex'], { cwd: root, encoding: 'utf8' })
  assert.equal(badPreview.status, 1)
  assert.match(badPreview.stderr, /--actor 仅允许/)

  const badActor = spawnSync(process.execPath, [cli, 'promote', 'server', '--confirm', confirm, '--actor', 'bad actor!'], { cwd: root, encoding: 'utf8' })
  assert.equal(badActor.status, 1)
  assert.match(badActor.stderr, /非法 --actor/)

  const promote = spawnSync(process.execPath, [cli, 'promote', 'server', '--confirm', confirm, '--actor', 'ai:codex'], { cwd: root, encoding: 'utf8' })
  assert.equal(promote.status, 0, promote.stderr)
  assert.deepEqual(JSON.parse(readFileSync(capture, 'utf8')), {
    action: 'promote',
    data: { confirm, actor: 'ai:codex' },
  })
})
