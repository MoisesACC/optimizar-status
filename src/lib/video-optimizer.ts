import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSampleSink,
  VideoSampleSource,
  canEncodeAudio,
  canEncodeVideo,
} from "mediabunny";
import { HdrToneMapper } from "./hdr-tonemapper";
import {
  type EncoderPreference,
  type FpsMode,
  type SplitDurationOption,
  VIDEO_PRESETS,
  type VideoPresetId,
  computeAdaptiveVideoBitrate,
  makeEvenDimension,
  sanitizeBaseFilename,
} from "./status-presets";

export interface OptimizedVideoSegment {
  partIndex: number;
  totalParts: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  blob: Blob;
  url: string;
  filename: string;
  bytes: number;
  width: number;
  height: number;
}

export interface OptimizedVideoResult {
  segments: OptimizedVideoSegment[];
  originalWidth: number;
  originalHeight: number;
  originalDurationSec: number;
  originalBytes: number;
  totalOptimizedBytes: number;
  targetWidth: number;
  targetHeight: number;
  fps: number;
}

export interface OptimizeVideoOptions {
  presetId: VideoPresetId;
  splitDuration: SplitDurationOption;
  encoderPreference?: EncoderPreference;
  fpsMode?: FpsMode;
  muteAudio?: boolean;
  onProgress?: (percent: number, stage: string) => void;
  onLog?: (message: string) => void;
  signal?: AbortSignal;
}

export function isWebCodecsSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof VideoEncoder !== "undefined" &&
    typeof VideoDecoder !== "undefined"
  );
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

