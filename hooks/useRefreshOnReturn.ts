'use client'

import { useEffect, useRef } from 'react'

/**
 * 🔄 يحدّث بيانات الصفحة لما المستخدم يرجع لها (تاب داخلي، تاب متصفح، أو شباك تاني).
 * التابات الداخلية بتفضل مفتوحة في الخلفية، فمن غير ده بتفضل عارضة بيانات قديمة.
 */
export function useRefreshOnReturn(refresh: () => void, enabled = true, minGapMs = 3000) {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    if (!enabled) return
    let last = 0
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - last < minGapMs) return
      last = now
      refreshRef.current()
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [enabled, minGapMs])
}
