// The languages the server writes its own emails and its refusals in.
export type Language = 'en' | 'fr'

export type Translated = Record<Language, string>

const LANGUAGES: readonly string[] = ['en', 'fr'] satisfies Language[]

// NIP-24 lists BCP 47 tags in order of preference, and fr-CA reads French. English goes to a key that names none.
export function pickLanguage(preferred: string[]): Language {
  return preferred.map((tag) => tag.split('-')[0].toLowerCase()).find(isLanguage) ?? 'en'
}

function isLanguage(value: string): value is Language {
  return LANGUAGES.includes(value)
}
