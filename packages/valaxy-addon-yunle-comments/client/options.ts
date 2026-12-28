import type { YunleCommentsAddonOptions } from 'valaxy-addon-yunle-comments'
import { useAddonConfig } from 'valaxy'

/**
 * Read `valaxy-addon-yunle-comments` options configured in `valaxy.config.ts`.
 */
export function useAddonYunleComments() {
  return useAddonConfig<YunleCommentsAddonOptions>('valaxy-addon-yunle-comments')
}
