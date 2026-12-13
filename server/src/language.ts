import de from './i18n/de.js'
import en, { type Messages } from './i18n/en.js'
import es from './i18n/es.js'
import fi from './i18n/fi.js'
import fr from './i18n/fr.js'
import it from './i18n/it.js'
import ja from './i18n/ja.js'
import pt from './i18n/pt.js'
import ptBR from './i18n/pt-BR.js'
import ru from './i18n/ru.js'
import zh from './i18n/zh.js'

// The languages of Nmail, which the server writes its own emails and its refusals in.
export type Language = 'de' | 'en' | 'es' | 'fi' | 'fr' | 'it' | 'ja' | 'pt' | 'pt-BR' | 'ru' | 'zh'

export const MESSAGES: Record<Language, Messages> = { de, en, es, fi, fr, it, ja, pt, 'pt-BR': ptBR, ru, zh }

const LANGUAGES = Object.keys(MESSAGES) as Language[]

// A text the server writes, in the language of the messages it is given.
export type Phrase = (messages: Messages) => string

// NIP-24 lists BCP 47 tags in order of preference. A tag matches a language with its region first (pt-BR), then on
// its primary subtag (fr-CA reads French, pt-AO European Portuguese). English goes to a key that names none.
export function pickLanguage(preferred: string[]): Language {
  return preferred.flatMap((tag) => languageOf(tag) ?? [])[0] ?? 'en'
}

function languageOf(tag: string): Language | undefined {
  const [primary, ...subtags] = tag.toLowerCase().split('-')
  const regional = subtags.map((subtag) => `${primary}-${subtag}`)
  return (
    LANGUAGES.find((language) => regional.includes(language.toLowerCase())) ??
    LANGUAGES.find((language) => language === primary)
  )
}
