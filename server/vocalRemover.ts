import express from 'express';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import {
  MDX_SAMPLE_RATE,
  prewarmMdxModel,
  runMdxNetSeparation,
  type MdxModelKey,
} from './mdxVocalEngine.ts';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const VOCAL_JOBS_ROOT = path.join(os.tmpdir(), 'khmerdub_vocal_jobs_v1');
const VOCAL_BIN_DIR = path.join(os.tmpdir(), 'khmerdub_vocal_bin_v2');
const VOCAL_BIN_PATH = path.join(VOCAL_BIN_DIR, 'vocal_separator');
const MODEL_HEAVY_MUSIC = path.resolve(PROJECT_ROOT, 'scripts', 'models', 'speech_heavy_music.rnnn');
const MODEL_BROADBAND = path.resolve(PROJECT_ROOT, 'scripts', 'models', 'speech_broadband.rnnn');
const PIPELINE_SR = 48000;

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB streaming support
const MAX_SINGLE_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB max per chunk (safely under Cloud Run 32 MB limit)
const RECOMMENDED_CHUNK_BYTES = 6 * 1024 * 1024; // 6 MB parallel chunk size
const JOB_TTL_MS = 45 * 60 * 1000;
const MAX_CONCURRENT_VOCAL_JOBS = 2;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

type VocalStrength = 'soft' | 'balanced' | 'strong' | 'stage_bgm' | 'stage_bgm_ai';

interface VocalJob {
  id: string;
  dir: string;
  inputPath: string;
  vocalsPath: string;
  bgmPath: string;
  originalAudioPath: string;
  sourceName: string;
  strength: VocalStrength;
  status: 'uploading' | 'processing' | 'done' | 'error' | 'cancelled';
  phase: 'uploading' | 'extracting' | 'separating' | 'enhancing' | 'done' | 'error' | 'cancelled';
  percent: number;
  detailLabel?: string;
  durationSec: number;
  expectedSizeBytes: number;
  receivedBytes: number;
  vocalsSizeBytes: number;
  bgmSizeBytes: number;
  vocalsPeaks: number[];
  bgmPeaks: number[];
  error?: string;
  createdAt: number;
  finishedAt?: number;
  activeProcs: Set<ChildProcess>;
}

const vocalJobs = new Map<string, VocalJob>();
let compilePromise: Promise<string> | null = null;

function resolveConfinedPath(baseDir: string, filename: string): string {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, filename);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error('Invalid file path');
  }
  return resolved;
}

async function ensureVocalSeparatorBinary(): Promise<string> {
  if (compilePromise) return compilePromise;
  compilePromise = (async () => {
    await fsp.mkdir(VOCAL_BIN_DIR, { recursive: true });
    const srcPath = path.resolve(PROJECT_ROOT, 'scripts', 'vocal_separator.c');
    let needsBuild = true;
    try {
      const [binStat, srcStat] = await Promise.all([fsp.stat(VOCAL_BIN_PATH), fsp.stat(srcPath)]);
      if (binStat.size > 4096 && binStat.mtimeMs >= srcStat.mtimeMs) {
        needsBuild = false;
      }
    } catch {
      needsBuild = true;
    }
    if (needsBuild) {
      await execFileAsync('gcc', ['-O3', '-ffast-math', srcPath, '-lm', '-o', VOCAL_BIN_PATH], {
        timeout: 30000,
      });
    }
    return VOCAL_BIN_PATH;
  })().catch((err) => {
    compilePromise = null;
    throw err;
  });
  return compilePromise;
}

async function probeAudioDuration(filePath: string): Promise<{ durationSec: number; hasAudio: boolean }> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 15000 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; duration?: string }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const dur = Number(aStream?.duration || parsed.format?.duration || 0);
    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : 0,
      hasAudio: Boolean(aStream),
    };
  } catch {
    return { durationSec: 0, hasAudio: false };
  }
}

async function computePeaksFromF32(f32Path: string, channels: number, bars = 64): Promise<number[]> {
  try {
    const stat = await fsp.stat(f32Path);
    const totalFloats = Math.floor(stat.size / 4);
    const totalFrames = Math.floor(totalFloats / channels);
    if (totalFrames < bars) {
      return Array.from({ length: bars }, () => 0.15);
    }

    const fh = await fsp.open(f32Path, 'r');
    const peaks: number[] = [];
    const sampleChunkBytes = Math.min(16384, Math.max(4 * channels * 64, Math.floor(stat.size / bars)));
    const buf = Buffer.allocUnsafe(sampleChunkBytes);

    try {
      for (let i = 0; i < bars; i++) {
        const startFrame = Math.floor((i / bars) * totalFrames);
        const byteOffset = startFrame * channels * 4;
        const { bytesRead } = await fh.read(buf, 0, buf.length, byteOffset);
        const floatCount = Math.floor(bytesRead / 4);
        let sumSq = 0;
        const step = Math.max(1, Math.floor(floatCount / 256));
        let count = 0;
        for (let k = 0; k < floatCount; k += step) {
          const val = buf.readFloatLE(k * 4);
          sumSq += val * val;
          count++;
        }
        const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
        peaks.push(rms);
      }
    } finally {
      await fh.close();
    }

    const maxPeak = Math.max(0.001, ...peaks);
    return peaks.map((p) => Number(Math.max(0.05, Math.min(1, p / maxPeak)).toFixed(3)));
  } catch {
    return Array.from({ length: bars }, () => 0.25);
  }
}

