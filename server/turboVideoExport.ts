import express from 'express';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const CACHE_ROOT = path.join(os.tmpdir(), 'khmerdub_turbo_cache_v1');
const JOBS_ROOT = path.join(os.tmpdir(), 'khmerdub_turbo_jobs_v1');

const MAX_VIDEO_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB streaming support
const MAX_AUDIO_UPLOAD_BYTES = 350 * 1024 * 1024; // 350 MB
const MEDIA_TTL_MS = 45 * 60 * 1000;
const JOB_TTL_MS = 20 * 60 * 1000;
const MAX_CONCURRENT_JOBS = 2;

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

type ResolutionId = 'original' | '2k' | '4k' | '1080p' | '720p' | '480p' | 'live_wallpaper';
type AspectRatioId = '16:9' | '9:16' | '4:5' | '1:1' | 'fill';
type ExportPlatformId = 'auto' | 'youtube' | 'facebook' | 'tiktok';
type SpeedMode = 'turbo' | 'sharp';
type BitrateMode = 'lower' | 'recommended' | 'higher';
type CodecMode = 'h264' | 'hevc';
type FormatMode = 'mp4' | 'mov';

interface ResolutionSpec {
  width: number;
  height: number;
  fps: number;
  label: string;
}

const RESOLUTION_SPECS: Record<ResolutionId, ResolutionSpec> = {
  original: { width: 1920, height: 1080, fps: 30, label: 'Original HD' },
  '2k': { width: 2560, height: 1440, fps: 30, label: '2K Ultra HD' },
  '4k': { width: 3840, height: 2160, fps: 30, label: '4K Ultra HD' },
  '1080p': { width: 1920, height: 1080, fps: 30, label: '1080P FHD' },
  '720p': { width: 1280, height: 720, fps: 30, label: '720P' },
  '480p': { width: 854, height: 480, fps: 30, label: '480P' },
  live_wallpaper: { width: 1080, height: 1920, fps: 60, label: 'Live Wallpaper' },
};

interface CueInput {
  start: number;
  end: number;
  kmText: string;
}

interface ProbeInfo {
  width: number;
  height: number;
  duration: number;
  formatName: string;
  videoCodec: string;
  pixFmt: string;
  level: number;
  rotation: number;
  hasBFrames: number;
  hasAudio: boolean;
  fps: number;
  exactFpsExpr: string | null;
  videoStartTime: number;
  audioStartTime: number;
  firstVideoPts: number;
  firstVideoDts: number;
  hasDiscardPackets: boolean;
  isVfr: boolean;
}

interface ExportJobState {
  id: string;
  dir: string;
  outPath: string;
  filename: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  phase: 'preparing' | 'rendering' | 'done' | 'error' | 'cancelled';
  percent: number;
  currentSec: number;
  totalSec: number;
  speed: number;
  fps: number;
  etaSec: number | null;
  width: number;
  height: number;
  engineMode: 'instant_copy' | 'turbo_multicore' | 'ultra_sharp';
  engineLabel: string;
  fileSizeBytes: number;
  error?: string;
  createdAt: number;
  finishedAt?: number;
  proc?: ChildProcess;
  listeners: Set<(payload: string) => void>;
}

const mediaMeta = new Map<string, { filePath: string; sizeBytes: number; updatedAt: number }>();
const jobs = new Map<string, ExportJobState>();

function resolveConfinedPath(baseDir: string, filename: string): string {
  const baseResolved = path.resolve(baseDir);
  const target = path.resolve(baseResolved, filename);
  if (!target.startsWith(baseResolved + path.sep)) {
    throw new Error('Invalid file path');
  }
  return target;
}

async function ensureDirs(): Promise<void> {
  await fsp.mkdir(CACHE_ROOT, { recursive: true });
  await fsp.mkdir(JOBS_ROOT, { recursive: true });
}

function serializeJobProgress(job: ExportJobState) {
  return {
    jobId: job.id,
    status: job.status,
    phase: job.phase,
    percent: job.percent,
    currentSec: Number(job.currentSec.toFixed(2)),
    totalSec: Number(job.totalSec.toFixed(2)),
    speed: Number(job.speed.toFixed(2)),
    fps: Math.round(job.fps),
    etaSec: job.etaSec !== null ? Math.max(0, Math.round(job.etaSec)) : null,
    width: job.width,
    height: job.height,
    engineMode: job.engineMode,
    engineLabel: job.engineLabel,
    fileSizeBytes: job.fileSizeBytes,
    filename: job.filename,
    error: job.error,
  };
}

function broadcastJob(job: ExportJobState) {
  const payload = `data: ${JSON.stringify(serializeJobProgress(job))}\n\n`;
  for (const send of job.listeners) {
    try {
      send(payload);
    } catch {
      // Ignore closed SSE client
    }
  }
}

