import type { Character, StageAspectRatio, SubtitleCue } from '../types/studio';
import { renderMixedDubWav } from './audioUtils';
import {
  clearExportDirectoryHandle,
  loadExportDirectoryHandle,
  saveExportDirectoryHandle,
} from './studioPersistence';
import { SAFE_CHUNK_SIZE, uploadBlobChunkedParallel } from './fastMediaUpload';

export type ExportAspectRatio = StageAspectRatio | '4:5';

export type ExportPlatformId = 'auto' | 'youtube' | 'facebook' | 'tiktok';

export interface ExportPlatformPreset {
  id: ExportPlatformId;
  label: string;
  subLabel: string;
  aspectRatio: ExportAspectRatio | null;
  aspectBadge: string;
  recommendedResId?: ExportResolutionId;
}

export const EXPORT_PLATFORM_OPTIONS: ExportPlatformPreset[] = [
  {
    id: 'auto',
    label: 'Auto',
    subLabel: 'តាមទំហំដើម',
    aspectRatio: null,
    aspectBadge: 'Original',
  },
  {
    id: 'youtube',
    label: 'YouTube',
    subLabel: '1920×1080',
    aspectRatio: '16:9',
    aspectBadge: '16:9',
    recommendedResId: '1080p',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    subLabel: '1080×1350',
    aspectRatio: '4:5',
    aspectBadge: '4:5',
    recommendedResId: '1080p',
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    subLabel: '1080×1920',
    aspectRatio: '9:16',
    aspectBadge: '9:16',
    recommendedResId: '1080p',
  },
];

export type ExportResolutionId =
  | 'original'
  | '2k'
  | '4k'
  | '1080p'
  | '720p'
  | '480p'
  | 'live_wallpaper';

export type ExportSpeedMode = 'turbo' | 'sharp';
export type ExportBitrateMode = 'lower' | 'recommended' | 'higher';
export type ExportCodec = 'h264' | 'hevc';
export type ExportFormat = 'mp4' | 'mov';
export type ExportFrameRate = 24 | 25 | 30 | 50 | 60;

export function estimateExportFileSizeMB(
  durationSec: number,
  width: number,
  height: number,
  bitrateMode: ExportBitrateMode,
  fps: ExportFrameRate,
  codec: ExportCodec = 'h264'
): number {
  const safeDur = Math.max(1, Number.isFinite(durationSec) ? durationSec : 0);
  const pixels = Math.max(640 * 360, width * height);
  const baseMbps = (pixels / (1920 * 1080)) * 7.2;
  const bitrateMul = bitrateMode === 'higher' ? 1.45 : bitrateMode === 'lower' ? 0.62 : 1.0;
  const fpsMul = fps >= 50 ? 1.35 : fps <= 25 ? 0.9 : 1.0;
  const codecMul = codec === 'hevc' ? 0.72 : 1.0;
  const videoMbps = Math.max(1.2, baseMbps * bitrateMul * fpsMul * codecMul);
  const totalMbps = videoMbps + 0.192;
  return Math.max(0.2, (totalMbps * safeDur) / 8);
}

export interface ExportResolutionPreset {
  id: ExportResolutionId;
  label: string;
  width: number;
  height: number;
  bitrate: number;
  fps: number;
  description: string;
}

export const ORIGINAL_HD_PRESET: ExportResolutionPreset = {
  id: 'original',
  label: 'Original HD',
  width: 1920,
  height: 1080,
  bitrate: 10_000_000,
  fps: 30,
  description: 'រក្សាទំហំកម្រិត HD ដើម',
};

export const EXPORT_RESOLUTION_OPTIONS: ExportResolutionPreset[] = [
  {
    id: '2k',
    label: '2K Ultra HD',
    width: 2560,
    height: 1440,
    bitrate: 12_000_000,
    fps: 30,
    description: '2560×1440 QHD',
  },
  {
    id: '4k',
    label: '4K Ultra HD',
    width: 3840,
    height: 2160,
    bitrate: 20_000_000,
    fps: 30,
    description: '3840×2160 UHD',
  },
  {
    id: '1080p',
    label: '1080P FHD',
    width: 1920,
    height: 1080,
    bitrate: 8_000_000,
    fps: 30,
    description: '1920×1080 Full HD',
  },
  {
    id: '720p',
    label: '720P',
    width: 1280,
    height: 720,
    bitrate: 4_500_000,
    fps: 30,
    description: '1280×720 HD',
  },
  {
    id: '480p',
    label: '480P',
    width: 854,
    height: 480,
    bitrate: 2_200_000,
    fps: 30,
    description: '854×480 SD',
  },
  {
    id: 'live_wallpaper',
    label: 'Live Wallpaper',
    width: 1080,
    height: 1920,
    bitrate: 10_000_000,
    fps: 60,
    description: '1080×1920 · 60fps Loop',
  },
];

