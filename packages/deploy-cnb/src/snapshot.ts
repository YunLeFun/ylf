import type { Buffer } from 'node:buffer'
import type { CnbService as Service } from './config.ts'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, git, hash, run } from './shared.ts'

const forbidden = new Set(['.git', '.cnb', '.cnb.yml', 'node_modules', '.godot', '.cache', 'dist', 'target', '.netrc', '.ssh', '.docker', 'id_rsa', 'id_ed25519'])
const pkgMeta = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string, version: string }

function readCommittedBlob(rev: string, filePath: string): Buffer {
  const entry = git('ls-tree', rev, '--', filePath)
  check(/^100(?:644|755)\s+blob\s/.test(entry), `提交版本缺少受控文件: ${filePath}`)
  return execFileSync('git', ['show', `${rev}:${filePath}`], { maxBuffer: 16 * 1024 * 1024 })
}

export function writePayload(ctx: string, service: Service, rev: string, smokeContent?: Buffer) {
  check(/^[a-f0-9]{40}$/.test(rev), '无效的源码提交')
  const { repo, dockerfile, event = 'api_trigger_candidate' } = service
  check(/^yunlefun\/[a-z0-9-]+$/.test(repo) && /^api_trigger_[a-z0-9_]+$/.test(event), '非法仓库或事件')
  check(/^[\w./-]+$/.test(dockerfile) && !dockerfile.startsWith('/') && !dockerfile.split('/').includes('..'), '非法 Dockerfile')
  function scan(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      const name = entry.name.toLowerCase()
      check(entry.isFile() || entry.isDirectory(), '禁止链接或特殊文件')
      if (dir === ctx && entry.name === '.env.example' && service.exampleSha256) {
        check(hash(readFileSync(path)) === service.exampleSha256, '示例配置有变化，请先复核内容')
        continue
      }
      check(!forbidden.has(name) && !/^\.env|\.(?:pem|p8|p12|pfx|key|jks)$/.test(name), `禁止上传 ${name}`)
      if (name === '.npmrc')
        check(readFileSync(path, 'utf8').trimEnd().split(/\r?\n/).every(line => ['shamefully-hoist=true', 'ignore-workspace-root-check=true'].includes(line)), '不允许的 npm 配置')
      if (entry.isDirectory())
        scan(path)
    }
  }
  scan(ctx)
  check(lstatSync(join(ctx, dockerfile)).isFile(), '缺少 Dockerfile')
  const folder = join(ctx, '.cnb')
  mkdirSync(folder)
  for (const [name, value] of Object.entries({ revision: rev, repository: repo, dockerfile, tool: `${pkgMeta.name}@${pkgMeta.version}` }))
    writeFileSync(join(folder, name), `${value}\n`)
  copyFileSync(new URL('../bin/cnb-build.sh', import.meta.url), join(folder, 'build.sh'))
  if (smokeContent !== undefined) {
    writeFileSync(join(folder, 'smoke.sh'), smokeContent)
  }
  else {
    check(lstatSync(service.smoke).isFile(), '缺少检查脚本')
    copyFileSync(service.smoke, join(folder, 'smoke.sh'))
  }
  writeFileSync(join(ctx, '.cnb.yml'), `main:
  ${event}:
    - runner:
        tags: cnb:arch:amd64
        cpus: 2
      services:
        - docker
      stages:
        - name: Build and check candidate
          script: sh .cnb/build.sh
`)
}

export function context(service: Service, rev: string, tmp: string) {
  const ctx = join(tmp, 'context')
  const smokeContent = readCommittedBlob(rev, service.smoke)
  if (service.context) {
    readCommittedBlob(rev, service.context)
    git('diff', '--quiet', rev, '--', service.smoke, service.context)
    git('diff', '--quiet', '--cached', rev, '--', service.smoke, service.context)
    run('sh', [service.context, ctx])
    check(git('rev-parse', 'HEAD') === rev, '源码已变化')
  }
  else {
    check(service.inputs?.length, '缺少构建白名单')
    const paths = [service.dockerfile, ...service.inputs]
    const cleanPaths = [service.smoke, ...paths]
    git('diff', '--quiet', rev, '--', ...cleanPaths)
    git('diff', '--quiet', '--cached', rev, '--', ...cleanPaths)
    const archive = join(tmp, 'source.tar')
    git('archive', '-o', archive, rev, '--', ...paths)
    mkdirSync(ctx)
    run('tar', ['-xf', archive, '-C', ctx])
  }
  check(lstatSync(ctx).isDirectory(), '构建目录不符')
  writePayload(ctx, service, rev, smokeContent)
  return ctx
}

export function verifyRepo(service: Service, id: string, repo: { id: string, visibility_level: string, path: string }) {
  check(/^\d+$/.test(id) && String(repo.id) === id && repo.visibility_level === 'Private' && repo.path.toLowerCase() === service.repo, 'CNB 仓库身份或私有权限不符')
}

export function snapshot(service: Service, github: string, rev: string, ctx: string, tmp: string) {
  const dir = join(tmp, 'repo')
  const args = ['-c', 'credential.helper=', '-c', 'credential.helper=!cnb git-credential']
  git(...args, 'clone', '-q', '--depth=1', '-b', 'main', `https://cnb.cool/${service.repo}`, dir)
  const local = (...cmd: string[]) => run('git', [...args, ...cmd], dir)
  const marker = join(dir, '.cnb/repository')
  if (existsSync(join(dir, '.cnb')))
    check(lstatSync(join(dir, '.cnb')).isDirectory(), '非法 CNB 目录')
  if (existsSync(marker))
    check(lstatSync(marker).isFile() && readFileSync(marker, 'utf8').trim() === service.repo, '仓库标识不符')
  else if (service.legacyMarker)
    check(lstatSync(join(dir, service.legacyMarker)).isFile(), '旧仓库标识不符')
  else
    check(['', 'README.md'].includes(local('ls-files')), '禁止覆盖非空项目')
  local('rm', '-qr', '--ignore-unmatch', '--', '.', ...existsSync(join(ctx, 'README.md')) ? [] : [':(exclude)README.md'])
  cpSync(ctx, dir, { recursive: true })
  local('add', '-f', '.')
  if (local('diff', '--cached', '--name-only')) {
    local('-c', 'user.name=YunLeFun', '-c', 'user.email=ci@users.noreply.github.com', 'commit', '-qm', `ci(${github}): 同步服务端构建快照 ${rev.slice(0, 12)}`)
    local('push', 'origin', 'HEAD:main')
  }
  return { sha: local('rev-parse', 'HEAD'), dir }
}
