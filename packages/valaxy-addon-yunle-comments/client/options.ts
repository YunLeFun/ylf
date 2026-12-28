import type { YunleCommentsAddonOptions } from '../dist/index.mjs'
import { useAddonConfig } from 'valaxy'

/**
 * Read `valaxy-addon-yunle-comments` options configured in `valaxy.config.ts`.
 */
export function useAddonYunleComments() {
  return useAddonConfig<YunleCommentsAddonOptions>('valaxy-addon-yunle-comments')
}
