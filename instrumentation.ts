// ==========================================
// Next.js Instrumentation - Server-side uncaught-error logger
// ==========================================

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logError } = await import('./lib/errorLogger')

    process.on('uncaughtException', (error) => {
      console.error('[Instrumentation] Uncaught Exception:', error?.message || 'unknown')
      logError({
        error,
        endpoint: 'process/uncaughtException',
        method: 'SYSTEM',
        statusCode: 500,
        additionalContext: {
          type: 'uncaught_exception',
          processUptime: process.uptime(),
        },
      })
    })

    process.on('unhandledRejection', (reason: any) => {
      console.error('[Instrumentation] Unhandled Rejection:', reason?.message || String(reason))
      const error = reason instanceof Error ? reason : new Error(String(reason))
      logError({
        error,
        endpoint: 'process/unhandledRejection',
        method: 'SYSTEM',
        statusCode: 500,
        additionalContext: {
          type: 'unhandled_rejection',
          processUptime: process.uptime(),
        },
      })
    })

    // الجهاز بيعرّف نفسه لـ Control (بيظهر في "أجهزة الجيمات") وبياخد الربط أول ما
    // يتوافق عليه — كل دقيقتين لحد ما يتربط. وفحص الرخصة كل ربع ساعة.
    const { validateLicense } = await import('./lib/license')
    const { ensureLinked } = await import('./lib/gateway')
    setTimeout(() => ensureLinked(true).catch(() => {}), 20_000)
    setInterval(() => {
      ensureLinked().catch(() => {})
    }, 2 * 60_000)
    setTimeout(() => validateLicense().catch(() => {}), 60_000)
    setInterval(() => {
      validateLicense().catch(() => {})
    }, 15 * 60_000)

    // نسخة احتياطية يومية تلقائية للـ DB — بتتأكد كل 6 ساعات وبتاخد نسخة لو عدّى
    // يوم على آخر واحدة (رخيصة لو مش مستحقة). أول تشغيل بعد دقيقة من الإقلاع.
    // وبعد النسخة المحلية بنرفع نسخة سحابية لـ B2 (لو مفعّل ومتظبط ومستحق) —
    // بنعيد استخدام نفس الـ snapshot اللي اتعمل بدل VACUUM جديد.
    const { runDailyBackupIfDue } = await import('./lib/autoBackup')
    const { runCloudBackupIfDue, runPhotosBackup } = await import('./lib/cloudBackup')
    const { runDbMaintenanceIfDue } = await import('./lib/dbMaintenance')
    const backupTick = async () => {
      try {
        // تنظيف الجداول اللوجية/المؤقتة (مرة كل 24h) — قبل الباك أب عشان النسخة تطلع أصغر
        await runDbMaintenanceIfDue()
        const r = await runDailyBackupIfDue()
        if (r.backed) console.log('[autoBackup] daily backup created')
        const cloud = await runCloudBackupIfDue(r.backed ? r.path : undefined)
        if (cloud.ok) console.log('[cloudBackup] uploaded to B2:', cloud.remoteName)
        else if (cloud.reason === 'error') console.error('[cloudBackup] upload failed:', cloud.error)
        // صور الأعضاء — تزايدي: الجديد بس بيترفع، فالتكرار كل 6 ساعات رخيص
        const photos = await runPhotosBackup()
        if (photos.ok && (photos.uploaded || 0) > 0) {
          console.log(`[cloudBackup] photos: uploaded ${photos.uploaded} new, ${photos.remaining || 0} remaining`)
        } else if (photos.reason === 'error') {
          console.error('[cloudBackup] photos failed:', photos.error)
        }
      } catch (err: any) {
        console.error('[autoBackup] worker error:', err?.message || err)
      }
    }
    setTimeout(backupTick, 60_000)
    setInterval(backupTick, 6 * 60 * 60 * 1000)

    // 🚪 مُصالِح البوابات — بيوصّل الأجهزة لحالة الأعضاء الصح.
    //
    //    ليه دوري مش hooks بس؟ في ~٢٢ مكان بيعدّلوا الـ Member، وتلاتة
    //    منهم مخفيين: كنس الانتهاء جوّه GET، وخصم رصيد الدخول، وإلغاء
    //    الإيصال. على داتا حقيقية لقينا ٣٠ عضو isActive=true وتاريخهم عدّى
    //    — دول كانوا هيفضلوا مفتوحين على البوابة.
    //
    //    كل ١٥ دقيقة: أقل من ثانية لما مفيش تغييرات (بيقارن بالمخزّن الأول)،
    //    وبيخرج فورًا لو مفيش بوابات مضافة أصلاً.
    const gatesTick = async () => {
      try {
        const { reconcileAll, isSyncRunning } = await import('./lib/gates/sync')
        //  فيه مزامنة يدوية شغّالة (زرار «زامن كل الأعضاء») — نسيبها تخلص
        if (isSyncRunning()) return
        const reports = await reconcileAll()
        for (const r of reports) {
          const changed = r.added + r.modified + r.deleted
          if (changed > 0 || r.failed > 0) {
            console.log(
              `[gates] ${r.gateName}: +${r.added} ~${r.modified} -${r.deleted}` +
              ` (${r.onDevice}/${r.capacity})` + (r.failed ? ` ⚠️ فشل ${r.failed}` : '')
            )
          }
          if (r.errors.length) console.error('[gates]', r.gateName, r.errors.join(' · '))
        }
      } catch (err: any) {
        console.error('[gates] reconcile error:', err?.message || err)
      }
    }
    setTimeout(gatesTick, 90_000)
    setInterval(gatesTick, 15 * 60 * 1000)

    //  🔄 سحب سجل الدخول كل دقيقة — الحضور مايضيعش لو البوابة ماقدرتش تبعت
    const gatesPullTick = async () => {
      try {
        const { pullAllGates } = await import('./lib/gates/pull')
        await pullAllGates()
      } catch (err: any) {
        console.error('[gates] pull error:', err?.message || err)
      }
    }
    setTimeout(gatesPullTick, 20_000)
    setInterval(gatesPullTick, 60_000)
  }
}
