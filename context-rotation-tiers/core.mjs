// context-rotation-tiers / core.mjs
// 分档式「该换会话了吗」判定。零依赖，Node 18+，可整文件拷走。
//
// 为什么需要它：单阈值换会话只有两种结局——要么门槛太低（长任务天天被砍），
// 要么门槛太高（账单先到）。分档的意思是：上下文越满，要求你越闲；
// 不是「到线就断」，而是「到线且你真的闲着才断」。

export const DEFAULT_RATIO = 0.9

// 默认策略（照 2026-12-05 的实测调的，可整份替换）：
//   40 万上下文 + 空闲 1 分钟 → 换（已经满了，别再往里塞）
//   30 万上下文 + 空闲 10 分钟 → 换（还有余地，等一个自然的停顿）
//   18 万上下文 → 只提醒，不换（让人自己决定收尾）
export const DEFAULT_POLICY = {
  ratio: DEFAULT_RATIO,
  tiers: [
    { thresholdTokens: 400000, idleMinutes: 1 },
    { thresholdTokens: 300000, idleMinutes: 10 },
  ],
  softTokens: 180000,
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

// 只认合法字段，坏配置一律退回默认（宁可少换一次，不可乱砍会话）
export function normalizePolicy(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  const ratio = num(p.ratio)
  const tiers = Array.isArray(p.tiers)
    ? p.tiers
        .map((t) => ({
          thresholdTokens: Math.floor(num(t && t.thresholdTokens)),
          idleMinutes: num(t && t.idleMinutes),
        }))
        .filter((t) => t.thresholdTokens > 0 && t.idleMinutes >= 0)
        .sort((a, b) => b.thresholdTokens - a.thresholdTokens)
    : []
  const soft = Math.floor(num(p.softTokens))
  return {
    ratio: ratio > 0 && ratio < 1 ? ratio : DEFAULT_RATIO,
    tiers: tiers.length ? tiers : DEFAULT_POLICY.tiers.map((t) => ({ ...t })),
    softTokens: soft > 0 ? soft : 0,
  }
}

/**
 * 判定一次。
 * @param {object} s
 * @param {number} s.tokens      当前上下文占用（token）
 * @param {number} [s.windowSize] 模型上下文窗口；给 0 就按绝对阈值比
 * @param {number} [s.idleMs]    距上次活动多久（毫秒）
 * @param {object} [s.policy]    见 DEFAULT_POLICY
 * @returns {{crossed:boolean,over:boolean,soft:boolean,requiredIdleMs:number,
 *            threshold:number,tierThreshold:number,tierCap:number,usedRatio:number}}
 *   crossed  = 已过某一档的线
 *   over     = 过线 **且** 空闲够（真正该换）
 *   soft     = 到软提醒线（只提示，不换）
 */
export function evaluate(s) {
  const tokens = Math.max(0, num(s && s.tokens))
  const windowSize = Math.max(0, num(s && s.windowSize))
  const idleMs = Math.max(0, num(s && s.idleMs))
  const policy = normalizePolicy(s && s.policy)

  let crossed = false
  let requiredIdleMs = 0
  let tierThreshold = 0
  let tierCap = 0

  if (tokens > 0) {
    for (const tier of policy.tiers) {
      const cap =
        windowSize > 0
          ? Math.min(tier.thresholdTokens, Math.floor(windowSize * policy.ratio))
          : tier.thresholdTokens
      if (tokens >= cap) {
        const need = Math.round(tier.idleMinutes * 60000)
        // 同时命中多档时，按最急的那档办（要求空闲最短）
        if (!crossed || need < requiredIdleMs) requiredIdleMs = need
        if (!tierThreshold || tier.thresholdTokens > tierThreshold) {
          tierThreshold = tier.thresholdTokens
          tierCap = cap
        }
        crossed = true
      }
    }
  }

  return {
    crossed,
    over: crossed && idleMs >= requiredIdleMs,
    soft: !!(policy.softTokens && tokens >= policy.softTokens),
    requiredIdleMs,
    threshold: tierCap,
    tierThreshold,
    tierCap,
    usedRatio: windowSize > 0 ? tokens / windowSize : 0,
  }
}

// 便捷：直接拿「要不要现在换」
export function shouldRotate(s) {
  return evaluate(s).over
}
