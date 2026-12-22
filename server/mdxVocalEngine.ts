import fs from 'fs';
import fsp from 'fs/promises';
import https from 'https';
import os from 'os';
import path from 'path';
import type * as OrtTypes from 'onnxruntime-node';

type OrtModule = typeof import('onnxruntime-node');
let ortModulePromise: Promise<OrtModule> | null = null;

async function getOrt(): Promise<OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-node').catch((err) => {
      ortModulePromise = null;
      throw err;
    });
  }
  return ortModulePromise;
}

export type MdxModelKey = 'kim_vocal_2' | 'kuielab_a_vocals';

export interface MdxModelSpec {
  key: MdxModelKey;
  displayName: string;
  fileName: string;
  url: string;
  nFft: number;
  hopLength: number;
  dimF: number;
  dimT: number;
  compensate: number;
  minBytes: number;
}

export const MDX_MODELS: Record<MdxModelKey, MdxModelSpec> = {
  kim_vocal_2: {
    key: 'kim_vocal_2',
    displayName: 'Kim Vocal 2 (MDX-Net Studio)',
    fileName: 'Kim_Vocal_2.onnx',
    url: 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx',
    nFft: 7680,
    hopLength: 1024,
    dimF: 3072,
    dimT: 256,
    compensate: 1.009,
    minBytes: 55 * 1024 * 1024,
  },
  kuielab_a_vocals: {
    key: 'kuielab_a_vocals',
    displayName: 'Kuielab A Vocals (MDX-Net Fast)',
    fileName: 'kuielab_a_vocals.onnx',
    url: 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/kuielab_a_vocals.onnx',
    nFft: 6144,
    hopLength: 1024,
    dimF: 2048,
    dimT: 512,
    compensate: 1.035,
    minBytes: 24 * 1024 * 1024,
  },
};

export const MDX_SAMPLE_RATE = 44100;

const MDX_MODELS_DIR = path.join(os.tmpdir(), 'khmerdub_mdx_models');
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
]);

const sessionCache = new Map<MdxModelKey, Promise<OrtTypes.InferenceSession>>();
const downloadCache = new Map<MdxModelKey, Promise<string>>();

function downloadFileFollowingRedirects(
  urlStr: string,
  destPath: string,
  maxRedirects = 6
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname)) {
      reject(new Error(`Blocked model download host: ${parsed.hostname}`));
      return;
    }

    const req = https.get(
      urlStr,
      {
        headers: {
          'User-Agent': 'KhmerDubStudioPro/2.0',
          Accept: 'application/octet-stream',
        },
        timeout: 60000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) {
            reject(new Error('Too many redirects while downloading MDX-Net model'));
            return;
          }
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          downloadFileFollowingRedirects(nextUrl, destPath, maxRedirects - 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`MDX-Net model download failed (HTTP ${status})`));
          return;
        }

        const out = fs.createWriteStream(destPath);
        res.pipe(out);
        out.on('finish', () => {
          out.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
        out.on('error', (err) => {
          res.destroy();
          reject(err);
        });
        res.on('error', (err) => {
          out.destroy();
          reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('MDX-Net model download timed out'));
    });
    req.on('error', reject);
  });
}

