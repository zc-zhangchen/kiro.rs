import test from 'node:test'
import assert from 'node:assert/strict'
import {
  concurrencyModeOf,
  describeConcurrencySetting,
  formatConcurrencyUsage,
  concurrencyDraftOf,
  isConcurrencyFull,
  normalizeImportMaxConcurrency,
  parseConcurrencyInput,
} from './concurrency.ts'

test('form draft keeps the custom value and pre-fills a suggestion otherwise', () => {
  assert.deepEqual(concurrencyDraftOf(8, 5), { mode: 'custom', value: '8' })
  assert.deepEqual(concurrencyDraftOf(undefined, 5), { mode: 'inherit', value: '5' })
  assert.deepEqual(concurrencyDraftOf(0, 3), { mode: 'unlimited', value: '3' })
})

test('batch import passes only non-negative integers through', () => {
  assert.equal(normalizeImportMaxConcurrency(0), 0, '0 = 不限制，必须保留')
  assert.equal(normalizeImportMaxConcurrency(3), 3)
  assert.equal(normalizeImportMaxConcurrency(20000), 20000, '范围交给服务端校验')
  for (const value of [undefined, null, '3', 2.5, -1, Number.NaN]) {
    assert.equal(normalizeImportMaxConcurrency(value), undefined, String(value))
  }
})

test('mode follows the backend encoding: missing = inherit, 0 = unlimited', () => {
  assert.equal(concurrencyModeOf(undefined), 'inherit')
  assert.equal(concurrencyModeOf(null), 'inherit')
  assert.equal(concurrencyModeOf(0), 'unlimited')
  assert.equal(concurrencyModeOf(5), 'custom')
})

test('usage reads current / limit and shows unlimited plainly', () => {
  assert.equal(formatConcurrencyUsage(1, 5), '1 / 5')
  assert.equal(formatConcurrencyUsage(undefined, 5), '0 / 5')
  assert.equal(formatConcurrencyUsage(2, undefined), '2 / 不限')
  assert.equal(isConcurrencyFull(5, 5), true)
  assert.equal(isConcurrencyFull(4, 5), false)
  assert.equal(isConcurrencyFull(9, undefined), false)
})

test('setting description names where the limit comes from', () => {
  assert.equal(describeConcurrencySetting(undefined, 5), '跟随全局（5）')
  assert.equal(describeConcurrencySetting(undefined, undefined), '跟随全局（不限制）')
  assert.equal(describeConcurrencySetting(0, undefined), '单独设置：不限制')
  assert.equal(describeConcurrencySetting(8, 8), '单独设置：8')
})

test('input parsing maps modes to the API value and validates custom limits', () => {
  assert.deepEqual(parseConcurrencyInput('inherit', 'x'), { ok: true, value: null })
  assert.deepEqual(parseConcurrencyInput('unlimited', ''), { ok: true, value: 0 })
  assert.deepEqual(parseConcurrencyInput('custom', ' 8 '), { ok: true, value: 8 })
  for (const raw of ['', '0', '-1', '2.5', 'abc', '10001']) {
    assert.equal(parseConcurrencyInput('custom', raw).ok, false, raw)
  }
})