async function probeMedia(filePath: string): Promise<ProbeInfo> {
  const fallback: ProbeInfo = {
    width: 0,
    height: 0,
    duration: 0,
    formatName: '',
    videoCodec: '',
    pixFmt: '',
    level: 0,
    rotation: 0,
    hasBFrames: 0,
    hasAudio: false,
    fps: 30,
    exactFpsExpr: null,
    videoStartTime: 0,
    audioStartTime: 0,
    firstVideoPts: 0,
    firstVideoDts: 0,
    hasDiscardPackets: false,
    isVfr: false,
  };
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 15000 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { format_name?: string; duration?: string; start_time?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        pix_fmt?: string;
        level?: number;
        has_b_frames?: number;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        duration?: string;
        start_time?: string;
        tags?: { rotate?: string };
        side_data_list?: Array<{ rotation?: number }>;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const durationRaw = Number(vStream?.duration || parsed.format?.duration || 0);
    const parseRate = (rateStr?: string): number => {
      if (!rateStr) return 0;
      const [n, d] = rateStr.split('/').map(Number);
      if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return 0;
      return n / d;
    };
    const rFps = parseRate(vStream?.r_frame_rate);
    const avgFps = parseRate(vStream?.avg_frame_rate);
    let fps = 30;
    const chosenFps = avgFps >= 10 && avgFps <= 120 ? avgFps : rFps;
    if (chosenFps >= 10 && chosenFps <= 120) {
      fps = chosenFps;
    }
    const videoStartTime = Number(vStream?.start_time ?? parsed.format?.start_time ?? 0) || 0;
    const audioStartTime = Number(aStream?.start_time ?? parsed.format?.start_time ?? 0) || 0;
    const isVfr =
      Boolean(vStream) &&
      ((rFps > 0 && avgFps > 0 && Math.abs(rFps - avgFps) > 1.2) || avgFps <= 0);
    let exactFpsExpr: string | null = null;
    if (!isVfr && vStream?.avg_frame_rate && /^\d+\/\d+$/.test(vStream.avg_frame_rate)) {
      const val = parseRate(vStream.avg_frame_rate);
      if (val >= 15 && val <= 60.5) {
        exactFpsExpr = vStream.avg_frame_rate;
      }
    }

    let firstVideoPts = 0;
    let firstVideoDts = 0;
    let hasDiscardPackets = false;
    if (vStream) {
      try {
        const { stdout: pktOut } = await execFileAsync(
          'ffprobe',
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-read_intervals',
            '%+#6',
            '-show_packets',
            '-show_entries',
            'packet=pts_time,dts_time,flags',
            '-of',
            'json',
            filePath,
          ],
          { timeout: 6000 }
        );
        const pktJson = JSON.parse(pktOut) as {
          packets?: Array<{ pts_time?: string; dts_time?: string; flags?: string }>;
        };
        const pkts = Array.isArray(pktJson.packets) ? pktJson.packets : [];
        if (pkts.length > 0) {
          firstVideoPts = Number(pkts[0]?.pts_time ?? 0) || 0;
          firstVideoDts = Number(pkts[0]?.dts_time ?? 0) || 0;
          hasDiscardPackets = pkts.some(
            (p) => typeof p?.flags === 'string' && p.flags.includes('D')
          );
        }
      } catch {
        // Non-fatal; conservative defaults trigger clean CFR re-encode
      }
    }

    const tagRot = Number(vStream?.tags?.rotate || 0);
    const sideRot = Number(
      vStream?.side_data_list?.find((d) => typeof d?.rotation === 'number')?.rotation || 0
    );
    const rawRot = Number.isFinite(sideRot) && sideRot !== 0 ? sideRot : Number.isFinite(tagRot) ? tagRot : 0;
    const normalizedRot = ((Math.round(rawRot) % 360) + 360) % 360;
    const rawW = Number(vStream?.width || 0);
    const rawH = Number(vStream?.height || 0);
    const isSwapped = normalizedRot === 90 || normalizedRot === 270;
    return {
      width: isSwapped ? rawH : rawW,
      height: isSwapped ? rawW : rawH,
      duration: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0,
      formatName: String(parsed.format?.format_name || '').toLowerCase(),
      videoCodec: String(vStream?.codec_name || '').toLowerCase(),
      pixFmt: String(vStream?.pix_fmt || '').toLowerCase(),
      level: Number(vStream?.level || 0) || 0,
      rotation: normalizedRot,
      hasBFrames: Number(vStream?.has_b_frames || 0),
      hasAudio: Boolean(aStream),
      fps,
      exactFpsExpr,
      videoStartTime,
      audioStartTime,
      firstVideoPts,
      firstVideoDts,
      hasDiscardPackets,
      isVfr,
    };
  } catch {
    return fallback;
  }
}

function resolveTargetDimensions(
  spec: ResolutionSpec,
  resId: ResolutionId,
  aspectRatio: AspectRatioId,
  naturalW: number,
  naturalH: number
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, n & ~1);
  if (resId === 'original' && aspectRatio === 'fill' && naturalW >= 320 && naturalH >= 240) {
    // Keep exact original source HD dimensions (upscale only if sub-HD; cap safely at 3840px)
    const maxDim = Math.max(naturalW, naturalH);
    if (maxDim > 3840) {
      const scale = 3840 / maxDim;
      return { width: even(Math.round(naturalW * scale)), height: even(Math.round(naturalH * scale)) };
    }
    if (maxDim < 720) {
      const scale = 1280 / maxDim;
      return { width: even(Math.round(naturalW * scale)), height: even(Math.round(naturalH * scale)) };
    }
    return { width: even(naturalW), height: even(naturalH) };
  }

  if (resId === 'live_wallpaper') {
    if (aspectRatio === '16:9') return { width: 1920, height: 1080 };
    if (aspectRatio === '4:5') return { width: 1080, height: 1350 };
    if (aspectRatio === '1:1') return { width: 1440, height: 1440 };
    return { width: 1080, height: 1920 };
  }

  const shortSide = Math.min(spec.width, spec.height);
  const longSide = Math.max(spec.width, spec.height);

  if (aspectRatio === '4:5') {
    // Standard 4:5 vertical feed (Facebook / IG): e.g. 1080x1350 at 1080p, 720x900 at 720p
    const width = even(shortSide);
    const height = even(Math.round((width * 5) / 4));
    return { width, height };
  }

  const isPortrait =
    aspectRatio === '9:16' ||
    (aspectRatio === 'fill' && naturalH > naturalW && naturalW > 0);
  const isSquare = aspectRatio === '1:1';

  if (isSquare) {
    const side = even(shortSide);
    return { width: side, height: side };
  }
  if (isPortrait) {
    return {
      width: even(shortSide),
      height: even(longSide),
    };
  }
  return {
    width: even(longSide),
    height: even(shortSide),
  };
}

