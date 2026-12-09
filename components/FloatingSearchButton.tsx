'use client'

import { useSearch } from '../contexts/SearchContext'
import { useLanguage } from '../contexts/LanguageContext'
import { usePermissions } from '../hooks/usePermissions'
import { useTabs } from '../contexts/TabsContext'
import { postGateBadge } from '../lib/gateBadgeChannel'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

export default function FloatingSearchButton() {
  const { openSearch, gateBadge } = useSearch()
  const { isEmbedded } = useTabs()
  const { t, locale } = useLanguage()
  const { user, loading } = usePermissions()
  const direction = locale === 'ar' ? 'rtl' : 'ltr'

  // Don't show button if no user is logged in
  if (!loading && !user) {
    return null
  }

  return (
    <button
      onClick={() => {
        //  🚪 جوه تاب وفيه ناس دخلوا من البوابة: الشباك الرئيسي هو اللي معاه أسماءهم — نخليه هو اللي يفتح
        if (isEmbedded && gateBadge > 0) postGateBadge({ type: 'open' })
        else openSearch()
      }}
      aria-label={gateBadge > 0
        ? `${t('nav.quickSearch')} — ${locale === 'ar' ? `${gateBadge} دخلوا من البوابة` : `${gateBadge} entered via gate`}`
        : `${t('nav.quickSearch')} (Ctrl+K)`}
      className={`
        fixed bottom-6 end-6
        z-[10040]
        hidden sm:flex
        w-14 h-14
        bg-gradient-to-br from-primary-500 to-primary-600
        dark:from-primary-600 dark:to-primary-700
        hover:from-primary-600 hover:to-primary-700
        dark:hover:from-primary-700 dark:hover:to-primary-800
        text-gray-900
        rounded-full
        shadow-lg ring-1 ring-primary-700/20
        hover:shadow-primary-500/40
        dark:hover:shadow-primary-600/40
        transition-[transform,box-shadow,background-color] duration-200
        hover:scale-110
        active:scale-95
        items-center justify-center
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900
        group
      `}
      title={`${t('nav.quickSearch')} (Ctrl+K)`}
    >
      <svg
        className="w-6 h-6 group-hover:scale-110 transition-transform"
        {...stroke}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
        />
      </svg>

      {/* 🚪 نقطة حمرا بعدد اللي دخلوا من البوابة والشباك مقفول */}
      {gateBadge > 0 && (
        <span className="absolute -top-1 -end-1 z-10 min-w-[22px] h-[22px] px-1 rounded-full bg-red-600 text-white text-xs font-bold leading-[22px] text-center ring-2 ring-white dark:ring-gray-900 shadow" aria-hidden="true">
          {gateBadge > 9 ? '9+' : gateBadge}
        </span>
      )}

      {/* Pulse effect */}
      <span className="absolute inset-0 rounded-full bg-primary-400 dark:bg-primary-500 animate-ping opacity-20" aria-hidden="true"></span>
    </button>
  )
}
