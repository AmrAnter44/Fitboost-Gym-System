'use client'

// 👔 صورة الموظف على البوابة على طول — من غير ما تفتح تعديل الموظف
//  خانة الصورة بتفحصها على البوابة الأول، وبعدها بتتحفظ وتترفع، ورد البوابة بيظهر هنا.
import { useState } from 'react'
import ImageUpload from './ImageUpload'
import { useLanguage } from '../contexts/LanguageContext'

interface Props {
  staff: { id: string; name: string; profileImage?: string | null }
  onClose: () => void
  onSaved: () => void
}

export default function StaffGatePhotoModal({ staff, onClose, onSaved }: Props) {
  const { tr, direction } = useLanguage()
  const [image, setImage] = useState<string | null>(staff.profileImage || null)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const save = async (url: string | null) => {
    setSaving(true)
    setResult(null)
    try {
      const res = await fetch(`/api/gates/staff/${encodeURIComponent(staff.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileImage: url }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success) {
        setImage(url)
        setResult(data.warning ? { ok: false, text: data.warning } : { ok: true, text: data.note || tr('تم', 'Done') })
        onSaved()
      } else {
        setResult({ ok: false, text: [data.error, data.detail].filter(Boolean).join(' — ') || tr('الصورة مااتحفظتش', 'The photo was not saved') })
      }
    } catch {
      setResult({ ok: false, text: tr('مشكلة في الاتصال بالسيستم', 'Connection problem') })
    } finally {
      setSaving(false)
    }
  }

  const locked = saving || busy

  return (
    <div
      className="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-gate-photo-title"
      data-staff-gate-photo
      onClick={e => { if (e.target === e.currentTarget && !locked) onClose() }}
    >
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg ring-1 ring-gray-200 dark:ring-gray-700 w-full max-w-md max-h-[90vh] overflow-y-auto p-5" dir={direction}>
        <h2 id="staff-gate-photo-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-4">
          {tr('صورة البوابة', 'Gate photo')}: {staff.name}
        </h2>

        <ImageUpload
          gateCapture
          label={tr('الصورة بتتحفظ وتترفع على البوابة على طول', 'The photo is saved and sent to the gate right away')}
          currentImage={image}
          onImageChange={save}
          onBusyChange={setBusy}
          disabled={saving}
        />

        {saving && (
          <p className="mt-4 text-center text-sm font-bold text-gray-600 dark:text-gray-300" aria-live="polite">
            {tr('بنحفظ الصورة ونرفعها على البوابة...', 'Saving and sending to the gate...')}
          </p>
        )}
        {result && (
          <p
            role={result.ok ? 'status' : 'alert'}
            data-gate-result={result.ok ? 'ok' : 'warning'}
            className={`mt-4 p-3 rounded-lg text-sm font-bold ring-1 ${result.ok
              ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-300 ring-green-200 dark:ring-green-800'
              : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 ring-red-200 dark:ring-red-800'}`}
          >
            {result.text}
          </p>
        )}

        <button
          type="button"
          onClick={onClose}
          disabled={locked}
          className="mt-5 w-full min-h-[44px] rounded-lg bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {tr('إغلاق', 'Close')}
        </button>
      </div>
    </div>
  )
}
