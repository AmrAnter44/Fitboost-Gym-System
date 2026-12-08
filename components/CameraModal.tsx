// components/CameraModal.tsx
'use client'

import { useState, useRef, useEffect } from 'react'
import { useLanguage } from '../contexts/LanguageContext'

interface CameraModalProps {
  isOpen: boolean
  onClose: () => void
  onCapture: (file: File) => void
  //  لو true: الكاميرا تلتقط تلقائياً بعد countdown قصير وتأكّد بدون تدخل المستخدم
  autoCapture?: boolean
  autoCaptureSeconds?: number
  title?: string
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

export default function CameraModal({ isOpen, onClose, onCapture, autoCapture = false, autoCaptureSeconds = 2, title }: CameraModalProps) {
  const { t, direction, locale } = useLanguage()
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [capturedImage, setCapturedImage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isCameraReady, setIsCameraReady] = useState(false)
  //  countdown للـ auto-capture
  const [countdown, setCountdown] = useState<number | null>(null)
  //  📷 الكاميرا الأمامية أو الخلفية — والزرار بيظهر بس لو الجهاز فيه أكتر من كاميرا
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false)
  //  🔒 سيلفي السكان (autoCapture): مفيش قفل للكاميرا قبل ما الصورة تتاخد — إلا لو الكاميرا مش شغالة/علقت
  const [cameraStuck, setCameraStuck] = useState(false)
  useEffect(() => {
    setCameraStuck(false)
    if (!isOpen || !autoCapture || isCameraReady) return
    const t = setTimeout(() => setCameraStuck(true), 15000)
    return () => clearTimeout(t)
  }, [isOpen, autoCapture, isCameraReady])
  const canClose = !autoCapture || !!error || cameraStuck
  const streamRef = useRef<MediaStream | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const stopStream = () => {
      streamRef.current?.getTracks().forEach(track => track.stop())
      streamRef.current = null
    }
    if (!isOpen) {
      stopStream()
      setStream(null)
      setIsCameraReady(false)
      setCapturedImage(null)
      setError(null)
      setFacing('user')
      return
    }

