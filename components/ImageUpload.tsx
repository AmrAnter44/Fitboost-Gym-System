// components/ImageUpload.tsx
'use client'

import { useState, useRef, useId, useEffect } from 'react'
import CameraModal from './CameraModal'
import { useLanguage } from '../contexts/LanguageContext'
import { compressImage } from '../lib/imageCompress'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

interface ImageUploadProps {
  currentImage?: string | null
  onImageChange: (imageUrl: string | null) => void
  disabled?: boolean
  label?: string
  variant?: 'profile' | 'idCard'
  /** 📷 زرار «صوّر من البوابة» (كاميرا جهاز Hikvision) — لصورة العضو بس، وبيظهر لو في بوابة مفعّلة */
  gateCapture?: boolean
  /**
   * true والصورة بتترفع / بتتفحص على البوابة / مستنية قرار بعد الرفض.
   * الفورم اللي بيحفظ بعدين لازم يقفل زرار الحفظ وقتها — وإلا هيتحفظ من غير الصورة.
   */
  onBusyChange?: (busy: boolean) => void
}

/** نتيجة فحص الصورة على البوابة. pending = البوابة رفضتها ولسه مااتبعتتش للفورم */
type GateCheck =
  | { state: 'checking' }
  | { state: 'ok' }
  | { state: 'unknown'; message?: string }
  | { state: 'rejected'; message?: string; url: string }

const GATE_CHECK_TIMEOUT_MS = 25_000

interface GateOption { id: string; name: string }

//  صورة البروفايل بتترفع لبوابة الوش: JPEG بس، ≤ 200KB، ومقاس معقول
const PROFILE_MAX_DIM = 640
const PROFILE_MAX_BYTES = 190 * 1024