async function computePeaksFromAudioFile(audioPath: string, bars = 64): Promise<number[]> {
  try {
    const rawPcm = await new Promise<Buffer>((resolve, reject) => {
      const p = spawn(
        'ffmpeg',
        ['-v', 'error', '-i', audioPath, '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1'],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const chunks: Buffer[] = [];
      let total = 0;
      p.stdout.on('data', (c: Buffer) => {
        // Cap peak analysis buffer at 48 MB (~25 min @ 8kHz mono)
        if (total < 48 * 1024 * 1024) {
          chunks.push(c);
          total += c.length;
        }
      });
      p.on('error', reject);
      p.on('close', () => resolve(Buffer.concat(chunks, total)));
    });

    const totalFloats = Math.floor(rawPcm.length / 4);
    if (totalFloats < bars) {
      return Array.from({ length: bars }, () => 0.08);
    }

    const peaks: number[] = [];
    const blockSize = Math.max(1, Math.floor(totalFloats / bars));
    const step = Math.max(1, Math.floor(blockSize / 128));
    for (let i = 0; i < bars; i++) {
      const start = i * blockSize;
      const end = Math.min(totalFloats, start + blockSize);
      let sumSq = 0;
      let count = 0;
      for (let k = start; k < end; k += step) {
        const val = rawPcm.readFloatLE(k * 4);
        sumSq += val * val;
        count++;
      }
      peaks.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
    }

    const maxPeak = Math.max(0.002, ...peaks);
    return peaks.map((p) => Number(Math.max(0.04, Math.min(1, p / maxPeak)).toFixed(3)));
  } catch {
    return Array.from({ length: bars }, () => 0.2);
  }
}

function escapeFfmpegFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:');
}

function buildNeuralVocalFilterChain(strength: VocalStrength): string {
  const hasHeavyModel = fs.existsSync(MODEL_HEAVY_MUSIC);
  const hasBroadbandModel = fs.existsSync(MODEL_BROADBAND);
  const heavyEsc = escapeFfmpegFilterPath(MODEL_HEAVY_MUSIC);
  const broadEsc = escapeFfmpegFilterPath(MODEL_BROADBAND);

  if (strength === 'soft') {
    const chain: string[] = ['highpass=f=85:poles=2'];
    if (hasHeavyModel) chain.push(`arnndn=m=${heavyEsc}:mix=0.82`);
    chain.push(
      'afftdn=nr=7:nf=-46:tn=1',
      'equalizer=f=230:t=q:w=1.2:g=1.0',
      'equalizer=f=2500:t=q:w=1.1:g=1.8',
      'lowpass=f=8200:poles=2',
      'compand=attacks=0.015:decays=0.22:points=-80/-80|-42/-42|-24/-15|-8/-5|0/-1.5:soft-knee=4:gain=2.0',
      'alimiter=limit=0.95'
    );
    return chain.join(',');
  }

  if (strength === 'balanced') {
    const chain: string[] = ['highpass=f=100:poles=2'];
    if (hasHeavyModel) chain.push(`arnndn=m=${heavyEsc}:mix=1`);
    chain.push(
      'afftdn=nr=9:nf=-44:tn=1',
      'equalizer=f=220:t=q:w=1.2:g=1.3',
      'equalizer=f=2450:t=q:w=1.1:g=2.3',
      'equalizer=f=3900:t=q:w=1.3:g=1.4',
      'lowpass=f=7400:poles=2',
      'agate=threshold=0.010:ratio=6000:attack=7:release=190:range=0.00005:knee=2.5',
      'compand=attacks=0.014:decays=0.22:points=-80/-80|-40/-40|-24/-14|-8/-5|0/-1.5:soft-knee=4:gain=2.2',
      'alimiter=limit=0.95'
    );
    return chain.join(',');
  }

  // "strong" (DEFAULT): Zero-music pure human speech isolation with Dual-Pass Neural GRU Cascade + Zero-Leak Gate
  const chain: string[] = ['highpass=f=115:poles=2'];
  if (hasHeavyModel) chain.push(`arnndn=m=${heavyEsc}:mix=1`);
  if (hasBroadbandModel) chain.push(`arnndn=m=${broadEsc}:mix=1`);
  chain.push(
    'highpass=f=115:poles=2',
    'afftdn=nr=11:nf=-40:tn=1',
    // Studio vocal timbre warmth + crisp syllable articulation (និយាយមួយៗច្បាស់ៗ)
    'equalizer=f=220:t=q:w=1.2:g=1.6',
    'equalizer=f=2400:t=q:w=1.1:g=2.8',
    'equalizer=f=3900:t=q:w=1.3:g=1.8',
    'lowpass=f=7000:poles=2',
    // Hard zero-leak silence gate between words + anti-pumping broadcast voice leveler
    'agate=threshold=0.022:ratio=9000:attack=6:release=160:range=0.00001:knee=2.2',
    'compand=attacks=0.012:decays=0.20:points=-80/-80|-36/-36|-24/-13|-8/-4.5|0/-1.5:soft-knee=4:gain=2.8',
    'alimiter=limit=0.95'
  );
  return chain.join(',');
}

