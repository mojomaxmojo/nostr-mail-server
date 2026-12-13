import { createContext, useContext } from 'react'
import de from './de'
import en, { type Messages } from './en'
import es from './es'
import fi from './fi'
import fr from './fr'
import it from './it'
import ja from './ja'
import pt from './pt'
import ptBR from './pt-BR'
import ru from './ru'
import zh from './zh'

// The languages of Nmail, in the order of its picker: Latin scripts by native name, then the others.
export type Locale = 'de' | 'en' | 'es' | 'fr' | 'it' | 'pt' | 'pt-BR' | 'fi' | 'zh' | 'ja' | 'ru'

export const LOCALES: Locale[] = ['de', 'en', 'es', 'fr', 'it', 'pt', 'pt-BR', 'fi', 'zh', 'ja', 'ru']

export const MESSAGES: Record<Locale, Messages> = { de, en, es, fr, it, pt, 'pt-BR': ptBR, fi, zh, ja, ru }

// English stays at the root, the other languages live under their code: /fr/dashboard.
export function localize(path: string, locale: Locale): string {
  if (locale === 'en') return path
  return path === '/' ? `/${locale}` : `/${locale}${path}`
}

// Builds each page once per language.
export function localePaths() {
  return LOCALES.map((locale) => ({ params: { locale: locale === 'en' ? undefined : locale }, props: { locale } }))
}

export const LocaleContext = createContext<Locale>('en')

export function useLocale(): Locale {
  return useContext(LocaleContext)
}

export function useMessages(): Messages {
  return MESSAGES[useLocale()]
}
