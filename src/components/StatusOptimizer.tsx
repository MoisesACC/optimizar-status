"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileImage,
  FileVideo,
  Layers,
  Loader2,
  Scissors,
  Share2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  VolumeX,
  XCircle,
} from "lucide-react";
import { validateMediaFile } from "@/lib/file-validation";
import {
  optimizeImageForStatus,
  type OptimizedImageResult,
} from "@/lib/image-optimizer";
import { optimizeVideoWithX264 } from "@/lib/ffmpeg-video-optimizer";
import {
  IMAGE_PRESETS,
  SPLIT_OPTIONS,
  VIDEO_PRESETS,
  formatBytes,
  formatDuration,
  type FpsMode,
  type ImagePresetId,
  type MediaKind,
  type SplitDurationOption,
  type VideoEngine,
  type VideoPresetId,
} from "@/lib/status-presets";
import {
  isWebCodecsSupported,
  optimizeVideoForStatus,
  type OptimizedVideoResult,
  type OptimizedVideoSegment,
} from "@/lib/video-optimizer";
import { SafeZoneOverlay } from "./SafeZoneOverlay";

const subscribeNoop = () => () => {};

let cachedNativeShareSupport: boolean | null = null;
function getCanNativeShareFilesSnapshot(): boolean {
  if (cachedNativeShareSupport !== null) return cachedNativeShareSupport;
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function"
  ) {
    try {
      const probe = new File([new Uint8Array([1])], "probe.mp4", {
        type: "video/mp4",
      });
      cachedNativeShareSupport = navigator.canShare({ files: [probe] });
    } catch {
      cachedNativeShareSupport = false;
    }
  } else {
    cachedNativeShareSupport = false;
  }
  return cachedNativeShareSupport;
}

function getWebCodecsSnapshot(): boolean {
  return isWebCodecsSupported();
}

