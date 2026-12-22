import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileAudio,
  FileText,
  FolderOpen,
  Loader2,
  Monitor,
  Pause,
  Play,
  Radio,
  Square,
  Video,
  X,
} from 'lucide-react';
import type { Character, SubtitleCue } from '../types/studio';
import { buildSrtFromCues, renderMixedDubWav } from '../utils/audioUtils';
import type { DubSyncEngine } from '../utils/dubSyncEngine';
import {
  EXPORT_PLATFORM_OPTIONS,
  EXPORT_RESOLUTION_OPTIONS,
  ensureDirectoryWritePermission,
  getSavedOutputDirectory,
  isSaveFilePickerSupported,
  ORIGINAL_HD_PRESET,
  pickAndSaveOutputDirectory,
  renderDubbedVideoFile,
  resolveExportDimensions,
  saveExportResultToPC,
  saveFileToDirectoryOrDownload,
  type DirectoryHandleLike,
  type ExportAspectRatio,
  type ExportFrameRate,
  type ExportPlatformId,
  type ExportProgressEvent,
  type ExportResolutionId,
  type ExportVideoResult,
} from '../utils/videoExporter';
import type { VideoVocalMode } from './ImportMediaModal';

type RecordSourceMode = 'stage' | 'screen';

interface ScreenRecordBarProps {
  cues: SubtitleCue[];
  characters?: Character[];
  totalDuration: number;
  currentTimeRef: React.MutableRefObject<number>;
  stageTitle: string;
  aspectRatio: ExportAspectRatio;
  onSelectPlatformRatio?: (ratio: 'fill' | '16/9' | '9/16' | '4/5') => void;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  bgmAudioRef?: React.RefObject<HTMLAudioElement | null>;
  dubEngine: DubSyncEngine;
  videoPan: { x: number; y: number };
  stageZoom: number;
  showVideoSubtitles: boolean;
  showChineseSub: boolean;
  videoVocalMode?: VideoVocalMode;
  origVolume: number;
  dubVoiceEnabled: boolean;
  exactSyncLock: boolean;
  syncOffsetMs: number;
  keepNormalVoiceSpeed: boolean;
  onRecordingStateChange?: (info: {
    state: 'idle' | 'recording' | 'paused' | 'processing';
    elapsedSec: number;
  }) => void;
}

const HD_PRESET_OPTIONS = [
  EXPORT_RESOLUTION_OPTIONS.find((p) => p.id === '1080p')!,
  EXPORT_RESOLUTION_OPTIONS.find((p) => p.id === '720p')!,
  EXPORT_RESOLUTION_OPTIONS.find((p) => p.id === '2k')!,
  EXPORT_RESOLUTION_OPTIONS.find((p) => p.id === '4k')!,
  ORIGINAL_HD_PRESET,
].filter(Boolean);

function sanitizeRecordStem(raw: string, fallback = 'khmerdub_record'): string {
  const stem = raw
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 56);
  return stem || fallback;
}

function formatRecClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function pickReliableRecorderMimeType(): string {
  // Prefer VP8 first so Windows/Chromium hardware VP9 encoders never output blank black frames
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) {
      return m;
    }
  }
  return 'video/webm';
}

function aspectFromPlatform(
  platformId: ExportPlatformId,
  stageAspect: ExportAspectRatio
): ExportAspectRatio {
  if (platformId === 'youtube') return '16:9';
  if (platformId === 'tiktok') return '9:16';
  if (platformId === 'facebook') return '4:5';
  return stageAspect;
}

