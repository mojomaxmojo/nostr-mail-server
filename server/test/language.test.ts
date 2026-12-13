import { expect, test } from 'vitest'
import { pickLanguage } from '../src/language.js'

test('the first language of the profile the server writes in wins, matched on its primary subtag', () => {
  expect(pickLanguage(['fr-CA', 'en'])).toBe('fr')
  expect(pickLanguage(['es-AR', 'EN-us', 'fr'])).toBe('en')
  expect(pickLanguage(['ja', 'FR'])).toBe('fr')
})

test('English goes to a profile that names no language the server writes in', () => {
  expect(pickLanguage([])).toBe('en')
  expect(pickLanguage(['es', 'ja'])).toBe('en')
  expect(pickLanguage(['french'])).toBe('en')
})