export function StatusOptimizer() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sourceUrlRef = useRef<string | null>(null);
  const outputUrlsRef = useRef<string[]>([]);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [mediaKind, setMediaKind] = useState<MediaKind | null>(null);
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState<string | null>(null);

  const [videoPreset, setVideoPreset] = useState<VideoPresetId>("sharp-720");
  const [imagePreset, setImagePreset] = useState<ImagePresetId>("sharp");
  const [splitDuration, setSplitDuration] = useState<SplitDurationOption>(30);
  const [videoEngine, setVideoEngine] = useState<VideoEngine>("x264-studio");
  const [fpsMode, setFpsMode] = useState<FpsMode>("30");
  const [muteAudio, setMuteAudio] = useState(false);
  const [fit916, setFit916] = useState(false);

  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stageText, setStageText] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);

  const [videoResult, setVideoResult] = useState<OptimizedVideoResult | null>(
    null,
  );
  const [imageResult, setImageResult] = useState<OptimizedImageResult | null>(
    null,
  );
  const [activeSegmentIdx, setActiveSegmentIdx] = useState(0);
  const [showSafeZone, setShowSafeZone] = useState(false);

  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);

  const webCodecsAvailable = useSyncExternalStore(
    subscribeNoop,
    getWebCodecsSnapshot,
    () => true,
  );

  const canNativeShareFiles = useSyncExternalStore(
    subscribeNoop,
    getCanNativeShareFilesSnapshot,
    () => false,
  );

  const appendLog = useCallback((message: string) => {
    const time = new Date().toLocaleTimeString("es-ES", {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    setLogs((prev) => [...prev.slice(-79), `[${time}] ${message}`]);
  }, []);

  const revokeOutputs = useCallback(() => {
    for (const url of outputUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    outputUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      if (sourceUrlRef.current) {
        URL.revokeObjectURL(sourceUrlRef.current);
        sourceUrlRef.current = null;
      }
      revokeOutputs();
      abortRef.current?.abort();
    };
  }, [revokeOutputs]);

  const handleReset = useCallback(() => {
    abortRef.current?.abort();
    if (sourceUrlRef.current) {
      URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = null;
    }
    revokeOutputs();
    setSelectedFile(null);
    setMediaKind(null);
    setSourcePreviewUrl(null);
    setVideoResult(null);
    setImageResult(null);
    setActiveSegmentIdx(0);
    setProcessing(false);
    setProgress(0);
    setStageText("");
    setErrorMsg(null);
    setWarningMsg(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, [revokeOutputs]);

  const handleFileSelected = useCallback(
    async (file: File) => {
      setErrorMsg(null);
      setWarningMsg(null);

      const validation = await validateMediaFile(file);
      if (!validation.valid || !validation.kind) {
        const msg = validation.error ?? "Archivo no válido.";
        setErrorMsg(msg);
        appendLog(`ERROR validación: ${msg}`);
        return;
      }

      if (sourceUrlRef.current) {
        URL.revokeObjectURL(sourceUrlRef.current);
      }
      revokeOutputs();

      const nextSourceUrl = URL.createObjectURL(file);
      sourceUrlRef.current = nextSourceUrl;

      setSelectedFile(file);
      setMediaKind(validation.kind);
      setSourcePreviewUrl(nextSourceUrl);
      setVideoResult(null);
      setImageResult(null);
      setActiveSegmentIdx(0);
      setProgress(0);
      setStageText("");
      appendLog(
        `Archivo cargado: "${file.name}" (${validation.kind}, ${formatBytes(file.size)})`,
      );
      if (validation.warning) setWarningMsg(validation.warning);
    },
    [revokeOutputs, appendLog],
  );

  const handleOptimize = useCallback(async () => {
    if (!selectedFile || !mediaKind) return;

    setErrorMsg(null);
    revokeOutputs();
    setVideoResult(null);
    setImageResult(null);
    setActiveSegmentIdx(0);
    setProcessing(true);
    setProgress(5);
    setStageText("Preparando optimización local...");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (mediaKind === "image") {
        const result = await optimizeImageForStatus(selectedFile, {
          presetId: imagePreset,
          fit916,
          onLog: appendLog,
          onProgress: (pct, stage) => {
            setProgress(pct);
            setStageText(stage);
          },
        });
        outputUrlsRef.current = [result.url];
        setImageResult(result);
      } else if (videoEngine === "x264-studio") {
        const result = await optimizeVideoWithX264(selectedFile, {
          presetId: videoPreset,
          splitDuration,
          fpsMode,
          muteAudio,
          signal: controller.signal,
          onLog: appendLog,
          onProgress: (pct, stage) => {
            setProgress(pct);
            setStageText(stage);
          },
        });
        outputUrlsRef.current = result.segments.map((s) => s.url);
        setVideoResult(result);
      } else {
        const result = await optimizeVideoForStatus(selectedFile, {
          presetId: videoPreset,
          splitDuration,
          encoderPreference:
            videoEngine === "webcodecs-sw"
              ? "prefer-software"
              : "no-preference",
          fpsMode,
          muteAudio,
          signal: controller.signal,
          onLog: appendLog,
          onProgress: (pct, stage) => {
            setProgress(pct);
            setStageText(stage);
          },
        });
        outputUrlsRef.current = result.segments.map((s) => s.url);
        setVideoResult(result);
      }
    } catch (error) {
      console.error("[StatusPure] Error de optimización:", error);
      const message =
        error instanceof Error
          ? error.message
          : "Ocurrió un error al optimizar el archivo.";
      setErrorMsg(message);
      appendLog(`ERROR: ${message}`);
      setShowLogs(true);
    } finally {
      setProcessing(false);
      abortRef.current = null;
    }
  }, [
    selectedFile,
    mediaKind,
    revokeOutputs,
    imagePreset,
    fit916,
    videoPreset,
    splitDuration,
    videoEngine,
    fpsMode,
    muteAudio,
    appendLog,
  ]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    setProcessing(false);
    setStageText("Cancelado por el usuario.");
    appendLog("Operación cancelada por el usuario.");
  }, [appendLog]);

  const triggerDownload = useCallback((url: string, filename: string) => {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, []);

  const handleShareBlob = useCallback(
    async (blob: Blob, filename: string, mimeType: string) => {
      if (typeof navigator === "undefined" || !navigator.share) {
        setErrorMsg(
          "Tu navegador no soporta compartir directo; usa el botón Descargar.",
        );
        return;
      }

      const file = new File([blob], filename, { type: mimeType });
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        setErrorMsg(
          "Este dispositivo no permite compartir archivos desde el navegador; descárgalo directamente.",
        );
        return;
      }

      try {
        // On iOS Safari, passing only `files` prevents WhatsApp from dropping media
        await navigator.share({
          files: [file],
          title: filename,
        });
        appendLog(`Compartido vía hoja nativa: ${filename}`);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        console.error("[StatusPure] Error en navigator.share:", err);
        appendLog(
          `ERROR al compartir: ${err instanceof Error ? err.message : "desconocido"}`,
        );
        setErrorMsg(
          "No se pudo abrir la hoja de compartir. Descarga el archivo y súbelo desde tu galería.",
        );
      }
    },
    [appendLog],
  );

  const handleCopyLogs = useCallback(async () => {
    if (logs.length === 0 || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(logs.join("\n"));
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  }, [logs]);

  const activeVideoSegment: OptimizedVideoSegment | null =
    videoResult?.segments[activeSegmentIdx] ?? null;

  const savingsPercent = useMemo(() => {
    if (imageResult && imageResult.originalBytes > 0) {
      return Math.round(
        ((imageResult.originalBytes - imageResult.optimizedBytes) /
          imageResult.originalBytes) *
          100,
      );
    }
    if (videoResult && videoResult.originalBytes > 0) {
      return Math.round(
        ((videoResult.originalBytes - videoResult.totalOptimizedBytes) /
          videoResult.originalBytes) *
          100,
      );
    }
    return 0;
  }, [imageResult, videoResult]);

  const hasResult = Boolean(imageResult || videoResult);

  return (
    <div className="w-full space-y-5 sm:space-y-6">
      {!webCodecsAvailable && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs sm:p-4 sm:text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold">
              Soporte limitado para video en este navegador
            </p>
            <p className="mt-0.5 text-amber-200/80">
              Las imágenes funcionarán sin problema, pero para comprimir videos
              con aceleración por hardware necesitas Chrome, Edge o Safari (iOS
              16.4+).
            </p>
          </div>
        </div>
      )}

      {/* Upload / Dropzone */}
      {!selectedFile && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) void handleFileSelected(dropped);
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-3xl border-2 border-dashed px-4 py-10 text-center transition-all sm:px-6 sm:py-14 ${
            dragActive
              ? "border-emerald-400 bg-emerald-500/10 scale-[1.01]"
              : "border-zinc-800 bg-zinc-900/50 hover:border-emerald-500/60 hover:bg-zinc-900/80 active:bg-zinc-900"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileSelected(file);
            }}
          />

          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30 transition-transform group-hover:scale-105 sm:h-16 sm:w-16">
            <Upload className="h-7 w-7 sm:h-8 sm:w-8" />
          </div>

          <h2 className="text-base font-semibold text-zinc-100 sm:text-lg">
            Toca para elegir video o foto
          </h2>
          <p className="mt-1.5 max-w-md text-xs text-zinc-400 sm:text-sm">
            Compatible con MP4, MOV (iPhone), WebM, JPG, PNG y WebP. Todo se
            procesa localmente en tu dispositivo, sin marcas de agua.
          </p>

          <span className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-500/20 sm:hidden">
            Seleccionar de galería
          </span>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-[11px] text-zinc-400 sm:mt-6 sm:text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/70 px-3 py-1">
              <FileVideo className="h-3.5 w-3.5 text-emerald-400" />
              Video H.264 + AAC
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/70 px-3 py-1">
              <FileImage className="h-3.5 w-3.5 text-emerald-400" />
              MozJPEG sin EXIF
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/70 px-3 py-1">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              Cero subidas a la nube
            </span>
          </div>
        </div>
      )}

      {/* Alerts */}
      {errorMsg && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs sm:p-4 sm:text-sm text-red-200">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
          <p className="min-w-0 flex-1 break-words">{errorMsg}</p>
        </div>
      )}

      {warningMsg && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs sm:p-4 sm:text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <p className="min-w-0 flex-1 break-words">{warningMsg}</p>
        </div>
      )}

      {/* Workspace when a file is selected */}
      {selectedFile && mediaKind && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6">
          {/* File header (always top on mobile & top-left on desktop) */}
          <div className="order-1 flex items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5 sm:p-4 lg:col-span-7">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 sm:h-11 sm:w-11">
                {mediaKind === "video" ? (
                  <FileVideo className="h-5 w-5" />
                ) : (
                  <FileImage className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-100">
                  {selectedFile.name}
                </p>
                <p className="text-xs text-zinc-400">
                  {mediaKind === "video" ? "Video original" : "Imagen original"} ·{" "}
                  <span className="font-mono text-zinc-300">
                    {formatBytes(selectedFile.size)}
                  </span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleReset}
              disabled={processing}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-zinc-700/80 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Cambiar
            </button>
          </div>

          {/* Right column on desktop / appears near top on mobile when result exists */}
          <div
            className={`${
              hasResult ? "order-2" : "order-3"
            } space-y-3 lg:order-2 lg:col-span-5 lg:row-span-3 lg:sticky lg:top-6`}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 sm:text-xs">
                {imageResult || activeVideoSegment
                  ? "Vista previa optimizada"
                  : "Vista previa original"}
              </span>
              <button
                type="button"
                onClick={() => setShowSafeZone((v) => !v)}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition ${
                  showSafeZone
                    ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
                }`}
              >
                {showSafeZone ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" />
                    Ocultar guía
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    Zona segura
                  </>
                )}
              </button>
            </div>

            <div className="relative mx-auto flex aspect-[9/16] max-h-[340px] w-full max-w-[240px] items-center justify-center overflow-hidden rounded-3xl border border-zinc-800 bg-black shadow-2xl sm:max-h-[460px] sm:max-w-[290px] lg:max-h-[540px] lg:max-w-[320px]">
              {mediaKind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={imageResult?.url ?? sourcePreviewUrl ?? ""}
                  alt="Vista previa del estado"
                  className="h-full w-full object-contain"
                />
              ) : (
                <video
                  key={activeVideoSegment?.url ?? sourcePreviewUrl ?? "preview"}
                  src={activeVideoSegment?.url ?? sourcePreviewUrl ?? ""}
                  controls
                  playsInline
                  className="h-full w-full object-contain"
                />
              )}

              {showSafeZone && <SafeZoneOverlay />}
            </div>

            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 text-xs text-zinc-400">
              <p className="font-semibold text-zinc-200">
                Consejo clave al subirlo a WhatsApp:
              </p>
              <p className="mt-1 leading-relaxed">
                Publica el archivo optimizado{" "}
                <strong className="text-zinc-200">tal como se generó</strong>{" "}
                (sin stickers, texto ni recortes dentro de WhatsApp). Si lo
                descargaste en PC y te lo envías al celular por chat de WhatsApp,
                mándalo como <strong className="text-zinc-200">Documento</strong>{" "}
                o usa AirDrop/Drive para no perder nitidez antes de subirlo al
                Estado.
              </p>
            </div>
          </div>

          {/* Result summary & share/download (prominent on mobile right after preview!) */}
          {(imageResult || videoResult) && (
            <div className="order-3 space-y-4 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4 sm:p-5 lg:order-3 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-400">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  <h3 className="text-sm font-bold">
                    ¡Listo para subir sin pérdida agresiva!
                  </h3>
                </div>
                {savingsPercent > 0 && (
                  <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                    -{savingsPercent}% peso
                  </span>
                )}
              </div>

              {imageResult && (
                <>
                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-zinc-950/70 p-3 text-center text-xs">
                    <div>
                      <p className="text-zinc-500">Original</p>
                      <p className="font-mono font-semibold text-zinc-300">
                        {formatBytes(imageResult.originalBytes)}
                      </p>
                    </div>
                    <div>
                      <p className="text-zinc-500">Optimizado</p>
                      <p className="font-mono font-semibold text-emerald-400">
                        {formatBytes(imageResult.optimizedBytes)}
                      </p>
                    </div>
                    <div>
                      <p className="text-zinc-500">Resolución</p>
                      <p className="font-mono font-semibold text-zinc-200">
                        {imageResult.width}×{imageResult.height}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2.5 sm:flex-row">
                    {canNativeShareFiles && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleShareBlob(
                            imageResult.blob,
                            imageResult.filename,
                            "image/jpeg",
                          )
                        }
                        className="flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-zinc-950 transition hover:bg-emerald-400"
                      >
                        <Share2 className="h-4 w-4" />
                        Compartir en WhatsApp
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        triggerDownload(imageResult.url, imageResult.filename)
                      }
                      className="flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-semibold text-zinc-100 transition hover:bg-zinc-800"
                    >
                      <Download className="h-4 w-4" />
                      Descargar JPG
                    </button>
                  </div>
                </>
              )}

              {videoResult && (
                <>
                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-zinc-950/70 p-3 text-center text-xs">
                    <div>
                      <p className="text-zinc-500">Original</p>
                      <p className="font-mono font-semibold text-zinc-300">
                        {formatBytes(videoResult.originalBytes)}
                      </p>
                    </div>
                    <div>
                      <p className="text-zinc-500">Total optimizado</p>
                      <p className="font-mono font-semibold text-emerald-400">
                        {formatBytes(videoResult.totalOptimizedBytes)}
                      </p>
                    </div>
                    <div>
                      <p className="text-zinc-500">Salida MP4</p>
                      <p className="font-mono font-semibold text-zinc-200">
                        {videoResult.targetWidth}×{videoResult.targetHeight}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {videoResult.segments.map((seg, idx) => {
                      const under16Mb = seg.bytes <= 16 * 1024 * 1024;
                      const isSelected = idx === activeSegmentIdx;
                      return (
                        <div
                          key={seg.filename}
                          className={`flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between ${
                            isSelected
                              ? "border-emerald-500/60 bg-zinc-900/90"
                              : "border-zinc-800 bg-zinc-950/60"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveSegmentIdx(idx)}
                            className="text-left"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-zinc-100">
                                {seg.totalParts > 1
                                  ? `Parte ${seg.partIndex} de ${seg.totalParts}`
                                  : "Video optimizado"}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  under16Mb
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-amber-500/15 text-amber-300"
                                }`}
                              >
                                {under16Mb ? "Óptimo <16 MB" : ">16 MB"}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                              {formatDuration(seg.durationSec)} ·{" "}
                              {formatBytes(seg.bytes)}
                            </p>
                          </button>

                          <div className="flex gap-2">
                            {canNativeShareFiles && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleShareBlob(
                                    seg.blob,
                                    seg.filename,
                                    "video/mp4",
                                  )
                                }
                                className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-zinc-950 hover:bg-emerald-400 sm:flex-initial"
                              >
                                <Share2 className="h-3.5 w-3.5" />
                                Compartir
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                triggerDownload(seg.url, seg.filename)
                              }
                              className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-800 sm:flex-initial"
                            >
                              <Download className="h-3.5 w-3.5" />
                              Descargar
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Presets & primary CTA */}
          <div
            className={`${
              hasResult ? "order-4" : "order-2"
            } space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 sm:p-5 lg:order-2 lg:col-span-7`}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                Perfil de optimización para WhatsApp
              </h3>
              <span className="text-[11px] font-medium text-emerald-400">
                Sin marca de agua
              </span>
            </div>

            {mediaKind === "video" ? (
              <div className="grid gap-2.5">
                {(Object.keys(VIDEO_PRESETS) as VideoPresetId[]).map((id) => {
                  const preset = VIDEO_PRESETS[id];
                  const active = videoPreset === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={processing}
                      onClick={() => setVideoPreset(id)}
                      className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition ${
                        active
                          ? "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/40"
                          : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                      } disabled:opacity-50`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-zinc-100">
                          {preset.name}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            active
                              ? "bg-emerald-500 text-zinc-950"
                              : "bg-zinc-800 text-zinc-300"
                          }`}
                        >
                          {preset.badge}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {preset.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="grid gap-2.5">
                {(Object.keys(IMAGE_PRESETS) as ImagePresetId[]).map((id) => {
                  const preset = IMAGE_PRESETS[id];
                  const active = imagePreset === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={processing}
                      onClick={() => setImagePreset(id)}
                      className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition ${
                        active
                          ? "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/40"
                          : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                      } disabled:opacity-50`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-zinc-100">
                          {preset.name}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            active
                              ? "bg-emerald-500 text-zinc-950"
                              : "bg-zinc-800 text-zinc-300"
                          }`}
                        >
                          {preset.badge}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {preset.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Extra options */}
            {mediaKind === "video" ? (
              <div className="space-y-3 border-t border-zinc-800 pt-4">
                <div>
                  <label className="mb-2 flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                    <Scissors className="h-3.5 w-3.5 text-emerald-400" />
                    Divisor automático para Estados largos
                  </label>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {SPLIT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={processing}
                        onClick={() => setSplitDuration(opt.value)}
                        className={`min-h-[40px] rounded-xl border px-2.5 py-2 text-xs font-medium transition ${
                          splitDuration === opt.value
                            ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">
                    Fluidez (FPS)
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={processing}
                      onClick={() => setFpsMode("30")}
                      className={`min-h-[40px] rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        fpsMode === "30"
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      30 fps (Más nitidez)
                    </button>
                    <button
                      type="button"
                      disabled={processing}
                      onClick={() => setFpsMode("native")}
                      className={`min-h-[40px] rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        fpsMode === "native"
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      Original (60 fps)
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-zinc-300">
                    Motor de compresión H.264
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      disabled={processing}
                      onClick={() => setVideoEngine("x264-studio")}
                      className={`min-h-[42px] rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        videoEngine === "x264-studio"
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      Estudio x264 (Máx. nitidez)
                    </button>
                    <button
                      type="button"
                      disabled={processing}
                      onClick={() => setVideoEngine("webcodecs-hw")}
                      className={`min-h-[42px] rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        videoEngine === "webcodecs-hw"
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      Hardware rápido
                    </button>
                    <button
                      type="button"
                      disabled={processing}
                      onClick={() => setVideoEngine("webcodecs-sw")}
                      className={`min-h-[42px] rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        videoEngine === "webcodecs-sw"
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                          : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      WebCodecs CPU
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-zinc-500">
                    {videoEngine === "x264-studio"
                      ? "Usa libx264 + Lanczos (tipo PureStatus). Tarda más, pero da la mayor nitidez posible. Para videos >150 MB en móvil usa Hardware rápido."
                      : "Usa WebCodecs del navegador: muy rápido e ideal para clips pesados en celular."}
                  </p>
                </div>

                <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 px-3.5 py-2.5 text-xs">
                  <span className="flex items-center gap-2 text-zinc-300">
                    <VolumeX className="h-4 w-4 shrink-0 text-zinc-400" />
                    Silenciar pista de audio (reduce peso adicional)
                  </span>
                  <input
                    type="checkbox"
                    checked={muteAudio}
                    disabled={processing}
                    onChange={(e) => setMuteAudio(e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-emerald-500"
                  />
                </label>
              </div>
            ) : (
              <div className="border-t border-zinc-800 pt-4">
                <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/50 px-3.5 py-2.5 text-xs">
                  <span className="flex items-center gap-2 text-zinc-300">
                    <Layers className="h-4 w-4 shrink-0 text-emerald-400" />
                    Encuadrar a formato vertical 9:16 con fondo difuminado
                  </span>
                  <input
                    type="checkbox"
                    checked={fit916}
                    disabled={processing}
                    onChange={(e) => setFit916(e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-emerald-500"
                  />
                </label>
              </div>
            )}

            {/* Primary CTA */}
            {!processing ? (
              <button
                type="button"
                onClick={() => void handleOptimize()}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-5 py-3.5 text-sm font-bold text-zinc-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 active:scale-[0.99]"
              >
                <Sparkles className="h-4 w-4" />
                {hasResult
                  ? "Volver a optimizar con este perfil"
                  : "Optimizar para Estado de WhatsApp"}
              </button>
            ) : (
              <div className="space-y-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2 font-medium text-emerald-300">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    <span className="truncate">{stageText}</span>
                  </span>
                  <span className="shrink-0 font-mono font-semibold text-emerald-400">
                    {progress}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-200"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleCancel}
                  className="min-h-[40px] w-full rounded-xl border border-zinc-700 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Diagnostic log viewer (always accessible for mobile/desktop debugging) */}
      {logs.length > 0 && (
        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40">
          <div className="flex items-center justify-between px-4 py-2.5">
            <button
              type="button"
              onClick={() => setShowLogs((v) => !v)}
              className="flex items-center gap-2 text-xs font-medium text-zinc-400 hover:text-zinc-200"
            >
              <Terminal className="h-3.5 w-3.5 text-emerald-400" />
              <span>Registro de diagnóstico ({logs.length})</span>
              {showLogs ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {showLogs && (
              <button
                type="button"
                onClick={() => void handleCopyLogs()}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
              >
                {copiedLogs ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copiar logs
                  </>
                )}
              </button>
            )}
          </div>

          {showLogs && (
            <pre className="max-h-48 overflow-y-auto border-t border-zinc-800/80 bg-zinc-950/80 p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words rounded-b-2xl">
              {logs.join("\n")}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
