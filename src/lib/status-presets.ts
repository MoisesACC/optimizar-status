export type MediaKind = "video" | "image";

export type VideoPresetId = "hd-1080" | "sharp-720" | "light-480";
export type ImagePresetId = "sharp" | "balanced" | "compact";
export type SplitDurationOption = 0 | 30 | 60 | 90;
export type EncoderPreference = "no-preference" | "prefer-software";
export type VideoEngine = "x264-studio" | "webcodecs-hw" | "webcodecs-sw";
export type FpsMode = "30" | "native";

export interface VideoPreset {
  id: VideoPresetId;
  name: string;
  badge: string;
  description: string;
  maxShortSide: number;
  maxLongSide: number;
  videoBitrate: number;
  audioBitrate: number;
  maxFps: number;
}

export interface ImagePreset {
  id: ImagePresetId;
  name: string;
  badge: string;
  description: string;
  maxLongSide: number;
  quality: number;
}

// Target <= 8.5 MB per 30s segment (WhatsApp Status sweet spot so it avoids server re-encoding)
const TARGET_SEGMENT_MAX_BYTES = 8.5 * 1024 * 1024;
const CONTAINER_OVERHEAD_FACTOR = 0.92;

export const VIDEO_PRESETS: Record<VideoPresetId, VideoPreset> = {
  "sharp-720": {
    id: "sharp-720",
    name: "HD Nítido 720p (Estilo PureStatus)",
    badge: "Recomendado",
    description:
      "Punto exacto para WhatsApp Status (720×1280 @ 2.2 Mbps, ~7–8.5 MB en 30s): evita la recompresión de WhatsApp.",
    maxShortSide: 720,
    maxLongSide: 1280,
    videoBitrate: 2_200_000,
    audioBitrate: 128_000,
    maxFps: 30,
  },
  "hd-1080": {
    id: "hd-1080",
    name: "Full HD 1080p",
    badge: "Alta resolución",
    description:
      "Resolución 1080×1920 hasta 2.8 Mbps (máx. ~10 MB) para clips cortos con poco movimiento.",
    maxShortSide: 1080,
    maxLongSide: 1920,
    videoBitrate: 2_800_000,
    audioBitrate: 128_000,
    maxFps: 30,
  },
  "light-480": {
    id: "light-480",
    name: "Ultra Ligero 480p",
    badge: "Clips largos",
    description:
      "Peso mínimo garantizado (480×854 hasta 1.15 Mbps), ideal para clips de 60–90s o datos lentos.",
    maxShortSide: 480,
    maxLongSide: 854,
    videoBitrate: 1_150_000,
    audioBitrate: 96_000,
    maxFps: 30,
  },
};

export function computeAdaptiveVideoBitrate(
  presetMaxBitrate: number,
  audioBitrate: number,
  segmentDurationSec: number,
): number {
  const safeDuration = Math.max(1, segmentDurationSec);
  const maxTotalBitsPerSec =
    (TARGET_SEGMENT_MAX_BYTES * 8 * CONTAINER_OVERHEAD_FACTOR) / safeDuration;
  const maxVideoBitsPerSec = Math.floor(maxTotalBitsPerSec - audioBitrate);
  return Math.max(850_000, Math.min(presetMaxBitrate, maxVideoBitsPerSec));
}

export const IMAGE_PRESETS: Record<ImagePresetId, ImagePreset> = {
  sharp: {
    id: "sharp",
    name: "Nítido 1080×1920",
    badge: "Recomendado",
    description:
      "Resolución ideal para Estados con compresión MozJPEG de alta eficiencia y sin metadatos GPS.",
    maxLongSide: 1920,
    quality: 86,
  },
  balanced: {
    id: "balanced",
    name: "Equilibrado 1600px",
    badge: "Más ligero",
    description:
      "Reduce aún más el peso para evitar re-compresión automática en conexiones lentas.",
    maxLongSide: 1600,
    quality: 80,
  },
  compact: {
    id: "compact",
    name: "Compacto 1280px",
    badge: "Peso mínimo",
    description:
      "Ultra rápido y liviano para memes, flyers o capturas de pantalla con texto.",
    maxLongSide: 1280,
    quality: 75,
  },
};

export const SPLIT_OPTIONS: { value: SplitDurationOption; label: string }[] = [
  { value: 0, label: "Sin dividir" },
  { value: 30, label: "Partes de 30s" },
  { value: 60, label: "Partes de 60s" },
  { value: 90, label: "Partes de 90s" },
];

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** index;
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function sanitizeBaseFilename(filename: string): string {
  const withoutExt = filename.replace(/\.[^/.]+$/, "");
  const clean = withoutExt
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean || "estado-whatsapp";
}

export function makeEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}
