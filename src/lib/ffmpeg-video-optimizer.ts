import { fetchFile, toBlobURL } from "@ffmpeg/util";
import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { ALL_FORMATS, BlobSource, Input } from "mediabunny";
import {
  type FpsMode,
  type SplitDurationOption,
  VIDEO_PRESETS,
  type VideoPresetId,
  computeAdaptiveVideoBitrate,
  makeEvenDimension,
  sanitizeBaseFilename,
} from "./status-presets";
import type {
  OptimizedVideoResult,
  OptimizedVideoSegment,
} from "./video-optimizer";

export interface FfmpegOptimizeOptions {
  presetId: VideoPresetId;
  splitDuration: SplitDurationOption;
  fpsMode?: FpsMode;
  muteAudio?: boolean;
  onProgress?: (percent: number, stage: string) => void;
  onLog?: (message: string) => void;
  signal?: AbortSignal;
}

declare global {
  interface Window {
    FFmpegWASM?: {
      FFmpeg: new () => FFmpeg;
    };
  }
}

let ffmpegInstance: FFmpeg | null = null;
let ffmpegLoadPromise: Promise<FFmpeg> | null = null;

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") {
      reject(new Error("FFmpeg solo funciona en el navegador."));
      return;
    }
    if (window.FFmpegWASM?.FFmpeg) {
      resolve();
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${src}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error(`No se pudo cargar ${src}`)),
        { once: true },
      );
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
    document.head.appendChild(script);
  });
}

async function getFfmpeg(
  onProgress?: (percent: number, stage: string) => void,
  log?: (msg: string) => void,
): Promise<FFmpeg> {
  if (ffmpegInstance?.loaded) {
    return ffmpegInstance;
  }
  if (!ffmpegLoadPromise) {
    ffmpegLoadPromise = (async () => {
      onProgress?.(3, "Descargando motor Estudio x264 (~31 MB, solo 1.ª vez)...");
      log?.("Cargando núcleo FFmpeg/libx264 desde /ffmpeg/...");
      await loadScriptOnce("/ffmpeg/ffmpeg.js");
      const FFmpegCtor = window.FFmpegWASM?.FFmpeg;
      if (!FFmpegCtor) {
        throw new Error("No se pudo inicializar FFmpegWASM en el navegador.");
      }
      const instance = new FFmpegCtor();
      const coreURL = await toBlobURL(
        "/ffmpeg/ffmpeg-core.js",
        "text/javascript",
      );
      const wasmURL = await toBlobURL(
        "/ffmpeg/ffmpeg-core.wasm",
        "application/wasm",
      );
      await instance.load({ coreURL, wasmURL });
      ffmpegInstance = instance;
      log?.("Motor Estudio x264 listo.");
      return instance;
    })().catch((err) => {
      ffmpegLoadPromise = null;
      ffmpegInstance = null;
      throw err;
    });
  }
  return ffmpegLoadPromise;
}

function computeScale(
  srcWidth: number,
  srcHeight: number,
  maxShortSide: number,
  maxLongSide: number,
): number {
  const isPortrait = srcHeight >= srcWidth;
  const shortSide = isPortrait ? srcWidth : srcHeight;
  const longSide = isPortrait ? srcHeight : srcWidth;
  return Math.min(1, maxShortSide / shortSide, maxLongSide / longSide);
}

