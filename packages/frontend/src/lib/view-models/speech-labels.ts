import { createI18n, detectLocale, type Locale } from "@drive-coding/core/i18n"
import type { SpeakableLabels } from "@drive-coding/core/voice/speakable"

export function speechLabels(locale: Locale | undefined): SpeakableLabels {
  const t = createI18n({ locale: locale ?? detectLocale() }).t
  return {
    codeBlock: t("speakable.codeBlock"),
    codeBlockWithLang: (lang) => `${t("speakable.codeBlock")} ${lang}`,
    link: t("speakable.link"),
    image: t("speakable.image"),
  }
}
