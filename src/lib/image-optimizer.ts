import encodeJpeg, { init as initMozJpeg } from "@jsquash/jpeg/encode";
import {
  IMAGE_PRESETS,
  type ImagePresetId,
  makeEvenDimension,
  sanitizeBaseFilename,
} from "./status-presets";

export interface OptimizedImageResult {
  blob: Blob;
  url: string;
  filename: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  optimizedBytes: number;
  engine: "mozjpeg-wasm" | "canvas-fallback";
}

export interface OptimizeImageOptions {
  presetId: ImagePresetId;
  fit916: boolean;
  onProgress?: (percent: number, stage: string) => void;
  onLog?: (message: string) => void;
}

let mozJpegReadyPromise: Promise<void> | null = null;

async function ensureMozJpegReady(): Promise<void> {
  if (!mozJpegReadyPromise) {
    mozJpegReadyPromise = initMozJpeg({
      locateFile: () => "/wasm/mozjpeg_enc.wasm",
    }).catch((error) => {
      mozJpegReadyPromise = null;
      throw error;
    });
  }
  await mozJpegReadyPromise;
}

async function decodeImageSource(file: File): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below (e.g. formats unsupported by createImageBitmap options)
    }
  }

  const tempUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("No se pudo decodificar la imagen."));
      element.src = tempUrl;
    });

    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(tempUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(tempUrl);
    throw error;
  }
}

