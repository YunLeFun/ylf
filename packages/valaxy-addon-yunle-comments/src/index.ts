import type {
  CommentThreadClasses,
  CommentThreadLocale,
  CommentThreadMessages,
  CommentThreadPreset,
  CommentThreadTokens,
} from '@yunlefun/comments-vue/headless'
import {
  COMMENT_THREAD_PARTS,
  COMMENT_THREAD_PRESETS,
  COMMENT_THREAD_TOKENS,
} from '@yunlefun/comments-vue/headless'

export const YUNLE_COMMENTS_ADDON_NAME = 'valaxy-addon-yunle-comments'

export const YUNLE_COMMENTS_VALAXY_TOKEN_MAP = Object.freeze({
  '--ylc-brand': 'var(--va-c-primary-dark, var(--va-c-primary, #0078e7))',
  '--ylc-brand-text': 'var(--va-c-link, var(--ylc-brand))',
  '--ylc-brand-soft': 'color-mix(in srgb, var(--ylc-brand-text) 9%, transparent)',
  '--ylc-text': 'var(--va-c-text, #1f2937)',
  '--ylc-text-muted': 'var(--va-c-text-2, #6b7280)',
  '--ylc-bg': 'var(--va-c-bg, #ffffff)',
  '--ylc-bg-soft': 'var(--va-c-bg-soft, #f8fafc)',
  '--ylc-bg-input': 'var(--ylc-bg)',
  '--ylc-border': 'var(--va-c-divider, var(--yun-surface-line, rgb(128 128 128 / 0.22)))',
  '--ylc-border-focus': 'var(--yun-focus-color, var(--ylc-brand-text))',
  '--ylc-danger': 'var(--va-c-red-1, #dc2626)',
  '--ylc-success': 'var(--va-c-green-1, #16a34a)',
  '--ylc-warning': 'var(--va-c-yellow-1, #d97706)',
  '--ylc-shadow': 'var(--yun-card-shadow, 0 4px 12px rgb(15 23 42 / 0.08))',
  '--ylc-font-family': 'var(--va-font-sans, inherit)',
  '--ylc-font-mono': 'var(--va-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
} as const satisfies CommentThreadTokens)

export const YUNLE_COMMENTS_STYLE_CONTRACT = Object.freeze({
  presets: COMMENT_THREAD_PRESETS,
  tokens: COMMENT_THREAD_TOKENS,
  parts: COMMENT_THREAD_PARTS,
  slots: [
    'default',
    'header',
    'composer',
    'loading',
    'empty',
    'item',
    'child',
    'more',
  ] as const,
  stateAttributes: [
    'data-ylc-preset',
    'data-comment-ready',
    'data-readonly',
    'data-pinned',
    'data-deleted',
    'data-has-replies',
    'data-badge-kind',
    'data-action',
    'data-active',
  ] as const,
  valaxyTokenMap: YUNLE_COMMENTS_VALAXY_TOKEN_MAP,
})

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
  /** Built-in style preset: `default`, `minimal`, `card`, `glass`, or `unstyled`. */
  preset?: CommentThreadPreset
  /** Semantic `--ylc-*` CSS custom property overrides. */
  tokens?: CommentThreadTokens
  /** Pass-through class names keyed by `data-ylc-part` (e.g. UnoCSS / Tailwind utilities). */
  classes?: CommentThreadClasses
  /** Disable default `.ylc-*` visual classes and emit only `data-ylc-part` and custom `classes`. */
  unstyled?: boolean
  /** Signal Valaxy integrations to prefer the zero-CSS headless entrypoint. */
  headless?: boolean
  /** Optional explicit locale override (`zh-CN` / `en`). When omitted, components auto-follow Valaxy site locale. */
  locale?: string
  /** Optional message overrides merged on top of the resolved locale pack. */
  messages?: Partial<CommentThreadMessages>
}

export interface ValaxyYunleCommentsAddon {
  name: typeof YUNLE_COMMENTS_ADDON_NAME
  enable: boolean
  options: Required<Pick<YunleCommentsAddonOptions, 'baseUrl' | 'spaceKey' | 'enable' | 'readonly' | 'showPoweredBy' | 'pageSize' | 'preset' | 'tokens' | 'classes' | 'unstyled' | 'headless'>> & Pick<YunleCommentsAddonOptions, 'locale' | 'messages'>
}

/**
 * Unscoped Valaxy addon wrapper for `@yunlefun/comments-vue`.
 * Valaxy 1.7 `getAddonRoot` requires addon package names to start with `valaxy-addon`.
 */
export function addonYunleComments(options: YunleCommentsAddonOptions): ValaxyYunleCommentsAddon {
  const enable = options.enable ?? true
  const headless = options.headless ?? false
  const unstyled = options.unstyled ?? (headless || options.preset === 'unstyled')
  const preset: CommentThreadPreset = unstyled
    ? 'unstyled'
    : (options.preset ?? 'default')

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
      preset,
      tokens: options.tokens ? { ...options.tokens } : {},
      classes: options.classes ? { ...options.classes } : {},
      unstyled,
      headless,
      ...(options.locale ? { locale: options.locale } : {}),
      ...(options.messages ? { messages: options.messages } : {}),
    },
  }
}

export {
  COMMENT_THREAD_PARTS,
  COMMENT_THREAD_PRESETS,
  COMMENT_THREAD_TOKENS,
}
export type {
  CommentThreadClasses,
  CommentThreadLocale,
  CommentThreadMessages,
  CommentThreadPreset,
  CommentThreadTokens,
}