/**
 * Transparent broadcast polish for MDX-Net isolated stereo vocals:
 * MDX-Net already removes >52 dB of music/instruments natively without muting speech,
 * so we keep natural studio vocal warmth + crisp articulation + ultra-gentle silence floor cleanup.
 */
function buildMdxStudioPolishFilter(): string {
  return [
    'highpass=f=75:poles=2',
    'equalizer=f=220:t=q:w=1.2:g=0.8',
    'equalizer=f=2800:t=q:w=1.2:g=1.4',
    'agate=threshold=0.004:ratio=4000:attack=6:release=140:range=0.00001:knee=2',
    'compand=attacks=0.015:decays=0.22:points=-80/-80|-45/-45|-24/-15|-8/-5|0/-1.5:soft-knee=4:gain=1.8',
    'alimiter=limit=0.95',
  ].join(',');
}

function runSpawnTracked(
  job: VocalJob,
  cmd: string,
  args: string[]
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (job.status === 'cancelled') {
      reject(new Error('Vocal separation cancelled'));
      return;
    }
    const proc = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    job.activeProcs.add(proc);
    let stderr = '';
    proc.stderr.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf8')).slice(-2000);
    });
    proc.on('error', (err) => {
      job.activeProcs.delete(proc);
      reject(err);
    });
    proc.on('close', (code) => {
      job.activeProcs.delete(proc);
      resolve({ code: code ?? 1, stderr });
    });
  });
}