export default function ImageUpload({
  currentImage,
  onImageChange,
  disabled = false,
  label,
  variant = 'profile',
  gateCapture = false,
  onBusyChange
}: ImageUploadProps) {
  const { t, tr } = useLanguage()
  const inputId = useId()
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<string | null>(currentImage || null)
  const [isCameraOpen, setIsCameraOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 📷 البوابات المتاحة للتصوير
  const [gates, setGates] = useState<GateOption[]>([])
  const [gateId, setGateId] = useState<string>('')
  const [gateCapturing, setGateCapturing] = useState(false)
  const [gateMsg, setGateMsg] = useState<string | null>(null)
  const [gatesLoaded, setGatesLoaded] = useState(false)
  const [gateCheck, setGateCheck] = useState<GateCheck | null>(null)

  //  الفحص بياخد ثواني — لو الشاشة اتقفلت في النص مانغيّرش صورة شاشة تانية
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const working = uploading || gateCapturing || gateCheck?.state === 'checking'
  const busy = working || gateCheck?.state === 'rejected'
  const onBusyChangeRef = useRef(onBusyChange)
  onBusyChangeRef.current = onBusyChange
  useEffect(() => { onBusyChangeRef.current?.(busy) }, [busy])
  useEffect(() => () => { onBusyChangeRef.current?.(false) }, [])

  useEffect(() => {
    if (!gateCapture || disabled) return
    let cancelled = false
    fetch('/api/gates/available')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled || !d?.success) return
        setGates(d.gates || [])
        if (d.gates?.length) setGateId(prev => prev || d.gates[0].id)
        setGatesLoaded(true)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [gateCapture, disabled])

  const deleteUploaded = (url: string) =>
    fetch(`/api/upload-image?url=${encodeURIComponent(url)}`, { method: 'DELETE' }).catch(() => {})

  /** يلغي صورة البوابة رفضتها (لسه مااتبعتتش للفورم) — الصورة القديمة بترجع زي ما هي */
  const discardRejected = () => {
    if (gateCheck?.state !== 'rejected') return
    void deleteUploaded(gateCheck.url)
    setGateCheck(null)
    setPreview(currentImage || null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  /** بداية صورة جديدة: لو فيه واحدة مرفوضة مستنية قرار، ملفها مابقاش له لازمة */
  const startNewImage = () => {
    if (gateCheck?.state === 'rejected') void deleteUploaded(gateCheck.url)
    setGateCheck(null)
    setGateMsg(null)
  }

  /**
   * 📷 الصورة الجديدة بتتفحص على البوابة **قبل** ما توصل للفورم — فيه شاشات بتحفظ
   * أول ما توصلها الصورة. لو مقدرناش نفحص (البوابة مقفولة مثلاً) بنكمّل مع ملحوظة.
   */
  const acceptImage = async (url: string) => {
    if (!gateCapture || (gatesLoaded && gates.length === 0)) {
      onImageChange(url)
      return
    }
    setGateCheck({ state: 'checking' })
    let result: { verdict?: string; message?: string } = {}
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), GATE_CHECK_TIMEOUT_MS)
    try {
      const res = await fetch('/api/gates/check-face', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl: url }),
        signal: controller.signal,
      })
      const data = await res.json().catch(() => ({}))
      result = res.ok ? data : { message: data.error }
    } catch { /* مقدرناش نفحص */ } finally {
      clearTimeout(timer)
    }
    if (!mountedRef.current) return

    if (result.verdict === 'rejected') {
      setGateCheck({ state: 'rejected', message: result.message, url })
      return
    }
    setGateCheck(
      result.verdict === 'ok' ? { state: 'ok' }
        : result.verdict === 'none' ? null
        : { state: 'unknown', message: result.message }
    )
    onImageChange(url)
  }

  const acceptRejectedAnyway = () => {
    if (gateCheck?.state !== 'rejected') return
    const { url } = gateCheck
    setGateCheck(null)
    onImageChange(url)
  }

  const handleGateCapture = async () => {
    if (!gateId) return
    startNewImage()
    setGateCapturing(true)
    try {
      const res = await fetch(`/api/gates/${gateId}/capture-face`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.success && data.imageUrl) {
        setPreview(data.dataUrl || data.imageUrl)
        await acceptImage(data.imageUrl)
      } else {
        setGateMsg([data.error, data.detail].filter(Boolean).join(' — ') || 'التصوير من البوابة فشل')
      }
    } catch {
      setGateMsg('مشكلة في الاتصال بالسيستم')
    } finally {
      setGateCapturing(false)
    }
  }

  //  صورة العضو دايمًا JPEG صغيرة (عشان تترفع للبوابة) — صور البطاقة زي ما كانت
  const prepare = (file: File) =>
    variant === 'profile'
      ? compressImage(file, PROFILE_MAX_DIM, 0.85, { forceJpeg: true, maxBytes: PROFILE_MAX_BYTES })
      : compressImage(file)

  const uploadFile = async (file: File) => {
    startNewImage()
    const reader = new FileReader()
    reader.onloadend = () => {
      setPreview(reader.result as string)
    }
    reader.readAsDataURL(file)

    setUploading(true)
    try {
      // ضغط الصورة قبل الرفع — صورة الموبايل 3-5MB بتنزل لـ ~100KB
      const compressed = await prepare(file)
      const formData = new FormData()
      formData.append('image', compressed)

      const response = await fetch('/api/upload-image', {
        method: 'POST',
        body: formData
      })

      const data = await response.json()

      if (response.ok) {
        await acceptImage(data.imageUrl)
      } else {
        console.error(data.error || 'فشل رفع الصورة')
        setPreview(currentImage || null)
      }
    } catch (error) {
      console.error('خطأ في رفع الصورة:', error)
      setPreview(currentImage || null)
    } finally {
      setUploading(false)
    }
  }

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    await uploadFile(file)
    //  عشان لو اختار نفس الملف تاني يتحس
    input.value = ''
  }

  const handleRemoveImage = async () => {
    //  فيه صورة مرفوضة مستنية قرار → × بتلغيها هي بس، والصورة القديمة ماتتمسحش
    if (gateCheck?.state === 'rejected') {
      discardRejected()
      return
    }
    if (!currentImage) return
    setGateCheck(null)

    try {
      await fetch(`/api/upload-image?url=${encodeURIComponent(currentImage)}`, {
        method: 'DELETE'
      })
    } catch (error) {
      console.error('خطأ في حذف الصورة:', error)
    }

    setPreview(null)
    onImageChange(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleCameraCapture = (file: File) => uploadFile(file)

  return (
    <div className="space-y-4">
      {(label || variant === 'profile') && (
        <label htmlFor={inputId} className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
          {label || t('members.form.profilePicture')}
        </label>
      )}

      <div className="flex flex-col items-center gap-4">
        <div className="relative w-48 h-48">
          {/*  صورة البروفايل دايرة (سيركل) — بطاقة الهوية تفضل مستطيلة */}
          <div className={`w-full h-full overflow-hidden ring-1 ring-gray-200 dark:ring-gray-700 bg-gray-100 dark:bg-gray-700 ${variant === 'profile' ? 'rounded-full' : 'rounded-2xl'}`}>
            {preview ? (
              <img
                src={preview}
                alt={t('members.form.profilePicture')}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-gray-400 dark:text-gray-500">
                {variant === 'idCard' ? (
                  <svg className="w-20 h-20 mb-2" {...stroke}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2" />
                  </svg>
                ) : (
                  <svg className="w-16 h-16 mb-2" {...stroke}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                )}
                <p className="text-sm">{t('members.form.noImage')}</p>
              </div>
            )}
          </div>
          {/*  زر الحذف بره الـ overflow-hidden عشان مايتقصّش على حافة الدايرة */}
          {preview && !disabled && !working && (
            <button
              type="button"
              onClick={handleRemoveImage}
              className={`absolute bg-red-600 hover:bg-red-700 text-white p-1.5 rounded-full shadow-md ring-2 ring-white dark:ring-gray-800 transition-colors duration-200 ${variant === 'profile' ? 'top-2 end-2' : 'top-1 end-1'}`}
              aria-label={t('members.form.removeImage') || 'Remove image'}
              title={t('members.form.removeImage') || 'Remove image'}
            >
              <svg className="w-4 h-4" {...stroke}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {!disabled && (
          <div className="flex gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/jpg,image/png,image/webp"
              onChange={handleFileSelect}
              disabled={working}
              className="hidden"
              id={inputId}
            />

            <button
              type="button"
              onClick={() => setIsCameraOpen(true)}
              disabled={working}
              className={`inline-flex items-center gap-2 px-5 py-2.5 bg-primary-500 hover:bg-primary-600 text-primary-contrast rounded-lg font-bold text-sm transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              {uploading ? (
                <>
                  <svg className="animate-spin h-5 w-5" {...stroke}>
                    <circle className="opacity-25" cx="12" cy="12" r="10" />
                    <path className="opacity-75" d="M4 12a8 8 0 018-8" strokeLinecap="round" />
                  </svg>
                  <span>{t('members.form.uploadingImage')}</span>
                </>
              ) : (
                <>
                  <svg className="w-5 h-5" {...stroke}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                  <span>{t('members.form.cameraButton')}</span>
                </>
              )}
            </button>

            <label
              htmlFor={inputId}
              className={`inline-flex items-center gap-2 px-5 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg cursor-pointer font-bold text-sm transition-colors duration-200 ${working ? 'opacity-60 cursor-not-allowed pointer-events-none' : ''}`}
            >
              {uploading ? (
                <>
                  <svg className="animate-spin h-5 w-5" {...stroke}>
                    <circle className="opacity-25" cx="12" cy="12" r="10" />
                    <path className="opacity-75" d="M4 12a8 8 0 018-8" strokeLinecap="round" />
                  </svg>
                  <span>{t('members.form.uploadingImage')}</span>
                </>
              ) : (
                <>
                  <svg className="w-5 h-5" {...stroke}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <span>{t('members.form.galleryButton')}</span>
                </>
              )}
            </label>
          </div>
        )}

        {!disabled && gateCapture && gates.length > 0 && (
          <div className="flex flex-col items-center gap-2 w-full">
            <div className="flex items-center gap-2 flex-wrap justify-center">
              {gates.length > 1 && (
                <select
                  value={gateId}
                  onChange={e => setGateId(e.target.value)}
                  disabled={gateCapturing}
                  className="px-2 py-2 rounded-lg text-sm bg-white dark:bg-gray-700 ring-1 ring-gray-300 dark:ring-gray-600 text-gray-800 dark:text-gray-100"
                  aria-label="البوابة"
                >
                  {gates.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              )}
              <button
                type="button"
                onClick={handleGateCapture}
                disabled={working}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-sm transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {gateCapturing && gateCheck?.state !== 'checking' ? (
                  <>
                    <svg className="animate-spin h-5 w-5" {...stroke}>
                      <circle className="opacity-25" cx="12" cy="12" r="10" />
                      <path className="opacity-75" d="M4 12a8 8 0 018-8" strokeLinecap="round" />
                    </svg>
                    <span>بص للكاميرا بتاعة البوابة…</span>
                  </>
                ) : (
                  <span>📷 صوّر من البوابة</span>
                )}
              </button>
            </div>
            {gateMsg && <p className="text-xs text-red-600 dark:text-red-400 text-center max-w-xs">{gateMsg}</p>}
          </div>
        )}

        {/* 📷 رد البوابة على الصورة — فوري، قبل الحفظ. خارج شرط disabled عشان النتيجة تفضل ظاهرة والشاشة بتحفظ */}
        {gateCheck?.state === 'checking' && (
          <p role="status" data-gate-check="checking" className="text-sm font-bold text-gray-600 dark:text-gray-300 text-center">
            {tr('بنتأكد إن البوابة شايفة الوش...', 'Checking that the gate can see the face...')}
          </p>
        )}
        {gateCheck?.state === 'ok' && (
          <p role="status" data-gate-check="ok" className="text-sm font-bold text-green-700 dark:text-green-400 text-center">
            {tr('البوابة شايفة الوش ✅', 'The gate can see the face ✅')}
          </p>
        )}
        {gateCheck?.state === 'unknown' && (
          <p role="status" data-gate-check="unknown" className="text-xs text-amber-700 dark:text-amber-400 text-center max-w-xs">
            {tr('ماقدرناش نفحص الصورة على البوابة دلوقتي', 'The photo could not be checked on the gate right now')}
            {gateCheck.message ? ` (${gateCheck.message})` : ''}
            {tr('. اتأكد منها بعد الحفظ', '. Check it after saving')}
          </p>
        )}
        {gateCheck?.state === 'rejected' && (
          <div role="alert" data-gate-check="rejected" className="w-full max-w-sm p-3 rounded-lg bg-red-50 dark:bg-red-900/20 ring-2 ring-red-400 dark:ring-red-700 text-center">
            <p className="font-bold text-red-700 dark:text-red-300">
              {tr('⚠️ البوابة رفضت الصورة', '⚠️ The gate rejected this photo')}
            </p>
            {gateCheck.message && <p className="text-sm text-red-700 dark:text-red-300 mt-1">{gateCheck.message}</p>}
            <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
              {tr('الصورة دي لسه مااتضافتش. اختار الأول:', 'This photo has not been added yet. Choose first:')}
            </p>
            <div className="flex flex-wrap justify-center gap-2 mt-3">
              <button
                type="button"
                onClick={discardRejected}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition-colors duration-200"
              >
                {tr('غيّر الصورة', 'Change photo')}
              </button>
              <button
                type="button"
                onClick={acceptRejectedAnyway}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 ring-1 ring-gray-300 dark:ring-gray-600 text-sm font-bold hover:bg-gray-100 dark:hover:bg-gray-600 transition-colors duration-200"
              >
                {tr('استخدمها برضه', 'Use it anyway')}
              </button>
            </div>
          </div>
        )}

        <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
          {t('members.form.imageFormatInfo')}<br />
          {t('members.form.maxImageSize')}
        </p>
      </div>

      <CameraModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCapture={handleCameraCapture}
      />
    </div>
  )
}
