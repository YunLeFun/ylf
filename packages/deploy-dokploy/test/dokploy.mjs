import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDokployRemote, createNodeSmokeSpec, defineConfig, extractNodeSmoke } from '../src/index.ts'

const cli = fileURLToPath(new URL('../bin/index.mjs', import.meta.url))
const rev = 'a'.repeat(40)
const digest = `sha256:${'b'.repeat(64)}`
const imageId = `sha256:${'c'.repeat(64)}`

function validService(overrides = {}) {
  return {
    composeId: 'compose-123',
    appName: 'yunlefun-test-app',
    composeServices: ['api'],
    localRepo: 'yunlefun/test',
    remoteRepo: 'docker.cnb.cool/yunlefun/test',
    stateDir: '/etc/yunlefun/test/releases/dokploy',
    lockName: 'test',
    ...overrides,
  }
}

test('validates Dokploy service configurations strictly', () => {
  const valid = defineConfig({ services: { api: validService() } })
  assert.equal(valid.services.api.composeId, 'compose-123')

  const badOverrides = [
    { composeServices: [] },
    { composeServices: ['api', 'api'] },
    { containers: { missing: { name: 'x' } } },
    { stateDir: '/tmp/releases' },
    { stateDir: '/etc/yunlefun/../escape' },
    { lockName: 'bad lock' },
    { syncTags: ['no-tag'] },
    { drain: { dynamicFile: '/tmp/evil.yml', routerName: 'r', rule: 'Host(`a`)', probeUrl: 'https://a', capacityUrl: 'https://a', zeroFields: ['a'] } },
    { smoke: { mode: 'exec', command: [] } },
    { probes: [{ type: 'http', url: 'ftp://invalid' }] },
  ]
  for (const bad of badOverrides)
    assert.throws(() => defineConfig({ services: { api: validService(bad) } }))
})

test('rejects invalid CLI invocations before loading dokploy.config.ts', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dokploy-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  for (const args of [
    ['status'],
    ['unknown', 'api'],
    ['promote', 'api'],
    ['rollback', 'api', '--confirm', 'short'],
    ['status', 'api', '--confirm', digest],
    ['status', 'api', '--digest', digest],
    ['stage', 'api', '--digest', digest],
    ['stage', 'api', '--digest', digest, '--image-id', imageId, '--revision', rev, '--source', 'cnb'],
  ]) {
    const res = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(res.status, 1)
    assert.match(res.stderr, /deploy-dokploy|不支持|仅允许|完整|提供|不允许/)
  }

  for (const args of [['--help'], ['-h']]) {
    const res = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(res.status, 0)
    assert.match(res.stdout, /deploy-dokploy promote\|rollback/)
  }
})