export const ScreenRecordBar: React.FC<ScreenRecordBarProps> = ({
  cues,
  characters = [],
  totalDuration,
  currentTimeRef,
  stageTitle,
  aspectRatio,
  onSelectPlatformRatio,
  videoRef,
  bgmAudioRef,
  dubEngine,
  videoPan,
  stageZoom,
  showVideoSubtitles,
  showChineseSub,
  videoVocalMode = 'keep_vocal',
  origVolume,
  dubVoiceEnabled,
  exactSyncLock,
  syncOffsetMs,
  keepNormalVoiceSpeed,
  onRecordingStateChange,
}) => {
  // Default to Stage HD inside embedded iframe / desktop so clicking Record works 100% immediately
  const [sourceMode, setSourceMode] = useState<RecordSourceMode>('stage');
  const [platformId, setPlatformId] = useState<ExportPlatformId>(() => {
    try {
      const saved = localStorage.getItem('khmerdub_rec_platform_v1');
      if (saved && EXPORT_PLATFORM_OPTIONS.some((p) => p.id === saved)) {
        return saved as ExportPlatformId;
      }
    } catch {
      // ignore
    }
    return 'auto';
  });
  const [hdResolutionId, setHdResolutionId] = useState<ExportResolutionId>(() => {
    try {
      const saved = localStorage.getItem('khmerdub_rec_hd_v1');
      if (saved && HD_PRESET_OPTIONS.some((p) => p.id === saved)) {
        return saved as ExportResolutionId;
      }
    } catch {
      // ignore
    }
    return '1080p';
  });
  const [recFps, setRecFps] = useState<ExportFrameRate>(() => {
    try {
      const saved = Number(localStorage.getItem('khmerdub_rec_fps_v1'));
      if (saved === 60) return 60;
    } catch {
      // ignore
    }
    return 30;
  });

  const [fileName, setFileName] = useState<string>(() =>
    `${sanitizeRecordStem(stageTitle, 'khmerdub')}_rec`
  );
  const [hasCustomName, setHasCustomName] = useState<boolean>(false);
  const [outputDir, setOutputDir] = useState<DirectoryHandleLike | null>(null);

  const [recState, setRecState] = useState<'idle' | 'recording' | 'paused' | 'processing'>('idle');
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [processProgress, setProcessProgress] = useState<ExportProgressEvent | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<{
    result: ExportVideoResult;
    fileName: string;
    sizeStr: string;
  } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamsToStopRef = useRef<MediaStream[]>([]);
  const mixAudioCtxRef = useRef<AudioContext | null>(null);
  const probeVideoElRef = useRef<HTMLVideoElement | null>(null);
  const liveThumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number>(0);
  const drawPumpRef = useRef<number>(0);
  const timerRef = useRef<number>(0);
  const activeElapsedMsRef = useRef<number>(0);
  const lastTickAtRef = useRef<number>(0);
  const convertAbortRef = useRef<AbortController | null>(null);

  const effectiveRatio = useMemo(
    () => aspectFromPlatform(platformId, aspectRatio),
    [platformId, aspectRatio]
  );

  // Keep synced with latest App refs & positioning on every animation frame
  const livePropsRef = useRef({
    videoRef,
    videoPan,
    stageZoom,
    effectiveRatio,
    cues,
    showVideoSubtitles,
    showChineseSub,
    stageTitle,
  });
  livePropsRef.current = {
    videoRef,
    videoPan,
    stageZoom,
    effectiveRatio,
    cues,
    showVideoSubtitles,
    showChineseSub,
    stageTitle,
  };

  useEffect(() => {
    void getSavedOutputDirectory().then((dir) => {
      if (dir) setOutputDir(dir);
    });
  }, []);

  useEffect(() => {
    if (!hasCustomName) {
      setFileName(`${sanitizeRecordStem(stageTitle, 'khmerdub')}_rec`);
    }
  }, [stageTitle, hasCustomName]);

  useEffect(() => {
    try {
      localStorage.setItem('khmerdub_rec_platform_v1', platformId);
      localStorage.setItem('khmerdub_rec_hd_v1', hdResolutionId);
      localStorage.setItem('khmerdub_rec_fps_v1', String(recFps));
    } catch {
      // ignore
    }
  }, [platformId, hdResolutionId, recFps]);

  const prevStageAspectRef = useRef<ExportAspectRatio>(aspectRatio);
  useEffect(() => {
    // Apply saved platform ratio to stage on initial mount
    if (onSelectPlatformRatio && platformId !== 'auto') {
      if (platformId === 'youtube') onSelectPlatformRatio('16/9');
      else if (platformId === 'tiktok') onSelectPlatformRatio('9/16');
      else if (platformId === 'facebook') onSelectPlatformRatio('4/5');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (prevStageAspectRef.current === aspectRatio) return;
    prevStageAspectRef.current = aspectRatio;
    if (aspectRatio === '16:9') setPlatformId('youtube');
    else if (aspectRatio === '9:16') setPlatformId('tiktok');
    else if (aspectRatio === '4:5') setPlatformId('facebook');
    else setPlatformId('auto');
  }, [aspectRatio]);

  const activePreset =
    HD_PRESET_OPTIONS.find((p) => p.id === hdResolutionId) || HD_PRESET_OPTIONS[0];
  const currentVid = videoRef.current;
  const naturalW = currentVid?.videoWidth || 1920;
  const naturalH = currentVid?.videoHeight || 1080;
  const targetDims = useMemo(
    () => resolveExportDimensions(activePreset, effectiveRatio, naturalW, naturalH),
    [activePreset, effectiveRatio, naturalW, naturalH]
  );
  const safeStem = sanitizeRecordStem(fileName, 'khmerdub_record');

  const cleanupActiveCapture = () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (drawPumpRef.current) {
      window.clearInterval(drawPumpRef.current);
      drawPumpRef.current = 0;
    }
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = 0;
    }
    if (probeVideoElRef.current) {
      try {
        probeVideoElRef.current.pause();
        probeVideoElRef.current.srcObject = null;
      } catch {
        // ignore
      }
      probeVideoElRef.current = null;
    }
    for (const s of streamsToStopRef.current) {
      for (const track of s.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    streamsToStopRef.current = [];
    dubEngine.stopRecordingTap();
    if (mixAudioCtxRef.current) {
      void mixAudioCtxRef.current.close().catch(() => {});
      mixAudioCtxRef.current = null;
    }
  };

  useEffect(() => {
    onRecordingStateChange?.({ state: recState, elapsedSec });
  }, [recState, elapsedSec, onRecordingStateChange]);

  useEffect(() => {
    return () => {
      cleanupActiveCapture();
      convertAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePlatformChange = (nextPlatform: ExportPlatformId) => {
    setPlatformId(nextPlatform);
    if (onSelectPlatformRatio) {
      if (nextPlatform === 'youtube') onSelectPlatformRatio('16/9');
      else if (nextPlatform === 'tiktok') onSelectPlatformRatio('9/16');
      else if (nextPlatform === 'facebook') onSelectPlatformRatio('4/5');
      else onSelectPlatformRatio('fill');
    }
  };

  const handleChooseFolder = async () => {
    setErrorMsg(null);
    const res = await pickAndSaveOutputDirectory();
    if (res.handle) {
      setOutputDir(res.handle);
      setStatusMsg(
        `បានភ្ជាប់ Folder "${res.handle.name}" — វីដេអូថត HD MP4 នឹងរក្សាចូលទីនេះ 100% ស្វ័យប្រវត្តិ។`
      );
    } else if (res.error) {
      setErrorMsg(res.error);
    }
  };

  const finalizeAndSaveRecording = async (
    rawBlob: Blob,
    recordedDurationSec: number,
    capturedMode: RecordSourceMode,
    capturedPlatform: ExportPlatformId,
    capturedRatio: ExportAspectRatio
  ) => {
    if (rawBlob.size < 256) {
      setRecState('idle');
      setErrorMsg('មិនមានទិន្នន័យវីដេអូដែលបានថតទេ — សូមពិនិត្យថាមានរូបភាពវីដេអូជាមុនសិន។');
      return;
    }

    setRecState('processing');
    setProcessProgress({
      percent: 8,
      phase: 'uploading',
      label: `កំពុងបំប្លែងវីដេអូថត (${targetDims.width}×${targetDims.height}) ជា MP4...`,
    });

    const ctrl = new AbortController();
    convertAbortRef.current = ctrl;

    try {
      const rendered = await renderDubbedVideoFile({
        resolution: activePreset,
        aspectRatio:
          capturedMode === 'screen' && capturedPlatform === 'auto' ? 'fill' : capturedRatio,
        platformId: capturedMode === 'stage' ? 'auto' : capturedPlatform,
        speedMode: 'turbo',
        bitrateMode: 'recommended',
        codec: 'h264',
        format: 'mp4',
        fps: recFps,
        videoUrl: null,
        videoBlob: rawBlob,
        audioUrl: null,
        cues: [],
        totalDuration: Math.max(1, recordedDurationSec),
        stageTitle: safeStem,
        baseFileName: safeStem,
        exactSyncLock: true,
        syncOffsetMs: 0,
        keepNormalVoiceSpeed: true,
        originalAudioMute: false,
        suppressOriginalAudio: false,
        duckingLevel: 0,
        burnSubtitles: false,
        isRecordedStream: true,
        signal: ctrl.signal,
        onProgress: (evt) => setProcessProgress(evt),
      });

      const outName = `${safeStem}.${rendered.ext}`;
      const usePicker = !outputDir && isSaveFilePickerSupported();
      const saved = await saveExportResultToPC(
        usePicker ? null : outputDir,
        outName,
        rendered,
        ctrl.signal,
        { allowSaveFilePicker: usePicker }
      );
      const sizeStr = formatBytes(rendered.fileSizeBytes);
      setLastSaved({
        result: saved.blob ? { ...rendered, blob: saved.blob } : rendered,
        fileName: outName,
        sizeStr,
      });
      setStatusMsg(
        saved.savedToFolder
          ? `បានថត និងរក្សាទុក "${outName}" (${rendered.width}×${rendered.height} · ${sizeStr}) ចូល Folder "${saved.folderName}"!`
          : `បានថត និងទាញយក "${outName}" (${rendered.width}×${rendered.height} · ${sizeStr}) ចូលកុំព្យូទ័រ!`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Convert failed';
      if (msg !== 'Export cancelled') {
        try {
          const fallbackName = `${safeStem}.webm`;
          const saved = await saveFileToDirectoryOrDownload(outputDir, fallbackName, rawBlob);
          const sizeStr = formatBytes(rawBlob.size);
          setLastSaved({
            result: {
              blob: rawBlob,
              ext: 'webm',
              width: targetDims.width,
              height: targetDims.height,
              fileSizeBytes: rawBlob.size,
              elapsedSec: recordedDurationSec,
              engineLabel: 'HD Recorder',
              engineMode: 'browser_fallback',
            },
            fileName: fallbackName,
            sizeStr,
          });
          setStatusMsg(
            saved.savedToFolder
              ? `បានរក្សាទុក "${fallbackName}" (${sizeStr}) ចូល Folder "${saved.folderName}"!`
              : `បានទាញយក "${fallbackName}" (${sizeStr}) ចូល Downloads!`
          );
        } catch {
          setErrorMsg(msg);
        }
      }
    } finally {
      convertAbortRef.current = null;
      setProcessProgress(null);
      setRecState('idle');
      setElapsedSec(0);
    }
  };

  const paintThumbnailMirror = (src: CanvasImageSource) => {
    const thumb = liveThumbCanvasRef.current;
    if (!thumb) return;
    const tCtx = thumb.getContext('2d');
    if (!tCtx) return;
    try {
      tCtx.drawImage(src, 0, 0, thumb.width, thumb.height);
    } catch {
      // ignore
    }
  };

  const startStageCapture = async (): Promise<MediaStream> => {
    const vidNow = livePropsRef.current.videoRef.current;
    const srcW = vidNow?.videoWidth || 1920;
    const srcH = vidNow?.videoHeight || 1080;
    const dims = resolveExportDimensions(
      activePreset,
      livePropsRef.current.effectiveRatio,
      srcW,
      srcH
    );

    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D unavailable');

    const drawStageFrame = () => {
      const snap = livePropsRef.current;
      const vid = snap.videoRef.current;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#070a10';
      ctx.fillRect(0, 0, w, h);

      let drewFrame = false;
      if (vid && vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
        const vw = vid.videoWidth;
        const vh = vid.videoHeight;
        // Fill the chosen TikTok 9:16 / YouTube 16:9 / Facebook 4:5 / Full frame identically to object-cover
        const baseScale = Math.max(w / vw, h / vh);
        const zoomMul = Math.max(0.5, (snap.stageZoom || 100) / 100);
        const dw = vw * baseScale * zoomMul;
        const dh = vh * baseScale * zoomMul;

        const rect = vid.getBoundingClientRect();
        const scaleRatioX = rect.width > 0 ? w / rect.width : 1;
        const scaleRatioY = rect.height > 0 ? h / rect.height : 1;
        const offsetX = (snap.videoPan.x || 0) * scaleRatioX;
        const offsetY = (snap.videoPan.y || 0) * scaleRatioY;

        try {
          ctx.drawImage(
            vid,
            (w - dw) / 2 + offsetX,
            (h - dh) / 2 + offsetY,
            dw,
            dh
          );
          drewFrame = true;
        } catch {
          // ignore transient draw error
        }
      }

      if (!drewFrame) {
        // Clear dark studio backdrop when no video is loaded yet
        const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.05, w * 0.5, h * 0.45, Math.max(w, h) * 0.65);
        grad.addColorStop(0, '#132238');
        grad.addColorStop(1, '#070a10');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#94a3b8';
        ctx.font = `600 ${Math.round(h * 0.028)}px "Kantumruy Pro", sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(snap.stageTitle || 'KhmerDub Studio', w / 2, h / 2);
      }

      if (snap.showVideoSubtitles && snap.cues.length > 0) {
        const t = currentTimeRef.current;
        const activeCue = snap.cues.find((c) => t >= c.start && t <= c.end);
        const km = (activeCue?.kmText || '').trim();
        if (km) {
          const fontSize = Math.max(20, Math.round(h * 0.034));
          ctx.font = `600 ${fontSize}px "Kantumruy Pro", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const padX = fontSize * 0.9;
          const textW = Math.min(w * 0.88, ctx.measureText(km).width + padX * 2);
          const boxH = fontSize * 1.6;
          const boxY = h - h * 0.07 - boxH;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
          ctx.beginPath();
          ctx.roundRect((w - textW) / 2, boxY, textW, boxH, 8);
          ctx.fill();
          ctx.fillStyle = '#fde047';
          ctx.fillText(km, w / 2, boxY + boxH / 2, w * 0.86);
        }
      }

      paintThumbnailMirror(canvas);
    };

    // Paint frame 0 immediately before MediaRecorder starts, then pump on both rAF & interval
    drawStageFrame();
    const rafLoop = () => {
      drawStageFrame();
      rafRef.current = requestAnimationFrame(rafLoop);
    };
    rafRef.current = requestAnimationFrame(rafLoop);
    drawPumpRef.current = window.setInterval(
      drawStageFrame,
      Math.max(16, Math.round(1000 / recFps))
    );

    const canvasStream = canvas.captureStream(recFps);
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

    // Mix live Khmer dubbed audio + unmuted stage/BGM audio + silent PCM keepalive
    // so MediaRecorder never stalls waiting for audio timestamps!
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const mixCtx = new AudioCtx();
      if (mixCtx.state === 'suspended') {
        await mixCtx.resume().catch(() => {});
      }
      mixAudioCtxRef.current = mixCtx;
      const dest = mixCtx.createMediaStreamDestination();

      // Continuous -96dB PCM keepalive so audio track always emits frames even during pauses
      const keepAliveOsc = mixCtx.createOscillator();
      const keepAliveGain = mixCtx.createGain();
      keepAliveGain.gain.value = 0.000015;
      keepAliveOsc.connect(keepAliveGain);
      keepAliveGain.connect(dest);
      keepAliveOsc.start();

      if (dubVoiceEnabled) {
        const dubStream = dubEngine.getRecordingStream();
        if (dubStream.getAudioTracks().length > 0) {
          const dubSrc = mixCtx.createMediaStreamSource(dubStream);
          dubSrc.connect(dest);
        }
      }

      const captureElAudio = (el: HTMLMediaElement | null | undefined) => {
        if (!el || origVolume <= 0) return;
        const capFn =
          (
            el as unknown as {
              captureStream?: () => MediaStream;
              mozCaptureStream?: () => MediaStream;
            }
          ).captureStream ||
          (el as unknown as { mozCaptureStream?: () => MediaStream }).mozCaptureStream;
        if (!capFn) return;
        try {
          const ms = capFn.call(el);
          if (ms.getAudioTracks().length > 0) {
            const src = mixCtx.createMediaStreamSource(ms);
            src.connect(dest);
          }
        } catch {
          // ignore
        }
      };

      if (videoVocalMode !== 'remove_vocal') {
        captureElAudio(livePropsRef.current.videoRef.current);
      } else {
        captureElAudio(bgmAudioRef?.current);
      }

      if (dest.stream.getAudioTracks().length > 0) {
        tracks.push(...dest.stream.getAudioTracks());
      }
    } catch {
      // Video-only capture fallback
    }

    const combined = new MediaStream(tracks);
    streamsToStopRef.current.push(canvasStream, combined);
    return combined;
  };

  const startScreenCapture = async (): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error(
        'Browser/Preview នេះមិនអនុញ្ញាតឱ្យថតអេក្រង់ផ្ទាល់ — សូមប្រើប៊ូតុង "Stage HD" វិញដើម្បីថតវីដេអូ+សំឡេងខ្មែរ។'
      );
    }
    const disp = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: targetDims.width },
        height: { ideal: targetDims.height },
        frameRate: { ideal: recFps },
      },
      audio: true,
    });
    streamsToStopRef.current.push(disp);

    // Wait until the captured screen track delivers its first real painted video frame (width > 0)
    const probeVid = document.createElement('video');
    probeVid.muted = true;
    probeVid.playsInline = true;
    probeVid.srcObject = disp;
    probeVideoElRef.current = probeVid;
    await probeVid.play().catch(() => {});

    const startedWait = Date.now();
    while (
      (probeVid.videoWidth <= 0 || probeVid.videoHeight <= 0 || probeVid.readyState < 2) &&
      Date.now() - startedWait < 1500
    ) {
      await new Promise((r) => window.setTimeout(r, 60));
    }

    if (probeVid.videoWidth <= 0 || probeVid.videoHeight <= 0) {
      throw new Error(
        'ការថតអេក្រង់មិនទទួលបានរូបភាពពី Window/Screen ទេ — សូមប្តូរទៅ "Stage HD" ដើម្បីថតវីដេអូច្បាស់ 100%!'
      );
    }

    drawPumpRef.current = window.setInterval(() => {
      if (probeVid.readyState >= 2 && probeVid.videoWidth > 0) {
        paintThumbnailMirror(probeVid);
      }
    }, 200);

    return disp;
  };

  const handleStartRecord = async (overrideMode?: RecordSourceMode) => {
    if (recState !== 'idle') return;
    const mode = overrideMode || sourceMode;
    setErrorMsg(null);
    setStatusMsg(null);
    setLastSaved(null);

    if (mode === 'stage') {
      const vid = videoRef.current;
      if (!vid || !vid.src) {
        setErrorMsg('សូមបញ្ចូលវីដេអូលើអេក្រង់ជាមុនសិន មុននឹងចុចថត!');
        return;
      }
      if (vid.readyState < 2 || vid.videoWidth <= 0) {
        const waitStart = Date.now();
        while ((vid.readyState < 2 || vid.videoWidth <= 0) && Date.now() - waitStart < 800) {
          await new Promise((r) => window.setTimeout(r, 50));
        }
        if (vid.readyState < 2 || vid.videoWidth <= 0) {
          setErrorMsg('វីដេអូកំពុងទាញយករូបភាព — សូមរង់ចាំ ១ វិនាទី ឬចុច Play រួចសាកថតម្ដងទៀត!');
          return;
        }
      }
    }

    if (outputDir) {
      await ensureDirectoryWritePermission(outputDir);
    }

    let stream: MediaStream;
    try {
      stream = mode === 'screen' ? await startScreenCapture() : await startStageCapture();
    } catch (err) {
      cleanupActiveCapture();
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'AbortError' || name === 'NotAllowedError') {
        if (mode === 'screen') {
          setErrorMsg(
            'សិទ្ធិថតអេក្រង់ត្រូវបានបិទ ឬបោះបង់ — ចុច "ថត Stage HD" ដើម្បីថតវីដេអូ+សំឡេងខ្មែរភ្លាមៗ!'
          );
        }
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'មិនអាចចាប់ផ្ដើមថតបានទេ');
      return;
    }

    const mimeType = pickReliableRecorderMimeType();
    const capturedPlatform = platformId;
    const capturedRatio = effectiveRatio;

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: activePreset.bitrate,
      audioBitsPerSecond: 192_000,
    });
    chunksRef.current = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      const totalMs =
        activeElapsedMsRef.current +
        (lastTickAtRef.current > 0 ? Date.now() - lastTickAtRef.current : 0);
      lastTickAtRef.current = 0;
      const recordedSec = Math.max(0.8, totalMs / 1000);
      const rawBlob = new Blob(chunksRef.current, { type: mimeType });
      chunksRef.current = [];
      cleanupActiveCapture();
      void finalizeAndSaveRecording(
        rawBlob,
        recordedSec,
        mode,
        capturedPlatform,
        capturedRatio
      );
    };

    const vTrack = stream.getVideoTracks()[0];
    if (vTrack) {
      vTrack.onended = () => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      };
    }

    recorderRef.current = recorder;
    activeElapsedMsRef.current = 0;
    lastTickAtRef.current = Date.now();
    setElapsedSec(0);
    setRecState('recording');
    recorder.start(250);

    timerRef.current = window.setInterval(() => {
      const now = Date.now();
      const totalMs =
        activeElapsedMsRef.current + (lastTickAtRef.current > 0 ? now - lastTickAtRef.current : 0);
      setElapsedSec(totalMs / 1000);
    }, 250);
  };

  const handlePauseResume = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (recState === 'recording' && rec.state === 'recording') {
      rec.pause();
      if (lastTickAtRef.current > 0) {
        activeElapsedMsRef.current += Date.now() - lastTickAtRef.current;
        lastTickAtRef.current = 0;
      }
      setRecState('paused');
    } else if (recState === 'paused' && rec.state === 'paused') {
      rec.resume();
      lastTickAtRef.current = Date.now();
      setRecState('recording');
    }
  };

  const handleStopRecord = () => {
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    rec.stop();
  };

  const handleQuickDownloadAudioOrSrt = async (kind: 'wav' | 'srt') => {
    setErrorMsg(null);
    try {
      if (kind === 'srt') {
        if (cues.length === 0) {
          setErrorMsg('មិនទាន់មានអក្សរ Subtitle ទេ។');
          return;
        }
        const saved = await saveFileToDirectoryOrDownload(
          outputDir,
          `${safeStem}.srt`,
          buildSrtFromCues(cues)
        );
        setStatusMsg(
          saved.savedToFolder
            ? `បានរក្សាទុក "${safeStem}.srt" ចូល Folder "${saved.folderName}"!`
            : `បានទាញយក "${safeStem}.srt" ចូល Downloads!`
        );
        return;
      }
      const readyCues = cues.filter((c) => Boolean(c.audioUrl));
      if (readyCues.length === 0) {
        setErrorMsg('សូមបង្កើតសំឡេងខ្មែរតាមតួអង្គជាមុនសិន។');
        return;
      }
      const wavBlob = await renderMixedDubWav(
        readyCues,
        totalDuration,
        exactSyncLock,
        syncOffsetMs,
        keepNormalVoiceSpeed,
        characters
      );
      const saved = await saveFileToDirectoryOrDownload(outputDir, `${safeStem}.wav`, wavBlob);
      setStatusMsg(
        saved.savedToFolder
          ? `បានរក្សាទុក "${safeStem}.wav" ចូល Folder "${saved.folderName}"!`
          : `បានទាញយក "${safeStem}.wav" ចូល Downloads!`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleSaveAgain = async () => {
    if (!lastSaved) return;
    setErrorMsg(null);
    try {
      const usePicker = !outputDir && isSaveFilePickerSupported();
      const saved = await saveExportResultToPC(
        usePicker ? null : outputDir,
        lastSaved.fileName,
        lastSaved.result,
        undefined,
        { allowSaveFilePicker: usePicker }
      );
      if (!saved.cancelled) {
        setStatusMsg(
          saved.savedToFolder
            ? `បានរក្សាទុក "${lastSaved.fileName}" ចូល "${saved.folderName}" រួចរាល់!`
            : `បានទាញយក "${lastSaved.fileName}" ចូល Downloads រួចរាល់!`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const isActiveRec = recState === 'recording' || recState === 'paused';
  const isProcessing = recState === 'processing';
  const pct = processProgress?.percent ?? 0;

  return (
    <div className="bg-[#0a0f18] border-t border-[#182132] px-2.5 py-1.5 flex flex-col gap-1.5 shrink-0">
      <div className="flex items-center justify-between gap-1.5 flex-wrap">
        {/* Left: Mode · Platform Size (TikTok / YouTube / Facebook) · HD Quality · FPS · Folder */}
        <div className="flex items-center gap-1 min-w-0 flex-wrap">
          <div
            role="group"
            aria-label="Recording Source Mode"
            className="inline-flex items-center p-0.5 rounded bg-[#070b12] border border-[#222d42]"
          >
            <button
              type="button"
              disabled={isActiveRec || isProcessing}
              onClick={() => setSourceMode('stage')}
              title="ថតវីដេអូ និងសំឡេងខ្មែរក្នុងកម្មវិធីផ្ទាល់ (Stage HD · ឃើញរូប 100%)"
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60 transition-colors ${
                sourceMode === 'stage'
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Video className="w-3 h-3" />
              <span>Stage HD</span>
            </button>
            <button
              type="button"
              disabled={isActiveRec || isProcessing}
              onClick={() => setSourceMode('screen')}
              title="ថតអេក្រង់កុំព្យូទ័រ / ផ្ទាំងកម្មវិធី (Screen Capture)"
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60 transition-colors ${
                sourceMode === 'screen'
                  ? 'bg-rose-500 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Monitor className="w-3 h-3" />
              <span className="font-km">ថតអេក្រង់</span>
            </button>
          </div>

          {/* Platform Size Selector: TikTok (9:16), YouTube (16:9), Facebook (4:5), Original */}
          <select
            aria-label="Platform Video Size"
            disabled={isActiveRec || isProcessing}
            value={platformId}
            onChange={(e) => handlePlatformChange(e.target.value as ExportPlatformId)}
            title={`ទំហំវីដេអូ: ${targetDims.width}×${targetDims.height}`}
            className="h-7 px-1.5 rounded bg-[#121926] border border-[#222d42] text-amber-200 text-[10.5px] font-semibold outline-none cursor-pointer disabled:opacity-60"
          >
            <option value="auto">Original Size</option>
            <option value="tiktok">TikTok (9:16)</option>
            <option value="youtube">YouTube (16:9)</option>
            <option value="facebook">Facebook (4:5)</option>
          </select>

          <select
            aria-label="Select HD Recording Quality"
            disabled={isActiveRec || isProcessing}
            value={hdResolutionId}
            onChange={(e) => setHdResolutionId(e.target.value as ExportResolutionId)}
            title={`គុណភាព HD: ${targetDims.width}×${targetDims.height}`}
            className="h-7 px-1.5 rounded bg-[#121926] border border-[#222d42] text-cyan-200 text-[10.5px] font-semibold outline-none cursor-pointer disabled:opacity-60"
          >
            {HD_PRESET_OPTIONS.map((p) => {
              const dims = resolveExportDimensions(p, effectiveRatio, naturalW, naturalH);
              const tag =
                p.id === '1080p'
                  ? '1080P HD'
                  : p.id === '720p'
                    ? '720P HD'
                    : p.id === '2k'
                      ? '2K HD'
                      : p.id === '4k'
                        ? '4K UHD'
                        : 'Orig HD';
              return (
                <option key={p.id} value={p.id}>
                  {tag} ({dims.width}×{dims.height})
                </option>
              );
            })}
          </select>

          <select
            aria-label="Recording FPS"
            disabled={isActiveRec || isProcessing}
            value={recFps}
            onChange={(e) => setRecFps(Number(e.target.value) as ExportFrameRate)}
            className="h-7 px-1 rounded bg-[#121926] border border-[#222d42] text-zinc-200 text-[10.5px] font-mono-tabular outline-none cursor-pointer disabled:opacity-60"
          >
            <option value={30}>30fps</option>
            <option value={60}>60fps</option>
          </select>

          <div className="flex items-center h-7 rounded bg-[#121926] border border-[#222d42] px-1.5 text-[11px]">
            <input
              type="text"
              aria-label="Recorded video name"
              disabled={isActiveRec || isProcessing}
              value={fileName}
              onChange={(e) => {
                setHasCustomName(true);
                setFileName(e.target.value);
              }}
              placeholder="record_hd"
              className="w-16 sm:w-20 bg-transparent text-zinc-100 text-[11px] outline-none font-mono-tabular disabled:opacity-60"
            />
            <span className="text-zinc-500 font-mono-tabular text-[10px]">.mp4</span>
          </div>

          <button
            type="button"
            disabled={isActiveRec || isProcessing}
            onClick={() => void handleChooseFolder()}
            title={
              outputDir
                ? `ទីតាំងរក្សាទុក: ${outputDir.name}`
                : 'ជ្រើស Folder លើកុំព្យូទ័រ (Default: Downloads)'
            }
            className="h-7 px-1.5 rounded bg-[#121926] hover:bg-[#192335] border border-[#222d42] text-zinc-300 hover:text-cyan-300 text-[10.5px] flex items-center gap-1 cursor-pointer max-w-[96px] disabled:opacity-50"
          >
            <FolderOpen className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate font-mono-tabular">
              {outputDir ? outputDir.name : 'Folder'}
            </span>
          </button>
        </div>

        {/* Right: Quick .WAV / .SRT + Live Monitor Thumbnail + Record / Pause / Stop HD MP4 */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={isActiveRec || isProcessing}
            onClick={() => void handleQuickDownloadAudioOrSrt('wav')}
            title="រក្សាទុកសំឡេងខ្មែរ (.WAV)"
            className="h-7 px-1.5 rounded bg-[#121926] hover:bg-[#192335] border border-[#222d42] text-zinc-300 hover:text-cyan-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <FileAudio className="w-3 h-3 text-cyan-400" />
            <span>WAV</span>
          </button>

          <button
            type="button"
            disabled={isActiveRec || isProcessing}
            onClick={() => void handleQuickDownloadAudioOrSrt('srt')}
            title="រក្សាទុកអក្សរ (.SRT)"
            className="h-7 px-1.5 rounded bg-[#121926] hover:bg-[#192335] border border-[#222d42] text-zinc-300 hover:text-cyan-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <FileText className="w-3 h-3" />
            <span>SRT</span>
          </button>

          {isActiveRec ? (
            <>
              <canvas
                ref={liveThumbCanvasRef}
                width={44}
                height={26}
                title="Live Capture Frame Preview"
                className="w-11 h-6.5 rounded border border-rose-400/60 bg-black shrink-0"
              />
              <span className="h-7 px-2 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 font-mono-tabular text-[11px] font-bold flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full bg-rose-500 ${
                    recState === 'recording' ? 'animate-pulse' : 'opacity-40'
                  }`}
                />
                <span>{formatRecClock(elapsedSec)}</span>
              </span>
              <button
                type="button"
                onClick={handlePauseResume}
                title={recState === 'paused' ? 'បន្តថត' : 'ផ្អាកថត'}
                className="h-7 px-2 rounded bg-[#182133] hover:bg-[#222e46] border border-[#2a3854] text-zinc-100 text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                {recState === 'paused' ? (
                  <Play className="w-3 h-3 fill-current text-emerald-400" />
                ) : (
                  <Pause className="w-3 h-3 fill-current text-amber-300" />
                )}
              </button>
              <button
                type="button"
                onClick={handleStopRecord}
                className="h-7 px-2.5 rounded bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer shadow-[0_0_12px_rgba(244,63,94,0.35)]"
              >
                <Square className="w-3 h-3 fill-current" />
                <span className="font-km">ឈប់ &amp; រក្សាទុក</span>
              </button>
            </>
          ) : isProcessing ? (
            <button
              type="button"
              onClick={() => convertAbortRef.current?.abort()}
              className="h-7 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>បោះបង់</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartRecord()}
              className="h-7 px-3 rounded bg-gradient-to-r from-rose-500 to-orange-500 hover:from-rose-400 hover:to-orange-400 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer shadow-[0_0_12px_rgba(244,63,94,0.28)] whitespace-nowrap"
            >
              <Radio className="w-3.5 h-3.5" />
              <span className="font-km">ថតវីដេអូ HD</span>
            </button>
          )}
        </div>
      </div>

      {/* Processing Progress */}
      {isProcessing && processProgress && (
        <div className="space-y-1 pt-0.5">
          <div className="flex items-center justify-between gap-2 text-[10.5px]">
            <span className="text-cyan-200 flex items-center gap-1.5 truncate font-km">
              <Loader2 className="w-3 h-3 animate-spin text-cyan-400 shrink-0" />
              <span className="truncate">{processProgress.label}</span>
            </span>
            <span className="font-mono-tabular text-cyan-300 font-bold shrink-0">{pct}%</span>
          </div>
          <div className="w-full h-1.5 bg-[#192234] rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-rose-400 to-cyan-400 transition-all duration-200"
              style={{ width: `${Math.min(100, Math.max(4, pct))}%` }}
            />
          </div>
        </div>
      )}

      {/* Saved Status */}
      {!isProcessing && statusMsg && (
        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30 text-[10.5px] text-emerald-300">
          <div className="flex items-center gap-1.5 min-w-0 font-km">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{statusMsg}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {lastSaved && (
              <button
                type="button"
                onClick={() => void handleSaveAgain()}
                className="px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-100 text-[10px] font-semibold cursor-pointer"
              >
                Save Again
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setStatusMsg(null)}
              className="text-emerald-300/70 hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Error Message + Quick Fallback to Stage HD */}
      {!isProcessing && errorMsg && (
        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-rose-500/10 border border-rose-500/30 text-[10.5px] text-rose-300 font-km">
          <span className="truncate">{errorMsg}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {sourceMode === 'screen' && (
              <button
                type="button"
                onClick={() => {
                  setSourceMode('stage');
                  void handleStartRecord('stage');
                }}
                className="px-1.5 py-0.5 rounded bg-cyan-500/25 hover:bg-cyan-500/40 text-cyan-200 text-[10px] font-semibold cursor-pointer"
              >
                ថត Stage HD
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setErrorMsg(null)}
              className="text-rose-300/80 hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