    let cancelled = false
    const startCamera = async () => {
      stopStream()
      setIsCameraReady(false)
      try {
        const video = { width: { ideal: 1280 }, height: { ideal: 720 } }
        let mediaStream: MediaStream
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({ video: { ...video, facingMode: { ideal: facing } }, audio: false })
        } catch {
          //  لو الكاميرا المطلوبة مش متاحة نفتح أي كاميرا موجودة
          mediaStream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
        }
        if (cancelled) { mediaStream.getTracks().forEach(track => track.stop()); return }

        streamRef.current = mediaStream
        setStream(mediaStream)
        setError(null)
        try {
          const devices = await navigator.mediaDevices.enumerateDevices()
          if (!cancelled) setHasMultipleCameras(devices.filter(d => d.kind === 'videoinput').length > 1)
        } catch { /* مش مهم */ }

        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream
          videoRef.current.onloadedmetadata = () => {
            videoRef.current?.play()
            setIsCameraReady(true)
          }
        }
      } catch (err: any) {
        console.error('Camera access error:', err)
        if (!cancelled) setError(t('members.form.cameraAccessFailed'))
      }
    }

    startCamera()

    return () => {
      cancelled = true
      if (videoRef.current) {
        videoRef.current.onloadedmetadata = null
      }
      stopStream()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, facing])

  useEffect(() => {
    if (!isOpen) return
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && canClose) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = 'unset'
      window.removeEventListener('keydown', onKey)
    }
  }, [isOpen, onClose, canClose])

  const handleCapture = () => {
    if (!videoRef.current || !canvasRef.current) return

    const video = videoRef.current
    const canvas = canvasRef.current

    canvas.width = video.videoWidth
    canvas.height = video.videoHeight

    const context = canvas.getContext('2d')
    if (context) {
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const imageData = canvas.toDataURL('image/jpeg', 0.9)
      setCapturedImage(imageData)
    }
  }

  const handleRetake = () => {
    setCapturedImage(null)
  }

  const handleConfirm = () => {
    if (!capturedImage) return

    try {
      const base64Data = capturedImage.split(',')[1]
      const byteCharacters = atob(base64Data)
      const byteNumbers = new Array(byteCharacters.length)

      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i)
      }

      const byteArray = new Uint8Array(byteNumbers)
      const blob = new Blob([byteArray], { type: 'image/jpeg' })
      const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' })


      onCapture(file)
      onClose()
    } catch (err) {
      console.error('Image conversion error:', err)
      setError(t('members.form.imageProcessingFailed'))
      setCapturedImage(null)
    }
  }

  //  Auto-capture: لما الكاميرا تجهز، ابدأ countdown ثم التقط تلقائياً
  useEffect(() => {
    if (!autoCapture || !isCameraReady || capturedImage || error) {
      setCountdown(null)
      return
    }
    setCountdown(autoCaptureSeconds)
    const interval = setInterval(() => {
      setCountdown(c => {
        if (c === null) return null
        if (c <= 1) {
          clearInterval(interval)
          handleCapture()
          return null
        }
        return c - 1
      })
    }, 1000)
    return () => clearInterval(interval)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCameraReady, autoCapture, capturedImage, error])

  //  Auto-confirm: بعد ما الصورة تتلقط في الـ autoCapture mode، نـ confirm تلقائياً
  useEffect(() => {
    if (!autoCapture || !capturedImage) return
    const t = setTimeout(() => {
      handleConfirm()
    }, 600) // عرض الصورة 600ms كـ confirmation سريع
    return () => clearTimeout(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturedImage, autoCapture])

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-[10000] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 animate-backdrop-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-modal-title"
    >
      <div
        className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in"
        dir={direction}
      >
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <h2 id="camera-modal-title" className="text-xl font-bold text-gray-900 dark:text-gray-100">{title || t('members.form.capturePhoto')}</h2>
          {canClose && <button
            type="button"
            onClick={onClose}
            aria-label={t('members.form.capturePhoto')}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
          >
            <svg className="w-6 h-6" {...stroke}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>}
        </div>

        <div className="flex-1 bg-gray-900 flex items-center justify-center p-4 overflow-hidden">
          {error ? (
            <div className="text-center text-white">
              <svg className="w-16 h-16 mx-auto mb-4 text-red-400" {...stroke}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.008v.008H12v-.008z" />
              </svg>
              <p className="text-lg">{error}</p>
            </div>
          ) : capturedImage ? (
            <img
              src={capturedImage}
              alt={t('members.form.capturePhoto')}
              className="max-w-full max-h-full object-contain rounded-lg"
            />
          ) : (
            <div className="relative w-full h-full flex items-center justify-center">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="max-w-full max-h-full object-contain rounded-lg"
              />
              {hasMultipleCameras && !capturedImage && (
                <button
                  type="button"
                  data-camera-flip
                  onClick={() => setFacing(f => (f === 'user' ? 'environment' : 'user'))}
                  aria-label={locale === 'ar' ? 'قلب الكاميرا' : 'Flip camera'}
                  title={locale === 'ar' ? 'قلب الكاميرا' : 'Flip camera'}
                  className="absolute top-3 end-3 z-10 inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-black/60 hover:bg-black/75 text-white text-sm font-bold backdrop-blur-sm transition-colors duration-200"
                >
                  <svg className="w-5 h-5" {...stroke}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992V4.356m-4.992 4.992l3.181-3.183a8.25 8.25 0 00-13.803 3.7M4.031 9.865v-4.992m0 0H8.99M3 12a9 9 0 0015.357 6.364l-1.06-1.06" />
                  </svg>
                  {locale === 'ar' ? (facing === 'user' ? 'الكاميرا الخلفية' : 'الكاميرا الأمامية') : (facing === 'user' ? 'Back camera' : 'Front camera')}
                </button>
              )}
              {/*  Countdown overlay لما الـ autoCapture مفعّل */}
              {autoCapture && countdown !== null && isCameraReady && !capturedImage && (
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <div className="text-9xl font-extrabold text-white drop-shadow-2xl" style={{ textShadow: '0 0 20px rgba(0,0,0,0.8)' }}>
                    {countdown}
                  </div>
                  <div className="mt-4 px-6 py-2 rounded-full bg-black/60 text-white text-lg font-bold">
                    {locale === 'ar' ? '📸 ابتسم!' : '📸 Smile!'}
                  </div>
                </div>
              )}
              {!isCameraReady && (
                <div className="absolute inset-0 flex items-center justify-center bg-gray-900">
                  <div className="text-center text-white">
                    <svg className="animate-spin h-12 w-12 mx-auto mb-4" {...stroke}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992V4.356m-4.992 4.992l3.181-3.183a8.25 8.25 0 00-13.803 3.7M4.031 9.865v-4.992m0 0H8.99M3 12a9 9 0 0015.357 6.364l-1.06-1.06" />
                    </svg>
                    <p>{t('members.form.cameraLoading')}</p>
                  </div>
                </div>
              )}
            </div>
          )}

          <canvas ref={canvasRef} className="hidden" />
        </div>

        <div className="p-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40">
          {/*  في الـ autoCapture mode بنخفي الأزرار اليدوية — التقاط تلقائي */}
          {autoCapture ? (
            <div className="text-center text-sm text-gray-600 dark:text-gray-300">
              {capturedImage
                ? (locale === 'ar' ? '✅ تم الالتقاط — جاري الحفظ...' : '✅ Captured — saving...')
                : (locale === 'ar' ? `📸 التقاط تلقائي خلال ${countdown ?? autoCaptureSeconds} ثانية` : `📸 Auto-capturing in ${countdown ?? autoCaptureSeconds}s`)}
            </div>
          ) : capturedImage ? (
            <div className="flex gap-3 justify-center">
              <button
                type="button"
                onClick={handleRetake}
                className="px-6 py-3 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors duration-200 font-bold flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
              >
                <svg className="w-5 h-5" {...stroke}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992V4.356m-4.992 4.992l3.181-3.183a8.25 8.25 0 00-13.803 3.7M4.031 9.865v-4.992m0 0H8.99M3 12a9 9 0 0015.357 6.364l-1.06-1.06" />
                </svg>
                {t('members.form.retakePhoto')}
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                autoFocus
                className="px-6 py-3 bg-primary-600 hover:bg-primary-700 text-primary-contrast rounded-lg transition-colors duration-200 font-bold flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
              >
                <svg className="w-5 h-5" {...stroke}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                {t('members.form.usePhoto')}
              </button>
            </div>
          ) : (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={handleCapture}
                disabled={!isCameraReady || !!error}
                autoFocus
                className="px-8 py-4 bg-primary-600 hover:bg-primary-700 text-primary-contrast rounded-full transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed shadow-lg font-bold flex items-center gap-3 text-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
              >
                <svg className="w-6 h-6" {...stroke}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0zM18.75 10.5h.008v.008h-.008V10.5z" />
                </svg>
                {t('members.form.capturePhoto')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
