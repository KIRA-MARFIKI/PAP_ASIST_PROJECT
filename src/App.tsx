import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import gsap from 'gsap';
import { Flip } from 'gsap/Flip';
import { Lock, LogOut, ShieldCheck, Table } from 'lucide-react';
import { SearchBar } from './components/SearchBar';
import { ResultCard } from './components/ResultCard';
import { PartsTablePanel } from './components/PartsTablePanel';
import { NotificationMenu } from './components/NotificationMenu';
import { CameraModal } from './components/CameraModal';
import { AdminSession, LoginModal } from './components/LoginModal';
import { WatermarkOverlay } from './components/WatermarkOverlay';
import { SearchLoadingState } from './components/SearchLoadingState';
import { ErrorFallbackPage } from './components/ErrorFallbackPage';
import { AiNoticeModal, AiNoticeState } from './components/AiNoticeModal';
import { CategoryCard } from './components/CategoryCard';
import { HomeRedGradientBackdrop } from './components/HomeRedGradientBackdrop';
import { MobileQrVerifyPage } from './components/MobileQrVerifyPage';
import { PromoBanner } from './components/PromoBanner';
import papLogo from './assets/PAP1_nobackground.webp';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import { applyWatermarkToImageFile } from './utils/watermark';
import {
  CATEGORY_ITEMS,
  fetchCategoryParts,
  fetchCategoryThumbnails,
  getCategoryLabel,
} from './services/categoryPartsService';
import {
  fetchAllParts,
  getLowStockParts,
  getUploadHistory,
  partItemToSearchResult,
  recordUploadHistory,
  triggerEnrichPartsBatch,
  updateSinglePart,
  upsertWarehouseParts,
} from './services/partsRepository';
import {
  AiSearchError,
  searchPartWithImage,
  searchPartWithText,
} from './services/geminiPartAgent';
import {
  CategoryId,
  CategoryThumbnailsMap,
  PartItem,
  RackCollisionResolution,
  SearchResultItem,
  SearchStatus,
  SinglePartUpdatePayload,
  UploadHistoryRecord,
  WarehouseParseResult,
} from './types/part';

const AdminAsistPanel = lazy(() =>
  import('./components/AdminAsistPanel').then((m) => ({ default: m.AdminAsistPanel }))
);
const UploadDataModal = lazy(() =>
  import('./components/UploadDataModal').then((m) => ({ default: m.UploadDataModal }))
);
const UploadHistoryPanel = lazy(() =>
  import('./components/UploadHistoryPanel').then((m) => ({ default: m.UploadHistoryPanel }))
);
const AdminOnboardingModal = lazy(() =>
  import('./components/AdminOnboardingModal').then((m) => ({ default: m.AdminOnboardingModal }))
);

gsap.registerPlugin(Flip);

const HISTORY_STORAGE_KEY = 'pap-asist-search-history';
const ONBOARDING_BROADCAST_CHANNEL = 'pap_asist_onboarding';
const EMAIL_VERIFIED_STORAGE_KEY = 'pap_asist_email_verified_at';
const MAX_HISTORY_ITEMS = 8;

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string').slice(0, MAX_HISTORY_ITEMS)
      : [];
  } catch {
    return [];
  }
}

function isKnownRootPath(pathname: string): boolean {
  return pathname === '/' || pathname === '' || pathname === '/index.html';
}

