import { VideoSample } from "mediabunny";

type YuvMode = 0 | 1 | 2; // 0 = NV12, 1 = I420 (8-bit), 2 = I420P10 / I420P12 (16-bit LE)

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uPlane0;
uniform sampler2D uPlane1;
uniform sampler2D uPlane2;

uniform int uYuvMode;       // 0=NV12, 1=I420, 2=I420P10/P12
uniform int uTransfer;      // 0=srgb/709, 1=hlg, 2=pq
uniform int uIsBt2020;      // 1=BT.2020, 0=BT.709
uniform int uFullRange;     // 1=full, 0=limited
uniform float uMaxSample;   // 255.0, 1023.0, or 4095.0

float read10Bit(sampler2D tex, vec2 uv) {
  vec2 rg = texture(tex, uv).rg * 255.0;
  float raw = rg.g * 256.0 + rg.r;
  return clamp(raw / uMaxSample, 0.0, 1.0);
}

vec3 hlgInverseOetf(vec3 e) {
  const float a = 0.17883277;
  const float b = 1.0 - 4.0 * a;
  const float c = 0.5 - a * log(4.0 * a);
  vec3 low = (e * e) / 3.0;
  vec3 high = (exp((e - c) / a) + b) / 12.0;
  return mix(low, high, step(vec3(0.5), e));
}

vec3 pqInverseEotf(vec3 e) {
  const float m1 = 0.1593017578125;
  const float m2 = 78.84375;
  const float c1 = 0.8359375;
  const float c2 = 18.8515625;
  const float c3 = 18.6875;
  vec3 ep = pow(max(e, vec3(0.0)), vec3(1.0 / m2));
  vec3 num = max(ep - c1, vec3(0.0));
  vec3 den = max(c2 - c3 * ep, vec3(1e-6));
  vec3 lin = pow(num / den, vec3(1.0 / m1));
  // 10000 nits peak normalized to 203 nits SDR reference diffuse white
  return lin * (10000.0 / 203.0);
}

vec3 srgbEncode(vec3 lin) {
  vec3 clamped = clamp(lin, 0.0, 1.0);
  vec3 low = clamped * 12.92;
  vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
  return mix(low, high, step(vec3(0.0031308), clamped));
}

void main() {
  float y = 0.0;
  float u = 0.5;
  float v = 0.5;

  if (uYuvMode == 0) {
    y = texture(uPlane0, vUv).r;
    vec2 uv = texture(uPlane1, vUv).rg;
    u = uv.r;
    v = uv.g;
  } else if (uYuvMode == 1) {
    y = texture(uPlane0, vUv).r;
    u = texture(uPlane1, vUv).r;
    v = texture(uPlane2, vUv).r;
  } else {
    y = read10Bit(uPlane0, vUv);
    u = read10Bit(uPlane1, vUv);
    v = read10Bit(uPlane2, vUv);
  }

  if (uFullRange == 0) {
    // ITU-R limited range scaling
    float yMin = 16.0 / 255.0;
    float yScale = 255.0 / 219.0;
    float cScale = 255.0 / 224.0;
    if (uYuvMode == 2) {
      float factor = (uMaxSample + 1.0) / 256.0;
      yMin = (16.0 * factor) / uMaxSample;
      yScale = uMaxSample / (219.0 * factor);
      cScale = uMaxSample / (224.0 * factor);
    }
    y = (y - yMin) * yScale;
    u = (u - 0.5) * cScale;
    v = (v - 0.5) * cScale;
  } else {
    u = u - 0.5;
    v = v - 0.5;
  }

  float kr = uIsBt2020 == 1 ? 0.2627 : 0.2126;
  float kb = uIsBt2020 == 1 ? 0.0593 : 0.0722;
  float kg = 1.0 - kr - kb;

  float rPrime = y + (2.0 - 2.0 * kr) * v;
  float bPrime = y + (2.0 - 2.0 * kb) * u;
  float gPrime = y - (2.0 * kb * (1.0 - kb) / kg) * u - (2.0 * kr * (1.0 - kr) / kg) * v;

  vec3 rgbPrime = clamp(vec3(rPrime, gPrime, bPrime), 0.0, 1.0);

  if (uTransfer == 0) {
    outColor = vec4(rgbPrime, 1.0);
    return;
  }

  vec3 linearRgb;
  if (uTransfer == 1) {
    // HLG OETF^-1 + SDR system OOTF
    vec3 scene = hlgInverseOetf(rgbPrime);
    float ys = max(dot(scene, vec3(0.2627, 0.6780, 0.0593)), 1e-6);
    linearRgb = scene * pow(ys, 0.16) * 2.15;
  } else {
    linearRgb = pqInverseEotf(rgbPrime);
  }

  if (uIsBt2020 == 1) {
    // Linear BT.2020 -> Linear BT.709 (column-major in GLSL)
    const mat3 BT2020_TO_BT709 = mat3(
       1.6604910, -0.1245505, -0.0181508,
      -0.5876411,  1.1328999, -0.1005789,
      -0.0728499, -0.0083494,  1.1187297
    );
    linearRgb = max(BT2020_TO_BT709 * linearRgb, vec3(0.0));
  }

  // Luminance-preserving extended Reinhard tone-mapping to preserve saturation
  float lum = dot(linearRgb, vec3(0.2126, 0.7152, 0.0722));
  if (lum > 1e-6) {
    const float peak = 2.8;
    float mappedLum = (lum * (1.0 + lum / (peak * peak))) / (1.0 + lum);
    linearRgb *= mappedLum / lum;
  }

  outColor = vec4(srgbEncode(linearRgb), 1.0);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("No se pudo crear shader WebGL2.");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || "error de compilación";
    gl.deleteShader(shader);
    throw new Error(`Shader WebGL2 inválido: ${info}`);
  }
  return shader;
}