function drawStandardCanvas(
  source: ImageBitmap | HTMLImageElement,
  srcWidth: number,
  srcHeight: number,
  maxLongSide: number,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const longest = Math.max(srcWidth, srcHeight);
  const scale = longest > maxLongSide ? maxLongSide / longest : 1;

  const targetWidth = makeEvenDimension(srcWidth * scale);
  const targetHeight = makeEvenDimension(srcHeight * scale);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("El navegador no pudo inicializar el lienzo 2D.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

  return { canvas, width: targetWidth, height: targetHeight };
}

function drawBlurred916Canvas(
  source: ImageBitmap | HTMLImageElement,
  srcWidth: number,
  srcHeight: number,
  maxLongSide: number,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const targetHeight = makeEvenDimension(maxLongSide);
  const targetWidth = makeEvenDimension((targetHeight * 9) / 16);

  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("El navegador no pudo inicializar el lienzo 2D.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Blurred cover background
  const coverScale = Math.max(targetWidth / srcWidth, targetHeight / srcHeight);
  const bgW = srcWidth * coverScale;
  const bgH = srcHeight * coverScale;
  const bgX = (targetWidth - bgW) / 2;
  const bgY = (targetHeight - bgH) / 2;

  ctx.save();
  ctx.filter = "blur(28px) brightness(0.65)";
  ctx.drawImage(source, bgX - 20, bgY - 20, bgW + 40, bgH + 40);
  ctx.restore();

  // Foreground contain image
  const containScale = Math.min(targetWidth / srcWidth, targetHeight / srcHeight);
  const fgW = srcWidth * containScale;
  const fgH = srcHeight * containScale;
  const fgX = (targetWidth - fgW) / 2;
  const fgY = (targetHeight - fgH) / 2;

  ctx.drawImage(source, fgX, fgY, fgW, fgH);

  return { canvas, width: targetWidth, height: targetHeight };
}

function applySubtleSharpen(imageData: ImageData, amount = 0.18): ImageData {
  const { width, height, data } = imageData;
  if (width < 3 || height < 3 || amount <= 0) return imageData;

  const src = new Uint8ClampedArray(data);
  const rowStride = width * 4;

  for (let y = 1; y < height - 1; y += 1) {
    const rowOffset = y * rowStride;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = rowOffset + x * 4;
      for (let c = 0; c < 3; c += 1) {
        const center = src[idx + c];
        const neighbors =
          (src[idx - 4 + c] +
            src[idx + 4 + c] +
            src[idx - rowStride + c] +
            src[idx + rowStride + c]) *
          0.25;
        const sharpened = center + (center - neighbors) * amount;
        data[idx + c] =
          sharpened < 0 ? 0 : sharpened > 255 ? 255 : sharpened;
      }
    }
  }
  return imageData;
}

const TARGET_MAX_IMAGE_BYTES: Record<ImagePresetId, number> = {
  sharp: 420 * 1024,
  balanced: 300 * 1024,
  compact: 220 * 1024,
};

export async function optimizeImageForStatus(
  file: File,
  options: OptimizeImageOptions,
): Promise<OptimizedImageResult> {
  const preset = IMAGE_PRESETS[options.presetId];
  const log = (msg: string) => {
    console.info(`[StatusPure:image] ${msg}`);
    options.onLog?.(msg);
  };
  log(`Iniciando imagen "${file.name}" (${(file.size / 1024).toFixed(1)} KB)`);
  options.onProgress?.(15, "Leyendo imagen y corrigiendo orientación...");

  const decoded = await decodeImageSource(file);
  try {
    log(`Dimensiones originales: ${decoded.width}x${decoded.height}, modo916=${options.fit916}`);
    options.onProgress?.(40, "Escalando y limpiando metadatos privados...");

    const { canvas, width, height } = options.fit916
      ? drawBlurred916Canvas(
          decoded.source,
          decoded.width,
          decoded.height,
          preset.maxLongSide,
        )
      : drawStandardCanvas(
          decoded.source,
          decoded.width,
          decoded.height,
          preset.maxLongSide,
        );

    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("No se pudo leer el contexto de imagen.");
    }

    let blob: Blob;
    let engine: OptimizedImageResult["engine"] = "mozjpeg-wasm";

    try {
      options.onProgress?.(65, "Comprimiendo con MozJPEG (calidad alta)...");
      await ensureMozJpegReady();
      const rawImageData = ctx.getImageData(0, 0, width, height);
      const needsSharpen =
        width < decoded.width || height < decoded.height;
      const imageData = needsSharpen
        ? applySubtleSharpen(rawImageData, 0.18)
        : rawImageData;

      const maxBytes = TARGET_MAX_IMAGE_BYTES[options.presetId];
      let quality = preset.quality;
      let buffer = await encodeJpeg(imageData, {
        quality,
        progressive: false,
        optimize_coding: true,
        trellis_multipass: true,
        trellis_opt_zero: true,
      });

      for (let pass = 0; pass < 2 && buffer.byteLength > maxBytes; pass += 1) {
        quality = Math.max(66, quality - 7);
        log(
          `Imagen > ${Math.round(maxBytes / 1024)} KB (${(buffer.byteLength / 1024).toFixed(1)} KB); ajustando MozJPEG a q=${quality}`,
        );
        buffer = await encodeJpeg(imageData, {
          quality,
          progressive: false,
          optimize_coding: true,
          trellis_multipass: true,
          trellis_opt_zero: true,
        });
      }

      blob = new Blob([buffer], { type: "image/jpeg" });
      log(
        `MozJPEG WASM OK (q=${quality}): ${width}x${height} -> ${(blob.size / 1024).toFixed(1)} KB`,
      );
    } catch (wasmError) {
      log(`MozJPEG WASM fallback activado: ${wasmError instanceof Error ? wasmError.message : "error desconocido"}`);
      options.onProgress?.(75, "Usando codificador JPEG nativo...");
      engine = "canvas-fallback";
      blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) resolve(result);
            else reject(new Error("No se pudo exportar la imagen comprimida."));
          },
          "image/jpeg",
          preset.quality / 100,
        );
      });
    }

    options.onProgress?.(100, "Imagen lista para tu Estado");
    const safeName = sanitizeBaseFilename(file.name);

    return {
      blob,
      url: URL.createObjectURL(blob),
      filename: `${safeName}-estado-hd.jpg`,
      width,
      height,
      originalWidth: decoded.width,
      originalHeight: decoded.height,
      originalBytes: file.size,
      optimizedBytes: blob.size,
      engine,
    };
  } finally {
    decoded.cleanup();
  }
}