test('invokes SSH over stdin with JSON payload without exposing tokens in argv', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dokploy-ssh-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const binDir = join(root, 'bin')
  mkdirSync(binDir)
  const captureArgs = join(root, 'ssh-args.txt')
  const captureStdin = join(root, 'ssh-stdin.json')
  writeFileSync(
    join(binDir, 'ssh'),
    `#!/bin/sh
printf '%s\\n' "$@" > "${captureArgs}"
cat > "${captureStdin}"
`,
    { mode: 0o700 },
  )

  const configPath = join(root, 'dokploy.config.ts')
  writeFileSync(
    configPath,
    `export default {
  host: 'test-prod',
  services: {
    api: {
      composeId: 'compose-123',
      appName: 'yunlefun-test-app',
      composeServices: ['api', 'worker'],
      localRepo: 'yunlefun/test',
      remoteRepo: 'docker.cnb.cool/yunlefun/test',
      stateDir: '/etc/yunlefun/test/releases/dokploy',
      lockName: 'test',
    },
  },
}
`,
  )

  const env = {
    ...process.env,
    PATH: `${binDir}:/usr/bin:/bin`,
    TEST_PULL_TOKEN: 'secret-token-value',
  }

  const stageRes = spawnSync(
    process.execPath,
    [
      cli,
      'stage',
      'api',
      '--digest',
      digest,
      '--image-id',
      imageId,
      '--revision',
      rev,
      '--registry-token-env',
      'TEST_PULL_TOKEN',
    ],
    { cwd: root, env, encoding: 'utf8' },
  )
  assert.equal(stageRes.status, 0, stageRes.stderr)
  const sshArgs = readFileSync(captureArgs, 'utf8')
  assert.match(sshArgs, /test-prod/)
  assert.doesNotMatch(sshArgs, /secret-token-value/)
  const payload = JSON.parse(readFileSync(captureStdin, 'utf8'))
  assert.equal(payload.action, 'stage')
  assert.equal(payload.source, 'manual')
  assert.equal(payload.provenance, 'manual-remote')
  assert.equal(payload.ticket, 'secret-token-value')
  assert.equal(payload.config.composeId, 'compose-123')
  assert.deepEqual(payload.config.composeServices, ['api', 'worker'])
  assert.equal(typeof payload.__runner_source__, 'string')
  assert.match(payload.__runner_source__, /def replace_service_images/)
  assert.match(sshArgs, /__runner_source__/)

  const inlineMatch = sshArgs.match(/sudo -n python3 -c "(.*)"/)
  assert.ok(inlineMatch, 'expected inline python3 -c command')
  const inlineExec = spawnSync('python3', ['-c', inlineMatch[1]], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })
  assert.notEqual(inlineExec.status, 0)
  assert.match(inlineExec.stderr, /in main[\s\S]*(?:yunlefun-test-release\.lock|yunlefun-docker-gc\.lock|operation\.lock)/)

  const directExec = spawnSync(
    'python3',
    [fileURLToPath(new URL('../bin/dokploy-host.py', import.meta.url))],
    { input: JSON.stringify(payload), encoding: 'utf8' },
  )
  assert.notEqual(directExec.status, 0)
  assert.match(directExec.stderr, /in main[\s\S]*(?:yunlefun-test-release\.lock|yunlefun-docker-gc\.lock|operation\.lock)/)

  const localStageRes = spawnSync(
    process.execPath,
    [cli, 'stage', 'api', '--digest', digest, '--image-id', imageId, '--revision', rev, '--local-ref', 'yunlefun/test:local-1', '--source', 'local-dev'],
    { cwd: root, env, encoding: 'utf8' },
  )
  assert.equal(localStageRes.status, 0, localStageRes.stderr)
  const localPayload = JSON.parse(readFileSync(captureStdin, 'utf8'))
  assert.equal(localPayload.source, 'local-dev')
  assert.equal(localPayload.provenance, 'manual-local')

  const remote = createDokployRemote(validService({ hostRunnerPath: '/usr/local/libexec/yunlefun/dokploy-host.py' }))
  const prevPath = process.env.PATH
  process.env.PATH = env.PATH
  t.after(() => {
    process.env.PATH = prevPath
  })
  remote('status', {})
  assert.match(readFileSync(captureArgs, 'utf8'), /sudo -n python3 \/usr\/local\/libexec\/yunlefun\/dokploy-host\.py/)
  const runnerPayload = JSON.parse(readFileSync(captureStdin, 'utf8'))
  assert.equal(runnerPayload.action, 'status')
  assert.equal(runnerPayload.__runner_source__, undefined)

  remote('stage', { source: 'forged', digest, imageId, revision: rev, remoteImage: 'docker.cnb.cool/yunlefun/test' })
  const cnbPayload = JSON.parse(readFileSync(captureStdin, 'utf8'))
  assert.equal(cnbPayload.source, 'cnb')
  assert.equal(cnbPayload.provenance, 'cnb-verified')
})