function computeH264Level(width: number, height: number, fps: number): string {
  const mbsPerFrame = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbsPerSec = mbsPerFrame * Math.max(1, fps);
  if (mbsPerFrame <= 8192 && mbsPerSec <= 245760) return '4.1';
  if (mbsPerFrame <= 8704 && mbsPerSec <= 522240) return '4.2';
  if (mbsPerFrame <= 22080 && mbsPerSec <= 589824) return '5.0';
  if (mbsPerFrame <= 36864 && mbsPerSec <= 983040) return '5.1';
  return '5.2';
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function sanitizeAssText(raw: string): string {
  return raw
    .replace(/\r/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\/g, '/')
    .replace(/\n+/g, '\\N')
    .trim();
}

function buildKhmerAssContent(cues: CueInput[], width: number, height: number): string {
  const fontSize = Math.max(22, Math.round(height * 0.042));
  const outlinePad = Math.max(8, Math.round(fontSize * 0.34));
  const marginH = Math.max(28, Math.round(width * 0.055));
  const marginV = Math.max(24, Math.round(height * 0.062));

  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Noto Sans Khmer,${fontSize},&H00F8FAFC,&H000000FF,&H38080A10,&H38080A10,1,0,0,0,100,100,0,0,3,${outlinePad},0,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const sorted = [...cues]
    .filter((c) => typeof c.kmText === 'string' && c.kmText.trim().length > 0 && c.end > c.start)
    .sort((a, b) => a.start - b.start);

  for (const cue of sorted) {
    const text = sanitizeAssText(cue.kmText);
    if (!text) continue;
    lines.push(
      `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${text}`
    );
  }

  return lines.join('\n') + '\n';
}

function parseFfmpegTimeUs(line: string): number | null {
  const m = line.match(/^out_time_(?:us|ms)=(\d+)/);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

function sweepExpiredArtifacts() {
  const now = Date.now();
  for (const [key, entry] of mediaMeta.entries()) {
    if (now - entry.updatedAt > MEDIA_TTL_MS) {
      mediaMeta.delete(key);
      void fsp.rm(entry.filePath, { force: true }).catch(() => {});
    }
  }
  for (const [id, job] of jobs.entries()) {
    const refTime = job.finishedAt || job.createdAt;
    if (job.status !== 'running' && now - refTime > JOB_TTL_MS) {
      jobs.delete(id);
      void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

setInterval(sweepExpiredArtifacts, 5 * 60 * 1000).unref();

export function registerTurboVideoExportRoutes(app: express.Express): void {
  // 1. Check whether a source media file is already cached on server disk (instant repeat exports)
  app.get('/api/export-media/:key', async (req, res) => {
    const key = String(req.params.key || '');
    if (!SAFE_ID_REGEX.test(key)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }
    const existing = mediaMeta.get(key);
    if (existing) {
      try {
        const stat = await fsp.stat(existing.filePath);
        existing.updatedAt = Date.now();
        res.json({ exists: true, sizeBytes: stat.size });
        return;
      } catch {
        mediaMeta.delete(key);
      }
    }
    res.json({ exists: false });
  });

  // 2. Stream source video / audio / dubbed WAV straight to disk (zero RAM buffering, up to 2GB!)
  app.put('/api/export-media/:key', async (req, res) => {
    const key = String(req.params.key || '');
    if (!SAFE_ID_REGEX.test(key)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }
    const kind = req.query.kind === 'audio' ? 'audio' : 'video';
    const maxBytes = kind === 'audio' ? MAX_AUDIO_UPLOAD_BYTES : MAX_VIDEO_UPLOAD_BYTES;

    try {
      await ensureDirs();
      const finalPath = resolveConfinedPath(CACHE_ROOT, `${key}.bin`);
      const partPath = resolveConfinedPath(CACHE_ROOT, `${key}_${crypto.randomBytes(4).toString('hex')}.part`);

      const ws = fs.createWriteStream(partPath);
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
          if (received > maxBytes) {
            fail(new Error(`File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))}MB).`));
          }
        });

        req.on('aborted', () => {
          fail(new Error('Upload aborted by client'));
        });

        req.on('error', (err) => fail(err));
        ws.on('error', (err) => fail(err));
        ws.on('finish', () => {
          if (!aborted) resolve();
        });

        req.pipe(ws);
      });

      if (received < 64) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        res.status(400).json({ error: 'Uploaded media payload is empty.' });
        return;
      }

      await fsp.rename(partPath, finalPath);
      mediaMeta.set(key, {
        filePath: finalPath,
        sizeBytes: received,
        updatedAt: Date.now(),
      });
      res.json({ ok: true, key, sizeBytes: received });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Streaming media upload failed';
      if (!res.headersSent) {
        res.status(msg.includes('exceeds maximum') ? 413 : 500).json({ error: msg });
      }
    }
  });

  // 2B. Parallel chunked upload for large (>12MB up to 2GB) export media (bypasses Cloud Run 32MB 413 limit)
  app.put('/api/export-media/:key/chunk', async (req, res) => {
    const key = String(req.params.key || '');
    if (!SAFE_ID_REGEX.test(key)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }
    const kind = req.query.kind === 'audio' ? 'audio' : 'video';
    const maxBytes = kind === 'audio' ? MAX_AUDIO_UPLOAD_BYTES : MAX_VIDEO_UPLOAD_BYTES;
    const offset = Number(req.query.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > maxBytes) {
      res.status(400).json({ error: 'Invalid chunk offset' });
      return;
    }

    try {
      await ensureDirs();
      const partPath = resolveConfinedPath(CACHE_ROOT, `${key}.chunkpart`);
      // Ensure target part file exists before random-access pwrite
      const initHandle = await fsp.open(partPath, 'a');
      await initHandle.close();

      const chunks: Buffer[] = [];
      let totalLen = 0;
      const maxChunkBytes = 16 * 1024 * 1024;

      await new Promise<void>((resolve, reject) => {
        let failed = false;
        const fail = (err: Error) => {
          if (failed) return;
          failed = true;
          req.destroy();
          reject(err);
        };
        req.on('data', (buf: Buffer) => {
          totalLen += buf.length;
          if (totalLen > maxChunkBytes) {
            fail(new Error('Chunk exceeds 16MB limit'));
            return;
          }
          if (offset + totalLen > maxBytes) {
            fail(new Error('File exceeds maximum allowed size'));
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

      if (totalLen === 0) {
        res.status(400).json({ error: 'Empty chunk payload' });
        return;
      }

      const payload = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalLen);
      const fh = await fsp.open(partPath, 'r+');
      try {
        await fh.write(payload, 0, payload.length, offset);
      } finally {
        await fh.close();
      }
      res.json({ ok: true, offset, bytesWritten: totalLen });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chunked media upload failed';
      if (!res.headersSent) {
        res.status(msg.includes('exceeds') ? 413 : 500).json({ error: msg });
      }
    }
  });

  app.post('/api/export-media/:key/complete', async (req, res) => {
    const key = String(req.params.key || '');
    if (!SAFE_ID_REGEX.test(key)) {
      res.status(400).json({ error: 'Invalid media key' });
      return;
    }
    try {
      await ensureDirs();
      const partPath = resolveConfinedPath(CACHE_ROOT, `${key}.chunkpart`);
      const finalPath = resolveConfinedPath(CACHE_ROOT, `${key}.bin`);
      const stat = await fsp.stat(partPath);
      if (stat.size < 64) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        res.status(400).json({ error: 'Uploaded media payload is empty.' });
        return;
      }
      await fsp.rename(partPath, finalPath);
      mediaMeta.set(key, {
        filePath: finalPath,
        sizeBytes: stat.size,
        updatedAt: Date.now(),
      });
      res.json({ ok: true, key, sizeBytes: stat.size });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to finalize media upload',
      });
    }
  });

  // 3. Start Turbo Multi-Core FFmpeg Export Job
  app.post('/api/export-jobs', async (req, res) => {
    try {
      const activeCount = Array.from(jobs.values()).filter((j) => j.status === 'running').length;
      if (activeCount >= MAX_CONCURRENT_JOBS) {
        res.status(429).json({
          error: 'ប្រព័ន្ធកំពុង Export វីដេអូផ្សេងទៀត — សូមរង់ចាំបន្តិចរួចសាកម្ដងទៀត។',
        });
        return;
      }

      const body = req.body ?? {};
      const resId = String(body.resolutionId || '1080p') as ResolutionId;
      if (!Object.prototype.hasOwnProperty.call(RESOLUTION_SPECS, resId)) {
        res.status(400).json({ error: 'Invalid export resolution.' });
        return;
      }
      const spec = RESOLUTION_SPECS[resId];

      const aspectRaw = String(body.aspectRatio || '16:9');
      const aspectRatio: AspectRatioId =
        aspectRaw === '9:16' || aspectRaw === '4:5' || aspectRaw === '1:1' || aspectRaw === 'fill'
          ? aspectRaw
          : '16:9';

      const platformRaw = String(body.platformId || 'auto');
      const platformId: ExportPlatformId =
        platformRaw === 'youtube' || platformRaw === 'facebook' || platformRaw === 'tiktok'
          ? platformRaw
          : 'auto';

      const speedMode: SpeedMode = body.speedMode === 'sharp' ? 'sharp' : 'turbo';
      const bitrateMode: BitrateMode =
        body.bitrateMode === 'lower' || body.bitrateMode === 'higher'
          ? body.bitrateMode
          : 'recommended';
      const codecMode: CodecMode = body.codec === 'hevc' ? 'hevc' : 'h264';
      const formatMode: FormatMode = body.format === 'mov' ? 'mov' : 'mp4';
      const rawRequestedFps = Number(body.fps);
      const requestedFps =
        Number.isFinite(rawRequestedFps) && [24, 25, 30, 50, 60].includes(Math.round(rawRequestedFps))
          ? Math.round(rawRequestedFps)
          : null;
      const burnSubtitles = Boolean(body.burnSubtitles);
      const originalAudioMute = Boolean(body.originalAudioMute);
      const suppressOriginalAudio = Boolean(body.suppressOriginalAudio);
      const duckingLevel = Math.max(0, Math.min(0.95, Number(body.duckingLevel) || 0));
      const isRecordedStream = Boolean(body.isRecordedStream);

      const resolveMediaKey = (raw: unknown): string | null => {
        if (typeof raw !== 'string' || !raw.trim()) return null;
        if (!SAFE_ID_REGEX.test(raw)) return null;
        const entry = mediaMeta.get(raw);
        if (!entry) return null;
        entry.updatedAt = Date.now();
        return entry.filePath;
      };

      const rawVideoKeys: unknown[] = Array.isArray(body.videoKeys) ? body.videoKeys.slice(0, 25) : [];
      const mergeVideoPaths = rawVideoKeys
        .map((k) => resolveMediaKey(k))
        .filter((p): p is string => Boolean(p));

      const videoPath = mergeVideoPaths.length === 1 ? mergeVideoPaths[0] : resolveMediaKey(body.videoKey);
      const isMergeJob = mergeVideoPaths.length >= 2;
      const audioPath = resolveMediaKey(body.audioKey);
      const dubWavPath = resolveMediaKey(body.dubWavKey);

      if (!isMergeJob && !videoPath && !audioPath && !dubWavPath) {
        res.status(400).json({ error: 'Missing source video or audio file for export.' });
        return;
      }

      const rawCues: unknown[] = Array.isArray(body.cues) ? body.cues.slice(0, 2500) : [];
      const cues: CueInput[] = rawCues
        .filter((c: unknown): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
        .map((c: Record<string, unknown>): CueInput => ({
          start: Math.max(0, Number(c.start) || 0),
          end: Math.max(0, Number(c.end) || 0),
          kmText: String(c.kmText || '').slice(0, 500),
        }))
        .filter((c: CueInput) => c.end > c.start && c.kmText.trim().length > 0);

      await ensureDirs();
      const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
      const jobDir = resolveConfinedPath(JOBS_ROOT, jobId);
      await fsp.mkdir(jobDir, { recursive: true });
      const outPath = resolveConfinedPath(jobDir, `output.${formatMode}`);

      const mergeProbes = isMergeJob
        ? await Promise.all(mergeVideoPaths.map((p) => probeMedia(p)))
        : [];
      const videoProbe = isMergeJob
        ? mergeProbes[0] || null
        : videoPath
          ? await probeMedia(videoPath)
          : null;
      const audioProbe = !isMergeJob && !videoPath && audioPath ? await probeMedia(audioPath) : null;
      const dubProbe = dubWavPath ? await probeMedia(dubWavPath) : null;

      const mergedTotalDur = isMergeJob
        ? mergeProbes.reduce((sum, p) => sum + Math.max(0.1, p.duration || 0), 0)
        : 0;

      const requestedDur = Math.max(0, Number(body.totalDuration) || 0);
      const maxCueEnd = cues.reduce((m, c) => Math.max(m, c.end), 0);
      const clipStart = Math.max(0, Number(body.videoClipStart) || 0);
      const clipIn = Math.max(0, Number(body.videoClipIn) || 0);
      const rawClipDur = Math.max(0, Number(body.videoClipDuration) || 0);
      const hasCustomClipEdit =
        !isMergeJob &&
        Boolean(videoPath) &&
        resId !== 'live_wallpaper' &&
        (clipStart > 0.02 ||
          clipIn > 0.02 ||
          (rawClipDur > 0.2 &&
            (videoProbe?.duration || 0) > 0 &&
            rawClipDur < videoProbe!.duration - 0.15));
      const effectiveClipDur =
        hasCustomClipEdit && rawClipDur > 0.2
          ? rawClipDur
          : Math.max(0, (videoProbe?.duration || 0) - clipIn);

      const hasBoundedVideo =
        !isMergeJob &&
        Boolean(videoPath) &&
        resId !== 'live_wallpaper' &&
        (videoProbe?.duration || 0) > 0 &&
        !hasCustomClipEdit;
      const exportDuration = isRecordedStream
        ? Math.max(0.5, Math.min(7200, videoProbe?.duration || requestedDur || 5))
        : isMergeJob
          ? Math.max(2, Math.min(7200, mergedTotalDur || requestedDur))
          : hasBoundedVideo
            ? Math.max(2, Math.min(7200, videoProbe!.duration))
            : Math.max(
                2,
                Math.min(
                  7200,
                  Math.max(
                    hasCustomClipEdit ? clipStart + effectiveClipDur : videoProbe?.duration || 0,
                    audioProbe?.duration || 0,
                    dubProbe?.duration || 0,
                    requestedDur,
                    maxCueEnd + 0.35
                  )
                )
              );

      const { width, height } = resolveTargetDimensions(
        spec,
        resId,
        aspectRatio,
        videoProbe?.width || 0,
        videoProbe?.height || 0
      );

      const hasBurnableSubs = burnSubtitles && cues.length > 0;
      let assPath: string | null = null;
      if (hasBurnableSubs) {
        assPath = resolveConfinedPath(jobDir, 'subtitles.ass');
        await fsp.writeFile(assPath, buildKhmerAssContent(cues, width, height), 'utf8');
      }

      // Always encode clean zero-B-frame CFR H.264/AAC (or HEVC) so frame-0 timestamps, mvhd duration,
      // and Windows Explorer / Media Player / Mobile compatibility are 100% guaranteed.
      const canInstantCopy = false;

      const engineMode: ExportJobState['engineMode'] = canInstantCopy
        ? 'instant_copy'
        : speedMode === 'sharp'
          ? 'ultra_sharp'
          : 'turbo_multicore';
      const engineLabel =
        engineMode === 'instant_copy'
          ? 'Instant Stream-Copy'
          : engineMode === 'ultra_sharp'
            ? 'Ultra Sharp Multi-Core'
            : 'Turbo Multi-Core';

      const cleanBaseName =
        String(body.baseFileName || 'khmer_dubbed_story')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .slice(0, 48) || 'khmer_dubbed_story';
      const platformSuffix = platformId !== 'auto' ? `_${platformId}` : '';
      const resTag = resId === 'original' ? 'hd' : resId;
      const filename = `${cleanBaseName}${platformSuffix}_${resTag}_${width}x${height}.${formatMode}`;

      const job: ExportJobState = {
        id: jobId,
        dir: jobDir,
        outPath,
        filename,
        status: 'running',
        phase: 'rendering',
        percent: 2,
        currentSec: 0,
        totalSec: exportDuration,
        speed: 0,
        fps: 0,
        etaSec: null,
        width,
        height,
        engineMode,
        engineLabel,
        fileSizeBytes: 0,
        createdAt: Date.now(),
        listeners: new Set(),
      };
      jobs.set(jobId, job);

      // Build FFmpeg argument array (zero shell usage — strictly parameterized)
      const args: string[] = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-nostats',
        '-threads',
        '0',
        '-filter_threads',
        '4',
        '-filter_complex_threads',
        '4',
      ];

      let bgAudioInputIdx: number | null = null;
      let mergeBgLabel: string | null = null;
      let dubInputIdx: number | null = null;
      let nextIdx = 0;

      if (isMergeJob) {
        for (const p of mergeVideoPaths) {
          args.push('-i', p);
          nextIdx++;
        }
        if (audioPath && !originalAudioMute) {
          args.push('-i', audioPath);
          bgAudioInputIdx = nextIdx;
          nextIdx++;
        }
      } else if (videoPath) {
        // Never overwrite valid MP4/MOV/MKV/WebM container timestamps with +genpts; only apply on raw TS/elementary streams
        if (
          !canInstantCopy &&
          videoProbe?.formatName &&
          /(mpegts|h264|hevc)/.test(videoProbe.formatName)
        ) {
          args.push('-fflags', '+genpts');
        }
        if (resId === 'live_wallpaper' && (videoProbe?.duration || 0) > 0 && (videoProbe?.duration || 0) < exportDuration) {
          args.push('-stream_loop', '-1');
        }
        args.push('-i', videoPath);
        if (!audioPath && !suppressOriginalAudio && videoProbe?.hasAudio && !originalAudioMute) {
          bgAudioInputIdx = nextIdx;
        }
        nextIdx++;

        if (audioPath && !originalAudioMute) {
          args.push('-i', audioPath);
          bgAudioInputIdx = nextIdx;
          nextIdx++;
        }
      } else {
        // Audio-only story -> crisp fast dark studio canvas generated natively by FFmpeg
        args.push(
          '-f',
          'lavfi',
          '-i',
          `color=c=#0b1220:s=${width}x${height}:r=${spec.fps}:d=${exportDuration.toFixed(2)}`
        );
        nextIdx++;

        if (audioPath && !originalAudioMute) {
          args.push('-i', audioPath);
          bgAudioInputIdx = nextIdx;
          nextIdx++;
        }
      }

      if (dubWavPath) {
        args.push('-i', dubWavPath);
        dubInputIdx = nextIdx;
        nextIdx++;
      }

      const filterParts: string[] = [];
      let videoMap = '0:v:0';
      let audioMap: string | null = null;
      const rawFps =
        videoProbe?.fps && videoProbe.fps >= 12 && videoProbe.fps <= 120 ? videoProbe.fps : spec.fps;
      // Use user's explicit Frame Rate choice if specified; otherwise lock crisp 30fps CFR (24/25 kept if native)
      const targetFps =
        requestedFps !== null
          ? requestedFps
          : resId === 'live_wallpaper'
            ? spec.fps
            : rawFps >= 23 && rawFps <= 25.5 && !videoProbe?.isVfr
              ? Math.round(rawFps)
              : 30;
      const fpsExpr = String(targetFps);

      // Anchor video & original audio PTS cleanly using container start time without pulling delayed audio ahead of video
      const minContainerStart = videoProbe
        ? Math.min(
            videoProbe.videoStartTime || 0,
            videoProbe.hasAudio ? videoProbe.audioStartTime || 0 : videoProbe.videoStartTime || 0
          )
        : 0;
      const containerOriginSec = minContainerStart > 0.03 ? minContainerStart : 0;
      const scaleAlgo = speedMode === 'sharp' ? 'lanczos' : 'bicubic';

      if (isMergeJob) {
        const concatPairs: string[] = [];
        const includeClipOrigAudio = !audioPath && !suppressOriginalAudio && !originalAudioMute;
        for (let i = 0; i < mergeVideoPaths.length; i++) {
          const cp = mergeProbes[i];
          const cDur = Math.max(0.2, cp?.duration || 1);
          filterParts.push(
            `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=${scaleAlgo}:out_color_matrix=bt709:out_range=tv,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#090b10,setsar=1,fps=${fpsExpr}:start_time=0,format=yuv420p[vc_${i}]`
          );
          if (includeClipOrigAudio && cp?.hasAudio) {
            filterParts.push(
              `[${i}:a]aresample=48000:async=1,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[ac_${i}]`
            );
          } else {
            filterParts.push(
              `anullsrc=r=48000:cl=stereo:d=${cDur.toFixed(3)}[ac_${i}]`
            );
          }
          concatPairs.push(`[vc_${i}][ac_${i}]`);
        }
        filterParts.push(
          `${concatPairs.join('')}concat=n=${mergeVideoPaths.length}:v=1:a=1[vcat][acat_raw]`
        );
        if (assPath) {
          const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
          filterParts.push(`[vcat]ass=${escapedAss},format=yuv420p[vout]`);
          videoMap = '[vout]';
        } else {
          videoMap = '[vcat]';
        }
        if (includeClipOrigAudio && mergeProbes.some((p) => p?.hasAudio)) {
          mergeBgLabel = '[acat_raw]';
        }
      } else if (!canInstantCopy) {
        const vFilters: string[] = [];
        if (containerOriginSec > 0.03) {
          vFilters.push(`setpts=PTS-${containerOriginSec.toFixed(6)}/TB`);
        }
        if (hasCustomClipEdit && (clipIn > 0.02 || effectiveClipDur > 0.2)) {
          vFilters.push(
            `trim=start=${clipIn.toFixed(3)}:duration=${effectiveClipDur.toFixed(3)}`,
            'setpts=PTS-STARTPTS'
          );
        }
        vFilters.push(
          `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=${scaleAlgo}:out_color_matrix=bt709:out_range=tv`,
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#090b10`,
          'setsar=1'
        );
        if (hasCustomClipEdit && clipStart > 0.02) {
          vFilters.push(`tpad=start_duration=${clipStart.toFixed(3)}:start_mode=add:color=#090b10`);
        }
        // Apply CFR fps normalization AFTER trim/pad so every frame from t=0 has exact constant PTS spacing
        vFilters.push(`fps=${fpsExpr}:start_time=0`);
        if (assPath) {
          // Safe absolute path inside mkdtemp with only ASCII chars
          const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
          vFilters.push(`ass=${escapedAss}`);
        }
        vFilters.push('format=yuv420p');
        filterParts.push(`[0:v]${vFilters.join(',')}[vout]`);
        videoMap = '[vout]';
      }

      const durStr = exportDuration.toFixed(3);
      const padTrimSuffix = isRecordedStream
        ? ',asetpts=PTS-STARTPTS'
        : `,apad=whole_dur=${durStr},atrim=0:${durStr},asetpts=PTS-STARTPTS`;
      const audioStartDelta =
        !isMergeJob && bgAudioInputIdx === 0 && videoProbe?.hasAudio
          ? Math.max(0, (videoProbe.audioStartTime || 0) - containerOriginSec)
          : 0;
      const baseBgParts: string[] = [];
      if (!isMergeJob && bgAudioInputIdx === 0 && containerOriginSec > 0.03) {
        baseBgParts.push(`asetpts=PTS-${containerOriginSec.toFixed(6)}/TB`);
      }
      // Preserve natural audio PTS alignment (no first_pts=0 shift that could pull audio early)
      baseBgParts.push('aresample=48000:async=1');
      if (audioStartDelta > 0.025) {
        const deltaMs = Math.round(audioStartDelta * 1000);
        baseBgParts.push(`adelay=${deltaMs}|${deltaMs}`);
      }
      const bgClipEditFilters: string[] = [baseBgParts.join(',')];
      if (!isMergeJob && hasCustomClipEdit && (clipIn > 0.02 || effectiveClipDur > 0.2)) {
        bgClipEditFilters.push(
          `atrim=start=${clipIn.toFixed(3)}:duration=${effectiveClipDur.toFixed(3)}`,
          'asetpts=PTS-STARTPTS'
        );
      }
      if (!isMergeJob && hasCustomClipEdit && clipStart > 0.02) {
        const delayMs = Math.round(clipStart * 1000);
        bgClipEditFilters.push(`adelay=${delayMs}|${delayMs}`);
      }
      const bgAlignFilter = bgClipEditFilters.join(',');
      const bgSourceSelector =
        bgAudioInputIdx !== null ? `[${bgAudioInputIdx}:a]${bgAlignFilter}` : mergeBgLabel ? `${mergeBgLabel}aresample=48000` : null;

      if (bgSourceSelector && dubInputIdx !== null) {
        if (duckingLevel > 0.05) {
          const ratio = Math.min(18, Math.max(3, Math.round(2 + duckingLevel * 14)));
          // Pad both streams to exact exportDuration BEFORE sidechaincompress so shorter dub/bgm never truncates output
          filterParts.push(
            `${bgSourceSelector},aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durStr}[bg_norm]`,
            `[${dubInputIdx}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durStr},asplit=2[dub_sc][dub_mix]`,
            `[bg_norm][dub_sc]sidechaincompress=threshold=0.015:ratio=${ratio}:attack=25:release=260:makeup=1[bg_ducked]`,
            `[bg_ducked][dub_mix]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,atrim=0:${durStr},asetpts=PTS-STARTPTS[aout]`
          );
        } else {
          filterParts.push(
            `${bgSourceSelector},aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durStr}[bg_norm]`,
            `[${dubInputIdx}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad=whole_dur=${durStr}[dub_norm]`,
            `[bg_norm][dub_norm]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,atrim=0:${durStr},asetpts=PTS-STARTPTS[aout]`
          );
        }
        audioMap = '[aout]';
      } else if (dubInputIdx !== null) {
        filterParts.push(
          `[${dubInputIdx}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS${padTrimSuffix}[aout]`
        );
        audioMap = '[aout]';
      } else if (bgSourceSelector) {
        filterParts.push(
          `${bgSourceSelector},aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS${padTrimSuffix}[aout]`
        );
        audioMap = '[aout]';
      }

      if (filterParts.length > 0) {
        args.push('-filter_complex', filterParts.join(';'));
      }

      args.push('-map', videoMap);
      if (audioMap) {
        args.push('-map', audioMap);
      } else {
        args.push('-an');
      }

      if (canInstantCopy) {
        args.push('-c:v', 'copy');
      } else {
        const preset = speedMode === 'sharp' ? 'fast' : 'veryfast';
        const baseCrf =
          speedMode === 'sharp'
            ? resId === '4k' || resId === '2k'
              ? 19
              : 18
            : resId === '4k'
              ? 22
              : resId === '2k'
                ? 21
                : resId === 'original'
                  ? 19
                  : 20;
        const bitrateCrfDelta =
          bitrateMode === 'higher' ? -2 : bitrateMode === 'lower' ? 3 : 0;
        const effectiveCrf = Math.max(15, Math.min(27, baseCrf + bitrateCrfDelta));
        const baseMaxMbps =
          resId === '4k'
            ? 28
            : resId === '2k'
              ? 16
              : resId === 'live_wallpaper' || resId === 'original'
                ? 12
                : resId === '1080p'
                  ? 10
                  : resId === '720p'
                    ? 6
                    : 3.5;
        const rateMul =
          (bitrateMode === 'higher' ? 1.45 : bitrateMode === 'lower' ? 0.65 : 1) *
          (targetFps >= 50 ? 1.35 : 1);
        const maxRateMbps = Math.max(2, Math.round(baseMaxMbps * rateMul));
        const maxRate = `${maxRateMbps}M`;
        const bufSize = `${maxRateMbps * 2}M`;

        if (codecMode === 'hevc') {
          args.push(
            '-c:v',
            'libx265',
            '-preset',
            preset,
            '-tag:v',
            'hvc1',
            '-crf',
            String(Math.min(28, effectiveCrf + 2)),
            '-maxrate',
            maxRate,
            '-bufsize',
            bufSize,
            '-g',
            String(targetFps),
            '-keyint_min',
            String(targetFps),
            '-pix_fmt',
            'yuv420p',
            '-vsync',
            'cfr',
            '-color_range',
            'tv',
            '-colorspace',
            'bt709',
            '-color_primaries',
            'bt709',
            '-color_trc',
            'bt709'
          );
        } else {
          const h264Level = computeH264Level(width, height, targetFps);
          args.push(
            '-c:v',
            'libx264',
            '-preset',
            preset,
            '-profile:v',
            'high',
            '-level:v',
            h264Level,
            '-crf',
            String(effectiveCrf),
            '-maxrate',
            maxRate,
            '-bufsize',
            bufSize,
            '-g',
            String(targetFps),
            '-keyint_min',
            String(targetFps),
            '-sc_threshold',
            '0',
            '-bf',
            '0',
            '-pix_fmt',
            'yuv420p',
            '-vsync',
            'cfr',
            '-video_track_timescale',
            '90000',
            '-color_range',
            'tv',
            '-colorspace',
            'bt709',
            '-color_primaries',
            'bt709',
            '-color_trc',
            'bt709'
          );
        }
      }

      if (audioMap) {
        args.push(
          '-c:a',
          'aac',
          '-profile:a',
          'aac_low',
          '-b:a',
          bitrateMode === 'lower' ? '128k' : '192k',
          '-ar',
          '48000',
          '-ac',
          '2'
        );
      }

      args.push('-metadata:s:v:0', 'rotate=0', '-max_muxing_queue_size', '4096');
      if (!isRecordedStream) {
        args.push('-t', durStr);
      }
      if (formatMode === 'mov') {
        args.push('-f', 'mov', '-movflags', '+faststart', outPath);
      } else {
        args.push('-f', 'mp4', '-movflags', '+faststart', outPath);
      }

      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      job.proc = proc;

      let stderrTail = '';
      let progressBuf = '';
      const startedAt = Date.now();

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2500);
      });

      proc.stdout.on('data', (chunk: Buffer) => {
        progressBuf += chunk.toString('utf8');
        const lines = progressBuf.split(/\r?\n/);
        progressBuf = lines.pop() ?? '';

        let shouldEmit = false;
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const timeUs = parseFfmpegTimeUs(line);
          if (timeUs !== null) {
            const cur = Math.min(exportDuration, timeUs / 1_000_000);
            job.currentSec = cur;
            job.percent = Math.min(98, Math.max(2, Math.round((cur / exportDuration) * 97)));
            const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
            const effSpeed = cur / elapsedSec;
            if (effSpeed > 0.05) {
              job.speed = effSpeed;
              job.etaSec = Math.max(0, (exportDuration - cur) / effSpeed);
            }
          } else if (line.startsWith('fps=')) {
            const f = Number(line.slice(4));
            if (Number.isFinite(f) && f >= 0) job.fps = f;
          } else if (line.startsWith('speed=')) {
            const m = line.match(/speed=\s*([\d.]+)x/i);
            if (m) {
              const sp = Number(m[1]);
              if (Number.isFinite(sp) && sp > 0) {
                job.speed = sp;
                job.etaSec = Math.max(0, (exportDuration - job.currentSec) / sp);
              }
            }
          } else if (line.startsWith('progress=')) {
            shouldEmit = true;
          }
        }
        if (shouldEmit && job.status === 'running') {
          broadcastJob(job);
        }
      });

      proc.on('close', async (code) => {
        job.proc = undefined;
        job.finishedAt = Date.now();
        if (job.status === 'cancelled') {
          broadcastJob(job);
          void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
          return;
        }
        if (code === 0) {
          try {
            const stat = await fsp.stat(outPath);
            if (stat.size < 1024) {
              throw new Error('Output video file is empty or incomplete');
            }
            const outProbe = await probeMedia(outPath);
            if (outProbe.width <= 0 || outProbe.height <= 0 || outProbe.duration < 0.2) {
              throw new Error('Exported MP4 failed validation (missing video stream or duration)');
            }
            job.fileSizeBytes = stat.size;
            job.currentSec = job.totalSec;
            job.percent = 100;
            job.etaSec = 0;
            job.status = 'done';
            job.phase = 'done';
            broadcastJob(job);
            return;
          } catch (statErr) {
            job.status = 'error';
            job.phase = 'error';
            job.error = statErr instanceof Error ? statErr.message : 'Output file missing';
            broadcastJob(job);
            void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
            return;
          }
        }
        job.status = 'error';
        job.phase = 'error';
        job.error = stderrTail.trim() || `FFmpeg exited with code ${code}`;
        broadcastJob(job);
        void fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
      });

      proc.on('error', (err) => {
        job.proc = undefined;
        job.finishedAt = Date.now();
        job.status = 'error';
        job.phase = 'error';
        job.error = err.message;
        broadcastJob(job);
      });

      res.json(serializeJobProgress(job));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start video export job';
      res.status(500).json({ error: msg });
    }
  });

  // 4. Live Server-Sent Events (SSE) progress feed
  app.get('/api/export-jobs/:jobId/events', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Export job not found' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (payload: string) => {
      res.write(payload);
      if (job.status !== 'running') {
        res.end();
      }
    };

    // Immediately push current state
    send(`data: ${JSON.stringify(serializeJobProgress(job))}\n\n`);
    if (job.status !== 'running') return;

    job.listeners.add(send);
    req.on('close', () => {
      job.listeners.delete(send);
    });
  });

  // 5. Status snapshot fallback
  app.get('/api/export-jobs/:jobId/status', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Export job not found' });
      return;
    }
    res.json(serializeJobProgress(job));
  });

  // 6. Instant Cancel (kills FFmpeg immediately & cleans temp dir)
  app.post('/api/export-jobs/:jobId/cancel', (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job) {
      res.json({ ok: true });
      return;
    }
    if (job.status === 'running') {
      job.status = 'cancelled';
      job.phase = 'cancelled';
      if (job.proc && !job.proc.killed) {
        try {
          job.proc.kill('SIGTERM');
          setTimeout(() => {
            if (job.proc && !job.proc.killed) {
              try {
                job.proc.kill('SIGKILL');
              } catch {
                // ignore
              }
            }
          }, 1500).unref();
        } catch {
          // ignore
        }
      }
      broadcastJob(job);
    }
    res.json({ ok: true });
  });

  // 7. Streaming Download & Seekable MP4 Preview (supports HTTP Range 206 + ?inline=1)
  app.get('/api/export-jobs/:jobId/download', async (req, res) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_ID_REGEX.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job || job.status !== 'done') {
      res.status(404).json({ error: 'Export file is not ready.' });
      return;
    }
    try {
      const stat = await fsp.stat(job.outPath);
      const totalSize = stat.size;
      const isInline = req.query.inline === '1' || req.query.inline === 'true';
      const customName =
        typeof req.query.filename === 'string' && req.query.filename.trim()
          ? path.basename(req.query.filename.trim()).slice(0, 80)
          : job.filename;
      const asciiFallback =
        customName
          .replace(/[^a-zA-Z0-9._-]+/g, '_')
          .replace(/^_+|_+$/g, '') || job.filename;
      const encodedName = encodeURIComponent(customName);

      const mimeType = job.filename.toLowerCase().endsWith('.mov')
        ? 'video/quicktime'
        : 'video/mp4';
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader(
        'Content-Disposition',
        isInline
          ? `inline; filename="${asciiFallback}"`
          : `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`
      );

      const rangeHeader = req.headers.range;
      if (rangeHeader && typeof rangeHeader === 'string') {
        const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        const start = Number(match[1]);
        const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= totalSize || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        const rs = fs.createReadStream(job.outPath, { start, end });
        rs.on('error', () => {
          if (!res.headersSent) res.status(500).end();
          else res.end();
        });
        rs.pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(totalSize));
      const rs = fs.createReadStream(job.outPath);
      rs.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      rs.pipe(res);
    } catch {
      res.status(404).json({ error: 'Export file expired.' });
    }
  });
}
