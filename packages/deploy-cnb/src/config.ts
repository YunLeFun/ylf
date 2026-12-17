import { check } from './shared.ts'

type Source = { inputs: string[], context?: never, contextParent?: never }
  | { inputs?: never, context: string, contextParent?: string }

export type CnbRemoteAction = 'stage' | 'status' | 'promote' | 'rollback'

type Remote = (action: CnbRemoteAction, data: Record<string, unknown>) => void | Promise<void>

export type CnbService = Source & {
  repo: string
  dockerfile: string
  smoke: string
  event?: string
  legacyMarker?: string
  exampleSha256?: string
} & ({ remote: Remote, repoId: string } | { remote?: never, repoId?: string })

export interface CnbConfig {
  github: string
  services: Record<string, CnbService>
}

const validPath = (path: string) => typeof path === 'string' && path.length > 0 && !path.startsWith('/') && !path.split('/').includes('..')

export function defineCnbConfig<T extends CnbConfig>(config: T): T {
  check(/^[a-z0-9-]+$/.test(config?.github ?? '') && config.services && Object.keys(config.services).length, '缺少 GitHub 项目名或服务表')
  for (const [name, service] of Object.entries(config.services)) {
    check(/^[a-z0-9-]+$/.test(name) && /^yunlefun\/[a-z0-9-]+$/.test(service.repo), '非法服务名或 CNB 仓库')
    check(service.repoId === undefined || (typeof service.repoId === 'string' && /^\d+$/.test(service.repoId)), '仓库 ID 必须使用数字字符串')
    check(service.remote === undefined || (typeof service.remote === 'function' && service.repoId), '主机操作需要固定仓库 ID')
    check(service.legacyMarker === undefined || validPath(service.legacyMarker), '非法旧仓库标识路径')
    check(service.event === undefined || /^api_trigger_[a-z0-9_]+$/.test(service.event), '非法触发事件')
    check(validPath(service.dockerfile) && validPath(service.smoke), '缺少有效的 Dockerfile 或检查脚本')
    if (service.context !== undefined)
      check(validPath(service.context) && service.inputs === undefined && (!service.contextParent || validPath(service.contextParent)), '自定义构建目录与 inputs 不能同时使用')
    else
      check(Array.isArray(service.inputs) && service.inputs.length && service.inputs.every(validPath) && !service.contextParent, '缺少有效的构建白名单')
  }
  return config
}