test('extracts Node smoke scripts and builds smoke specs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dokploy-smoke-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const scriptPath = join(root, 'smoke.sh')
  writeFileSync(scriptPath, '#!/bin/sh\nnode --input-type=module - <<\'JS\'\nconsole.log("ok")\nJS\n')
  assert.equal(extractNodeSmoke(scriptPath), 'console.log("ok")')

  const spec = createNodeSmokeSpec(scriptPath, { memory: '256m', cpus: '1', timeoutSeconds: 30, env: { FOO: 'bar' } })
  assert.deepEqual(spec, {
    mode: 'exec',
    command: ['node', '--input-type=module', '-'],
    stdinScript: 'console.log("ok")',
    env: { FOO: 'bar' },
    memory: '256m',
    cpus: '1',
    timeoutSeconds: 30,
  })
  defineConfig({ services: { api: validService({ smoke: spec }) } })

  const customPath = join(root, 'custom.sh')
  writeFileSync(customPath, 'node - <<CUSTOM\nconst x = 1\nCUSTOM\n')
  assert.equal(extractNodeSmoke(customPath, 'CUSTOM'), 'const x = 1')

  const emptyPath = join(root, 'empty.sh')
  writeFileSync(emptyPath, 'node - <<\'JS\'\n   \nJS\n')
  assert.throws(() => extractNodeSmoke(emptyPath), /Missing JS smoke block/)
  assert.throws(() => extractNodeSmoke(scriptPath, 'bad;delim'), /非法 heredoc 分隔符/)

  const multiPath = join(root, 'multi.sh')
  writeFileSync(multiPath, 'node - <<\'JS\'\nconsole.log(1)\nJS\nnode - <<\'JS\'\nconsole.log(2)\nJS\n')
  assert.throws(() => extractNodeSmoke(multiPath), /Multiple JS smoke blocks/)

  const nonNodePath = join(root, 'setup.sh')
  writeFileSync(nonNodePath, 'cat <<\'JS\'\nsetup text\nJS\n')
  assert.throws(() => extractNodeSmoke(nonNodePath), /not attached to a node invocation/)

  const redirectNodePath = join(root, 'redirect.sh')
  writeFileSync(redirectNodePath, 'cat > node-smoke.js <<\'JS\'\nexport const x = 1\nJS\n')
  assert.throws(() => extractNodeSmoke(redirectNodePath), /not attached to a node invocation/)

  const spacedOpenerPath = join(root, 'spaced.sh')
  writeFileSync(spacedOpenerPath, 'node - << \'JS\'\nconsole.log("spaced")\nJS\n')
  assert.equal(extractNodeSmoke(spacedOpenerPath), 'console.log("spaced")')

  const trailingSpaceEndPath = join(root, 'trailing.sh')
  writeFileSync(trailingSpaceEndPath, 'node - <<\'JS\'\nconsole.log(1)\nJS \nconsole.log(2)\n')
  assert.throws(() => extractNodeSmoke(trailingSpaceEndPath), /Missing JS smoke block/)
})

test('validates and forwards --actor and DEPLOY_ACTOR on mutating CLI actions', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dokploy-actor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const binDir = join(root, 'bin')
  mkdirSync(binDir)
  const captureStdin = join(root, 'ssh-stdin.json')
  writeFileSync(join(binDir, 'ssh'), `#!/bin/sh\ncat > "${captureStdin}"\n`, { mode: 0o700 })
  writeFileSync(
    join(root, 'dokploy.config.ts'),
    `export default {
  host: 'test-prod',
  services: {
    api: {
      composeId: 'compose-123',
      appName: 'yunlefun-test-app',
      composeServices: ['api'],
      localRepo: 'yunlefun/test',
      remoteRepo: 'docker.cnb.cool/yunlefun/test',
      stateDir: '/etc/yunlefun/test/releases/dokploy',
      lockName: 'test',
    },
  },
}
`,
  )

  const env = { ...process.env, PATH: `${binDir}:/usr/bin:/bin`, DEPLOY_ACTOR: 'env:operator' }

  const badStatus = spawnSync(process.execPath, [cli, 'status', 'api', '--actor', 'ai:codex'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(badStatus.status, 1)
  assert.match(badStatus.stderr, /--actor 仅允许/)

  const badActor = spawnSync(process.execPath, [cli, 'promote', 'api', '--confirm', imageId, '--actor', 'bad actor!'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(badActor.status, 1)
  assert.match(badActor.stderr, /非法 --actor/)

  const envPromote = spawnSync(process.execPath, [cli, 'promote', 'api', '--confirm', imageId], { cwd: root, env, encoding: 'utf8' })
  assert.equal(envPromote.status, 0, envPromote.stderr)
  assert.equal(JSON.parse(readFileSync(captureStdin, 'utf8')).actor, 'env:operator')

  const cliStage = spawnSync(
    process.execPath,
    [cli, 'stage', 'api', '--digest', digest, '--image-id', imageId, '--revision', rev, '--actor', 'ai:codex'],
    { cwd: root, env, encoding: 'utf8' },
  )
  assert.equal(cliStage.status, 0, cliStage.stderr)
  assert.equal(JSON.parse(readFileSync(captureStdin, 'utf8')).actor, 'ai:codex')
})