export async function optimizeVideoForStatus(
  file: File,
  options: OptimizeVideoOptions,
): Promise<OptimizedVideoResult> {
  if (!isWebCodecsSupported()) {
    throw new Error(
      "Tu navegador actual no soporta WebCodecs para acelerar video por hardware. Usa Safari (iOS 16.4+), Chrome o Edge actualizado.",
    );
  }

  const preset = VIDEO_PRESETS[options.presetId];
  const hwPref: EncoderPreference = options.encoderPreference ?? "no-preference";
  const fpsMode: FpsMode = options.fpsMode ?? "30";
  const safeBase = sanitizeBaseFilename(file.name);
  const log = (msg: string) => {
    console.info(`[StatusPure:video] ${msg}`);
    options.onLog?.(msg);
  };

  log(
    `Iniciando análisis de "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB)`,
  );
  options.onProgress?.(4, "Analizando pistas del video...");

  const probeInput = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  let originalWidth = 0;
  let originalHeight = 0;
  let originalDurationSec = 0;
  let inputFps = 30;
  let isHdr = false;
  let hasAudio = false;
  let rotation: 0 | 90 | 180 | 270 = 0;
  let flip = false;

  try {
    const canRead = await probeInput.canRead();
    if (!canRead) {
      throw new Error("No se pudo leer el formato de este video.");
    }

    const videoTrack = await probeInput.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error("El archivo no contiene ninguna pista de video válida.");
    }

    const decodable = await videoTrack.canDecode();
    if (!decodable) {
      throw new Error(
        "Tu navegador no puede decodificar el códec de este video. Intenta convertirlo antes o abrirlo desde otro navegador.",
      );
    }

    const inputVideoCodec = await videoTrack.getCodec();
    originalWidth = await videoTrack.getDisplayWidth();
    originalHeight = await videoTrack.getDisplayHeight();
    rotation = await videoTrack.getRotation();
    flip = await videoTrack.getFlip();
    originalDurationSec = await probeInput.computeDuration();
    isHdr = await videoTrack.hasHighDynamicRange();
    const colorSpace = await videoTrack.getColorSpace();

    try {
      const stats = await videoTrack.computePacketStats(120);
      if (Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 1) {
        inputFps = stats.averagePacketRate;
      }
    } catch {
      inputFps = 30;
    }

    const audioTrack = await probeInput.getPrimaryAudioTrack();
    const inputAudioCodec = audioTrack ? await audioTrack.getCodec() : null;
    hasAudio = Boolean(audioTrack && (await audioTrack.canDecode()));

    log(
      `Detectado: ${originalWidth}x${originalHeight}, rot=${rotation}°, ${originalDurationSec.toFixed(1)}s, ~${inputFps.toFixed(1)}fps, HDR=${isHdr} (${colorSpace.transfer ?? "sdr"}/${colorSpace.primaries ?? "?"}), video=${inputVideoCodec ?? "?"}, audio=${inputAudioCodec ?? "ninguno"}`,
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
  const needsDownscale =
    targetWidth < originalWidth || targetHeight < originalHeight;

  // Prefer High Profile (0x64) even on WebKit/iOS Safari (Mediabunny defaults to Baseline on WebKit)
  // Level 4.2 (0x2a) handles 1080p60; Level 4.0 (0x28) handles 1080p30; Level 3.1 (0x1f) handles 720p30
  const preferredHighCodec =
    outputFps > 35
      ? "avc1.64002a"
      : Math.max(targetWidth, targetHeight) > 1280
        ? "avc1.640028"
        : "avc1.64001f";

  let chosenFullCodecString: string | undefined;
  if (hwPref !== "prefer-software") {
    const highSupported = await canEncodeVideo("avc", {
      width: targetWidth,
      height: targetHeight,
      frameRate: outputFps,
      fullCodecString: preferredHighCodec,
      hardwareAcceleration: hwPref,
      quality: new Quality({
        bitrate: preset.videoBitrate,
        bitrateMode: "variable",
      }),
    });
    if (highSupported) {
      chosenFullCodecString = preferredHighCodec;
    }
  }

  const canAvc =
    Boolean(chosenFullCodecString) ||
    (await canEncodeVideo("avc", {
      width: targetWidth,
      height: targetHeight,
      hardwareAcceleration: hwPref,
      quality: new Quality({
        bitrate: preset.videoBitrate,
        bitrateMode: "variable",
      }),
    }));

  if (!canAvc) {
    throw new Error(
      `Este dispositivo/navegador no soporta codificación H.264 (AVC) con el modo "${hwPref}". Prueba cambiar el motor de codificación.`,
    );
  }

  const supportsQualityLatency = await canEncodeVideo("avc", {
    width: targetWidth,
    height: targetHeight,
    frameRate: outputFps,
    ...(chosenFullCodecString ? { fullCodecString: chosenFullCodecString } : {}),
    latencyMode: "quality",
    hardwareAcceleration: hwPref,
    quality: new Quality({
      bitrate: preset.videoBitrate,
      bitrateMode: "variable",
    }),
  });

  const shouldIncludeAudio =
    hasAudio &&
    !options.muteAudio &&
    (await canEncodeAudio("aac", {
      quality: new Quality({
        bitrate: preset.audioBitrate,
        bitrateMode: "variable",
      }),
    }));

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

  try {
    for (let index = 0; index < totalParts; index += 1) {
      if (options.signal?.aborted) {
        throw new Error("Optimización cancelada.");
      }

      const range = ranges[index];
      const segDuration = Math.max(0.5, range.end - range.start);
      const effectiveAudioBitrate = shouldIncludeAudio ? preset.audioBitrate : 0;
      let currentBitrate = computeAdaptiveVideoBitrate(
        preset.videoBitrate,
        effectiveAudioBitrate,
        segDuration,
      );

      const partNumber = index + 1;
      const stagePrefix =
        totalParts > 1 ? `Parte ${partNumber}/${totalParts}: ` : "";

      const MAX_WHATSAPP_SAFE_BYTES = 10.5 * 1024 * 1024;
      let finalBlob: Blob | null = null;

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        if (options.signal?.aborted) {
          throw new Error("Optimización cancelada.");
        }

        log(
          `${stagePrefix}Intento ${attempt}: ${targetWidth}x${targetHeight} @ ${outputFps}fps, bitrate=${Math.round(currentBitrate / 1000)} kbps, latency=${supportsQualityLatency ? "quality" : "default"}, hw=${hwPref}`,
        );

        options.onProgress?.(
          Math.round(8 + (index / totalParts) * 88),
          `${stagePrefix}${attempt > 1 ? "Ajustando peso bajo 10.5 MB..." : "Optimizando cuadros en H.264..."}`,
        );

        const input = new Input({
          source: new BlobSource(file),
          formats: ALL_FORMATS,
        });

        const target = new BufferTarget();
        const output = new Output({
          format: new Mp4OutputFormat({ fastStart: "in-memory" }),
          target,
        });

        const toneMapper = isHdr
          ? new HdrToneMapper(targetWidth, targetHeight, true)
          : null;
        let loggedFrameInfo = false;
        let loggedEncoderCfg = false;

        try {
          const videoTrack = await input.getPrimaryVideoTrack();
          if (!videoTrack) {
            throw new Error("No se encontró pista de video.");
          }

          const audioTrack = shouldIncludeAudio
            ? await input.getPrimaryAudioTrack()
            : null;

          const videoSource = new VideoSampleSource({
            codec: "avc",
            ...(chosenFullCodecString
              ? { fullCodecString: chosenFullCodecString }
              : {}),
            quality: new Quality({
              bitrate: currentBitrate,
              bitrateMode: "variable",
            }),
            keyFrameInterval: 2,
            hardwareAcceleration: hwPref,
            ...(supportsQualityLatency ? { latencyMode: "quality" as const } : {}),
            onEncoderConfig: (cfg) => {
              if (!loggedEncoderCfg) {
                loggedEncoderCfg = true;
                log(
                  `Encoder WebCodecs: ${cfg.codec}, ${cfg.width}x${cfg.height}, ${Math.round((cfg.bitrate ?? 0) / 1000)}kbps, mode=${cfg.bitrateMode ?? "?"}, latency=${cfg.latencyMode ?? "default"}, hw=${cfg.hardwareAcceleration ?? "default"}`,
                );
              }
            },
            ...(toneMapper
              ? {
                  transform: {
                    process: async (sample) => {
                      if (!loggedFrameInfo) {
                        loggedFrameInfo = true;
                        log(
                          `Primer cuadro HDR: format=${sample.format ?? "opaque"}, transfer=${sample.colorSpace.transfer ?? "?"}`,
                        );
                      }
                      return toneMapper.processSample(sample);
                    },
                  },
                }
              : needsDownscale
                ? {
                    transform: {
                      width: targetWidth,
                      height: targetHeight,
                      fit: "contain",
                    },
                  }
                : {}),
          });

          const bakeRotationInPixels = Boolean(toneMapper || needsDownscale);
          output.addVideoTrack(videoSource, {
            rotation: bakeRotationInPixels ? 0 : rotation,
            flip: bakeRotationInPixels ? false : flip,
            frameRate: outputFps,
          });

          let audioSource: AudioSampleSource | null = null;
          if (audioTrack) {
            audioSource = new AudioSampleSource({
              codec: "aac",
              quality: new Quality({
                bitrate: preset.audioBitrate,
                bitrateMode: "variable",
              }),
            });
            output.addAudioTrack(audioSource);
          }

          await output.start();

          const videoSink = new VideoSampleSink(videoTrack, {
            hardwareAcceleration: hwPref,
          });
          const audioSink = audioTrack ? new AudioSampleSink(audioTrack) : null;

          const pumpVideo = async () => {
            let lastSlot = -1;
            try {
              for await (const sample of videoSink.samples(
                range.start,
                range.end,
              )) {
                try {
                  if (options.signal?.aborted) {
                    throw new Error("Optimización cancelada.");
                  }
                  if (!loggedFrameInfo && !toneMapper) {
                    loggedFrameInfo = true;
                    log(
                      `Primer cuadro SDR: format=${sample.format ?? "opaque"}, coded=${sample.codedWidth}x${sample.codedHeight}`,
                    );
                  }

                  const rawRelTs = sample.timestamp - range.start;
                  if (rawRelTs + sample.duration <= 0) {
                    continue;
                  }

                  if (shouldCapFps) {
                    const slot = Math.max(
                      0,
                      Math.floor(rawRelTs * outputFps + 1e-4),
                    );
                    if (slot <= lastSlot) {
                      continue;
                    }
                    lastSlot = slot;
                    sample.setTimestamp(slot / outputFps);
                    sample.setDuration(1 / outputFps);
                  } else {
                    sample.setTimestamp(Math.max(0, rawRelTs));
                  }

                  await videoSource.add(sample);

                  const partProgress = Math.min(
                    1,
                    Math.max(0, (sample.timestamp + sample.duration) / segDuration),
                  );
                  const overall = 8 + ((index + partProgress) / totalParts) * 90;
                  options.onProgress?.(
                    Math.min(98, Math.round(overall)),
                    `${stagePrefix}Comprimiendo (${Math.round(partProgress * 100)}%)`,
                  );
                } finally {
                  sample.close();
                }
              }
            } finally {
              videoSource.close();
            }
          };

          const pumpAudio = async () => {
            if (!audioSink || !audioSource) return;
            try {
              for await (const aSample of audioSink.samples(
                range.start,
                range.end,
              )) {
                try {
                  if (options.signal?.aborted) {
                    throw new Error("Optimización cancelada.");
                  }
                  const sampleEnd = aSample.timestamp + aSample.duration;
                  if (sampleEnd <= range.start) {
                    continue;
                  }
                  if (aSample.timestamp < range.start) {
                    const skipSec = range.start - aSample.timestamp;
                    const startFrame = Math.min(
                      aSample.numberOfFrames - 1,
                      Math.max(0, Math.round(skipSec * aSample.sampleRate)),
                    );
                    const trimmed = aSample.trim(startFrame);
                    try {
                      trimmed.setTimestamp(0);
                      await audioSource.add(trimmed);
                    } finally {
                      trimmed.close();
                    }
                  } else {
                    aSample.setTimestamp(aSample.timestamp - range.start);
                    await audioSource.add(aSample);
                  }
                } finally {
                  aSample.close();
                }
              }
            } finally {
              audioSource.close();
            }
          };

          await Promise.all([pumpVideo(), pumpAudio()]);
          await output.finalize();

          if (!target.buffer) {
            throw new Error("El archivo MP4 resultante está vacío.");
          }

          const candidateBlob = new Blob([target.buffer], { type: "video/mp4" });
          finalBlob = candidateBlob;

          if (
            candidateBlob.size > MAX_WHATSAPP_SAFE_BYTES &&
            attempt === 1
          ) {
            const ratio = (8.8 * 1024 * 1024) / candidateBlob.size;
            currentBitrate = Math.max(700_000, Math.floor(currentBitrate * ratio));
            log(
              `${stagePrefix}Excedió 10.5 MB (${(candidateBlob.size / (1024 * 1024)).toFixed(2)} MB); reajustando a ${Math.round(currentBitrate / 1000)} kbps...`,
            );
            continue;
          }
          break;
        } catch (err) {
          await output.cancel().catch(() => {});
          throw err;
        } finally {
          toneMapper?.dispose();
          input.dispose();
        }
      }

      if (!finalBlob) {
        throw new Error("No se pudo generar el archivo MP4.");
      }

      const suffix = totalParts > 1 ? `-parte-${partNumber}de${totalParts}` : "";
      log(
        `${stagePrefix}Completada (${(finalBlob.size / (1024 * 1024)).toFixed(2)} MB)`,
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
  }

  options.onProgress?.(100, "Video optimizado y listo para WhatsApp");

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
