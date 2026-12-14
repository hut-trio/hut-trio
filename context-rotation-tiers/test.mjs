// context-rotation-tiers / test.mjs — node test.mjs
import assert from 'node:assert'
import { evaluate, shouldRotate, normalizePolicy, DEFAULT_POLICY } from './core.mjs'

const P = DEFAULT_POLICY
const min = (m) => m * 60000
let pass = 0
const ok = (name, fn) => {
  try {
    fn()
    pass++
    console.log('PASS ' + name)
  } catch (e) {
    console.log('FAIL ' + name + ' — ' + e.message)
    process.exitCode = 1
  }
}

ok('18.5万 / 闲 2 分钟 → 只软提醒，不换', () => {
  const r = evaluate({ tokens: 185000, windowSize: 1_000_000, idleMs: min(2), policy: P })
  assert.equal(r.crossed, false)
  assert.equal(r.over, false)
  assert.equal(r.soft, true)
})

ok('12万 / 闲 30 分钟 → 什么都不做', () => {
  const r = evaluate({ tokens: 120000, windowSize: 1_000_000, idleMs: min(30), policy: P })
  assert.equal(r.over, false)
  assert.equal(r.soft, false)
})

ok('30.5万 / 闲 2 分钟 → 过线但还不够闲', () => {
  const r = evaluate({ tokens: 305000, windowSize: 1_000_000, idleMs: min(2), policy: P })
  assert.equal(r.crossed, true)
  assert.equal(r.over, false)
  assert.equal(r.requiredIdleMs, min(10))
})

ok('30.5万 / 闲 11 分钟 → 换', () => {
  assert.equal(shouldRotate({ tokens: 305000, windowSize: 1_000_000, idleMs: min(11), policy: P }), true)
})

ok('40.5万 / 闲 2 分钟 → 按最急那档办（1 分钟）', () => {
  const r = evaluate({ tokens: 405000, windowSize: 1_000_000, idleMs: min(2), policy: P })
  assert.equal(r.over, true)
  assert.equal(r.requiredIdleMs, min(1))
  assert.equal(r.tierThreshold, 400000)
})

ok('40.5万 / 闲 30 秒 → 还差一点，不换', () => {
  const r = evaluate({ tokens: 405000, windowSize: 1_000_000, idleMs: 30000, policy: P })
  assert.equal(r.crossed, true)
  assert.equal(r.over, false)
})

ok('小窗口封顶：窗口 40万、ratio 0.9 → 40万档压到 36万', () => {
  const r = evaluate({ tokens: 370000, windowSize: 400000, idleMs: min(2), policy: P })
  assert.equal(r.crossed, true)
  assert.equal(r.over, true) // 命中 40万档（cap 360000），要求 1 分钟
  assert.equal(r.tierCap, 360000)
})

ok('不给窗口 → 按绝对阈值比', () => {
  const r = evaluate({ tokens: 305000, idleMs: min(11), policy: P })
  assert.equal(r.over, true)
})

ok('坏配置 → 退回默认，不乱砍', () => {
  const bad = normalizePolicy({ ratio: 3, tiers: [{ thresholdTokens: -1, idleMinutes: 1 }, { foo: 1 }], softTokens: 'x' })
  assert.equal(bad.ratio, 0.9)
  assert.deepEqual(bad.tiers, DEFAULT_POLICY.tiers)
  assert.equal(bad.softTokens, 0)
})

ok('空对象 → 用默认策略', () => {
  const r = evaluate({ tokens: 405000, idleMs: min(2) })
  assert.equal(r.over, true)
})

console.log('\n' + pass + '/10 PASS')
