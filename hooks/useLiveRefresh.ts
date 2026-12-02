'use client'

import { useEffect, useRef } from 'react'

/**
 * 🔄 تحديث تلقائي خفيف: كل `intervalMs` طول ما الصفحة ظاهرة، وفوراً أول ما المستخدم
 * يرجع للصفحة (رجع للبرنامج / فتح الموبايل تاني). لو الصفحة مستخبية مابنسألش.
 * مابيبعتش طلب جديد لو اللي قبله لسه مارجعش.
 */
export function useLiveRefresh(refresh: () => Promise<unknown> | unknown, intervalMs: number, enabled = true) {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    if (!enabled) return
    let inFlight = false
    let lastRun = Date.now()

    const run = async () => {
      if (inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      lastRun = Date.now()
      try { await refreshRef.current() } catch {} finally { inFlight = false }
    }

    const interval = setInterval(run, intervalMs)
    //  رجوع للصفحة: نحدّث على طول — إلا لو لسه محدّثين من ثانيتين (focus و visibility بييجوا مع بعض)
    const onBack = () => { if (Date.now() - lastRun > 2000) run() }
    const onVisibility = () => { if (document.visibilityState === 'visible') onBack() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onBack)

    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onBack)
    }
  }, [intervalMs, enabled])
}