export interface DirectoryHandleLike {
  name: string;
  queryPermission?: (opts: { mode: 'readwrite' | 'read' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (opts: { mode: 'readwrite' | 'read' }) => Promise<'granted' | 'denied' | 'prompt'>;
  getFileHandle: (
    name: string,
    opts?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<
      WritableStream<Uint8Array> & {
        write: (data: Blob | ArrayBuffer | Uint8Array | string) => Promise<void>;
        close: () => Promise<void>;
        abort?: () => Promise<void>;
      }
    >;
  }>;
}

export interface ExportProgressEvent {
  percent: number;
  label: string;
  phase: 'uploading' | 'preparing' | 'rendering' | 'saving';
  engineMode?: 'instant_copy' | 'turbo_multicore' | 'ultra_sharp' | 'browser_fallback';
  engineLabel?: string;
  currentSec?: number;
  totalSec?: number;
  speed?: number;
  fps?: number;
  etaSec?: number | null;
  uploadMBps?: number;
}

export interface ExportVideoResult {
  downloadUrl?: string;
  previewUrl?: string;
  blob?: Blob;
  ext: 'mp4' | 'mov' | 'webm';
  width: number;
  height: number;
  fileSizeBytes: number;
  elapsedSec: number;
  engineLabel: string;
  engineMode: 'instant_copy' | 'turbo_multicore' | 'ultra_sharp' | 'browser_fallback';
}

export function isFolderPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export async function getSavedOutputDirectory(): Promise<DirectoryHandleLike | null> {
  const raw = await loadExportDirectoryHandle();
  if (!raw || typeof raw !== 'object' || !('getFileHandle' in raw)) return null;
  return raw as DirectoryHandleLike;
}

export async function pickAndSaveOutputDirectory(): Promise<{
  handle: DirectoryHandleLike | null;
  error?: string;
}> {
  if (!isFolderPickerSupported()) {
    return {
      handle: null,
      error:
        'Browser នេះឬផ្ទាំង Preview មិនអនុញ្ញាតឱ្យរើស Folder ផ្ទាល់ — សូមបើកតាម PC Tool / ផ្ទាំងពេញ ឬរក្សាទុកចូល Downloads ដោយស្វ័យប្រវត្តិ។',
    };
  }
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: 'readwrite' | 'read' }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    await saveExportDirectoryHandle(handle);
    return { handle };
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'AbortError') return { handle: null };
    return {
      handle: null,
      error:
        name === 'SecurityError'
          ? 'សូមទាញយក PC Tool ឬបើកផ្ទាំងពេញដើម្បីជ្រើស Folder កុំព្យូទ័រផ្ទាល់ — បច្ចុប្បន្ននឹងរក្សាទុកចូល Downloads ដោយស្វ័យប្រវត្តិ។'
          : err instanceof Error
            ? err.message
            : 'Cannot open folder picker',
    };
  }
}

export async function resetSavedOutputDirectory(): Promise<void> {
  await clearExportDirectoryHandle();
}

export async function saveFileToDirectoryOrDownload(
  dirHandle: DirectoryHandleLike | null,
  filename: string,
  content: Blob | string
): Promise<{ savedToFolder: boolean; folderName?: string }> {
  const blob =
    typeof content === 'string'
      ? new Blob(['\uFEFF' + content], { type: 'text/plain;charset=utf-8' })
      : content;

  if (dirHandle) {
    try {
      let perm = dirHandle.queryPermission
        ? await dirHandle.queryPermission({ mode: 'readwrite' })
        : 'granted';
      if (perm !== 'granted' && dirHandle.requestPermission) {
        perm = await dirHandle.requestPermission({ mode: 'readwrite' });
      }
      if (perm === 'granted') {
        const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        return { savedToFolder: true, folderName: dirHandle.name };
      }
    } catch {
      // Fall back to direct PC download
    }
  }

  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
  return { savedToFolder: false };
}

export async function ensureDirectoryWritePermission(
  dirHandle: DirectoryHandleLike | null
): Promise<boolean> {
  if (!dirHandle) return false;
  try {
    let perm = dirHandle.queryPermission
      ? await dirHandle.queryPermission({ mode: 'readwrite' })
      : 'granted';
    if (perm !== 'granted' && dirHandle.requestPermission) {
      perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    }
    return perm === 'granted';
  } catch {
    return false;
  }
}

export function isSaveFilePickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
  );
}

