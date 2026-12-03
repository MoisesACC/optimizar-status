import type { MediaKind } from "./status-presets";

export interface ValidationResult {
  valid: boolean;
  kind?: MediaKind;
  error?: string;
  warning?: string;
}

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif", "heic", "heif"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "webm", "mkv", "avi", "3gp"]);

const MAX_IMAGE_BYTES = 80 * 1024 * 1024; // 80 MB
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024; // 1 GB

function matchesBytes(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, idx) => bytes[offset + idx] === value);
}

function matchesAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function detectMagicKind(header: Uint8Array): MediaKind | null {
  // JPEG
  if (matchesBytes(header, [0xff, 0xd8, 0xff])) return "image";
  // PNG
  if (matchesBytes(header, [0x89, 0x50, 0x4e, 0x47])) return "image";
  // WebP
  if (matchesAscii(header, "RIFF", 0) && matchesAscii(header, "WEBP", 8)) return "image";
  // GIF
  if (matchesAscii(header, "GIF8", 0)) return "image";
  // BMP
  if (matchesAscii(header, "BM", 0)) return "image";

  // ISO BMFF (MP4 / MOV / M4V / 3GP / HEIC / AVIF) -> check brand at offset 8
  if (matchesAscii(header, "ftyp", 4)) {
    const brand = String.fromCharCode(...header.slice(8, 12)).toLowerCase();
    if (brand === "avif" || brand === "avis" || brand === "heic" || brand === "heix" || brand === "mif1") {
      return "image";
    }
    return "video";
  }

  // WebM / MKV (EBML)
  if (matchesBytes(header, [0x1a, 0x45, 0xdf, 0xa3])) return "video";
  // AVI
  if (matchesAscii(header, "RIFF", 0) && matchesAscii(header, "AVI ", 8)) return "video";

  return null;
}

export async function validateMediaFile(file: File): Promise<ValidationResult> {
  if (!file || file.size <= 0) {
    return { valid: false, error: "El archivo está vacío o no se pudo leer." };
  }

  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const headerBuffer = await file.slice(0, 32).arrayBuffer();
  const headerBytes = new Uint8Array(headerBuffer);
  const magicKind = detectMagicKind(headerBytes);

  let declaredKind: MediaKind | null = null;
  if (file.type.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) {
    declaredKind = "image";
  } else if (file.type.startsWith("video/") || VIDEO_EXTENSIONS.has(ext)) {
    declaredKind = "video";
  }

  const kind = magicKind ?? declaredKind;
  if (!kind) {
    return {
      valid: false,
      error: "Formato no compatible. Sube un video (MP4, MOV, WebM, MKV) o una imagen (JPG, PNG, WebP).",
    };
  }

  if (magicKind && declaredKind && magicKind !== declaredKind) {
    return {
      valid: false,
      error: "La extensión del archivo no coincide con su contenido real.",
    };
  }

  if (kind === "image" && file.size > MAX_IMAGE_BYTES) {
    return {
      valid: false,
      error: "La imagen supera el límite seguro de 80 MB en navegador.",
    };
  }

  if (kind === "video" && file.size > MAX_VIDEO_BYTES) {
    return {
      valid: false,
      error: "El video supera el límite de 1 GB para procesamiento seguro en navegador.",
    };
  }

  const isMobile =
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  let warning: string | undefined;
  if (kind === "video" && isMobile && file.size > 250 * 1024 * 1024) {
    warning =
      "Archivo grande para móvil (>250 MB). Si tu teléfono tiene poca RAM libre, mantén esta pestaña activa mientras se optimiza.";
  }

  return { valid: true, kind, warning };
}
