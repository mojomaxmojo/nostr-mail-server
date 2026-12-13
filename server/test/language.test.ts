import { expect, test } from 'vitest'
import { MESSAGES, pickLanguage } from '../src/language.js'

test('the first language of the profile the server writes in wins, matched on its primary subtag', () => {
  expect(pickLanguage(['fr-CA', 'en'])).toBe('fr')
  expect(pickLanguage(['ko', 'ES-ar', 'fr'])).toBe('es')
  expect(pickLanguage(['zh-Hant-TW'])).toBe('zh')
})

test('Brazilian Portuguese is matched on its region, and every other Portuguese reads European', () => {
  expect(pickLanguage(['pt-BR'])).toBe('pt-BR')
  expect(pickLanguage(['pt-latn-br'])).toBe('pt-BR')
  expect(pickLanguage(['pt'])).toBe('pt')
  expect(pickLanguage(['pt-AO'])).toBe('pt')
})

test('English goes to a profile that names no language the server writes in', () => {
  expect(pickLanguage([])).toBe('en')
  expect(pickLanguage(['ko', 'ar'])).toBe('en')
  expect(pickLanguage(['french'])).toBe('en')
})

test('Russian counts take the forms their number asks for', () => {
  const { refusals, deliveryReport } = MESSAGES.ru
  expect(refusals.keyQuota(21)).toBe('Один ключ отправляет письма не более чем 21 получателю в сутки')
  expect(refusals.keyQuota(50)).toBe('Один ключ отправляет письма не более чем 50 получателям в сутки')
  expect(deliveryReport.others(1)).toBe('Ещё 1 получатель тоже не получил его.')
  expect(deliveryReport.others(3)).toBe('Ещё 3 получателя тоже не получили его.')
  expect(deliveryReport.others(11)).toBe('Ещё 11 получателей тоже не получили его.')
})