function buildQuadTexCoords(
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  rotation: number,
  flip: boolean,
): Float32Array {
  // Corners corresponding to screen positions: TL, TR, BL, BR
  let tl: [number, number] = [u0, v0];
  let tr: [number, number] = [u1, v0];
  let bl: [number, number] = [u0, v1];
  let br: [number, number] = [u1, v1];

  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 90) {
    [tl, tr, br, bl] = [bl, tl, tr, br];
  } else if (rot === 180) {
    [tl, tr, br, bl] = [br, bl, tl, tr];
  } else if (rot === 270) {
    [tl, tr, br, bl] = [tr, br, bl, tl];
  }

  if (flip) {
    [tl, tr] = [tr, tl];
    [bl, br] = [br, bl];
  }

  return new Float32Array([
    tl[0], tl[1],
    tr[0], tr[1],
    bl[0], bl[1],
    br[0], br[1],
  ]);
}

export class HdrToneMapper {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly program: WebGLProgram | null = null;
  private readonly posBuffer: WebGLBuffer | null = null;
  private readonly uvBuffer: WebGLBuffer | null = null;
  private readonly textures: WebGLTexture[] = [];
  private readonly fallbackCanvas: HTMLCanvasElement;
  private readonly fallbackCtx: CanvasRenderingContext2D | null;
  private copyBuffer: Uint8Array | null = null;
  private readonly targetWidth: number;
  private readonly targetHeight: number;
  private readonly bakeTransform: boolean;