async function runVocalRemovalPipeline(job: VocalJob): Promise<void> {
  const inputRawPath = resolveConfinedPath(job.dir, 'input_44k.f32');
  const vocRawPath = resolveConfinedPath(job.dir, 'vocals.f32');
  const bgmRawPath = resolveConfinedPath(job.dir, 'bgm.f32');
  const useMdxNet =
    job.strength === 'strong' ||
    job.strength === 'balanced' ||
    job.strength === 'stage_bgm_ai';

  try {
    job.phase = 'extracting';
    job.percent = 10;
    job.detailLabel = 'កំពុងវិភាគ និងទាញយកសំឡេងពីឯកសារ...';

    const probe = await probeAudioDuration(job.inputPath);
    if (!probe.hasAudio) {
      throw new Error('វីដេអូ ឬឯកសារនេះមិនមានសំឡេង (Audio Track) សម្រាប់សំអាតទេ។');
    }
    job.durationSec = probe.durationSec;

    if (isJobCancelled(job)) return;

    let rawSampleRate = PIPELINE_SR;
    let vocRawChannels = 1;

    let usedMdxSuccess = false;
    if (useMdxNet) {
      // =========================================================================
      // AI MDX-Net Deep Neural Network Vocal Isolation (Kim Vocal 2 / Kuielab A)
      // Same studio-grade UVR5 neural architecture used by x-minus.pro/ai
      // =========================================================================
      try {
        rawSampleRate = MDX_SAMPLE_RATE;
        vocRawChannels = 2;

        const modelKey: MdxModelKey = job.strength === 'strong' ? 'kim_vocal_2' : 'kuielab_a_vocals';
        const modelTag = job.strength === 'strong' ? 'AI MDX-Net (Kim Vocal 2)' : 'AI MDX-Net Fast';

        job.percent = 14;
        job.detailLabel = 'កំពុងបំប្លែងសំឡេងជា 44.1kHz Stereo សម្រាប់ AI MDX-Net...';

        const decRes = await runSpawnTracked(job, 'ffmpeg', [
          '-y',
          '-v',
          'error',
          '-threads',
          '0',
          '-i',
          job.inputPath,
          '-vn',
          '-f',
          'f32le',
          '-acodec',
          'pcm_f32le',
          '-ar',
          String(MDX_SAMPLE_RATE),
          '-ac',
          '2',
          inputRawPath,
        ]);
        if (isJobCancelled(job)) return;
        if (decRes.code !== 0) {
          throw new Error(decRes.stderr || 'Failed to decode audio for AI MDX-Net');
        }

        job.phase = 'separating';
        job.percent = 22;
        job.detailLabel = `កំពុងដំណើរការ ${modelTag}...`;

        await runMdxNetSeparation({
          inputF32Path: inputRawPath,
          vocalsF32Path: vocRawPath,
          bgmF32Path: bgmRawPath,
          modelKey,
          isCancelled: () => isJobCancelled(job),
          onProgress: (doneChunks, totalChunks, stage) => {
            if (stage === 'downloading') {
              job.percent = 22;
              job.detailLabel = `កំពុងទាញយកម៉ូឌែល ${modelTag} (តែម្ដងដំបូង)...`;
            } else if (stage === 'loading') {
              job.percent = 25;
              job.detailLabel = `កំពុងបើកប្រព័ន្ធ ${modelTag}...`;
            } else {
              const frac = totalChunks > 0 ? doneChunks / totalChunks : 0;
              job.percent = Math.min(76, 26 + Math.round(frac * 50));
              job.detailLabel = `កំពុងកាត់ផ្ដាច់ភ្លេងដោយ ${modelTag} (វគ្គ ${doneChunks}/${totalChunks})...`;
            }
          },
        });

        usedMdxSuccess = true;
        void fsp.rm(inputRawPath, { force: true }).catch(() => {});
      } catch (mdxErr) {
        void fsp.rm(inputRawPath, { force: true }).catch(() => {});
        if (isJobCancelled(job)) return;
        const msg = mdxErr instanceof Error ? mdxErr.message : String(mdxErr);
        if (msg.includes('cancelled')) return;
        console.warn('[VocalRemover] MDX-Net unavailable, falling back to C99 Turbo STFT:', msg);
        rawSampleRate = PIPELINE_SR;
        vocRawChannels = 1;
      }
    }

    if (!usedMdxSuccess) {
      // =========================================================================
      // Turbo Instant Mode (C99 STFT Phase-Coherence + RNNoise GRU — 20x realtime)
      // =========================================================================
      const binPath = await ensureVocalSeparatorBinary();
      if (isJobCancelled(job)) return;

      job.phase = 'separating';
      job.percent = 24;
      job.detailLabel = 'កំពុងសំអាតភ្លេងដោយប្រព័ន្ធ Turbo រហ័ស...';

      const totalExpectedBytes = Math.max(1, Math.round(job.durationSec * PIPELINE_SR * 2 * 4));
      let pipedBytes = 0;

      await new Promise<void>((resolve, reject) => {
        const dec = spawn(
          'ffmpeg',
          [
            '-v',
            'error',
            '-threads',
            '0',
            '-i',
            job.inputPath,
            '-vn',
            '-f',
            'f32le',
            '-acodec',
            'pcm_f32le',
            '-ar',
            String(PIPELINE_SR),
            '-ac',
            '2',
            'pipe:1',
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const sep = spawn(
          binPath,
          [vocRawPath, bgmRawPath, job.strength === 'stage_bgm' ? 'stage_bgm' : 'strong', String(PIPELINE_SR)],
          {
            stdio: ['pipe', 'ignore', 'pipe'],
          }
        );

        job.activeProcs.add(dec);
        job.activeProcs.add(sep);

        let decErr = '';
        let sepErr = '';
        dec.stderr.on('data', (c: Buffer) => {
          decErr = (decErr + c.toString('utf8')).slice(-1500);
        });
        sep.stderr.on('data', (c: Buffer) => {
          sepErr = (sepErr + c.toString('utf8')).slice(-1500);
        });

        dec.stdout.on('data', (chunk: Buffer) => {
          pipedBytes += chunk.length;
          if (job.durationSec > 0) {
            const ratio = Math.min(1, pipedBytes / totalExpectedBytes);
            job.percent = Math.min(68, 24 + Math.round(ratio * 44));
          }
        });

        dec.stdout.pipe(sep.stdin);

        let decCode: number | null = null;
        let sepCode: number | null = null;
        let settled = false;

        const checkDone = () => {
          if (settled || decCode === null || sepCode === null) return;
          settled = true;
          job.activeProcs.delete(dec);
          job.activeProcs.delete(sep);
          if (job.status === 'cancelled') {
            reject(new Error('Vocal separation cancelled'));
            return;
          }
          if (decCode === 0 && sepCode === 0) {
            resolve();
          } else {
            reject(new Error(sepErr || decErr || `Separation exited (${decCode}/${sepCode})`));
          }
        };

        dec.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        sep.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        dec.on('close', (code) => {
          decCode = code ?? 1;
          checkDone();
        });
        sep.on('close', (code) => {
          sepCode = code ?? 1;
          checkDone();
        });
      });
    }

    if (isJobCancelled(job)) return;

    // Step 3: Studio Polish & Encode Vocals MP3 (192k), Instrumental BGM MP3, and Original preview MP3 in parallel
    job.phase = 'enhancing';
    job.percent = 80;
    job.detailLabel = 'កំពុងបង្កើនភាពច្បាស់សំឡេងមនុស្ស និងបង្កើតរលកសំឡេង...';

    const isStageBgmOnly = job.strength === 'stage_bgm' || job.strength === 'stage_bgm_ai';
    const vocalFilter = useMdxNet
      ? buildMdxStudioPolishFilter()
      : buildNeuralVocalFilterChain('strong');
    const isInputMp3 = job.sourceName.toLowerCase().endsWith('.mp3');

    if (isStageBgmOnly) {
      const [bgmRes, bgmPeaks] = await Promise.all([
        runSpawnTracked(job, 'ffmpeg', [
          '-y',
          '-v',
          'error',
          '-threads',
          '0',
          '-f',
          'f32le',
          '-ar',
          String(rawSampleRate),
          '-ac',
          '2',
          '-i',
          bgmRawPath,
          '-af',
          'alimiter=limit=0.95',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '128k',
          '-compression_level',
          '0',
          job.bgmPath,
        ]),
        computePeaksFromF32(bgmRawPath, 2, 64),
      ]);
      if (isJobCancelled(job)) return;
      if (bgmRes.code !== 0) {
        throw new Error(bgmRes.stderr || 'Failed to encode instrumental track');
      }
      const bgmStat = await fsp.stat(job.bgmPath);
      if (!job.durationSec) {
        const p2 = await probeAudioDuration(job.bgmPath);
        job.durationSec = p2.durationSec;
      }
      job.vocalsSizeBytes = 0;
      job.bgmSizeBytes = bgmStat.size;
      job.vocalsPeaks = [];
      job.bgmPeaks = bgmPeaks;
      job.percent = 100;
      job.phase = 'done';
      job.status = 'done';
      job.detailLabel = 'សំអាតភ្លេងរួចរាល់ 100%';
      job.finishedAt = Date.now();
      void fsp.rm(inputRawPath, { force: true }).catch(() => {});
      void fsp.rm(vocRawPath, { force: true }).catch(() => {});
      void fsp.rm(bgmRawPath, { force: true }).catch(() => {});
      void fsp.rm(job.inputPath, { force: true }).catch(() => {});
      return;
    }

    const [vocRes, bgmRes, origRes, bgmPeaks] = await Promise.all([
      runSpawnTracked(job, 'ffmpeg', [
        '-y',
        '-v',
        'error',
        '-threads',
        '0',
        '-f',
        'f32le',
        '-ar',
        String(rawSampleRate),
        '-ac',
        String(vocRawChannels),
        '-i',
        vocRawPath,
        '-af',
        vocalFilter,
        '-ar',
        String(rawSampleRate),
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-compression_level',
        '0',
        job.vocalsPath,
      ]),
      runSpawnTracked(job, 'ffmpeg', [
        '-y',
        '-v',
        'error',
        '-threads',
        '0',
        '-f',
        'f32le',
        '-ar',
        String(rawSampleRate),
        '-ac',
        '2',
        '-i',
        bgmRawPath,
        '-af',
        'alimiter=limit=0.95',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '128k',
        '-compression_level',
        '0',
        job.bgmPath,
      ]),
      runSpawnTracked(
        job,
        'ffmpeg',
        isInputMp3
          ? ['-y', '-v', 'error', '-i', job.inputPath, '-vn', '-c:a', 'copy', job.originalAudioPath]
          : [
              '-y',
              '-v',
              'error',
              '-threads',
              '0',
              '-i',
              job.inputPath,
              '-vn',
              '-c:a',
              'libmp3lame',
              '-b:a',
              '128k',
              '-compression_level',
              '0',
              job.originalAudioPath,
            ]
      ),
      computePeaksFromF32(bgmRawPath, 2, 64),
    ]);

    if (isJobCancelled(job)) return;
    if (vocRes.code !== 0) {
      throw new Error(vocRes.stderr || 'Failed to encode cleaned vocals');
    }
    if (bgmRes.code !== 0) {
      throw new Error(bgmRes.stderr || 'Failed to encode instrumental track');
    }

    job.percent = 94;
    const [vocStat, bgmStat, vocPeaks] = await Promise.all([
      fsp.stat(job.vocalsPath),
      fsp.stat(job.bgmPath),
      computePeaksFromAudioFile(job.vocalsPath, 64),
    ]);
    if (!job.durationSec) {
      const p2 = await probeAudioDuration(job.vocalsPath);
      job.durationSec = p2.durationSec;
    }

    job.vocalsSizeBytes = vocStat.size;
    job.bgmSizeBytes = bgmStat.size;
    job.vocalsPeaks = vocPeaks;
    job.bgmPeaks = bgmPeaks;
    job.percent = 100;
    job.phase = 'done';
    job.status = 'done';
    job.detailLabel = 'សំអាតភ្លេងរួចរាល់ 100%';
    job.finishedAt = Date.now();

    // Remove large raw f32 PCM intermediates and raw video immediately to save disk space
    void fsp.rm(inputRawPath, { force: true }).catch(() => {});
    void fsp.rm(vocRawPath, { force: true }).catch(() => {});
    void fsp.rm(bgmRawPath, { force: true }).catch(() => {});
    if (origRes.code === 0) {
      void fsp.rm(job.inputPath, { force: true }).catch(() => {});
    }
  } catch (err) {
    job.finishedAt = Date.now();
    if (job.status !== 'cancelled') {
      job.status = 'error';
      job.phase = 'error';
      job.error = err instanceof Error ? err.message : 'Vocal Remover processing failed';
    }
    void fsp.rm(inputRawPath, { force: true }).catch(() => {});
    void fsp.rm(vocRawPath, { force: true }).catch(() => {});
    void fsp.rm(bgmRawPath, { force: true }).catch(() => {});
  }
}

function isJobCancelled(job: VocalJob): boolean {
  return job.status === 'cancelled';
}

function getPhaseStageLabel(phase: VocalJob['phase']): string {
  switch (phase) {
    case 'uploading':
      return 'កំពុងបញ្ជូនឯកសារចូលប្រព័ន្ធ Vocal Remover...';
    case 'extracting':
      return 'កំពុងទាញយកសំឡេងពីវីដេអូ...';
    case 'separating':
      return 'កំពុងសំអាតភ្លេងចេញ — ទុកតែសាច់សំឡេងមនុស្សនិយាយ...';
    case 'enhancing':
      return 'កំពុងបង្កើនភាពច្បាស់សំឡេងមនុស្ស និងបង្កើតរលកសំឡេង...';
    case 'done':
      return 'សំអាតភ្លេងរួចរាល់ 100%';
    case 'cancelled':
      return 'បានបោះបង់ការសំអាតសំឡេង';
    default:
      return 'មានបញ្ហាក្នុងការសំអាតសំឡេង';
  }
}

function serializeVocalJob(job: VocalJob) {
  return {
    jobId: job.id,
    status: job.status,
    phase: job.phase,
    percent: job.percent,
    stageLabel: job.detailLabel || getPhaseStageLabel(job.phase),
    durationSec: Number(job.durationSec.toFixed(2)),
    sourceName: job.sourceName,
    strength: job.strength,
    vocalsSizeBytes: job.vocalsSizeBytes,
    bgmSizeBytes: job.bgmSizeBytes,
    vocalsPeaks: job.vocalsPeaks,
    bgmPeaks: job.bgmPeaks,
    vocalsUrl: job.status === 'done' ? `/api/vocal-remover/jobs/${job.id}/audio/vocals` : null,
    bgmUrl: job.status === 'done' ? `/api/vocal-remover/jobs/${job.id}/audio/bgm` : null,
    originalUrl: job.status === 'done' ? `/api/vocal-remover/jobs/${job.id}/audio/original` : null,
    error: job.error,
  };
}

function sweepExpiredVocalJobs() {
  const now = Date.now();
  for (const [id, job] of vocalJobs.entries()) {
    const ref = job.finishedAt || job.createdAt;
    if (job.status !== 'processing' && now - ref > JOB_TTL_MS) {
      vocalJobs.delete(id);
      void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

setInterval(sweepExpiredVocalJobs, 5 * 60 * 1000).unref();
setTimeout(() => {
  prewarmMdxModel('kuielab_a_vocals');
}, 3000).unref();

function sanitizeSourceName(raw: unknown): string {
  const str = typeof raw === 'string' ? raw : 'video.mp4';
  return (
    str
      .replace(/[\r\n<>:"/\\|?*]+/g, ' ')
      .trim()
      .slice(0, 120) || 'video.mp4'
  );
}

function parseStrength(raw: unknown): VocalStrength {
  const s = String(raw || 'strong');
  if (s === 'soft' || s === 'balanced' || s === 'stage_bgm' || s === 'stage_bgm_ai') return s;
  return 'strong';
}

export function registerVocalRemoverRoutes(app: express.Express): void {
  // Eagerly pre-compile the native C99 STFT Vocal Separator so the very first job has zero compile delay
  void ensureVocalSeparatorBinary().catch(() => {});

  // 1A. Initialize a Turbo Parallel Chunked Upload session (bypasses Cloud Run 32MB HTTP 413 limit up to 2GB!)
  app.post('/api/vocal-remover/init', async (req, res) => {
    const activeCount = Array.from(vocalJobs.values()).filter((j) => j.status === 'processing').length;
    if (activeCount >= MAX_CONCURRENT_VOCAL_JOBS) {
      res.status(429).json({
        error: 'ប្រព័ន្ធ Vocal Remover កំពុងដំណើរការឯកសារផ្សេងទៀត — សូមរង់ចាំបន្តិច។',
      });
      return;
    }

    const body = (req.body ?? {}) as { filename?: string; totalSize?: number; strength?: string };
    const totalSize = Number(body.totalSize || 0);
    if (!Number.isFinite(totalSize) || totalSize < 128) {
      res.status(400).json({ error: 'ឯកសារវីដេអូ ឬសំឡេងទទេ មិនអាចដំណើរការបានទេ។' });
      return;
    }
    if (totalSize > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'ឯកសារធំលើសកម្រិត 2GB ដែលអនុញ្ញាត។' });
      return;
    }

    const strength = parseStrength(body.strength);
    const sourceName = sanitizeSourceName(body.filename);

    let jobDir = '';
    try {
      await fsp.mkdir(VOCAL_JOBS_ROOT, { recursive: true });
      const jobId = `voc_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
      jobDir = resolveConfinedPath(VOCAL_JOBS_ROOT, jobId);
      await fsp.mkdir(jobDir, { recursive: true });

      const inputPath = resolveConfinedPath(jobDir, 'input.bin');
      const vocalsPath = resolveConfinedPath(jobDir, 'vocals.mp3');
      const bgmPath = resolveConfinedPath(jobDir, 'bgm.mp3');
      const originalAudioPath = resolveConfinedPath(jobDir, 'original.mp3');

      await fsp.writeFile(inputPath, Buffer.alloc(0));

      const job: VocalJob = {
        id: jobId,
        dir: jobDir,
        inputPath,
        vocalsPath,
        bgmPath,
        originalAudioPath,
        sourceName,
        strength,
        status: 'uploading',
        phase: 'uploading',
        percent: 2,
        durationSec: 0,
        expectedSizeBytes: totalSize,
        receivedBytes: 0,
        vocalsSizeBytes: 0,
        bgmSizeBytes: 0,
        vocalsPeaks: [],
        bgmPeaks: [],
        createdAt: Date.now(),
        activeProcs: new Set(),
      };
      vocalJobs.set(jobId, job);

      res.json({
        jobId,
        chunkSize: RECOMMENDED_CHUNK_BYTES,
        maxUploadBytes: MAX_UPLOAD_BYTES,
      });
    } catch (err) {
      if (jobDir) void fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to initialize Vocal Remover session',
      });
    }
  });

  // 1B. Receive a parallel binary chunk (<=16MB each, written directly at exact byte offset — zero 413!)
  app.put('/api/vocal-remover/jobs/:jobId/chunk', async (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = vocalJobs.get(jobId);
    if (!job || job.status !== 'uploading') {
      res.status(404).json({ error: 'Upload session not found or already closed.' });
      return;
    }

    const offset = Number(req.query.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > job.expectedSizeBytes) {
      res.status(400).json({ error: 'Invalid chunk byte offset.' });
      return;
    }

    try {
      const chunks: Buffer[] = [];
      let totalChunkLen = 0;

      await new Promise<void>((resolve, reject) => {
        let failed = false;
        const fail = (err: Error) => {
          if (failed) return;
          failed = true;
          req.destroy();
          reject(err);
        };

        req.on('data', (buf: Buffer) => {
          totalChunkLen += buf.length;
          if (totalChunkLen > MAX_SINGLE_CHUNK_BYTES) {
            fail(new Error('Chunk exceeds 16MB safety limit.'));
            return;
          }
          if (offset + totalChunkLen > MAX_UPLOAD_BYTES) {
            fail(new Error('File exceeds 2GB Vocal Remover limit.'));
            return;
          }
          chunks.push(buf);
        });
        req.on('aborted', () => fail(new Error('Chunk upload aborted')));
        req.on('error', (err) => fail(err));
        req.on('end', () => {
          if (!failed) resolve();
        });
      });

      if (totalChunkLen === 0) {
        res.status(400).json({ error: 'Empty chunk payload.' });
        return;
      }

      const payload = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalChunkLen);
      const fh = await fsp.open(job.inputPath, 'r+');
      try {
        await fh.write(payload, 0, payload.length, offset);
      } finally {
        await fh.close();
      }

      job.receivedBytes += totalChunkLen;
      res.json({ ok: true, offset, bytesWritten: totalChunkLen });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chunk write failed';
      if (!res.headersSent) {
        res.status(msg.includes('limit') ? 413 : 500).json({ error: msg });
      }
    }
  });

  // 1C. Finalize chunked upload & immediately launch the native C99 STFT Vocal Separator
  app.post('/api/vocal-remover/jobs/:jobId/start', async (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = vocalJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Vocal Remover job not found.' });
      return;
    }
    if (job.status !== 'uploading') {
      res.json(serializeVocalJob(job));
      return;
    }

    try {
      const stat = await fsp.stat(job.inputPath);
      if (stat.size < 128) {
        job.status = 'error';
        job.phase = 'error';
        job.error = 'Uploaded media file is empty.';
        res.status(400).json({ error: job.error });
        return;
      }

      job.status = 'processing';
      job.phase = 'extracting';
      job.percent = 10;
      void runVocalRemovalPipeline(job);
      res.json(serializeVocalJob(job));
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to start Vocal Remover',
      });
    }
  });

  // 1D. Direct single-request upload (fast path for small <20MB files & backwards compatibility)
  app.post('/api/vocal-remover/upload', async (req, res) => {
    const activeCount = Array.from(vocalJobs.values()).filter((j) => j.status === 'processing').length;
    if (activeCount >= MAX_CONCURRENT_VOCAL_JOBS) {
      res.status(429).json({
        error: 'ប្រព័ន្ធ Vocal Remover កំពុងដំណើរការឯកសារផ្សេងទៀត — សូមរង់ចាំបន្តិច។',
      });
      return;
    }

    const strength = parseStrength(req.query.strength);
    const sourceName = sanitizeSourceName(req.query.filename);

    const jobId = `voc_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
    let jobDir = '';

    try {
      await fsp.mkdir(VOCAL_JOBS_ROOT, { recursive: true });
      jobDir = resolveConfinedPath(VOCAL_JOBS_ROOT, jobId);
      await fsp.mkdir(jobDir, { recursive: true });

      const inputPath = resolveConfinedPath(jobDir, 'input.bin');
      const vocalsPath = resolveConfinedPath(jobDir, 'vocals.mp3');
      const bgmPath = resolveConfinedPath(jobDir, 'bgm.mp3');
      const originalAudioPath = resolveConfinedPath(jobDir, 'original.mp3');

      const ws = fs.createWriteStream(inputPath);
      let received = 0;
      let aborted = false;

      await new Promise<void>((resolve, reject) => {
        const fail = (err: Error) => {
          if (aborted) return;
          aborted = true;
          ws.destroy();
          req.destroy();
          reject(err);
        };
        req.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_UPLOAD_BYTES) {
            fail(new Error('File exceeds maximum 2GB size limit.'));
          }
        });
        req.on('aborted', () => fail(new Error('Upload cancelled')));
        req.on('error', (err) => fail(err));
        ws.on('error', (err) => fail(err));
        ws.on('finish', () => {
          if (!aborted) resolve();
        });
        req.pipe(ws);
      });

      if (received < 128) {
        await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
        res.status(400).json({ error: 'Uploaded video/audio file is empty.' });
        return;
      }

      const job: VocalJob = {
        id: jobId,
        dir: jobDir,
        inputPath,
        vocalsPath,
        bgmPath,
        originalAudioPath,
        sourceName,
        strength,
        status: 'processing',
        phase: 'extracting',
        percent: 10,
        durationSec: 0,
        expectedSizeBytes: received,
        receivedBytes: received,
        vocalsSizeBytes: 0,
        bgmSizeBytes: 0,
        vocalsPeaks: [],
        bgmPeaks: [],
        createdAt: Date.now(),
        activeProcs: new Set(),
      };
      vocalJobs.set(jobId, job);

      // Run separation asynchronously in background
      void runVocalRemovalPipeline(job);

      res.json(serializeVocalJob(job));
    } catch (err) {
      if (jobDir) {
        void fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      }
      const msg = err instanceof Error ? err.message : 'Failed to upload media to Vocal Remover';
      if (!res.headersSent) {
        res.status(msg.includes('2GB') ? 413 : 500).json({ error: msg });
      }
    }
  });

  // 2. Poll Vocal Remover status & waveforms
  app.get('/api/vocal-remover/jobs/:jobId/status', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = vocalJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Vocal Remover job not found' });
      return;
    }
    res.json(serializeVocalJob(job));
  });

  // 3. Cancel active Vocal Remover job cleanly
  app.post('/api/vocal-remover/jobs/:jobId/cancel', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = vocalJobs.get(jobId);
    if (!job) {
      res.json({ ok: true });
      return;
    }
    if (job.status === 'processing' || job.status === 'uploading') {
      job.status = 'cancelled';
      job.phase = 'cancelled';
      for (const proc of job.activeProcs) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      job.activeProcs.clear();
      void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
    res.json({ ok: true });
  });

  // 4. Stream separated audio with HTTP Range support so browser audio scrubber seeks smoothly
  app.get('/api/vocal-remover/jobs/:jobId/audio/:track', async (req, res) => {
    const jobId = String(req.params.jobId || '');
    const track = String(req.params.track || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    if (track !== 'vocals' && track !== 'bgm' && track !== 'original') {
      res.status(400).json({ error: 'Invalid track type' });
      return;
    }

    const job = vocalJobs.get(jobId);
    if (!job || job.status !== 'done') {
      res.status(404).json({ error: 'Separated audio is not ready.' });
      return;
    }

    const targetPath =
      track === 'vocals'
        ? job.vocalsPath
        : track === 'bgm'
          ? job.bgmPath
          : job.originalAudioPath;

    try {
      const stat = await fsp.stat(targetPath);
      const total = stat.size;
      const safeStem =
        job.sourceName
          .replace(/\.[^.]+$/, '')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .slice(0, 48) || 'audio';
      const suffix = track === 'vocals' ? 'vocals_clean' : track === 'bgm' ? 'music_bgm' : 'original';

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Accept-Ranges', 'bytes');
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${safeStem}_${suffix}.mp3"`);
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
        const start = startStr ? Math.min(total - 1, Math.max(0, parseInt(startStr, 10))) : 0;
        const end = endStr ? Math.min(total - 1, Math.max(start, parseInt(endStr, 10))) : total - 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(targetPath, { start, end }).pipe(res);
      } else {
        res.setHeader('Content-Length', String(total));
        fs.createReadStream(targetPath).pipe(res);
      }
    } catch {
      res.status(404).json({ error: 'Separated audio file not found.' });
    }
  });
}
