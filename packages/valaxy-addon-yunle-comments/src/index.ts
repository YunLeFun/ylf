export const YUNLE_COMMENTS_ADDON_NAME = 'valaxy-addon-yunle-comments'

export interface YunleCommentsAddonOptions {
  /** Root API origin (e.g. `https://api.yunle.fun`), without trailing `/v1`. */
  baseUrl?: string
  /** Target space key registered in 云言 (e.g. `blog:yunyoujun`). */
  spaceKey: string
  /** Whether the addon is active (e.g. `!isBeianMode`). */
  enable?: boolean
  /** Render thread in read-only mode. */
  readonly?: boolean
  /** Display "由 云言 提供支持" badge. */
  showPoweredBy?: boolean
  /** Comments per cursor page. */
  pageSize?: number
  /** Disable default `.ylc-*` visual classes and emit only `data-ylc-part` and custom `classes`. */
  unstyled?: boolean
  /** Signal Valaxy integrations to prefer the zero-CSS headless entrypoint. */
  headless?: boolean
}

export interface ValaxyYunleCommentsAddon {
  name: typeof YUNLE_COMMENTS_ADDON_NAME
  enable: boolean
  options: Required<Pick<YunleCommentsAddonOptions, 'baseUrl' | 'spaceKey' | 'enable' | 'readonly' | 'showPoweredBy' | 'pageSize' | 'unstyled' | 'headless'>>
}

/**
 * Unscoped Valaxy addon wrapper for `@yunlefun/comments-vue`.
 * Valaxy 1.7 `getAddonRoot` requires addon package names to start with `valaxy-addon`.
 */
export function addonYunleComments(options: YunleCommentsAddonOptions): ValaxyYunleCommentsAddon {
  const enable = options.enable ?? true
  const headless = options.headless ?? false
  return {
    name: YUNLE_COMMENTS_ADDON_NAME,
    enable,
    options: {
      baseUrl: (options.baseUrl ?? 'https://api.yunle.fun').replace(/\/+$/, ''),
      spaceKey: options.spaceKey,
      enable,
      readonly: options.readonly ?? false,
      showPoweredBy: options.showPoweredBy ?? true,
      pageSize: options.pageSize ?? 20,
      unstyled: options.unstyled ?? headless,
      headless,
    },
  }
}
