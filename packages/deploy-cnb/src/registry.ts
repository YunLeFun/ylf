import { Buffer } from 'node:buffer'
import { check, digestPattern, hash, registry, run } from './shared.ts'

interface Artifact {
  name: string
  annotations: { sn: string, revision: string }
  has_provenance: boolean
  images: { os: string, arch: string, digest: string }[]
}

export function candidate(items: Artifact[], rev: string, sha: string, sn: string) {
  const matches = items.filter(item => item.name === `candidate-${rev}`)
  check(matches.length === 1, 'CNB 未返回唯一候选镜像')
  const [item] = matches
  check(item.annotations.sn === sn && item.annotations.revision === sha && item.has_provenance === true, '镜像来源不符')
  const images = item.images.filter(image => image.os === 'linux' && image.arch === 'amd64')
  check(images.length === 1 && digestPattern.test(images[0].digest), '候选镜像缺少唯一的 linux/amd64 摘要')
  return images[0].digest
}

async function registryGet(path: string, authorization: string) {
  const response = await fetch(`https://${registry}/${path}`, {
    headers: { authorization, accept: path.startsWith('v2/') ? 'application/vnd.oci.image.manifest.v1+json' : 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  check(response.ok, `镜像仓库 HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

export function verifyTicket(ticket: string, id: string) {
  let access
  try {
    access = JSON.parse(Buffer.from(ticket.split('.')[1], 'base64url').toString()).access
  }
  catch {
    throw new Error('无效的拉取票据')
  }
  check(Array.isArray(access) && access.length === 1 && access[0].type === 'repository'
    && access[0].name === `${id}/${id}` && Array.isArray(access[0].actions)
    && access[0].actions.length === 1 && access[0].actions[0] === 'pull', '拒绝传递非只读凭据')
}

export function verifyManifest(body: Buffer, digest: string): string {
  check(`sha256:${hash(body)}` === digest, '镜像内容摘要校验失败')
  const imageId = JSON.parse(body.toString()).config.digest
  check(digestPattern.test(imageId), '镜像配置摘要格式错误')
  return imageId
}

export async function pull(repo: string, id: string, dir: string, digest: string) {
  const raw = run('cnb', ['git-credential', 'get'], dir, 'protocol=https\nhost=cnb.cool\n\n')
  const password = raw.match(/^password=(.+)$/m)?.[1]
  check(password, '无法读取 CNB 凭据')
  const auth = Buffer.from(`cnb:${password}`).toString('base64')
  const result = await registryGet(`service/token?service=cnb-registry&scope=repository:${repo}:pull`, `Basic ${auth}`)
  let ticket: string
  try {
    ticket = JSON.parse(result.toString()).token
  }
  catch {
    throw new Error('镜像仓库未返回票据')
  }
  verifyTicket(ticket, id)
  const body = await registryGet(`v2/${repo}/manifests/${digest}`, `Bearer ${ticket}`)
  return { ticket, imageId: verifyManifest(body, digest) }
}