function hasValidMp4OrMovFtypHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  // Standard ISO BMFF box: bytes [4..7] === 'ftyp'
  return (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

const MAX_IN_MEMORY_VERIFIED_SAVE_BYTES = 450 * 1024 * 1024;

/**
 * Fetches & verifies the rendered MP4/MOV binary header (ftyp box + non-truncated byte size)
 * before saving into the user's PC Folder / Save As dialog / browser Downloads via ObjectURL.
 * For ultra-large files (>450MB), streams directly to disk writable.
 */
export async function saveExportResultToPC(
  dirHandle: DirectoryHandleLike | null,
  filename: string,
  result: ExportVideoResult,
  signal?: AbortSignal,
  options?: { allowSaveFilePicker?: boolean }
): Promise<{ savedToFolder: boolean; folderName?: string; cancelled?: boolean; blob?: Blob }> {
  const safeFilename = filename.endsWith(`.${result.ext}`) ? filename : `${filename}.${result.ext}`;

  if (result.blob && !result.downloadUrl) {
    const saved = await saveFileToDirectoryOrDownload(dirHandle, safeFilename, result.blob);
    return { ...saved, blob: result.blob };
  }

  const downloadUrl = result.downloadUrl;
  if (!downloadUrl) {
    throw new Error('Missing export download source.');
  }
  const urlWithName = `${downloadUrl}${downloadUrl.includes('?') ? '&' : '?'}filename=${encodeURIComponent(safeFilename)}`;

  const verifyVideoBlob = async (blob: Blob): Promise<void> => {
    if (blob.size < 1024) {
      throw new Error('Exported video file is empty or incomplete.');
    }
    if (result.fileSizeBytes > 0 && blob.size < result.fileSizeBytes * 0.9) {
      throw new Error(
        `Exported video download was incomplete (${blob.size} / ${result.fileSizeBytes} bytes).`
      );
    }
    if (result.ext === 'mp4' || result.ext === 'mov') {
      const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
      if (!hasValidMp4OrMovFtypHeader(head)) {
        throw new Error('Downloaded video has an invalid MP4 container header — please retry Export.');
      }
    }
  };

  const fetchVerifiedVideoBlob = async (): Promise<Blob> => {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(urlWithName, { signal, cache: 'no-store' });
        if (!resp.ok) {
          let errMsg = `Download error (${resp.status})`;
          try {
            const errJson = (await resp.json()) as { error?: string };
            if (errJson?.error) errMsg = errJson.error;
          } catch {
            // ignore non-json body
          }
          throw new Error(errMsg);
        }
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) {
          throw new Error(`Unexpected response type while downloading video (${ct}).`);
        }
        const blob = await resp.blob();
        await verifyVideoBlob(blob);
        return blob;
      } catch (err) {
        if (signal?.aborted) throw new Error('Export cancelled');
        lastErr = err;
        if (attempt === 0) {
          await new Promise((r) => window.setTimeout(r, 350));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Failed to download exported MP4');
  };

  const streamToWritable = async (writable: {
    write: (data: Blob | ArrayBuffer | Uint8Array | string) => Promise<void>;
    close: () => Promise<void>;
    abort?: () => Promise<void>;
  }): Promise<Blob | undefined> => {
    if (result.fileSizeBytes <= MAX_IN_MEMORY_VERIFIED_SAVE_BYTES) {
      const blob = await fetchVerifiedVideoBlob();
      try {
        await writable.write(blob);
        await writable.close();
        return blob;
      } catch (err) {
        await writable.abort?.().catch(() => {});
        throw err;
      }
    }

    const resp = await fetch(urlWithName, { signal, cache: 'no-store' });
    if (!resp.ok) throw new Error(`Download stream error (${resp.status})`);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) {
      throw new Error(`Unexpected response type while downloading video (${ct}).`);
    }
    try {
      if (resp.body && typeof resp.body.pipeTo === 'function') {
        await resp.body.pipeTo(writable as unknown as WritableStream<Uint8Array>);
        return undefined;
      }
      const blob = await resp.blob();
      await verifyVideoBlob(blob);
      await writable.write(blob);
      await writable.close();
      return blob;
    } catch (err) {
      await writable.abort?.().catch(() => {});
      throw err;
    }
  };

  if (dirHandle) {
    try {
      const granted = await ensureDirectoryWritePermission(dirHandle);
      if (granted) {
        const fileHandle = await dirHandle.getFileHandle(safeFilename, { create: true });
        const writable = await fileHandle.createWritable();
        const blob = await streamToWritable(writable);
        return { savedToFolder: true, folderName: dirHandle.name, blob };
      }
    } catch (err) {
      if (signal?.aborted) throw new Error('Export cancelled');
      console.warn('Folder stream write fallback to Downloads:', err);
    }
  }

  if (options?.allowSaveFilePicker && isSaveFilePickerSupported()) {
    try {
      const picker = (
        window as unknown as {
          showSaveFilePicker: (opts?: {
            suggestedName?: string;
            types?: Array<{ description?: string; accept: Record<string, string[]> }>;
          }) => Promise<{
            name?: string;
            createWritable: () => Promise<{
              write: (data: Blob | ArrayBuffer | Uint8Array | string) => Promise<void>;
              close: () => Promise<void>;
              abort?: () => Promise<void>;
            }>;
          }>;
        }
      ).showSaveFilePicker;
      const fileHandle = await picker({
        suggestedName: safeFilename,
        types: [
          result.ext === 'mov'
            ? {
                description: 'MOV Video File',
                accept: { 'video/quicktime': ['.mov'] },
              }
            : {
                description: 'MP4 Video File',
                accept: { 'video/mp4': ['.mp4'] },
              },
        ],
      });
      const writable = await fileHandle.createWritable();
      const blob = await streamToWritable(writable);
      return { savedToFolder: true, folderName: fileHandle.name || safeFilename, blob };
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'AbortError') {
        return { savedToFolder: false, cancelled: true };
      }
      // SecurityError / NotAllowedError inside iframe -> fall cleanly through to verified Blob download
    }
  }

  if (result.fileSizeBytes <= MAX_IN_MEMORY_VERIFIED_SAVE_BYTES) {
    const verifiedBlob = await fetchVerifiedVideoBlob();
    const blobUrl = URL.createObjectURL(verifiedBlob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeFilename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    return { savedToFolder: false, blob: verifiedBlob };
  }

  const a = document.createElement('a');
  a.href = urlWithName;
  a.download = safeFilename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return { savedToFolder: false };
}

async function computeFastBlobFingerprint(blob: Blob, prefix: string): Promise<string> {
  // Samples head, 25%, 50%, 75%, tail + exact byte size -> fast (<4ms) & collision-resistant even for padded WAVs!
  const sampleSize = 8192;
  const offsets = [
    0,
    Math.floor(blob.size * 0.25),
    Math.floor(blob.size * 0.5),
    Math.floor(blob.size * 0.75),
    Math.max(0, blob.size - sampleSize),
  ];
  const slices = await Promise.all(
    offsets.map((off) => blob.slice(off, Math.min(blob.size, off + sampleSize)).arrayBuffer())
  );
  const totalBytes = slices.reduce((sum, s) => sum + s.byteLength, 0);
  const combined = new Uint8Array(totalBytes + 16);
  let pos = 0;
  for (const s of slices) {
    combined.set(new Uint8Array(s), pos);
    pos += s.byteLength;
  }
  const dv = new DataView(combined.buffer, totalBytes, 16);
  dv.setFloat64(0, blob.size);
  dv.setUint32(8, blob.type.length);

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hashBuf = await crypto.subtle.digest('SHA-256', combined);
    const hex = Array.from(new Uint8Array(hashBuf))
      .slice(0, 12)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `${prefix}_${hex}`;
  }
  let h = 2166136261;
  for (let i = 0; i < combined.length; i++) {
    h ^= combined[i];
    h = Math.imul(h, 16777619);
  }
  return `${prefix}_${(h >>> 0).toString(16)}_${blob.size.toString(16)}`;
}

