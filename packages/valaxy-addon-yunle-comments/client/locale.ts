import type { ComputedRef, MaybeRefOrGetter } from 'vue'
import { useSiteConfig, useValaxyI18n } from 'valaxy'
import { computed, toValue } from 'vue'

/**
 * Resolve the effective comment thread locale inside a Valaxy site.
 * Precedence: explicit prop > `useValaxyI18n().locale` > `useSiteConfig().lang` > `<html lang>`.
 */
export function useValaxyCommentLocale(
  explicitLocale?: MaybeRefOrGetter<string | undefined>,
): ComputedRef<string | undefined> {
  let valaxyLocale: { value?: string } | undefined
  let siteConfig: { value?: { lang?: string } } | undefined

  try {
    valaxyLocale = useValaxyI18n().locale
  }
  catch {
    valaxyLocale = undefined
  }

  try {
    siteConfig = useSiteConfig()
  }
  catch {
    siteConfig = undefined
  }

  return computed(() => {
    const explicit = toValue(explicitLocale)?.trim()
    if (explicit)
      return explicit

    const active = valaxyLocale?.value?.trim()
    if (active)
      return active

    const configured = siteConfig?.value?.lang?.trim()
    if (configured)
      return configured

    if (typeof document !== 'undefined') {
      const htmlLang = document.documentElement.lang?.trim()
      if (htmlLang)
        return htmlLang
    }

    return undefined
  })
}
