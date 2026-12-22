import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Cloud,
  CloudOff,
  CheckCircle2,
  RefreshCw,
  Sliders,
  SwitchCamera,
  Trash2,
  X,
  LogOut,
  RotateCcw,
  Image as ImageIcon,
  AlertCircle,
} from 'lucide-react';
import {
  DEFAULT_LIGHTING,
  type GoogleUser,
  type LightingSettings,
  type LocalPhoto,
} from './types';
import { applyLightingToCanvas, getPreviewFilter } from './utils/imageProcessor';
import {
  cleanupOldUploadedPhotos,
  deletePhoto,
  getAllPhotos,
  savePhoto,
  THREE_DAYS_MS,
} from './utils/db';
import { loginWithGoogle, uploadPhotoToDrive } from './utils/googleDrive';

const USER_STORAGE_KEY = 'cloudcam_user_v1';
const CLIENT_ID_STORAGE_KEY = 'cloudcam_google_client_id';
const LIGHTING_STORAGE_KEY = 'cloudcam_lighting_v1';

export default function App() {
  // Auth state (login Google on first use)
  const [user, setUser] = useState<GoogleUser | null>(() => {
    try {
      const raw = localStorage.getItem(USER_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as GoogleUser) : null;
    } catch {
      return null;
    }
  });
  const [clientId, setClientId] = useState<string>(() => {
    return (
      localStorage.getItem(CLIENT_ID_STORAGE_KEY) ||
      import.meta.env.VITE_GOOGLE_CLIENT_ID ||
      ''
    );
  });
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isFlashing, setIsFlashing] = useState(false);

  // Lighting settings (default: EV +0.3, Highlights -1, Shadows +1)
  const [lighting, setLighting] = useState<LightingSettings>(() => {
    try {
      const raw = localStorage.getItem(LIGHTING_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as LightingSettings) : DEFAULT_LIGHTING;
    } catch {
      return DEFAULT_LIGHTING;
    }
  });
  const [showLightingPanel, setShowLightingPanel] = useState(false);

  // Offline / Sync / Gallery state
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [photos, setPhotos] = useState<LocalPhoto[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const syncingRef = useRef(false);

  // Persist lighting settings
  useEffect(() => {
    localStorage.setItem(LIGHTING_STORAGE_KEY, JSON.stringify(lighting));
  }, [lighting]);

  // Load local photos & run 3-day cleanup on startup
  const refreshPhotos = useCallback(async () => {
    await cleanupOldUploadedPhotos(THREE_DAYS_MS);
    const list = await getAllPhotos();
    const withUrls = list.map((p) => ({
      ...p,
      thumbnailUrl: URL.createObjectURL(p.blob),
    }));
    setPhotos((prev) => {
      prev.forEach((old) => {
        if (old.thumbnailUrl) URL.revokeObjectURL(old.thumbnailUrl);
      });
      return withUrls;
    });
  }, []);

  useEffect(() => {
    refreshPhotos();
    const interval = setInterval(() => {
      cleanupOldUploadedPhotos(THREE_DAYS_MS).then((deleted) => {
        if (deleted > 0) refreshPhotos();
      });
    }, 60 * 60 * 1000); // check hourly
    return () => clearInterval(interval);
  }, [refreshPhotos]);

  // Online / Offline listeners
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Auto-upload queue when online & logged in
  const syncPendingPhotos = useCallback(async () => {
    if (!user || !navigator.onLine || syncingRef.current) return;
    syncingRef.current = true;
    setIsSyncing(true);

    try {
      const all = await getAllPhotos();
      const pending = all.filter((p) => p.status === 'pending' || p.status === 'failed');

      for (const photo of pending) {
        if (!navigator.onLine) break;
        try {
          await savePhoto({ ...photo, status: 'uploading', error: undefined });
          const driveFileId = await uploadPhotoToDrive(photo.blob, photo.fileName, user);
          await savePhoto({
            ...photo,
            status: 'uploaded',
            uploadedAt: Date.now(),
            driveFileId,
            error: undefined,
          });
        } catch (err) {
          await savePhoto({
            ...photo,
            status: 'failed',
            error: err instanceof Error ? err.message : 'อัปโหลดไม่สำเร็จ',
          });
        }
      }
      await refreshPhotos();
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [user, refreshPhotos]);

  useEffect(() => {
    if (isOnline && user) {
      syncPendingPhotos();
    }
  }, [isOnline, user, syncPendingPhotos]);

  // Start camera immediately when logged in
  const startCamera = useCallback(async () => {
    if (!user) return;
    setCameraError(null);

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 3840 },
          height: { ideal: 2160 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `ไม่สามารถเปิดกล้องได้: ${err.message}`
          : 'ไม่สามารถเปิดกล้องได้ กรุณาอนุญาตการใช้งานกล้อง'
      );
    }
  }, [user, facingMode]);

  useEffect(() => {
    startCamera();
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [startCamera]);

  // Capture sharp photo + apply EV/Highlights/Shadows + save locally
  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;

    setIsFlashing(true);
    setTimeout(() => setIsFlashing(false), 150);

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    applyLightingToCanvas(ctx, canvas.width, canvas.height, lighting);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.95)
    );
    if (!blob) return;

    const now = Date.now();
    const id = `photo_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const fileName = `CloudCam_${new Date(now).toISOString().replace(/[:.]/g, '-')}.jpg`;

    const newPhoto: LocalPhoto = {
      id,
      blob,
      fileName,
      createdAt: now,
      status: 'pending',
      lighting: { ...lighting },
    };

    await savePhoto(newPhoto);
    await refreshPhotos();

    if (navigator.onLine) {
      syncPendingPhotos();
    }
  };

  // Google Login handlers
  const handleGoogleLogin = async () => {
    if (!clientId.trim()) {
      setAuthError('กรุณาใส่ Google OAuth Client ID หรือกด "ใช้งานแบบ Demo"');
      return;
    }
    setAuthError(null);
    setIsLoggingIn(true);
    try {
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, clientId.trim());
      const loggedInUser = await loginWithGoogle(clientId.trim());
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(loggedInUser));
      setUser(loggedInUser);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleDemoLogin = () => {
    const demoUser: GoogleUser = {
      name: 'Demo User',
      email: 'demo@cloudcam.local',
      accessToken: 'demo',
      expiresAt: Date.now() + 365 * 24 * 60 * 60 * 1000,
      isDemo: true,
    };
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(demoUser));
    setUser(demoUser);
  };

  const handleLogout = () => {
    localStorage.removeItem(USER_STORAGE_KEY);
    setUser(null);
  };

  const pendingCount = photos.filter(
    (p) => p.status === 'pending' || p.status === 'failed' || p.status === 'uploading'
  ).length;
  const latestPhoto = photos[0];

  // First-use Google Login Screen
  if (!user) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-sm bg-zinc-900 border border-zinc-800 rounded-3xl p-6 shadow-2xl space-y-6">
          <div className="flex flex-col items-center text-center space-y-2">
            <div className="w-16 h-16 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center">
              <Camera className="w-8 h-8 text-blue-400" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">CloudCam v.1</h1>
            <p className="text-sm text-zinc-400">
              เปิดกล้องทันที ถ่ายภาพคมชัด เก็บในเครื่องเมื่อออฟไลน์ และซิงค์ขึ้น Google Drive อัตโนมัติ
            </p>
          </div>

          <div className="space-y-3">
            <label className="block text-xs font-medium text-zinc-400">
              Google OAuth Client ID (สำหรับซิงค์ Google Drive จริง)
            </label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="xxxx.apps.googleusercontent.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-950 border border-zinc-800 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-blue-500"
            />
          </div>

          {authError && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          <div className="space-y-2.5">
            <button
              onClick={handleGoogleLogin}
              disabled={isLoggingIn}
              className="w-full py-3 px-4 rounded-xl bg-white text-black font-semibold text-sm flex items-center justify-center gap-2 hover:bg-zinc-200 active:scale-[0.98] transition disabled:opacity-50"
            >
              {isLoggingIn ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบด้วย Google'}
            </button>

            <button
              onClick={handleDemoLogin}
              className="w-full py-2.5 px-4 rounded-xl bg-zinc-800 text-zinc-300 font-medium text-xs hover:bg-zinc-700 active:scale-[0.98] transition"
            >
              ใช้งานแบบ Demo (ทดสอบกล้องและระบบออฟไลน์ทันที)
            </button>
          </div>

          <div className="text-[11px] text-zinc-500 text-center space-y-1 pt-2 border-t border-zinc-800">
            <p>ค่าแสงเริ่มต้น: EV +0.3 • Highlights -1.0 • Shadows +1.0</p>
            <p>ภาพที่อัปโหลดแล้วจะถูกลบจากเครื่องอัตโนมัติหลัง 3 วัน</p>
          </div>
        </div>
      </div>
    );
  }

  // Main Camera View
  return (
    <div className="relative h-screen w-screen bg-black overflow-hidden flex flex-col">
      {/* Live Camera Preview */}
      <video
        ref={videoRef}
        playsInline
        muted
        style={{ filter: getPreviewFilter(lighting) }}
        className={`absolute inset-0 w-full h-full object-cover ${
          facingMode === 'user' ? 'scale-x-[-1]' : ''
        }`}
      />

      {/* Shutter Flash Effect */}
      {isFlashing && (
        <div className="absolute inset-0 bg-white/70 pointer-events-none z-30 transition-opacity" />
      )}

      {/* Camera Error Overlay */}
      {cameraError && (
        <div className="absolute inset-0 z-20 bg-black/90 flex flex-col items-center justify-center p-6 text-center space-y-4">
          <AlertCircle className="w-12 h-12 text-red-400" />
          <p className="text-sm text-zinc-300 max-w-xs">{cameraError}</p>
          <button
            onClick={startCamera}
            className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-medium"
          >
            ลองเปิดกล้องอีกครั้ง
          </button>
        </div>
      )}

      {/* Top Status Bar */}
      <div className="relative z-10 flex items-center justify-between px-4 pt-4 pb-2 bg-gradient-to-b from-black/70 to-transparent">
        <div className="flex items-center gap-2">
          <div
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium backdrop-blur-md ${
              isOnline
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
            }`}
          >
            {isOnline ? <Cloud className="w-3.5 h-3.5" /> : <CloudOff className="w-3.5 h-3.5" />}
            <span>{isOnline ? 'ออนไลน์' : 'ออฟไลน์'}</span>
          </div>

          {pendingCount > 0 && (
            <button
              onClick={syncPendingPhotos}
              className="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-blue-500/20 text-blue-300 border border-blue-500/30 backdrop-blur-md"
            >
              <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>รอซิงค์ {pendingCount}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowLightingPanel((v) => !v)}
            className={`p-2 rounded-full backdrop-blur-md border transition ${
              showLightingPanel
                ? 'bg-blue-600 border-blue-400 text-white'
                : 'bg-black/40 border-white/15 text-white'
            }`}
            title="ตั้งค่าแสง EV / Highlights / Shadows"
          >
            <Sliders className="w-4 h-4" />
          </button>

          <button
            onClick={handleLogout}
            className="p-2 rounded-full bg-black/40 border border-white/15 text-zinc-300 backdrop-blur-md"
            title={`ออกจากระบบ (${user.email})`}
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Lighting Settings Panel */}
      {showLightingPanel && (
        <div className="relative z-20 mx-4 mt-2 p-4 rounded-2xl bg-zinc-900/90 backdrop-blur-xl border border-white/15 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-200">ตั้งค่าแสง (Lighting)</span>
            <button
              onClick={() => setLighting(DEFAULT_LIGHTING)}
              className="flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300"
            >
              <RotateCcw className="w-3 h-3" />
              รีเซ็ตค่าเริ่มต้น
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <div>
              <div className="flex justify-between text-zinc-300 mb-1">
                <span>ชดเชยแสง (EV)</span>
                <span className="font-mono text-blue-300">
                  {lighting.ev > 0 ? `+${lighting.ev.toFixed(1)}` : lighting.ev.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min="-2"
                max="2"
                step="0.1"
                value={lighting.ev}
                onChange={(e) => setLighting((s) => ({ ...s, ev: parseFloat(e.target.value) }))}
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-zinc-300 mb-1">
                <span>Highlights</span>
                <span className="font-mono text-blue-300">
                  {lighting.highlights > 0
                    ? `+${lighting.highlights.toFixed(1)}`
                    : lighting.highlights.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min="-2"
                max="2"
                step="0.1"
                value={lighting.highlights}
                onChange={(e) =>
                  setLighting((s) => ({ ...s, highlights: parseFloat(e.target.value) }))
                }
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-zinc-300 mb-1">
                <span>Shadows</span>
                <span className="font-mono text-blue-300">
                  {lighting.shadows > 0
                    ? `+${lighting.shadows.toFixed(1)}`
                    : lighting.shadows.toFixed(1)}
                </span>
              </div>
              <input
                type="range"
                min="-2"
                max="2"
                step="0.1"
                value={lighting.shadows}
                onChange={(e) =>
                  setLighting((s) => ({ ...s, shadows: parseFloat(e.target.value) }))
                }
                className="w-full accent-blue-500"
              />
            </div>
          </div>
        </div>
      )}

      {/* Spacer */}
      <div className="flex-1" />

      {/* Bottom Camera Controls */}
      <div className="relative z-10 flex items-center justify-around px-6 pb-8 pt-6 bg-gradient-to-t from-black/80 via-black/40 to-transparent">
        {/* Gallery / Queue Button */}
        <button
          onClick={() => setShowGallery(true)}
          className="relative w-12 h-12 rounded-xl bg-zinc-900/80 border border-white/20 overflow-hidden flex items-center justify-center"
        >
          {latestPhoto?.thumbnailUrl ? (
            <img
              src={latestPhoto.thumbnailUrl}
              alt="Latest"
              className="w-full h-full object-cover"
            />
          ) : (
            <ImageIcon className="w-5 h-5 text-zinc-400" />
          )}
          {pendingCount > 0 && (
            <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-blue-600 text-[10px] font-bold flex items-center justify-center">
              {pendingCount}
            </span>
          )}
        </button>

        {/* Shutter Button */}
        <button
          onClick={handleCapture}
          aria-label="ถ่ายภาพ"
          className="w-20 h-20 rounded-full border-4 border-white flex items-center justify-center active:scale-90 transition"
        >
          <div className="w-16 h-16 rounded-full bg-white" />
        </button>

        {/* Switch Camera */}
        <button
          onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
          className="w-12 h-12 rounded-full bg-zinc-900/80 border border-white/20 flex items-center justify-center text-white active:scale-95 transition"
          title="สลับกล้อง"
        >
          <SwitchCamera className="w-5 h-5" />
        </button>
      </div>

      {/* Local Gallery & Sync Queue Modal */}
      {showGallery && (
        <div className="fixed inset-0 z-40 bg-zinc-950 flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
            <div>
              <h2 className="font-semibold text-base">ภาพในเครื่อง ({photos.length})</h2>
              <p className="text-[11px] text-zinc-400">
                อัปโหลดอัตโนมัติเมื่อมีเน็ต • ลบภาพที่อัปโหลดแล้วหลัง 3 วัน
              </p>
            </div>
            <div className="flex items-center gap-2">
              {isOnline && pendingCount > 0 && (
                <button
                  onClick={syncPendingPhotos}
                  disabled={isSyncing}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 text-xs font-medium flex items-center gap-1"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                  ซิงค์ทันที
                </button>
              )}
              <button
                onClick={() => setShowGallery(false)}
                className="p-2 rounded-lg bg-zinc-900 text-zinc-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 grid grid-cols-2 sm:grid-cols-3 gap-3">
            {photos.length === 0 ? (
              <div className="col-span-full flex flex-col items-center justify-center py-20 text-zinc-500 text-sm">
                <ImageIcon className="w-10 h-10 mb-2 opacity-50" />
                ยังไม่มีภาพในเครื่อง
              </div>
            ) : (
              photos.map((photo) => {
                const daysLeft =
                  photo.uploadedAt != null
                    ? Math.max(
                        0,
                        Math.ceil((photo.uploadedAt + THREE_DAYS_MS - Date.now()) / 86400000)
                      )
                    : null;

                return (
                  <div
                    key={photo.id}
                    className="relative rounded-xl overflow-hidden bg-zinc-900 border border-zinc-800 aspect-[3/4]"
                  >
                    {photo.thumbnailUrl && (
                      <img
                        src={photo.thumbnailUrl}
                        alt={photo.fileName}
                        className="w-full h-full object-cover"
                      />
                    )}

                    <div className="absolute top-2 left-2 right-2 flex items-center justify-between">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-medium backdrop-blur-md flex items-center gap-1 ${
                          photo.status === 'uploaded'
                            ? 'bg-emerald-500/80 text-white'
                            : photo.status === 'failed'
                            ? 'bg-red-500/80 text-white'
                            : 'bg-amber-500/80 text-black'
                        }`}
                      >
                        {photo.status === 'uploaded' && <CheckCircle2 className="w-3 h-3" />}
                        {photo.status === 'uploaded'
                          ? `ซิงค์แล้ว (ลบใน ${daysLeft} วัน)`
                          : photo.status === 'uploading'
                          ? 'กำลังอัปโหลด...'
                          : photo.status === 'failed'
                          ? 'ล้มเหลว'
                          : 'รอเน็ต'}
                      </span>

                      <button
                        onClick={async () => {
                          await deletePhoto(photo.id);
                          refreshPhotos();
                        }}
                        className="p-1.5 rounded-full bg-black/60 text-white hover:bg-red-600 transition"
                        title="ลบภาพ"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