async function uploadBlobStreaming(
  url: string,
  blob: Blob,
  signal: AbortSignal | undefined,
  onUploadProgress?: (ratio: number, speedMBps: number) => void
): Promise<void> {
  // Any file > 12MB uses 4-stream parallel 6MB chunked upload -> 100% immune to Cloud Run 32MB HTTP 413!
  if (blob.size > 12 * 1024 * 1024) {
    const [baseUrl, queryStr = ''] = url.split('?');
    await uploadBlobChunkedParallel({
      blob,
      chunkSize: SAFE_CHUNK_SIZE,
      concurrency: 4,
      signal,
      buildChunkUrl: (offset) =>
        `${baseUrl}/chunk?offset=${offset}${queryStr ? `&${queryStr}` : ''}`,
      onProgress: (info) => {
        onUploadProgress?.(info.ratio, info.speedMBps);
      },
    });
    if (signal?.aborted) throw new Error('Export cancelled');
    const completeResp = await fetch(`${baseUrl}/complete`, {
      method: 'POST',
      signal,
    });
    if (!completeResp.ok) {
      const errJson = (await completeResp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Failed to finalize upload (${completeResp.status})`);
    }
    return;
  }

  const maxRetries = 2;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('Export cancelled'));
          return;
        }
        const xhr = new XMLHttpRequest();
        const started = performance.now();

        const onAbort = () => {
          try {
            xhr.abort();
          } catch {
            // ignore
          }
          reject(new Error('Export cancelled'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const cleanup = () => {
          signal?.removeEventListener('abort', onAbort);
        };

        xhr.open('PUT', url, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const elapsed = Math.max(0.1, (performance.now() - started) / 1000);
            const mbps = ev.loaded / (1024 * 1024) / elapsed;
            onUploadProgress?.(Math.min(1, ev.loaded / ev.total), mbps);
          }
        };

        xhr.onload = () => {
          cleanup();
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            let msg = `Upload failed (${xhr.status})`;
            try {
              const parsed = JSON.parse(xhr.responseText) as { error?: string };
              if (parsed?.error) msg = parsed.error;
            } catch {
              // ignore
            }
            const err = new Error(msg) as Error & { status?: number };
            err.status = xhr.status;
            reject(err);
          }
        };

        xhr.onerror = () => {
          cleanup();
          reject(new Error('Network error while uploading media to Turbo Engine'));
        };

        xhr.onabort = () => {
          cleanup();
          reject(new Error('Export cancelled'));
        };

        xhr.send(blob);
      });
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = (err as { status?: number })?.status;
      if (signal?.aborted || msg === 'Export cancelled') throw new Error('Export cancelled');
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) throw err;
      if (attempt >= maxRetries) throw err;
      await new Promise((r) => window.setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

export function resolveExportDimensions(
  preset: ExportResolutionPreset,
  aspectRatio: ExportAspectRatio,
  videoNaturalW = 0,
  videoNaturalH = 0
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, n & ~1);
  if (preset.id === 'original' && aspectRatio === 'fill' && videoNaturalW >= 320 && videoNaturalH >= 240) {
    const maxDim = Math.max(videoNaturalW, videoNaturalH);
    if (maxDim > 3840) {
      const scale = 3840 / maxDim;
      return { width: even(Math.round(videoNaturalW * scale)), height: even(Math.round(videoNaturalH * scale)) };
    }
    if (maxDim < 720) {
      const scale = 1280 / maxDim;
      return { width: even(Math.round(videoNaturalW * scale)), height: even(Math.round(videoNaturalH * scale)) };
    }
    return { width: even(videoNaturalW), height: even(videoNaturalH) };
  }

  if (preset.id === 'live_wallpaper') {
    if (aspectRatio === '16:9') return { width: 1920, height: 1080 };
    if (aspectRatio === '4:5') return { width: 1080, height: 1350 };
    if (aspectRatio === '1:1') return { width: 1440, height: 1440 };
    return { width: 1080, height: 1920 };
  }

  const shortSide = Math.min(preset.width, preset.height);
  const longSide = Math.max(preset.width, preset.height);

  if (aspectRatio === '4:5') {
    const width = even(shortSide);
    const height = even(Math.round((width * 5) / 4));
    return { width, height };
  }

  const isPortrait =
    aspectRatio === '9:16' ||
    (aspectRatio === 'fill' && videoNaturalH > videoNaturalW && videoNaturalW > 0);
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

function resolveCanvasDimensions(
  preset: ExportResolutionPreset,
  aspectRatio: ExportAspectRatio,
  videoNaturalW: number,
  videoNaturalH: number
): { width: number; height: number } {
  return resolveExportDimensions(preset, aspectRatio, videoNaturalW, videoNaturalH);
}

function pickSupportedVideoMimeType(): { mimeType: string; isNativeMp4: boolean } {
  // Prefer WebM first because Chrome MediaRecorder's video/mp4 emits fragmented streaming chunks
  // without mvhd duration (0:00:00 in Windows Media Player) until remuxed by FFmpeg.
  const candidates = [
    { mime: 'video/webm;codecs=vp9,opus', mp4: false },
    { mime: 'video/webm;codecs=vp8,opus', mp4: false },
    { mime: 'video/webm', mp4: false },
    { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', mp4: true },
    { mime: 'video/mp4;codecs=avc1,mp4a.40.2', mp4: true },
    { mime: 'video/mp4', mp4: true },
  ];
  for (const item of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(item.mime)) {
      return { mimeType: item.mime, isNativeMp4: item.mp4 };
    }
  }
  return { mimeType: 'video/webm', isNativeMp4: false };
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const test = current ? `${current} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = w;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

export interface VideoExportParams {
  resolution: ExportResolutionPreset;
  aspectRatio: ExportAspectRatio;
  platformId?: ExportPlatformId;
  speedMode?: ExportSpeedMode;
  bitrateMode?: ExportBitrateMode;
  codec?: ExportCodec;
  format?: ExportFormat;
  fps?: ExportFrameRate;
  videoUrl: string | null;
  videoBlob?: Blob | null;
  mergeVideos?: Array<{ url: string | null; blob?: Blob | null; name?: string }>;
  videoClipStart?: number;
  videoClipIn?: number;
  videoClipDuration?: number;
  audioUrl: string | null;
  bgmAudioUrl?: string | null;
  cues: SubtitleCue[];
  characters?: Character[];
  totalDuration: number;
  stageTitle: string;
  baseFileName?: string;
  exactSyncLock: boolean;
  syncOffsetMs: number;
  keepNormalVoiceSpeed: boolean;
  originalAudioMute: boolean;
  suppressOriginalAudio?: boolean;
  duckingLevel: number;
  burnSubtitles: boolean;
  isRecordedStream?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: ExportProgressEvent) => void;
}

interface ServerJobEvent {
  jobId: string;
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
  filename: string;
  error?: string;
}

async function renderViaTurboServerEngine(
  params: VideoExportParams,
  startedWallMs: number
): Promise<ExportVideoResult> {
  const {
    resolution,
    aspectRatio,
    platformId = 'auto',
    speedMode = 'turbo',
    bitrateMode = 'recommended',
    codec = 'h264',
    format = 'mp4',
    fps = 30,
    videoUrl,
    videoBlob: directVideoBlob,
    mergeVideos,
    videoClipStart,
    videoClipIn,
    videoClipDuration,
    audioUrl,
    bgmAudioUrl,
    cues,
    characters = [],
    totalDuration,
    stageTitle,
    baseFileName,
    exactSyncLock,
    syncOffsetMs,
    keepNormalVoiceSpeed,
    originalAudioMute,
    suppressOriginalAudio = false,
    duckingLevel,
    burnSubtitles,
    isRecordedStream = false,
    signal,
    onProgress,
  } = params;

  if (signal?.aborted) throw new Error('Export cancelled');

  let videoKey: string | null = null;
  let videoKeys: string[] | undefined = undefined;
  let audioKey: string | null = null;
  let dubWavKey: string | null = null;

  const ensureVideoUploaded = async (
    srcUrl: string | null,
    srcBlob: Blob | null | undefined,
    pctStart: number,
    pctSpan: number,
    labelPrefix: string
  ): Promise<string> => {
    const blob =
      srcBlob && srcBlob.size >= 64
        ? srcBlob
        : await fetch(srcUrl!, { signal }).then((r) => r.blob());
    if (blob.size < 64) throw new Error('មិនអាចអានឯកសារវីដេអូដើមបានទេ');
    const key = await computeFastBlobFingerprint(blob, 'vid');
    const cacheCheck = await fetch(`/api/export-media/${key}`, { signal }).then((r) =>
      r.ok ? (r.json() as Promise<{ exists?: boolean }>) : { exists: false }
    );
    if (!cacheCheck.exists) {
      const sizeMB = (blob.size / (1024 * 1024)).toFixed(1);
      await uploadBlobStreaming(
        `/api/export-media/${key}?kind=video`,
        blob,
        signal,
        (ratio, mbps) => {
          onProgress?.({
            percent: Math.round(pctStart + ratio * pctSpan),
            phase: 'uploading',
            label: `${labelPrefix} (${sizeMB} MB)...`,
            uploadMBps: Number(mbps.toFixed(1)),
          });
        }
      );
    }
    return key;
  };

  // 1. Stream source video(s) directly to Turbo Server Cache (instant skip if already cached!)
  if (mergeVideos && mergeVideos.length >= 2) {
    const keys: string[] = [];
    const perSpan = 16 / mergeVideos.length;
    for (let i = 0; i < mergeVideos.length; i++) {
      const mv = mergeVideos[i];
      onProgress?.({
        percent: Math.round(3 + i * perSpan),
        phase: 'uploading',
        label: `កំពុងបញ្ជូនវីដេអូ [${i + 1}/${mergeVideos.length}] ${mv.name || ''}...`,
      });
      const k = await ensureVideoUploaded(
        mv.url,
        mv.blob,
        3 + i * perSpan,
        perSpan,
        `[${i + 1}/${mergeVideos.length}] កំពុងបញ្ជូនវីដេអូ`
      );
      keys.push(k);
    }
    videoKeys = keys;
  } else if (directVideoBlob || videoUrl) {
    onProgress?.({
      percent: 3,
      phase: 'uploading',
      label: 'កំពុងត្រួតពិនិត្យវីដេអូដើមសម្រាប់ Turbo Engine...',
    });
    videoKey = await ensureVideoUploaded(
      videoUrl,
      directVideoBlob,
      4,
      16,
      'កំពុងបញ្ជូនវីដេអូទៅ Turbo Engine'
    );
  }

  const hasAnyVideo = Boolean(videoKey || (videoKeys && videoKeys.length > 0));
  const effectiveBgAudioUrl = bgmAudioUrl || (!hasAnyVideo ? audioUrl : null);
  if (effectiveBgAudioUrl && !originalAudioMute) {
    const resp = await fetch(effectiveBgAudioUrl, { signal });
    const audioBlob = await resp.blob();
    if (audioBlob.size >= 64) {
      audioKey = await computeFastBlobFingerprint(audioBlob, 'aud');
      const cacheCheck = await fetch(`/api/export-media/${audioKey}`, { signal }).then((r) =>
        r.ok ? (r.json() as Promise<{ exists?: boolean }>) : { exists: false }
      );
      if (!cacheCheck.exists) {
        await uploadBlobStreaming(`/api/export-media/${audioKey}?kind=audio`, audioBlob, signal);
      }
    }
  }

  if (signal?.aborted) throw new Error('Export cancelled');

  // 2. Render ONLY the lightweight Khmer dubbed voices WAV (never decodes the giant video in browser!)
  const readyCues = cues.filter((c) => Boolean(c.audioUrl));
  if (readyCues.length > 0) {
    onProgress?.({
      percent: 21,
      phase: 'preparing',
      label: `កំពុងរៀបចំសំឡេងបញ្ចូលខ្មែរ (${readyCues.length} ឃ្លា)...`,
    });
    const maxCueEnd = cues.reduce((m, c) => Math.max(m, c.end), 0);
    const dubDur = Math.max(2, totalDuration > 0 ? totalDuration : maxCueEnd + 0.25);
    const dubWav = await renderMixedDubWav(
      readyCues,
      dubDur,
      exactSyncLock,
      syncOffsetMs,
      keepNormalVoiceSpeed,
      characters
    );
    const baseFp = await computeFastBlobFingerprint(dubWav, 'dub');
    dubWavKey = `${baseFp}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await uploadBlobStreaming(`/api/export-media/${dubWavKey}?kind=audio`, dubWav, signal);
  }

  if (signal?.aborted) throw new Error('Export cancelled');

  // 3. Launch Multi-Core FFmpeg Turbo Job
  onProgress?.({
    percent: 25,
    phase: 'preparing',
    label: `កំពុងបើកម៉ាស៊ីន Turbo Multi-Core (${resolution.label})...`,
  });

  const jobPayload = JSON.stringify({
    videoKey,
    videoKeys,
    audioKey,
    dubWavKey,
    videoClipStart,
    videoClipIn,
    videoClipDuration,
    resolutionId: resolution.id,
    aspectRatio,
    platformId,
    speedMode,
    bitrateMode,
    codec,
    format,
    fps,
    stageTitle,
    baseFileName,
    totalDuration,
    burnSubtitles,
    originalAudioMute,
    suppressOriginalAudio,
    duckingLevel,
    isRecordedStream,
    cues: cues.map((c) => ({
      start: c.start,
      end: c.end,
      kmText: c.kmText || '',
    })),
  });

  let createRes: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      createRes = await fetch('/api/export-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: jobPayload,
      });
      if (createRes.ok || (createRes.status >= 400 && createRes.status < 500 && createRes.status !== 408 && createRes.status !== 429)) {
        break;
      }
    } catch (err) {
      if (signal?.aborted || attempt >= 1) throw err;
    }
    await new Promise((r) => window.setTimeout(r, 600));
  }

  if (!createRes || !createRes.ok) {
    const errJson = createRes
      ? ((await createRes.json().catch(() => ({}))) as { error?: string })
      : {};
    throw new Error(errJson.error || `Turbo Engine error (${createRes?.status ?? 503})`);
  }

  const initialJob = (await createRes.json()) as ServerJobEvent;
  const { jobId } = initialJob;

  // 4. Listen to live SSE FFmpeg progress stream (with automatic cancel propagation)
  const finalEvent = await new Promise<ServerJobEvent>((resolve, reject) => {
    let settled = false;
    let pollTimer: number | null = null;
    const es = new EventSource(`/api/export-jobs/${jobId}/events`);

    const finish = (err: Error | null, evt?: ServerJobEvent) => {
      if (settled) return;
      settled = true;
      es.close();
      if (pollTimer !== null) window.clearInterval(pollTimer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else if (evt) resolve(evt);
    };

    const handleJobUpdate = (data: ServerJobEvent) => {
      if (data.status === 'done') {
        onProgress?.({
          percent: 98,
          phase: 'saving',
          engineMode: data.engineMode,
          engineLabel: data.engineLabel,
          currentSec: data.totalSec,
          totalSec: data.totalSec,
          speed: data.speed,
          fps: data.fps,
          etaSec: 0,
          label: `រួចរាល់ ${resolution.label}! កំពុងរក្សាទុកចូលកុំព្យូទ័រ...`,
        });
        finish(null, data);
        return;
      }
      if (data.status === 'cancelled') {
        finish(new Error('Export cancelled'));
        return;
      }
      if (data.status === 'error') {
        finish(new Error(data.error || 'FFmpeg video export failed'));
        return;
      }

      const scaledPct = 25 + Math.round((Math.min(100, Math.max(0, data.percent)) / 100) * 72);
      const modePrefix =
        data.engineMode === 'instant_copy'
          ? `កំពុងបញ្ចូលសំឡេង Instant Copy ${resolution.label}`
          : `កំពុង Render ${resolution.label} (${data.currentSec.toFixed(1)}s / ${data.totalSec.toFixed(1)}s)`;

      onProgress?.({
        percent: Math.min(97, scaledPct),
        phase: 'rendering',
        engineMode: data.engineMode,
        engineLabel: data.engineLabel,
        currentSec: data.currentSec,
        totalSec: data.totalSec,
        speed: data.speed,
        fps: data.fps,
        etaSec: data.etaSec,
        label: modePrefix,
      });
    };

    const onAbort = () => {
      void fetch(`/api/export-jobs/${jobId}/cancel`, { method: 'POST' }).catch(() => {});
      finish(new Error('Export cancelled'));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as ServerJobEvent;
        handleJobUpdate(parsed);
      } catch {
        // ignore malformed tick
      }
    };

    es.onerror = () => {
      // Keep fallback status polling alive if SSE hiccups
      if (pollTimer === null && !settled) {
        pollTimer = window.setInterval(async () => {
          try {
            const st = await fetch(`/api/export-jobs/${jobId}/status`);
            if (!st.ok) {
              finish(new Error(`Lost connection to export job (${st.status})`));
              return;
            }
            const parsed = (await st.json()) as ServerJobEvent;
            handleJobUpdate(parsed);
          } catch {
            // retry on next interval
          }
        }, 1200);
      }
    };
  });

  return {
    downloadUrl: `/api/export-jobs/${jobId}/download`,
    previewUrl: `/api/export-jobs/${jobId}/download?inline=1`,
    ext: format,
    width: finalEvent.width,
    height: finalEvent.height,
    fileSizeBytes: finalEvent.fileSizeBytes,
    elapsedSec: (performance.now() - startedWallMs) / 1000,
    engineLabel: finalEvent.engineLabel,
    engineMode: finalEvent.engineMode,
  };
}

async function renderFallbackBrowserVideo(
  params: VideoExportParams,
  startedWallMs: number
): Promise<ExportVideoResult> {
  const {
    resolution,
    aspectRatio,
    videoUrl,
    audioUrl,
    bgmAudioUrl,
    cues,
    totalDuration,
    stageTitle,
    exactSyncLock,
    syncOffsetMs,
    keepNormalVoiceSpeed,
    originalAudioMute,
    duckingLevel,
    burnSubtitles,
    signal,
    onProgress,
  } = params;

  if (signal?.aborted) throw new Error('Export cancelled');

  onProgress?.({
    percent: 8,
    phase: 'preparing',
    engineMode: 'browser_fallback',
    engineLabel: 'Offline Browser Renderer',
    label: 'កំពុងរៀបចំសំឡេងខ្មែរ (Offline Mode)...',
  });

  let videoEl: HTMLVideoElement | null = null;
  let naturalW = 0;
  let naturalH = 0;
  let mediaDuration = totalDuration;

  if (videoUrl) {
    videoEl = document.createElement('video');
    videoEl.src = videoUrl;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      if (!videoEl) return resolve();
      videoEl.onloadedmetadata = () => resolve();
      videoEl.onerror = () => reject(new Error('មិនអាចអានឯកសារវីដេអូដើមបានទេ'));
    });
    naturalW = videoEl.videoWidth || 1280;
    naturalH = videoEl.videoHeight || 720;
    if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
      mediaDuration = Math.max(mediaDuration, videoEl.duration);
    }
    if (resolution.id === 'live_wallpaper') {
      videoEl.loop = true;
    }
  }

  const maxCueEnd = cues.reduce((m, c) => Math.max(m, c.end), 0);
  const exportDuration = Math.max(2, Math.min(Math.max(mediaDuration, maxCueEnd + 0.5), 3600));
  const { width, height } = resolveCanvasDimensions(resolution, aspectRatio, naturalW, naturalH);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const liveAudioCtx = new AudioCtx();
  const sampleRate = liveAudioCtx.sampleRate || 48000;
  const offline = new OfflineAudioContext(2, Math.ceil(exportDuration * sampleRate), sampleRate);

  const readyCues = cues.filter((c) => Boolean(c.audioUrl));
  if (readyCues.length > 0) {
    const dubWav = await renderMixedDubWav(
      readyCues,
      exportDuration,
      exactSyncLock,
      syncOffsetMs,
      keepNormalVoiceSpeed,
      params.characters || []
    );
    const dubBuf = await offline.decodeAudioData(await dubWav.arrayBuffer());
    const dubSrc = offline.createBufferSource();
    dubSrc.buffer = dubBuf;
    dubSrc.connect(offline.destination);
    dubSrc.start(0);
  }

  const bgUrl = bgmAudioUrl || videoUrl || audioUrl;
  if (bgUrl && !originalAudioMute) {
    try {
      const resp = await fetch(bgUrl);
      const arr = await resp.arrayBuffer();
      const bgBuf = await offline.decodeAudioData(arr);
      const bgSrc = offline.createBufferSource();
      bgSrc.buffer = bgBuf;
      const bgGain = offline.createGain();
      bgGain.gain.setValueAtTime(1.0, 0);
      const duckFactor = Math.max(0.05, Math.min(1, 1 - duckingLevel));
      for (const c of readyCues) {
        const s = Math.max(0, c.start);
        const e = Math.min(exportDuration, c.end);
        if (e > s) {
          bgGain.gain.setValueAtTime(duckFactor, s);
          bgGain.gain.setValueAtTime(1.0, e);
        }
      }
      bgSrc.connect(bgGain);
      bgGain.connect(offline.destination);
      bgSrc.start(0);
    } catch {
      // ignore missing audio track
    }
  }

  const mixedAudioBuffer = await offline.startRendering();
  const streamDest = liveAudioCtx.createMediaStreamDestination();
  const audioSource = liveAudioCtx.createBufferSource();
  audioSource.buffer = mixedAudioBuffer;
  audioSource.connect(streamDest);

  const videoStream = canvas.captureStream(resolution.fps);
  const combinedStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...streamDest.stream.getAudioTracks(),
  ]);

  const { mimeType, isNativeMp4 } = pickSupportedVideoMimeType();
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: resolution.bitrate,
    audioBitsPerSecond: 192_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    recorder.onerror = () => reject(new Error('MediaRecorder encoding error'));
  });

  const sortedCues = [...cues].sort((a, b) => a.start - b.start);

  const drawFrame = (elapsedSec: number) => {
    ctx.fillStyle = '#090b10';
    ctx.fillRect(0, 0, width, height);

    if (videoEl && videoEl.readyState >= 2) {
      const vw = videoEl.videoWidth || width;
      const vh = videoEl.videoHeight || height;
      const scale = Math.min(width / vw, height / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(videoEl, (width - dw) / 2, (height - dh) / 2, dw, dh);
    } else {
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.42,
        width * 0.05,
        width * 0.5,
        height * 0.45,
        Math.max(width, height) * 0.65
      );
      grad.addColorStop(0, '#13273d');
      grad.addColorStop(0.55, '#0c111d');
      grad.addColorStop(1, '#07090e');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      if (stageTitle) {
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `600 ${Math.round(height * 0.028)}px "Kantumruy Pro", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(stageTitle.slice(0, 48), width / 2, height * 0.28);
      }
    }

    if (burnSubtitles) {
      const activeCue = sortedCues.find((c) => elapsedSec >= c.start && elapsedSec <= c.end);
      const subText = (activeCue?.kmText || '').trim();
      if (subText) {
        const fontSize = Math.max(18, Math.round(height * 0.038));
        ctx.font = `600 ${fontSize}px "Kantumruy Pro", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = wrapCanvasText(ctx, subText, width * 0.82);
        const lineHeight = fontSize * 1.38;
        const boxHeight = lines.length * lineHeight + fontSize * 0.7;
        const boxWidth = Math.min(
          width * 0.9,
          Math.max(...lines.map((l) => ctx.measureText(l).width)) + fontSize * 1.6
        );
        const boxY = height - height * 0.08 - boxHeight;

        ctx.fillStyle = 'rgba(8, 10, 16, 0.78)';
        ctx.beginPath();
        ctx.roundRect((width - boxWidth) / 2, boxY, boxWidth, boxHeight, Math.round(fontSize * 0.45));
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        lines.forEach((line, idx) => {
          ctx.fillText(line, width / 2, boxY + fontSize * 0.35 + lineHeight * (idx + 0.5));
        });
      }
    }
  };

  if (videoEl) {
    videoEl.currentTime = 0;
    await videoEl.play().catch(() => {});
  }

  recorder.start(250);
  audioSource.start(0);
  const startWall = performance.now();
  let rafId = 0;
  let timerId = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const tick = () => {
        if (signal?.aborted) {
          reject(new Error('Export cancelled'));
          return;
        }
        const elapsed = (performance.now() - startWall) / 1000;
        drawFrame(Math.min(elapsed, exportDuration));
        const pct = 15 + Math.min(82, Math.round((elapsed / exportDuration) * 82));
        onProgress?.({
          percent: pct,
          phase: 'rendering',
          engineMode: 'browser_fallback',
          engineLabel: 'Offline Browser Renderer',
          currentSec: Math.min(elapsed, exportDuration),
          totalSec: exportDuration,
          speed: 1,
          etaSec: Math.max(0, Math.round(exportDuration - elapsed)),
          label: `កំពុងថតវីដេអូ ${resolution.label} (${Math.min(elapsed, exportDuration).toFixed(1)}s / ${exportDuration.toFixed(1)}s)`,
        });
        if (elapsed >= exportDuration) {
          resolve();
          return;
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      timerId = window.setTimeout(resolve, exportDuration * 1000 + 250);
    });
  } finally {
    if (rafId) cancelAnimationFrame(rafId);
    if (timerId) clearTimeout(timerId);
    try {
      videoEl?.pause();
    } catch {
      // ignore
    }
    try {
      audioSource.stop();
    } catch {
      // ignore
    }
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  }

  const rawBlob = await stoppedPromise;
  await liveAudioCtx.close().catch(() => {});

  // Always transcode/remux MediaRecorder output through FFmpeg /api/convert-mp4 so the PC MP4 has
  // real mvhd duration, non-fragmented faststart moov atom, CFR 30fps, and Explorer thumbnails.
  let finalBlob = rawBlob;
  let finalExt: 'mp4' | 'webm' = 'webm';
  let convertedToStandardMp4 = false;
  if (rawBlob.size > 256 && rawBlob.size < 240 * 1024 * 1024) {
    try {
      const convResp = await fetch('/api/convert-mp4', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: rawBlob,
        signal,
      });
      if (convResp.ok) {
        const mp4Blob = await convResp.blob();
        if (mp4Blob.size > 1024) {
          const head = new Uint8Array(await mp4Blob.slice(0, 16).arrayBuffer());
          if (hasValidMp4OrMovFtypHeader(head)) {
            finalBlob = mp4Blob;
            finalExt = 'mp4';
            convertedToStandardMp4 = true;
          }
        }
      }
    } catch {
      // Server unreachable
    }
  }

  if (!convertedToStandardMp4 && isNativeMp4) {
    throw new Error('Cannot finalize standard PC MP4 while server encoder is offline.');
  }

  return {
    blob: finalBlob,
    ext: finalExt,
    width,
    height,
    fileSizeBytes: finalBlob.size,
    elapsedSec: (performance.now() - startedWallMs) / 1000,
    engineLabel: 'Offline Browser Renderer',
    engineMode: 'browser_fallback',
  };
}

export async function renderDubbedVideoFile(
  params: VideoExportParams
): Promise<ExportVideoResult> {
  const startedWallMs = performance.now();
  try {
    return await renderViaTurboServerEngine(params, startedWallMs);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (params.signal?.aborted || msg === 'Export cancelled') {
      throw new Error('Export cancelled');
    }
    // Only fall back to browser renderer when offline/unreachable; surface real server errors cleanly
    const isNetworkOffline =
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      /Failed to fetch|NetworkError|Network error/i.test(msg);
    if (!isNetworkOffline) {
      throw err;
    }
    return await renderFallbackBrowserVideo(params, startedWallMs);
  }
}
