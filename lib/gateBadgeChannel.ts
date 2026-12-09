//  🚪 قناة بين الشباك الرئيسي والتابات (iframes من نفس الموقع) عشان النقطة الحمرا
//  اللي على زرار البحث. متابعة البوابة شغالة في الشباك الرئيسي بس، فالتابات:
//   - بتسمع العدد ('count') وتعرض النقطة على زرارها
//   - لما الريسبشن يدوس على الزرار من جوه تاب فيه نقطة، بتطلب من الرئيسي يفتح
//     شباك السكان بتاعه ('open') — هو اللي معاه أسماء اللي دخلوا
//   - أول ما التاب يفتح بتسأل عن العدد الحالي ('ask')

export const GATE_BADGE_CHANNEL = 'fitboost:gate-badge'

export type GateBadgeMsg =
  | { type: 'count'; n: number }
  | { type: 'open' }
  | { type: 'ask' }

export function openGateBadgeChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(GATE_BADGE_CHANNEL)
  } catch {
    return null
  }
}

/** إرسال رسالة واحدة وقفل القناة */
export function postGateBadge(msg: GateBadgeMsg) {
  const ch = openGateBadgeChannel()
  if (!ch) return
  try { ch.postMessage(msg) } finally { ch.close() }
}