export async function ensureMdxModelFile(key: MdxModelKey): Promise<string> {
  const spec = MDX_MODELS[key];
  const modelPath = path.join(MDX_MODELS_DIR, spec.fileName);

  try {
    const st = await fsp.stat(modelPath);
    if (st.size >= spec.minBytes) {
      return modelPath;
    }
  } catch {
    // Needs download
  }

  const existing = downloadCache.get(key);
  if (existing) return existing;

  const p = (async () => {
    await fsp.mkdir(MDX_MODELS_DIR, { recursive: true });
    const tmpPath = `${modelPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await downloadFileFollowingRedirects(spec.url, tmpPath);
      const st = await fsp.stat(tmpPath);
      if (st.size < spec.minBytes) {
        throw new Error(`Downloaded ${spec.fileName} is incomplete (${st.size} bytes)`);
      }
      await fsp.rename(tmpPath, modelPath);
      return modelPath;
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    } finally {
      downloadCache.delete(key);
    }
  })();

  downloadCache.set(key, p);
  return p;
}

export async function getMdxSession(key: MdxModelKey): Promise<OrtTypes.InferenceSession> {
  const cached = sessionCache.get(key);
  if (cached) return cached;

  // Release any other cached MDX session first to keep container RAM well within limits
  for (const [otherKey, otherPromise] of Array.from(sessionCache.entries())) {
    if (otherKey !== key) {
      sessionCache.delete(otherKey);
      void otherPromise
        .then((s) => (s as unknown as { release?: () => Promise<void> }).release?.())
        .catch(() => {});
    }
  }

  const p = (async () => {
    const [ort, modelPath] = await Promise.all([getOrt(), ensureMdxModelFile(key)]);
    const cpus = os.cpus().length;
    const numThreads = cpus >= 4 ? 3 : Math.max(1, cpus);
    return ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      executionMode: 'sequential',
      intraOpNumThreads: numThreads,
      interOpNumThreads: 1,
      enableCpuMemArena: true,
      enableMemPattern: true,
    });
  })().catch((err) => {
    sessionCache.delete(key);
    throw err;
  });

  sessionCache.set(key, p);
  return p;
}

export function prewarmMdxModel(key: MdxModelKey = 'kim_vocal_2'): void {
  void ensureMdxModelFile(key).catch(() => {});
}

// ============================================================================
// Exact Mixed-Radix FFT Plan (Supports N = factor * 2^k, e.g. 7680=15*512, 6144=3*2048)
// ============================================================================
interface MixedRadixFftPlan {
  n: number;
  factor: number;
  p: number;
  bitRev: Uint32Array;
  rad2Cos: Float64Array;
  rad2Sin: Float64Array;
  // Twiddle W_N^{r * m} for r = 0..factor-1, m = 0..p-1
  twCos: Float64Array;
  twSin: Float64Array;
  // Small DFT matrix W_factor^{q * r} for q = 0..factor-1, r = 0..factor-1
  matCos: Float64Array;
  matSin: Float64Array;
  // Scratch buffers
  subRe: Float64Array;
  subIm: Float64Array;
  tRe: Float64Array;
  tIm: Float64Array;
  // Periodic Hann window
  hann: Float32Array;
}

const fftPlanCache = new Map<number, MixedRadixFftPlan>();

function getMixedRadixPlan(n: number): MixedRadixFftPlan {
  const existing = fftPlanCache.get(n);
  if (existing) return existing;

  let p = n;
  let factor = 1;
  while ((p & 1) === 0 && p > 1) {
    p >>= 1;
  }
  factor = p;
  p = n / factor;
  if ((p & (p - 1)) !== 0) {
    throw new Error(`Unsupported FFT size: ${n}`);
  }

  // Bit-reversal table for length p
  const logP = Math.round(Math.log2(p));
  const bitRev = new Uint32Array(p);
  for (let i = 0; i < p; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < logP; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }

  // Radix-2 twiddles for length p (forward: -2*pi*k/len)
  const rad2Cos = new Float64Array(p >> 1);
  const rad2Sin = new Float64Array(p >> 1);
  for (let k = 0; k < (p >> 1); k++) {
    const angle = (-2 * Math.PI * k) / p;
    rad2Cos[k] = Math.cos(angle);
    rad2Sin[k] = Math.sin(angle);
  }

  // Cross twiddles W_N^{r * m}
  const twCos = new Float64Array(factor * p);
  const twSin = new Float64Array(factor * p);
  for (let r = 0; r < factor; r++) {
    for (let m = 0; m < p; m++) {
      const angle = (-2 * Math.PI * r * m) / n;
      twCos[r * p + m] = Math.cos(angle);
      twSin[r * p + m] = Math.sin(angle);
    }
  }

  // Factor DFT matrix W_factor^{q * r}
  const matCos = new Float64Array(factor * factor);
  const matSin = new Float64Array(factor * factor);
  for (let q = 0; q < factor; q++) {
    for (let r = 0; r < factor; r++) {
      const angle = (-2 * Math.PI * q * r) / factor;
      matCos[q * factor + r] = Math.cos(angle);
      matSin[q * factor + r] = Math.sin(angle);
    }
  }

  // Periodic Hann window (matches torch.hann_window(n, periodic=True))
  const hann = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }

  const plan: MixedRadixFftPlan = {
    n,
    factor,
    p,
    bitRev,
    rad2Cos,
    rad2Sin,
    twCos,
    twSin,
    matCos,
    matSin,
    subRe: new Float64Array(n),
    subIm: new Float64Array(n),
    tRe: new Float64Array(factor),
    tIm: new Float64Array(factor),
    hann,
  };
  fftPlanCache.set(n, plan);
  return plan;
}

function radix2FftInPlace(
  re: Float64Array,
  im: Float64Array,
  offset: number,
  p: number,
  bitRev: Uint32Array,
  rad2Cos: Float64Array,
  rad2Sin: Float64Array
): void {
  for (let i = 0; i < p; i++) {
    const j = bitRev[i];
    if (i < j) {
      const ia = offset + i;
      const ja = offset + j;
      const tr = re[ia];
      re[ia] = re[ja];
      re[ja] = tr;
      const ti = im[ia];
      im[ia] = im[ja];
      im[ja] = ti;
    }
  }

  for (let size = 2; size <= p; size <<= 1) {
    const half = size >> 1;
    const step = p / size;
    for (let start = 0; start < p; start += size) {
      let twIdx = 0;
      for (let k = 0; k < half; k++) {
        const i1 = offset + start + k;
        const i2 = i1 + half;
        const wr = rad2Cos[twIdx];
        const wi = rad2Sin[twIdx];
        const xr = re[i2];
        const xi = im[i2];
        const tr = wr * xr - wi * xi;
        const ti = wr * xi + wi * xr;
        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
        twIdx += step;
      }
    }
  }
}

function mixedRadixFftForward(
  plan: MixedRadixFftPlan,
  inRe: Float64Array,
  inIm: Float64Array,
  outRe: Float64Array,
  outIm: Float64Array
): void {
  const { factor, p, bitRev, rad2Cos, rad2Sin, twCos, twSin, matCos, matSin, subRe, subIm, tRe, tIm } = plan;

  // 1. Deinterleave into `factor` sub-arrays of length `p` and run length-`p` FFT on each
  for (let r = 0; r < factor; r++) {
    const base = r * p;
    for (let m = 0; m < p; m++) {
      const idx = m * factor + r;
      subRe[base + m] = inRe[idx];
      subIm[base + m] = inIm[idx];
    }
    radix2FftInPlace(subRe, subIm, base, p, bitRev, rad2Cos, rad2Sin);
  }

  // 2. Combine across `factor` using twiddle W_N^{r*m} and length-`factor` DFT
  for (let m = 0; m < p; m++) {
    for (let r = 0; r < factor; r++) {
      const sIdx = r * p + m;
      const sr = subRe[sIdx];
      const si = subIm[sIdx];
      const wr = twCos[sIdx];
      const wi = twSin[sIdx];
      tRe[r] = wr * sr - wi * si;
      tIm[r] = wr * si + wi * sr;
    }
    for (let q = 0; q < factor; q++) {
      let sumRe = 0;
      let sumIm = 0;
      const row = q * factor;
      for (let r = 0; r < factor; r++) {
        const mr = matCos[row + r];
        const mi = matSin[row + r];
        const tr = tRe[r];
        const ti = tIm[r];
        sumRe += mr * tr - mi * ti;
        sumIm += mr * ti + mi * tr;
      }
      const k = q * p + m;
      outRe[k] = sumRe;
      outIm[k] = sumIm;
    }
  }
}

function reflectIndex(idx: number, len: number): number {
  if (len <= 1) return 0;
  let i = idx;
  while (i < 0 || i >= len) {
    if (i < 0) i = -i;
    if (i >= len) i = 2 * len - 2 - i;
  }
  return i;
}

/**
 * Exact PyTorch-compatible STFT -> [1, 4, dimF, dimT] tensor ([ReL, ImL, ReR, ImR]).
 */
function computeStereoStftTensor(
  left: Float32Array,
  right: Float32Array,
  spec: MdxModelSpec,
  plan: MixedRadixFftPlan,
  tensorOut: Float32Array,
  fftInRe: Float64Array,
  fftInIm: Float64Array,
  fftOutRe: Float64Array,
  fftOutIm: Float64Array
): void {
  const { nFft, hopLength, dimF, dimT } = spec;
  const pad = nFft >> 1;
  const hann = plan.hann;
  const len = left.length;
  const planeStride = dimF * dimT;

  for (let ch = 0; ch < 2; ch++) {
    const sig = ch === 0 ? left : right;
    const reBase = (ch * 2) * planeStride;
    const imBase = (ch * 2 + 1) * planeStride;

    for (let t = 0; t < dimT; t++) {
      const start = t * hopLength - pad;
      for (let i = 0; i < nFft; i++) {
        const idx = start + i;
        const sample = idx >= 0 && idx < len ? sig[idx] : sig[reflectIndex(idx, len)];
        fftInRe[i] = sample * hann[i];
        fftInIm[i] = 0;
      }
      mixedRadixFftForward(plan, fftInRe, fftInIm, fftOutRe, fftOutIm);
      for (let f = 0; f < dimF; f++) {
        const outIdx = f * dimT + t;
        tensorOut[reBase + outIdx] = fftOutRe[f];
        tensorOut[imBase + outIdx] = fftOutIm[f];
      }
    }
  }
}

const colaWinSqCache = new Map<string, Float64Array>();

function getColaWinSq(spec: MdxModelSpec, hann: Float32Array): Float64Array {
  const cacheKey = `${spec.nFft}:${spec.hopLength}:${spec.dimT}`;
  const existing = colaWinSqCache.get(cacheKey);
  if (existing) return existing;

  const chunkSize = spec.hopLength * (spec.dimT - 1);
  const fullLen = chunkSize + spec.nFft;
  const winSq = new Float64Array(fullLen);
  for (let t = 0; t < spec.dimT; t++) {
    const frameStart = t * spec.hopLength;
    for (let i = 0; i < spec.nFft; i++) {
      const w = hann[i];
      winSq[frameStart + i] += w * w;
    }
  }
  colaWinSqCache.set(cacheKey, winSq);
  return winSq;
}

/**
 * Exact PyTorch-compatible iSTFT from [1, 4, dimF, dimT] tensor -> stereo Float32Arrays of length chunkSize.
 */
function computeStereoIstftFromTensor(
  tensorData: Float32Array,
  spec: MdxModelSpec,
  plan: MixedRadixFftPlan,
  outLeft: Float32Array,
  outRight: Float32Array,
  fftInRe: Float64Array,
  fftInIm: Float64Array,
  fftOutRe: Float64Array,
  fftOutIm: Float64Array,
  olaScratch: Float64Array,
  winSq: Float64Array
): void {
  const { nFft, hopLength, dimF, dimT } = spec;
  const pad = nFft >> 1;
  const hann = plan.hann;
  const chunkSize = outLeft.length;
  const planeStride = dimF * dimT;
  const invN = 1 / nFft;

  for (let ch = 0; ch < 2; ch++) {
    olaScratch.fill(0);
    const reBase = (ch * 2) * planeStride;
    const imBase = (ch * 2 + 1) * planeStride;

    for (let t = 0; t < dimT; t++) {
      // Conjugate of Hermitian spectrum -> forward FFT -> real part / N = exact IFFT!
      fftInRe.fill(0);
      fftInIm.fill(0);

      // DC bin (f = 0)
      fftInRe[0] = tensorData[reBase + t];
      fftInIm[0] = -tensorData[imBase + t];

      // Positive frequencies f = 1..dimF-1 and mirror conjugate f = nFft - f
      const maxF = Math.min(dimF, pad);
      for (let f = 1; f < maxF; f++) {
        const idx = f * dimT + t;
        const re = tensorData[reBase + idx];
        const im = tensorData[imBase + idx];
        // conj(X[f]) = re - i*im
        fftInRe[f] = re;
        fftInIm[f] = -im;
        // conj(X[N - f]) = conj(conj(X[f])) = X[f] = re + i*im
        const mirror = nFft - f;
        fftInRe[mirror] = re;
        fftInIm[mirror] = im;
      }

      mixedRadixFftForward(plan, fftInRe, fftInIm, fftOutRe, fftOutIm);

      const frameStart = t * hopLength;
      for (let i = 0; i < nFft; i++) {
        olaScratch[frameStart + i] += fftOutRe[i] * invN * hann[i];
      }
    }

    const target = ch === 0 ? outLeft : outRight;
    for (let i = 0; i < chunkSize; i++) {
      const denom = winSq[pad + i];
      target[i] = denom > 1e-8 ? olaScratch[pad + i] / denom : 0;
    }
  }
}

export interface MdxSeparationResult {
  modelDisplayName: string;
  totalFrames: number;
  chunksProcessed: number;
}

/**
 * Runs genuine UVR5 MDX-Net ONNX neural vocal separation on an interleaved 44.1kHz stereo f32le PCM file,
 * writing 44.1kHz stereo f32le isolated vocals and exact residual instrumental BGM.
 */
export async function runMdxNetSeparation(opts: {
  inputF32Path: string;
  vocalsF32Path: string;
  bgmF32Path: string;
  modelKey: MdxModelKey;
  isCancelled?: () => boolean;
  onProgress?: (
    doneChunks: number,
    totalChunks: number,
    stage: 'downloading' | 'loading' | 'inferring'
  ) => void;
}): Promise<MdxSeparationResult> {
  const { inputF32Path, vocalsF32Path, bgmF32Path, modelKey, isCancelled, onProgress } = opts;
  const spec = MDX_MODELS[modelKey];
  const plan = getMixedRadixPlan(spec.nFft);

  onProgress?.(0, 1, 'downloading');
  await ensureMdxModelFile(modelKey);
  if (isCancelled?.()) throw new Error('Vocal separation cancelled');

  onProgress?.(0, 1, 'loading');
  const [ort, session] = await Promise.all([getOrt(), getMdxSession(modelKey)]);
  if (isCancelled?.()) throw new Error('Vocal separation cancelled');

  const inputBuf = await fsp.readFile(inputF32Path);
  const totalFrames = Math.floor(inputBuf.length / 8); // 2 channels * 4 bytes float32
  if (totalFrames <= 0) {
    throw new Error('Empty audio input for MDX-Net vocal separation');
  }

  // Deinterleave stereo input
  const origL = new Float32Array(totalFrames);
  const origR = new Float32Array(totalFrames);
  const view = new Float32Array(inputBuf.buffer, inputBuf.byteOffset, totalFrames * 2);
  for (let i = 0; i < totalFrames; i++) {
    origL[i] = view[i * 2];
    origR[i] = view[i * 2 + 1];
  }

  const trim = spec.nFft >> 1;
  const chunkSize = spec.hopLength * (spec.dimT - 1);
  const genSize = chunkSize - 2 * trim;
  const totalChunks = Math.max(1, Math.ceil(totalFrames / genSize));

  // Build padded input buffers: [trim zeros | original | trailing zeros]
  const paddedLen = trim + totalChunks * genSize + trim;
  const padL = new Float32Array(paddedLen);
  const padR = new Float32Array(paddedLen);
  padL.set(origL, trim);
  padR.set(origR, trim);

  const vocL = new Float32Array(totalFrames);
  const vocR = new Float32Array(totalFrames);

  // Reusable per-chunk buffers
  const chunkInL = new Float32Array(chunkSize);
  const chunkInR = new Float32Array(chunkSize);
  const chunkOutL = new Float32Array(chunkSize);
  const chunkOutR = new Float32Array(chunkSize);
  const tensorBuf = new Float32Array(4 * spec.dimF * spec.dimT);
  const fftInRe = new Float64Array(spec.nFft);
  const fftInIm = new Float64Array(spec.nFft);
  const fftOutRe = new Float64Array(spec.nFft);
  const fftOutIm = new Float64Array(spec.nFft);
  const olaScratch = new Float64Array(chunkSize + spec.nFft);
  const winSq = getColaWinSq(spec, plan.hann);

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  onProgress?.(0, totalChunks, 'inferring');

  for (let c = 0; c < totalChunks; c++) {
    if (isCancelled?.()) {
      throw new Error('Vocal separation cancelled');
    }

    const pos = c * genSize;
    chunkInL.set(padL.subarray(pos, pos + chunkSize));
    chunkInR.set(padR.subarray(pos, pos + chunkSize));

    computeStereoStftTensor(
      chunkInL,
      chunkInR,
      spec,
      plan,
      tensorBuf,
      fftInRe,
      fftInIm,
      fftOutRe,
      fftOutIm
    );

    const inputTensor = new ort.Tensor('float32', tensorBuf, [1, 4, spec.dimF, spec.dimT]);
    const outputs = await session.run({ [inputName]: inputTensor });
    const outData = outputs[outputName].data as Float32Array;

    computeStereoIstftFromTensor(
      outData,
      spec,
      plan,
      chunkOutL,
      chunkOutR,
      fftInRe,
      fftInIm,
      fftOutRe,
      fftOutIm,
      olaScratch,
      winSq
    );

    const writeLen = Math.min(genSize, totalFrames - pos);
    const comp = spec.compensate;
    for (let i = 0; i < writeLen; i++) {
      const vl = chunkOutL[trim + i] * comp;
      const vr = chunkOutR[trim + i] * comp;
      vocL[pos + i] = Math.max(-1, Math.min(1, vl));
      vocR[pos + i] = Math.max(-1, Math.min(1, vr));
    }

    onProgress?.(c + 1, totalChunks, 'inferring');
    // Yield event loop cleanly so Express HTTP status & health checks stay ultra-responsive
    await new Promise<void>((r) => setImmediate(r));
  }

  // Write interleaved 44.1kHz stereo vocals.f32 and exact residual bgm.f32
  const vocInterleaved = new Float32Array(totalFrames * 2);
  const bgmInterleaved = new Float32Array(totalFrames * 2);
  for (let i = 0; i < totalFrames; i++) {
    const vl = vocL[i];
    const vr = vocR[i];
    vocInterleaved[i * 2] = vl;
    vocInterleaved[i * 2 + 1] = vr;
    bgmInterleaved[i * 2] = Math.max(-1, Math.min(1, origL[i] - vl));
    bgmInterleaved[i * 2 + 1] = Math.max(-1, Math.min(1, origR[i] - vr));
  }

  await Promise.all([
    fsp.writeFile(
      vocalsF32Path,
      Buffer.from(vocInterleaved.buffer, vocInterleaved.byteOffset, vocInterleaved.byteLength)
    ),
    fsp.writeFile(
      bgmF32Path,
      Buffer.from(bgmInterleaved.buffer, bgmInterleaved.byteOffset, bgmInterleaved.byteLength)
    ),
  ]);

  return {
    modelDisplayName: spec.displayName,
    totalFrames,
    chunksProcessed: totalChunks,
  };
}