export async function optimizeVideoWithX264(
  file: File,
  options: FfmpegOptimizeOptions,
): Promise<OptimizedVideoResult> {
  const preset = VIDEO_PRESETS[options.presetId];
  const fpsMode: FpsMode = options.fpsMode ?? "30";
  const safeBase = sanitizeBaseFilename(file.name);

  const log = (msg: string) => {
    console.info(`[StatusPure:x264] ${msg}`);
    options.onLog?.(msg);
  };

  log(
    `Iniciando Estudio x264 para "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB)`,
  );
  options.onProgress?.(2, "Analizando video original...");

  const probeInput = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  let originalWidth = 0;
  let originalHeight = 0;
  let originalDurationSec = 0;
  let inputFps = 30;
  let hasAudio = false;

  try {
    const canRead = await probeInput.canRead();
    if (!canRead) {
      throw new Error("No se pudo leer el formato de este video.");
    }
    const videoTrack = await probeInput.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error("El archivo no contiene pista de video válida.");
    }
    originalWidth = await videoTrack.getDisplayWidth();
    originalHeight = await videoTrack.getDisplayHeight();
    originalDurationSec = await probeInput.computeDuration();
    try {
      const stats = await videoTrack.computePacketStats(120);
      if (Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 1) {
        inputFps = stats.averagePacketRate;
      }
    } catch {
      inputFps = 30;
    }
    const audioTrack = await probeInput.getPrimaryAudioTrack();
    hasAudio = Boolean(audioTrack);
    log(
      `Detectado: ${originalWidth}x${originalHeight}, ${originalDurationSec.toFixed(1)}s, ~${inputFps.toFixed(1)}fps, audio=${hasAudio}`,
    );
  } finally {
    probeInput.dispose();
  }

  if (originalDurationSec <= 0 || !Number.isFinite(originalDurationSec)) {
    throw new Error("No se pudo determinar la duración del video.");
  }

  const scale = computeScale(
    originalWidth,
    originalHeight,
    preset.maxShortSide,
    preset.maxLongSide,
  );
  const targetWidth = makeEvenDimension(originalWidth * scale);
  const targetHeight = makeEvenDimension(originalHeight * scale);
  const shouldCapFps = fpsMode === "30" && inputFps > preset.maxFps + 1;
  const outputFps = shouldCapFps
    ? preset.maxFps
    : Math.max(1, Math.round(inputFps));

  const ffmpeg = await getFfmpeg(options.onProgress, log);

  const ext = file.name.split(".").pop()?.toLowerCase() || "mp4";
  const inputName = `input_${Date.now()}.${ext.replace(/[^a-z0-9]/g, "") || "mp4"}`;

  options.onProgress?.(8, "Cargando video en memoria local...");
  await ffmpeg.writeFile(inputName, await fetchFile(file));

  const chunkDuration =
    options.splitDuration > 0 && originalDurationSec > options.splitDuration
      ? options.splitDuration
      : originalDurationSec;

  const ranges: { start: number; end: number }[] = [];
  if (options.splitDuration > 0 && originalDurationSec > options.splitDuration) {
    let cursor = 0;
    while (cursor < originalDurationSec - 0.15) {
      const end = Math.min(originalDurationSec, cursor + chunkDuration);
      ranges.push({ start: cursor, end });
      cursor = end;
    }
  } else {
    ranges.push({ start: 0, end: originalDurationSec });
  }

  const totalParts = ranges.length;
  const segments: OptimizedVideoSegment[] = [];
  const MAX_WHATSAPP_SAFE_BYTES = 10.5 * 1024 * 1024;

  try {
    for (let index = 0; index < totalParts; index += 1) {
      if (options.signal?.aborted) {
        throw new Error("Optimización cancelada.");
      }

      const range = ranges[index];
      const segDuration = Math.max(0.5, range.end - range.start);
      const effectiveAudioBitrate =
        hasAudio && !options.muteAudio ? preset.audioBitrate : 0;
      let maxBitrate = computeAdaptiveVideoBitrate(
        preset.videoBitrate,
        effectiveAudioBitrate,
        segDuration,
      );
      let crf = options.presetId === "light-480" ? 22 : 20;

      const partNumber = index + 1;
      const stagePrefix =
        totalParts > 1 ? `Parte ${partNumber}/${totalParts}: ` : "";
      let finalBlob: Blob | null = null;

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (options.signal?.aborted) {
          throw new Error("Optimización cancelada.");
        }

        const outputName = `out_${index}_${attempt}.mp4`;
        const maxKbps = Math.round(maxBitrate / 1000);
        const vf = `scale=${targetWidth}:${targetHeight}:flags=lanczos,unsharp=3:3:0.30:3:3:0.0`;

        const args: string[] = [
          "-ss",
          range.start.toFixed(3),
          "-t",
          segDuration.toFixed(3),
          "-i",
          inputName,
          "-vf",
          vf,
          ...(shouldCapFps ? ["-r", String(outputFps)] : []),
          "-c:v",
          "libx264",
          "-profile:v",
          "high",
          "-level:v",
          outputFps > 35 ? "4.2" : "4.1",
          "-preset",
          "fast",
          "-crf",
          String(crf),
          "-maxrate",
          `${maxKbps}k`,
          "-bufsize",
          `${maxKbps * 2}k`,
          "-pix_fmt",
          "yuv420p",
          "-g",
          String(outputFps * 2),
          ...(hasAudio && !options.muteAudio
            ? [
                "-c:a",
                "aac",
                "-b:a",
                `${Math.round(preset.audioBitrate / 1000)}k`,
                "-ac",
                "2",
              ]
            : ["-an"]),
          "-map_metadata",
          "-1",
          "-movflags",
          "+faststart",
          outputName,
        ];

        log(
          `${stagePrefix}x264 intento ${attempt}: ${targetWidth}x${targetHeight} @ ${outputFps}fps, crf=${crf}, maxrate=${maxKbps}k, Lanczos+Unsharp`,
        );

        const progressHandler = ({ progress }: { progress: number }) => {
          const clamped = Math.max(0, Math.min(1, progress));
          const overall = 10 + ((index + clamped) / totalParts) * 88;
          options.onProgress?.(
            Math.min(98, Math.round(overall)),
            `${stagePrefix}Codificando x264 (${Math.round(clamped * 100)}%)`,
          );
        };

        ffmpeg.on("progress", progressHandler);
        try {
          const exitCode = await ffmpeg.exec(args, undefined, {
            signal: options.signal,
          });
          if (exitCode !== 0) {
            throw new Error(`FFmpeg finalizó con código ${exitCode}.`);
          }
          const rawData = await ffmpeg.readFile(outputName);
          const bytes =
            rawData instanceof Uint8Array
              ? new Uint8Array(rawData)
              : new TextEncoder().encode(rawData);
          const candidateBlob = new Blob([bytes], { type: "video/mp4" });
          finalBlob = candidateBlob;

          if (
            candidateBlob.size > MAX_WHATSAPP_SAFE_BYTES &&
            attempt === 1
          ) {
            const ratio = (8.8 * 1024 * 1024) / candidateBlob.size;
            maxBitrate = Math.max(700_000, Math.floor(maxBitrate * ratio));
            crf = Math.min(24, crf + 3);
            log(
              `${stagePrefix}Excedió 10.5 MB (${(candidateBlob.size / (1024 * 1024)).toFixed(2)} MB); reajustando crf=${crf}, maxrate=${Math.round(maxBitrate / 1000)}k...`,
            );
            continue;
          }
          break;
        } catch (err) {
          if (options.signal?.aborted) {
            ffmpeg.terminate();
            ffmpegInstance = null;
            ffmpegLoadPromise = null;
            throw new Error("Optimización cancelada.");
          }
          throw err;
        } finally {
          ffmpeg.off("progress", progressHandler);
          await ffmpeg.deleteFile(outputName).catch(() => {});
        }
      }

      if (!finalBlob) {
        throw new Error("No se pudo generar el archivo MP4 con x264.");
      }

      const suffix = totalParts > 1 ? `-parte-${partNumber}de${totalParts}` : "";
      log(
        `${stagePrefix}x264 completada (${(finalBlob.size / (1024 * 1024)).toFixed(2)} MB)`,
      );

      segments.push({
        partIndex: partNumber,
        totalParts,
        startSec: range.start,
        endSec: range.end,
        durationSec: segDuration,
        blob: finalBlob,
        url: URL.createObjectURL(finalBlob),
        filename: `${safeBase}-estado-hd${suffix}.mp4`,
        bytes: finalBlob.size,
        width: targetWidth,
        height: targetHeight,
      });
    }
  } catch (error) {
    for (const seg of segments) {
      URL.revokeObjectURL(seg.url);
    }
    throw error;
  } finally {
    await ffmpeg.deleteFile(inputName).catch(() => {});
  }

  options.onProgress?.(100, "Video x264 optimizado y listo para WhatsApp");
  const totalOptimizedBytes = segments.reduce((acc, s) => acc + s.bytes, 0);

  return {
    segments,
    originalWidth,
    originalHeight,
    originalDurationSec,
    originalBytes: file.size,
    totalOptimizedBytes,
    targetWidth,
    targetHeight,
    fps: outputFps,
  };
}
