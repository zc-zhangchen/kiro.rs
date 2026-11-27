import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRangeBoundPatch,
  describeCacheHitOverride,
  parseCacheHitInput,
  withPersistWarning,
} from './cache-hit.ts'

test('range bound patch only carries the changed bound when a range exists', () => {
  const current = { minPct: 70, maxPct: 90 }
  assert.deepEqual(buildRangeBoundPatch(current, 'minPct', 60), { minPct: 60 })
  assert.deepEqual(buildRangeBoundPatch(current, 'maxPct', 95), { maxPct: 95 })
})

test('range bound patch sends both bounds when no range is stored yet', () => {
  assert.deepEqual(buildRangeBoundPatch(null, 'minPct', 60), { minPct: 60, maxPct: 90 })
  assert.deepEqual(buildRangeBoundPatch(null, 'maxPct', 95), { minPct: 70, maxPct: 95 })
})

test('inherit and off ignore the range inputs', () => {
  assert.deepEqual(parseCacheHitInput('inherit', 'x', ''), { ok: true, value: { mode: 'inherit' } })
  assert.deepEqual(parseCacheHitInput('off', '', ''), { ok: true, value: { mode: 'off' } })
})

test('custom range is parsed and validated like the backend', () => {
  assert.deepEqual(parseCacheHitInput('custom', ' 60 ', '80'), {
    ok: true,
    value: { mode: 'custom', minPct: 60, maxPct: 80 },
  })
  assert.deepEqual(parseCacheHitInput('custom', '85', '85'), {
    ok: true,
    value: { mode: 'custom', minPct: 85, maxPct: 85 },
  })
  for (const [min, max] of [['', '80'], ['abc', '80'], ['-1', '50'], ['10', '101'], ['90', '70']]) {
    assert.equal(parseCacheHitInput('custom', min, max).ok, false, `[${min}, ${max}]`)
  }
})

test('list label hides inherit and missing values', () => {
  assert.equal(describeCacheHitOverride(undefined), null)
  assert.equal(describeCacheHitOverride({ mode: 'inherit' }), null)
  assert.equal(describeCacheHitOverride({ mode: 'off' }), '命中率区间关闭')
  assert.equal(describeCacheHitOverride({ mode: 'custom', minPct: 60, maxPct: 82.5 }), '命中率 60~82.5%')
})

test('withPersistWarning surfaces warning on unpersisted success and preserves callbacks', () => {
  const warnings = []
  let succeeded = 0
  let failed = null

  const saveWarn = withPersistWarning(
    (vars, opts) => opts.onSuccess?.({ enabled: vars.enabled, persistWarning: '写入失败' }),
    (msg) => warnings.push(msg),
  )
  saveWarn({ enabled: false }, { onSuccess: () => { succeeded += 1 } })
  assert.deepEqual(warnings, ['写入失败'])
  assert.equal(succeeded, 1)

  const saveClean = withPersistWarning(
    (vars, opts) => opts.onSuccess?.({ enabled: vars.enabled }),
    (msg) => warnings.push(msg),
  )
  saveClean({ enabled: true }, { onSuccess: () => { succeeded += 1 } })
  assert.deepEqual(warnings, ['写入失败'])
  assert.equal(succeeded, 2)

  const err = new Error('boom')
  const saveFail = withPersistWarning(
    (_vars, opts) => opts.onError?.(err),
    (msg) => warnings.push(msg),
  )
  saveFail({ hitRangeEnabled: true }, {
    onSuccess: () => { succeeded += 1 },
    onError: (e) => { failed = e },
  })
  assert.deepEqual(warnings, ['写入失败'])
  assert.equal(succeeded, 2)
  assert.equal(failed, err)
})
