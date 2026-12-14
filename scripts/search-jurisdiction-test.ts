import assert from 'node:assert/strict'
import { conversationSearchCountry, explicitSearchCountry } from '../packages/backend/src/lib/searchJurisdiction.js'
const user = (content: string) => ({ role: 'user', content })
const assistant = (content: string) => ({ role: 'assistant', content })
assert.equal(explicitSearchCountry('Я педагог высшей категории в РБ. Рассчитай оклад'), 'by')
assert.equal(explicitSearchCountry('Погода в Беларуси'), 'by')
assert.equal(explicitSearchCountry('Compare Belarus and Russia tax'), undefined)
assert.equal(explicitSearchCountry('Ответь по-русски'), undefined)
assert.equal(conversationSearchCountry([user('Оклад в РБ'), assistant('Поиск в России'), user('Что удалось установить?')]), 'by')
assert.equal(conversationSearchCountry([user('Оклад в РБ'), user('А если в Казахстане?')]), 'kz')
assert.equal(conversationSearchCountry([user('Оклад в РБ'), user('Сравни Беларусь и Казахстан')]), undefined)
assert.equal(conversationSearchCountry([user('Оклад в РБ'), user('Напиши код на Python')]), undefined)
assert.equal(conversationSearchCountry([user('Salary in Belarus'), user('Continue')]), 'by')
console.log('PASS explicit country, request-scoped carry through follow-ups, no assistant/language inference, ambiguity and country/topic changes')