  constructor(
    targetWidth: number,
    targetHeight: number,
    bakeTransform = false,
  ) {
    this.targetWidth = targetWidth;
    this.targetHeight = targetHeight;
    this.bakeTransform = bakeTransform;

    this.canvas = document.createElement("canvas");
    this.canvas.width = targetWidth;
    this.canvas.height = targetHeight;

    this.fallbackCanvas = document.createElement("canvas");
    this.fallbackCanvas.width = targetWidth;
    this.fallbackCanvas.height = targetHeight;
    this.fallbackCtx = this.fallbackCanvas.getContext("2d", { alpha: false });

    const gl = this.canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });

    if (!gl) {
      this.gl = null;
      return;
    }

    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error("No se pudo crear programa WebGL2.");
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || "Error al enlazar WebGL2.");
    }
    this.program = program;

    const posLoc = gl.getAttribLocation(program, "aPos");
    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.posBuffer = posBuf;

    const uvBuf = gl.createBuffer();
    this.uvBuffer = uvBuf;

    for (let i = 0; i < 3; i += 1) {
      const tex = gl.createTexture();
      if (!tex) throw new Error("No se pudo crear textura WebGL2.");
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.push(tex);
    }

    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "uPlane0"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "uPlane1"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "uPlane2"), 2);
  }

  private uploadPlane(
    unit: number,
    internalFormat: number,
    width: number,
    height: number,
    format: number,
    data: Uint8Array,
    rowLengthPixels: number,
    linear: boolean,
  ): void {
    const gl = this.gl;
    if (!gl) return;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]);
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rowLengthPixels);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internalFormat,
      width,
      height,
      0,
      format,
      gl.UNSIGNED_BYTE,
      data,
    );
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  }

  async processSample(sample: VideoSample): Promise<VideoSample> {
    const frame = sample.toVideoFrame();
    try {
      const format: string | null = frame.format;
      const canUseWebGl =
        Boolean(this.gl && this.program) &&
        (format === "NV12" ||
          format === "I420" ||
          format === "I420P10" ||
          format === "I420P12");

      if (canUseWebGl && this.gl && this.program) {
        const gl = this.gl;
        const size = frame.allocationSize();
        if (!this.copyBuffer || this.copyBuffer.byteLength < size) {
          this.copyBuffer = new Uint8Array(size);
        }
        const buf = this.copyBuffer.subarray(0, size);
        const layout = await frame.copyTo(buf);

        const codedW = frame.codedWidth;
        const codedH = frame.codedHeight;
        const halfW = Math.ceil(codedW / 2);
        const halfH = Math.ceil(codedH / 2);

        let mode: YuvMode = 0;
        let maxSample = 255;

        if (format === "NV12") {
          mode = 0;
          this.uploadPlane(
            0,
            gl.R8,
            codedW,
            codedH,
            gl.RED,
            buf.subarray(layout[0].offset),
            layout[0].stride,
            true,
          );
          this.uploadPlane(
            1,
            gl.RG8,
            halfW,
            halfH,
            gl.RG,
            buf.subarray(layout[1].offset),
            Math.floor(layout[1].stride / 2),
            true,
          );
        } else if (format === "I420") {
          mode = 1;
          this.uploadPlane(
            0,
            gl.R8,
            codedW,
            codedH,
            gl.RED,
            buf.subarray(layout[0].offset),
            layout[0].stride,
            true,
          );
          this.uploadPlane(
            1,
            gl.R8,
            halfW,
            halfH,
            gl.RED,
            buf.subarray(layout[1].offset),
            layout[1].stride,
            true,
          );
          this.uploadPlane(
            2,
            gl.R8,
            halfW,
            halfH,
            gl.RED,
            buf.subarray(layout[2].offset),
            layout[2].stride,
            true,
          );
        } else {
          // I420P10 or I420P12 (2 bytes per sample, LSB-aligned little-endian)
          mode = 2;
          maxSample = format === "I420P12" ? 4095 : 1023;
          this.uploadPlane(
            0,
            gl.RG8,
            codedW,
            codedH,
            gl.RG,
            buf.subarray(layout[0].offset),
            Math.floor(layout[0].stride / 2),
            false,
          );
          this.uploadPlane(
            1,
            gl.RG8,
            halfW,
            halfH,
            gl.RG,
            buf.subarray(layout[1].offset),
            Math.floor(layout[1].stride / 2),
            false,
          );
          this.uploadPlane(
            2,
            gl.RG8,
            halfW,
            halfH,
            gl.RG,
            buf.subarray(layout[2].offset),
            Math.floor(layout[2].stride / 2),
            false,
          );
        }

        const vr = frame.visibleRect;
        const u0 = vr ? vr.x / codedW : 0;
        const v0 = vr ? vr.y / codedH : 0;
        const u1 = vr ? (vr.x + vr.width) / codedW : 1;
        const v1 = vr ? (vr.y + vr.height) / codedH : 1;

        const uvs = buildQuadTexCoords(
          u0,
          v0,
          u1,
          v1,
          this.bakeTransform ? sample.rotation : 0,
          this.bakeTransform ? sample.flip : false,
        );
        const uvLoc = gl.getAttribLocation(this.program, "aUv");
        gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(uvLoc);
        gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);

        const cs = sample.colorSpace;
        const transfer: string | null = cs.transfer;
        const primaries: string | null = cs.primaries;
        const matrix: string | null = cs.matrix;
        const transferCode =
          transfer === "hlg" || transfer === "arib-std-b67"
            ? 1
            : transfer === "pq" || transfer === "smpte2084"
              ? 2
              : 0;
        const isBt2020 =
          primaries === "bt2020" ||
          matrix === "bt2020-ncl" ||
          matrix === "bt2020-cl"
            ? 1
            : 0;
        const fullRange = cs.fullRange ? 1 : 0;

        gl.useProgram(this.program);
        gl.uniform1i(gl.getUniformLocation(this.program, "uYuvMode"), mode);
        gl.uniform1i(gl.getUniformLocation(this.program, "uTransfer"), transferCode);
        gl.uniform1i(gl.getUniformLocation(this.program, "uIsBt2020"), isBt2020);
        gl.uniform1i(gl.getUniformLocation(this.program, "uFullRange"), fullRange);
        gl.uniform1f(gl.getUniformLocation(this.program, "uMaxSample"), maxSample);

        gl.viewport(0, 0, this.targetWidth, this.targetHeight);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        return new VideoSample(this.canvas, {
          timestamp: sample.timestamp,
          duration: sample.duration,
          rotation: 0,
          flip: false,
        });
      }

      // Fallback 2D canvas if format is opaque/RGBA
      if (this.fallbackCtx) {
        this.fallbackCtx.fillStyle = "#000000";
        this.fallbackCtx.fillRect(0, 0, this.targetWidth, this.targetHeight);
        sample.drawWithFit(this.fallbackCtx, { fit: "contain" });
        return new VideoSample(this.fallbackCanvas, {
          timestamp: sample.timestamp,
          duration: sample.duration,
          rotation: 0,
          flip: false,
        });
      }

      return sample.clone();
    } finally {
      frame.close();
    }
  }

  dispose(): void {
    const gl = this.gl;
    if (!gl) return;
    for (const tex of this.textures) {
      gl.deleteTexture(tex);
    }
    if (this.posBuffer) gl.deleteBuffer(this.posBuffer);
    if (this.uvBuffer) gl.deleteBuffer(this.uvBuffer);
    if (this.program) gl.deleteProgram(this.program);
    this.copyBuffer = null;
  }
}