export function App() {
  const [isNotFoundRoute, setIsNotFoundRoute] = useState(
    () => !isKnownRootPath(window.location.pathname)
  );

  const [parts, setParts] = useState<PartItem[]>([]);
  const [partsLoadError, setPartsLoadError] = useState<string>('');
  const lowStock = useMemo(() => getLowStockParts(parts), [parts]);

  const [uploadHistory, setUploadHistory] = useState<UploadHistoryRecord[]>([]);
  const [uploadHistoryError, setUploadHistoryError] = useState<string | undefined>(undefined);

  const [query, setQuery] = useState('');
  const [hasSearched, setHasSearched] = useState(false);
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [loadingMode, setLoadingMode] = useState<'text' | 'image' | 'category'>('text');
  const [officialQueryName, setOfficialQueryName] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searchNote, setSearchNote] = useState('');
  const [correctionNote, setCorrectionNote] = useState('');
  const [workshopAdvisory, setWorkshopAdvisory] = useState('');
  const [aiNotice, setAiNotice] = useState<AiNoticeState | null>(null);

  const [activeCategory, setActiveCategory] = useState<CategoryId | null>(null);
  const [categorySubFilter, setCategorySubFilter] = useState<string>('all');
  const [categoryError, setCategoryError] = useState<string>('');
  const [categoryThumbnails, setCategoryThumbnails] = useState<CategoryThumbnailsMap>({});

  const [selectedImageFile, setSelectedImageFile] = useState<File | null>(null);
  const [selectedImagePreview, setSelectedImagePreview] = useState<string | null>(null);

  const [historyItems, setHistoryItems] = useState<string[]>(() => loadHistory());
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);

  const [isTableOpen, setIsTableOpen] = useState(false);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const [isAdminOpen, setIsAdminOpen] = useState(false);
  const [hasLoadedAdminPanel, setHasLoadedAdminPanel] = useState(false);
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [hasLoadedUploadModal, setHasLoadedUploadModal] = useState(false);
  const [isUploadHistoryOpen, setIsUploadHistoryOpen] = useState(false);
  const [hasLoadedHistoryPanel, setHasLoadedHistoryPanel] = useState(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);
  const [hasLoadedOnboardingModal, setHasLoadedOnboardingModal] = useState(false);
  const [qrVerifyToken] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return (new URLSearchParams(window.location.search).get('verify_admin_qr') || '').trim();
  });
  const [emailVerifyScreen, setEmailVerifyScreen] = useState<{
    status: 'verifying' | 'success' | 'error';
    verifiedEmail?: string;
    message: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const tok = (
      new URLSearchParams(window.location.search).get('verify_admin_email') || ''
    ).trim();
    return tok
      ? {
          status: 'verifying',
          message: 'Memverifikasi alamat email baru Anda...',
        }
      : null;
  });
  const [emailVerifyNotice, setEmailVerifyNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const pageRef = useRef<HTMLDivElement>(null);
  const searchDockRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const resultsContainerRef = useRef<HTMLDivElement>(null);
  const cameraFallbackInputRef = useRef<HTMLInputElement>(null);
  const flipStateRef = useRef<Flip.FlipState | null>(null);
  const isPinFlowBusyRef = useRef(false);
  const searchRequestIdRef = useRef(0);
  const imageSelectIdRef = useRef(0);
  const lastSearchPayloadRef = useRef<{ query: string; image: File | null }>({
    query: '',
    image: null,
  });

  useEffect(() => {
    const handlePopState = () => {
      setIsNotFoundRoute(!isKnownRootPath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let active = true;
    void fetchAllParts().then((res) => {
      if (!active) return;
      setParts(res.parts);
      setPartsLoadError(res.error || '');
    });
    void fetchCategoryThumbnails().then((thumbs) => {
      if (!active) return;
      setCategoryThumbnails(thumbs);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    const params = new URLSearchParams(window.location.search);
    const verifyToken = (params.get('verify_admin_email') || '').trim();
    if (!verifyToken) return;

    window.history.replaceState({}, '', window.location.pathname);
    let active = true;
    void supabase.functions
      .invoke<{ ok?: boolean; verifiedEmail?: string; message?: string }>('admin-onboarding', {
        body: {
          action: 'confirm_email_verification',
          token: verifyToken,
        },
      })
      .then(({ data, error }) => {
        if (!active) return;
        if (error || !data?.ok) {
          setEmailVerifyScreen({
            status: 'error',
            message:
              data?.message ||
              'Link verifikasi email tidak valid atau sudah kedaluwarsa. Silakan kirim ulang dari halaman registrasi.',
          });
          return;
        }
        const verifiedAddr = data.verifiedEmail || '';
        try {
          localStorage.setItem(EMAIL_VERIFIED_STORAGE_KEY, String(Date.now()));
        } catch {}
        if (typeof BroadcastChannel !== 'undefined') {
          try {
            const bc = new BroadcastChannel(ONBOARDING_BROADCAST_CHANNEL);
            bc.postMessage({ type: 'EMAIL_VERIFIED', verifiedEmail: verifiedAddr });
            bc.close();
          } catch {}
        }
        setEmailVerifyScreen({
          status: 'success',
          verifiedEmail: verifiedAddr,
          message:
            data.message ||
            `Email ${verifiedAddr} berhasil diverifikasi. Tutup tab ini dan kembali ke tab PaP Asist untuk melanjutkan ke langkah berikutnya.`,
        });
      });

    return () => {
      active = false;
    };
  }, []);

  const lockAndClearAdminSession = useCallback(() => {
    setAdminSession(null);
    setIsAdminOpen(false);
    setIsUploadOpen(false);
    setIsUploadHistoryOpen(false);
    setIsOnboardingOpen(false);
    if (isSupabaseConfigured && supabase) {
      void supabase.auth.signOut().catch(() => {});
    }
  }, []);

  const sessionLockState: 'locked' | 'onboarding_in_progress' | 'authenticated_dashboard' =
    !adminSession
      ? 'locked'
      : isOnboardingOpen || Boolean(adminSession.requiresOnboarding)
        ? 'onboarding_in_progress'
        : 'authenticated_dashboard';

  useEffect(() => {
    if (sessionLockState === 'locked') return;

    const handleVisibilityChange = () => {
      // Do NOT sign out while onboarding_in_progress so admin can open Gmail or scan QR on phone
      if (
        document.visibilityState === 'hidden' &&
        sessionLockState === 'authenticated_dashboard'
      ) {
        lockAndClearAdminSession();
      }
    };

    const handlePageLeave = () => {
      lockAndClearAdminSession();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageLeave);
    window.addEventListener('beforeunload', handlePageLeave);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageLeave);
      window.removeEventListener('beforeunload', handlePageLeave);
    };
  }, [sessionLockState, lockAndClearAdminSession]);

  useEffect(() => {
    if (!adminSession) {
      setUploadHistory([]);
      setUploadHistoryError(undefined);
      return;
    }

    let active = true;
    void getUploadHistory().then((res) => {
      if (!active) return;
      setUploadHistory(res.records);
      setUploadHistoryError(res.error);
    });
    return () => {
      active = false;
    };
  }, [adminSession]);

  const categorySubFilterOptions = useMemo(() => {
    if (!activeCategory || status !== 'success' || results.length === 0) {
      return [];
    }
    if (activeCategory === 'kampas_rem') {
      const hasFront = results.some((r) => r.subType === 'depan');
      const hasRear = results.some((r) => r.subType === 'belakang');
      if (hasFront && hasRear) {
        return [
          { id: 'all', label: 'Semua' },
          { id: 'depan', label: 'Depan' },
          { id: 'belakang', label: 'Belakang' },
        ];
      }
    }
    if (activeCategory === 'oli') {
      const hasEngine = results.some((r) => r.subType === 'oli_mesin');
      const hasGear = results.some((r) => r.subType === 'oli_gardan');
      if (hasEngine && hasGear) {
        return [
          { id: 'all', label: 'Semua' },
          { id: 'oli_mesin', label: 'Oli Mesin' },
          { id: 'oli_gardan', label: 'Oli Gardan' },
        ];
      }
    }
    return [];
  }, [activeCategory, status, results]);

  const displayedResults = useMemo(() => {
    if (!activeCategory || categorySubFilter === 'all') {
      return results;
    }
    return results.filter((item) => item.subType === categorySubFilter);
  }, [activeCategory, categorySubFilter, results]);

  useEffect(() => {
    if (isNotFoundRoute || hasSearched) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from('.hero-stagger', {
          opacity: 0,
          y: 14,
          duration: 0.38,
          stagger: 0.06,
          ease: 'power2.out',
          clearProps: 'transform,opacity',
        });
      });
      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.set('.hero-stagger', { opacity: 1, y: 0 });
      });
    }, pageRef);

    return () => ctx.revert();
  }, [isNotFoundRoute, hasSearched]);

  useLayoutEffect(() => {
    const state = flipStateRef.current;
    const dockEl = searchDockRef.current;
    if (!state || !dockEl) return;

    flipStateRef.current = null;

    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      Flip.from(state, {
        targets: dockEl,
        duration: 0.42,
        ease: 'power3.out',
        simple: true,
      });
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set(dockEl, { clearProps: 'all' });
    });

    return () => mm.revert();
  }, [hasSearched]);

  useEffect(() => {
    if (status !== 'success' || displayedResults.length === 0) return;

    const container = resultsContainerRef.current;
    if (!container) return;

    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.from('.result-card', {
          opacity: 0,
          y: 14,
          duration: 0.28,
          stagger: 0.05,
          ease: 'power2.out',
          clearProps: 'transform,opacity',
        });
      });
      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.set('.result-card', { opacity: 1, y: 0 });
      });
    }, container);

    return () => ctx.revert();
  }, [status, displayedResults]);

  // Bebaskan object URL preview setiap kali gambar diganti atau komponen unmount untuk mencegah memory leak.
  useEffect(() => {
    return () => {
      if (selectedImagePreview) {
        URL.revokeObjectURL(selectedImagePreview);
      }
    };
  }, [selectedImagePreview]);

  const saveToHistory = useCallback((term: string) => {
    const cleaned = term.trim();
    if (!cleaned) return;
    setHistoryItems((prev) => {
      const filtered = prev.filter((item) => item.toLowerCase() !== cleaned.toLowerCase());
      const next = [cleaned, ...filtered].slice(0, MAX_HISTORY_ITEMS);
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleClearHistory = useCallback(() => {
    setHistoryItems([]);
    setIsHistoryOpen(false);
    try {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {}
  }, []);

  const triggerDockTransition = useCallback(() => {
    if (!hasSearched && searchDockRef.current) {
      flipStateRef.current = Flip.getState(searchDockRef.current);
      setHasSearched(true);
    }
  }, [hasSearched]);

  const executeSearch = useCallback(
    async (overrideQuery?: string, imageOverride?: File | null) => {
      const activeImage = imageOverride !== undefined ? imageOverride : selectedImageFile;
      const activeQuery = (overrideQuery !== undefined ? overrideQuery : query).trim();

      if (!activeQuery && !activeImage) {
        return;
      }

      const requestId = searchRequestIdRef.current + 1;
      searchRequestIdRef.current = requestId;

      lastSearchPayloadRef.current = { query: activeQuery, image: activeImage };
      setActiveCategory(null);
      setCategorySubFilter('all');
      setCategoryError('');
      setIsHistoryOpen(false);
      setIsNotifOpen(false);
      setAiNotice(null);
      triggerDockTransition();

      setLoadingMode(activeImage ? 'image' : 'text');
      setStatus('loading');
      setSearchNote('');
      setCorrectionNote('');
      setWorkshopAdvisory('');
      setResults([]);

      try {
        const searchResponse = activeImage
          ? await searchPartWithImage(activeImage, activeQuery)
          : await searchPartWithText(activeQuery, parts);

        if (requestId !== searchRequestIdRef.current) {
          return;
        }

        if (searchResponse.isHondaPart === false) {
          setStatus('idle');
          setOfficialQueryName('');
          setResults([]);
          setAiNotice({
            type: 'non_honda_part',
            title: searchResponse.rejectionTitle || 'Bukan Sparepart Motor Honda',
            message: searchResponse.rejectionMessage,
          });
          return;
        }

        if (activeQuery) {
          saveToHistory(activeQuery);
        }

        setOfficialQueryName(searchResponse.translatedQuery || activeQuery.toUpperCase());
        setSearchNote(searchResponse.visualNotes || '');
        setCorrectionNote(searchResponse.correctionNote || '');
        setWorkshopAdvisory(searchResponse.workshopAdvisory || '');

        if (searchResponse.results.length === 0) {
          setResults([]);
          setStatus('empty');
        } else {
          setResults(searchResponse.results);
          setStatus('success');
        }
      } catch (err) {
        if (requestId !== searchRequestIdRef.current) {
          return;
        }
        setStatus('error');
        if (err instanceof AiSearchError) {
          setAiNotice({
            type: 'ai_error',
            message: err.message,
            retryAfterSeconds: err.retryAfterSeconds,
          });
        } else {
          const detail =
            err instanceof Error
              ? err.message
              : 'Koneksi ke layanan pencarian AI terganggu.';
          setAiNotice({
            type: 'ai_error',
            message: detail,
            retryAfterSeconds: 30,
          });
        }
      }
    },
    [query, selectedImageFile, saveToHistory, triggerDockTransition, parts]
  );

  const handleClearImage = useCallback(() => {
    imageSelectIdRef.current += 1;
    setSelectedImageFile(null);
    setSelectedImagePreview(null);
  }, []);

  const handleSelectImage = useCallback(
    async (file: File, alreadyWatermarked = false) => {
      const selectId = imageSelectIdRef.current + 1;
      imageSelectIdRef.current = selectId;

      try {
        const processedFile = alreadyWatermarked
          ? file
          : await applyWatermarkToImageFile(file);

        if (selectId !== imageSelectIdRef.current) {
          return;
        }

        const previewUrl = URL.createObjectURL(processedFile);
        setSelectedImageFile(processedFile);
        setSelectedImagePreview(previewUrl);
        void executeSearch(query, processedFile);
      } catch (err) {
        if (selectId !== imageSelectIdRef.current) {
          return;
        }
        setAiNotice({
          type: 'ai_error',
          message:
            err instanceof Error
              ? err.message
              : 'Gagal memproses file gambar. Pastikan file berupa foto JPG, PNG, atau WebP yang valid.',
          retryAfterSeconds: 0,
        });
      }
    },
    [executeSearch, query]
  );

  const handleSelectHistory = (item: string) => {
    handleClearImage();
    setQuery(item);
    setIsHistoryOpen(false);
    void executeSearch(item, null);
  };

  const handleSelectNotifPart = (part: PartItem) => {
    searchRequestIdRef.current += 1;
    setActiveCategory(null);
    setCategorySubFilter('all');
    setCategoryError('');
    setIsNotifOpen(false);
    setIsHistoryOpen(false);
    setAiNotice(null);
    handleClearImage();
    setQuery(part.namaResmi);
    triggerDockTransition();
    setOfficialQueryName(part.namaResmi);
    setSearchNote('');
    setCorrectionNote('');
    setWorkshopAdvisory('');
    setResults([partItemToSearchResult(part)]);
    setStatus('success');
  };

  const executeCategoryLookup = useCallback(
    async (category: CategoryId) => {
      const requestId = searchRequestIdRef.current + 1;
      searchRequestIdRef.current = requestId;

      handleClearImage();
      setQuery('');
      setActiveCategory(category);
      setCategorySubFilter('all');
      setCategoryError('');
      setIsHistoryOpen(false);
      setIsNotifOpen(false);
      setAiNotice(null);
      triggerDockTransition();

      setLoadingMode('category');
      setStatus('loading');
      setOfficialQueryName(getCategoryLabel(category));
      setSearchNote('');
      setCorrectionNote('');
      setWorkshopAdvisory('');
      setResults([]);

      try {
        const res = await fetchCategoryParts(category);
        if (requestId !== searchRequestIdRef.current) {
          return;
        }
        setOfficialQueryName(res.categoryLabel);
        if (res.results.length === 0) {
          setResults([]);
          setStatus('empty');
        } else {
          setResults(res.results);
          setStatus('success');
          const firstPhoto = res.results.find((item) => item.foto.startsWith('http'))?.foto ?? null;
          setCategoryThumbnails((prev) => ({
            ...prev,
            [category]: {
              photoUrl: firstPhoto || prev[category]?.photoUrl || null,
              count: res.results.length,
            },
          }));
        }
      } catch (err) {
        if (requestId !== searchRequestIdRef.current) {
          return;
        }
        setStatus('error');
        setCategoryError(
          err instanceof Error
            ? err.message
            : 'Gagal memuat suku cadang kategori dari katalog Honda Cengkareng.'
        );
      }
    },
    [handleClearImage, triggerDockTransition]
  );

  const handleResetHome = () => {
    if (!hasSearched) return;
    searchRequestIdRef.current += 1;
    setHasSearched(false);
    setActiveCategory(null);
    setCategorySubFilter('all');
    setCategoryError('');
    setStatus('idle');
    setResults([]);
    setOfficialQueryName('');
    setSearchNote('');
    setCorrectionNote('');
    setWorkshopAdvisory('');
    setAiNotice(null);
    setQuery('');
    handleClearImage();
  };

  const handleLoginSuccess = (session: AdminSession, requiresOnboarding: boolean) => {
    setAdminSession(session);
    setIsLoginOpen(false);
    setIsTableOpen(false);
    setIsNotifOpen(false);
    if (requiresOnboarding) {
      setIsAdminOpen(false);
      setHasLoadedOnboardingModal(true);
      setIsOnboardingOpen(true);
    } else {
      setIsOnboardingOpen(false);
      setHasLoadedAdminPanel(true);
      setIsAdminOpen(true);
    }
  };

  const handleLogout = async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut().catch(() => {});
    }
    setAdminSession(null);
    setIsAdminOpen(false);
    setIsUploadOpen(false);
    setIsUploadHistoryOpen(false);
    setIsOnboardingOpen(false);
  };

  const handleProcessUpload = useCallback(
    async (
      fileName: string,
      parsed: WarehouseParseResult,
      relocations: RackCollisionResolution[] = []
    ): Promise<{ saved: boolean; storageError?: string }> => {
      let storageError: string | undefined;
      let upsertFailed = false;

      if (parsed.validRows.length > 0) {
        const upsertResult = await upsertWarehouseParts(parsed.validRows, parts, relocations);
        setParts(upsertResult.parts);
        if (upsertResult.upsertFailed) {
          upsertFailed = true;
        }
        if (upsertResult.storageError) {
          storageError = upsertResult.storageError;
        }
      }

      if (upsertFailed) {
        return { saved: false, storageError };
      }

      const successCount = parsed.validRows.length;
      const failedCount = parsed.failedRows.length;
      const logStatus: UploadHistoryRecord['status'] =
        successCount > 0 && failedCount === 0
          ? 'success'
          : successCount > 0 && failedCount > 0
            ? 'partial'
            : 'failed';

      const newLog: UploadHistoryRecord = {
        id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fileName,
        uploadedAt: new Date().toISOString(),
        uploadedBy: adminSession?.nama || 'Admin Gudang',
        totalRows: parsed.totalRows,
        successCount,
        failedCount,
        duplicateMergedCount: parsed.duplicateMergedCount,
        sheetsProcessed: parsed.sheetsProcessed,
        status: logStatus,
        errors: parsed.failedRows.map((row) => ({
          rowNumber: row.rowNumber,
          partCode: row.rawPartCode,
          reason: row.sheetName ? `${row.sheetName}: ${row.reason}` : row.reason,
        })),
      };

      const logSave = await recordUploadHistory(newLog, adminSession?.userId);
      setUploadHistory(logSave.records);
      setUploadHistoryError(logSave.error);

      if (logSave.error && !storageError) {
        storageError = logSave.error;
      }

      return { saved: true, storageError };
    },
    [adminSession, parts]
  );

  const handleCloseCamera = useCallback(() => setIsCameraOpen(false), []);
  const handleCameraFallbackInput = useCallback(() => {
    cameraFallbackInputRef.current?.click();
  }, []);

  const handleSaveSinglePart = useCallback(
    async (payload: SinglePartUpdatePayload) => {
      const updatedList = await updateSinglePart(payload, parts);
      setParts(updatedList);
    },
    [parts]
  );

  if (!isSupabaseConfigured) {
    return (
      <ErrorFallbackPage
        mode="config"
        onGoHome={() => window.location.reload()}
      />
    );
  }

  if (qrVerifyToken) {
    return <MobileQrVerifyPage token={qrVerifyToken} />;
  }

  if (emailVerifyScreen) {
    return (
      <div className="relative flex min-h-screen flex-col items-center justify-center bg-white px-4 py-12 text-[#18181B]">
        <WatermarkOverlay />
        <main className="relative z-20 flex w-full max-w-md flex-col items-center rounded-[8px] border border-[#E4E4E7] bg-white p-6 text-center shadow-[0_12px_32px_rgba(0,0,0,0.08)]">
          <div className="flex h-14 w-[180px] items-center justify-center overflow-hidden">
            <img
              src={papLogo}
              alt="PaP Asist"
              width={2000}
              height={2000}
              className="h-[220px] w-[220px] max-w-none select-none object-contain"
            />
          </div>
          <span
            className={`mt-3 inline-flex items-center rounded-[6px] border px-2.5 py-0.5 text-xs font-bold ${
              emailVerifyScreen.status === 'success'
                ? 'border-[#166534]/30 bg-[#F0FDF4] text-[#166534]'
                : emailVerifyScreen.status === 'error'
                  ? 'border-[#CC0000]/30 bg-[#FEF2F2] text-[#CC0000]'
                  : 'border-[#E4E4E7] bg-[#FAFAFA] text-[#52525B]'
            }`}
          >
            {emailVerifyScreen.status === 'success'
              ? 'Verifikasi Email Berhasil'
              : emailVerifyScreen.status === 'error'
                ? 'Verifikasi Email Gagal'
                : 'Memproses Verifikasi'}
          </span>
          <p className="mt-3 text-sm leading-relaxed text-[#3F3F46]">
            {emailVerifyScreen.message}
          </p>
          <button
            type="button"
            onClick={() => setEmailVerifyScreen(null)}
            className="mt-5 min-h-[44px] w-full cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
          >
            Kembali ke PaP Asist
          </button>
        </main>
      </div>
    );
  }

  if (isNotFoundRoute) {
    return (
      <ErrorFallbackPage
        mode="404"
        onGoHome={() => {
          window.history.pushState({}, '', '/');
          setIsNotFoundRoute(false);
        }}
      />
    );
  }

  return (
    <div ref={pageRef} className="relative flex min-h-screen flex-col bg-white text-[#18181B]">
      {hasSearched ? <WatermarkOverlay /> : <HomeRedGradientBackdrop />}

      <header className="relative z-30 flex items-center justify-between px-4 pt-3.5 sm:px-6 sm:pt-4">
        <div className="min-w-0">
          {hasSearched && (
            <button
              type="button"
              onClick={handleResetHome}
              aria-label="Kembali ke halaman awal PaP Asist"
              title="Kembali ke halaman awal PaP Asist"
              className="flex min-h-[44px] cursor-pointer flex-col items-center justify-center rounded-[8px] px-1.5 py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
            >
              <img
                src="/honda.webp"
                alt="Honda"
                width={120}
                height={40}
                fetchPriority="high"
                className="h-4 w-auto shrink-0 select-none object-contain"
              />
              <span className="flex h-6 w-[84px] shrink-0 items-center justify-center overflow-hidden">
                <img
                  src={papLogo}
                  alt="PaP Asist"
                  width={2000}
                  height={2000}
                  fetchPriority="high"
                  className="h-[112px] w-[112px] max-w-none select-none object-contain"
                />
              </span>
            </button>
          )}
        </div>

        <div
          className={`hero-stagger flex items-center gap-1 sm:gap-1.5 ${
            !hasSearched ? 'rounded-[10px] border border-[#E4E4E7] bg-white/95 p-0.5' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setIsNotifOpen(false);
              setIsLoginOpen(false);
              setIsTableOpen(true);
            }}
            aria-label="Daftar Part"
            title="Daftar Part"
            className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
          >
            <Table size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setIsNotifOpen(false);
              setIsTableOpen(false);
              if (adminSession) {
                if (adminSession.requiresOnboarding) {
                  setHasLoadedOnboardingModal(true);
                  setIsOnboardingOpen(true);
                } else {
                  setHasLoadedAdminPanel(true);
                  setIsAdminOpen(true);
                }
              } else {
                setIsLoginOpen(true);
              }
            }}
            aria-label={
              adminSession
                ? `Buka Admin Asist (${adminSession.nama})`
                : 'Login Admin Gudang'
            }
            title={
              adminSession
                ? `Buka Admin Asist (${adminSession.nama})`
                : 'Login Admin Gudang'
            }
            className={`flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000] ${adminSession
                ? 'bg-[#CC0000] text-white hover:opacity-90'
                : 'text-[#18181B] hover:bg-[#F4F4F5]'
              }`}
          >
            {adminSession ? (
              <ShieldCheck size={20} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Lock size={19} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>

          <NotificationMenu
            fastParts={lowStock.fast}
            slowParts={lowStock.slow}
            totalCount={lowStock.totalCount}
            isOpen={isNotifOpen}
            onToggle={() => setIsNotifOpen((prev) => !prev)}
            onClose={() => setIsNotifOpen(false)}
            onSelectPart={handleSelectNotifPart}
          />

          {adminSession && (
            <button
              type="button"
              onClick={() => {
                void handleLogout();
              }}
              aria-label="Keluar dari akun admin"
              title="Keluar"
              className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[8px] text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
            >
              <LogOut size={19} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <main
        className={`relative z-20 mx-auto flex w-full flex-1 flex-col px-4 ${
          hasSearched
            ? 'max-w-[680px] justify-start pt-4 sm:pt-5'
            : 'max-w-[780px] justify-start pt-5 pb-14 sm:pt-8 sm:pb-16'
        }`}
      >
        <h1 className="sr-only">PaP Asist</h1>

        {emailVerifyNotice && (
          <div
            role="status"
            className={`mb-5 flex items-center justify-between gap-3 rounded-[8px] border px-4 py-3 text-xs sm:text-sm font-medium ${
              emailVerifyNotice.type === 'success'
                ? 'border-[#166534]/30 bg-[#F0FDF4] text-[#166534]'
                : 'border-[#CC0000]/30 bg-[#FEF2F2] text-[#991B1B]'
            }`}
          >
            <span>{emailVerifyNotice.message}</span>
            <button
              type="button"
              onClick={() => setEmailVerifyNotice(null)}
              className="min-h-[36px] shrink-0 cursor-pointer rounded-[6px] border border-current/25 bg-white px-2.5 py-1 text-xs font-semibold text-[#18181B] hover:bg-[#F4F4F5]"
            >
              Tutup
            </button>
          </div>
        )}

        {!hasSearched && (
          <div className="mb-6 flex flex-col items-center text-center">
            <img
              src="/honda.webp"
              alt="Logo Honda"
              width={180}
              height={60}
              fetchPriority="high"
              className="hero-stagger mb-1.5 h-9 sm:h-11 w-auto select-none object-contain"
            />
            <div className="hero-stagger flex h-14 sm:h-18 w-[200px] sm:w-[240px] items-center justify-center overflow-hidden">
              <img
                src={papLogo}
                alt="PaP Asist"
                width={2000}
                height={2000}
                fetchPriority="high"
                className="h-[245px] w-[245px] sm:h-[290px] sm:w-[290px] max-w-none select-none object-contain"
              />
            </div>
            <p className="hero-stagger mt-0.5 text-xs sm:text-sm font-medium text-[#52525B]">
              Padang Panjang Part Asisten
            </p>
          </div>
        )}

        <div
          ref={searchDockRef}
          data-flip-id="pap-search-dock"
          className={!hasSearched ? 'hero-stagger mx-auto w-full max-w-[680px]' : 'w-full'}
        >
          <SearchBar
            query={query}
            onQueryChange={setQuery}
            onSubmit={() => {
              void executeSearch();
            }}
            inputRef={searchInputRef}
            selectedImagePreview={selectedImagePreview}
            selectedImageName={selectedImageFile?.name ?? null}
            onSelectImage={(file) => {
              void handleSelectImage(file, false);
            }}
            onClearImage={handleClearImage}
            onOpenCamera={() => {
              setIsHistoryOpen(false);
              setIsNotifOpen(false);
              setIsCameraOpen(true);
            }}
            cameraFallbackInputRef={cameraFallbackInputRef}
            historyItems={historyItems}
            isHistoryOpen={isHistoryOpen}
            onFocusInput={() => setIsHistoryOpen(true)}
            onBlurInput={() => setIsHistoryOpen(false)}
            onSelectHistory={handleSelectHistory}
            onClearHistory={handleClearHistory}
            isLoading={status === 'loading'}
          />
        </div>

        {!hasSearched && (
          <>
            <PromoBanner />

            <section aria-labelledby="kategori-part-heading" className="mt-7 w-full">
              <div className="hero-stagger mb-3 flex items-center justify-between gap-3">
                <h2
                  id="kategori-part-heading"
                  className="text-base sm:text-lg font-bold text-[#18181B]"
                >
                  Kategori Part
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setIsNotifOpen(false);
                    setIsLoginOpen(false);
                    setIsTableOpen(true);
                  }}
                  className="inline-flex min-h-[44px] cursor-pointer items-center rounded-[8px] px-2.5 text-xs sm:text-sm font-semibold text-[#CC0000] transition-colors hover:bg-[#FEF2F2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                >
                  Lihat Semua
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {CATEGORY_ITEMS.map((cat) => (
                  <CategoryCard
                    key={cat.id}
                    category={cat}
                    thumbnailInfo={categoryThumbnails[cat.id]}
                    onSelect={() => {
                      void executeCategoryLookup(cat.id);
                    }}
                  />
                ))}
              </div>
            </section>
          </>
        )}

        {hasSearched && (
          <section aria-live="polite" className="mt-4 pb-10">
            {status === 'loading' && <SearchLoadingState mode={loadingMode} />}

            {status !== 'loading' && officialQueryName && status !== 'error' && (
              <div className="mb-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs sm:text-sm text-[#52525B]">
                    {activeCategory ? 'Kategori: ' : 'Dicari sebagai: '}
                    <span className="font-semibold text-[#18181B]">
                      {officialQueryName}
                    </span>
                  </p>

                  {activeCategory && (
                    <button
                      type="button"
                      onClick={handleResetHome}
                      className="inline-flex min-h-[44px] cursor-pointer items-center rounded-[8px] border border-[#E4E4E7] bg-white px-3 text-xs font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                    >
                      Kembali ke Beranda
                    </button>
                  )}
                </div>

                {correctionNote && (
                  <div
                    role="status"
                    className="rounded-[8px] border border-[#B45309]/35 bg-[#FFFBEB] px-3.5 py-2.5 text-xs sm:text-sm font-medium text-[#78350F]"
                  >
                    {correctionNote}
                  </div>
                )}

                {workshopAdvisory && (
                  <p
                    role="note"
                    className="rounded-[8px] border border-[#E4E4E7] bg-[#F4F4F5] px-3 py-1.5 text-xs font-medium text-[#27272A]"
                  >
                    {workshopAdvisory}
                  </p>
                )}
              </div>
            )}

            {categorySubFilterOptions.length > 0 && (
              <div
                role="group"
                aria-label="Filter subkategori"
                className="mb-4 flex flex-wrap items-center gap-2"
              >
                {categorySubFilterOptions.map((opt) => {
                  const isSelected = categorySubFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCategorySubFilter(opt.id)}
                      aria-pressed={isSelected}
                      className={`min-h-[44px] cursor-pointer rounded-[8px] border px-3.5 text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000] ${
                        isSelected
                          ? 'border-[#CC0000] bg-[#CC0000] text-white'
                          : 'border-[#E4E4E7] bg-white text-[#3F3F46] hover:bg-[#F4F4F5]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}

            {status === 'success' && (
              <div ref={resultsContainerRef} className="space-y-3">
                {displayedResults.map((part) => (
                  <ResultCard key={part.id} part={part} />
                ))}
                {searchNote && (
                  <p className="pt-1 text-xs text-[#52525B]">{searchNote}</p>
                )}
              </div>
            )}

            {status === 'empty' && (
              <div className="py-12 text-center text-sm text-[#52525B]">
                {activeCategory
                  ? 'Belum ada suku cadang yang dapat ditampilkan untuk kategori ini.'
                  : searchNote || 'Part tidak ditemukan. Coba nama lain atau foto part.'}
              </div>
            )}

            {status === 'error' && activeCategory && (
              <div
                role="alert"
                className="rounded-[8px] border border-[#E4E4E7] bg-white p-5 text-center"
              >
                <p className="text-sm font-semibold text-[#18181B]">
                  Gagal memuat kategori {getCategoryLabel(activeCategory)}
                </p>
                <p className="mt-1.5 text-xs sm:text-sm text-[#52525B]">
                  {categoryError || 'Koneksi ke katalog Honda Cengkareng terganggu.'}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      void executeCategoryLookup(activeCategory);
                    }}
                    className="min-h-[44px] cursor-pointer rounded-[8px] bg-[#CC0000] px-4 py-2 text-xs sm:text-sm font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    Coba Lagi
                  </button>
                  <button
                    type="button"
                    onClick={handleResetHome}
                    className="min-h-[44px] cursor-pointer rounded-[8px] border border-[#D4D4D8] bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#CC0000]"
                  >
                    Kembali ke Beranda
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      {partsLoadError && (
        <footer className="relative z-20 px-4 py-4 text-center">
          <p role="alert" className="text-xs font-medium text-[#CC0000]">
            {partsLoadError}
          </p>
        </footer>
      )}

      <PartsTablePanel
        isOpen={isTableOpen}
        parts={parts}
        onClose={() => setIsTableOpen(false)}
      />

      <CameraModal
        isOpen={isCameraOpen}
        onClose={handleCloseCamera}
        onCapture={(file) => {
          void handleSelectImage(file, true);
        }}
        onFallbackInput={handleCameraFallbackInput}
      />

      <LoginModal
        isOpen={isLoginOpen}
        session={adminSession}
        onClose={() => setIsLoginOpen(false)}
        onLoginSuccess={handleLoginSuccess}
        onLogout={() => {
          void handleLogout();
        }}
        onAuthFlowBusyChange={(busy) => {
          isPinFlowBusyRef.current = busy;
        }}
      />

      <AiNoticeModal
        notice={aiNotice}
        onClose={() => {
          const wasNonHonda = aiNotice?.type === 'non_honda_part';
          setAiNotice(null);
          if (wasNonHonda) {
            window.setTimeout(() => searchInputRef.current?.focus(), 60);
          }
        }}
        onRetrySearch={() => {
          const last = lastSearchPayloadRef.current;
          void executeSearch(last.query, last.image);
        }}
        onOpenPartsTable={() => setIsTableOpen(true)}
      />

      <Suspense fallback={null}>
        {hasLoadedAdminPanel && (
          <AdminAsistPanel
            isOpen={isAdminOpen}
            session={adminSession}
            parts={parts}
            uploadHistoryCount={uploadHistory.length}
            onClose={() => setIsAdminOpen(false)}
            onOpenUpload={() => {
              setHasLoadedUploadModal(true);
              setIsUploadOpen(true);
            }}
            onOpenHistory={() => {
              setHasLoadedHistoryPanel(true);
              setIsUploadHistoryOpen(true);
            }}
            onRunEnrichBatch={async () => {
              const batchRes = await triggerEnrichPartsBatch(10);
              const refreshed = await fetchAllParts();
              if (!refreshed.error) {
                setParts(refreshed.parts);
              }
              return batchRes;
            }}
            onSaveSinglePart={handleSaveSinglePart}
            onLogout={() => {
              void handleLogout();
            }}
          />
        )}

        {hasLoadedUploadModal && (
          <UploadDataModal
            isOpen={isUploadOpen}
            existingParts={parts}
            onClose={() => setIsUploadOpen(false)}
            onProcessUpload={handleProcessUpload}
            onOpenHistory={() => {
              setHasLoadedHistoryPanel(true);
              setIsUploadHistoryOpen(true);
            }}
          />
        )}

        {hasLoadedHistoryPanel && (
          <UploadHistoryPanel
            isOpen={isUploadHistoryOpen}
            records={uploadHistory}
            storageError={uploadHistoryError}
            onClose={() => setIsUploadHistoryOpen(false)}
          />
        )}

        {hasLoadedOnboardingModal && (
          <AdminOnboardingModal
            isOpen={isOnboardingOpen}
            session={adminSession}
            onCancelAndLogout={(cancelReason) => {
              void handleLogout();
              if (cancelReason) {
                setEmailVerifyNotice({
                  type: 'error',
                  message: cancelReason,
                });
              }
            }}
            onOnboardingCompleted={(updatedSession) => {
              setAdminSession({ ...updatedSession, requiresOnboarding: false });
              setIsOnboardingOpen(false);
              setHasLoadedAdminPanel(true);
              setIsAdminOpen(true);
            }}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
