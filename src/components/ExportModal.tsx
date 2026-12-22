import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  FolderOpen,
  Film,
  CheckCircle2,
  Loader2,
  ChevronUp,
  ChevronDown,
  Pencil,
  Upload,
  Camera,
  Download,
  RotateCcw,
} from 'lucide-react';
import type {
  Character,
  ImportedMediaItem,
  StageAspectRatio,
  SubtitleCue,
  TimelineVideoClip,
} from '../types/studio';
import { buildSrtFromCues, renderMixedDubWav } from '../utils/audioUtils';
import {
  EXPORT_PLATFORM_OPTIONS,
  EXPORT_RESOLUTION_OPTIONS,
  ORIGINAL_HD_PRESET,
  ensureDirectoryWritePermission,
  estimateExportFileSizeMB,
  getSavedOutputDirectory,
  isSaveFilePickerSupported,
  pickAndSaveOutputDirectory,
  renderDubbedVideoFile,
  resolveExportDimensions,
  saveExportResultToPC,
  saveFileToDirectoryOrDownload,
  type DirectoryHandleLike,
  type ExportAspectRatio,
  type ExportBitrateMode,
  type ExportCodec,
  type ExportFormat,
  type ExportFrameRate,
  type ExportPlatformId,
  type ExportProgressEvent,
  type ExportResolutionId,
  type ExportResolutionPreset,
  type ExportSpeedMode,
  type ExportVideoResult,
} from '../utils/videoExporter';

interface ExportModalProps {
  open: boolean;
  cues: SubtitleCue[];
  characters: Character[];
  totalDuration: number;
  stageTitle: string;
  aspectRatio: StageAspectRatio;
  videoUrl: string | null;
  videoWidth?: number;
  videoHeight?: number;
  videoClip?: TimelineVideoClip | null;
  importedVideos?: ImportedMediaItem[];
  audioUrl: string | null;
  bgmAudioUrl?: string | null;
  videoVocalMode?: 'keep_vocal' | 'remove_vocal';
  originalAudioMute: boolean;
  duckingLevel: number;
  exactSyncLock: boolean;
  syncOffsetMs: number;
  onChangeSyncOffsetMs?: (ms: number) => void;
  keepNormalVoiceSpeed?: boolean;
  onClose: () => void;
}

interface BatchCompletedItem {
  id: string;
  fileName: string;
  width: number;
  height: number;
  fileSizeBytes: number;
  elapsedSec: number;
  savedToFolder: boolean;
  folderName?: string;
}

const RESOLUTION_DROPDOWN_IDS: ExportResolutionId[] = [
  'original',
  '4k',
  '2k',
  '1080p',
  '720p',
  '480p',
];

function sanitizeExportBaseName(raw: string, fallback = 'khmer_dubbed_story'): string {
  return (
    (raw || fallback)
      .replace(/\.[^.]+$/, '')
      .replace(/[^\w\u1780-\u17FF-]+/g, '_')
      .slice(0, 48) || fallback
  );
}

function formatDurationClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatEstimatedMB(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return 'about 1 MB';
  if (mb >= 1024) return `about ${(mb / 1024).toFixed(2)} GB`;
  return `about ${Math.max(1, Math.round(mb))} MB`;
}

function formatEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `~${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `~${m}m ${rem}s`;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  cues,
  characters,
  totalDuration,
  stageTitle,
  aspectRatio,
  videoUrl,
  videoWidth = 0,
  videoHeight = 0,
  videoClip = null,
  importedVideos = [],
  audioUrl,
  bgmAudioUrl = null,
  videoVocalMode = 'keep_vocal',
  originalAudioMute,
  duckingLevel,
  exactSyncLock,
  syncOffsetMs,
  onChangeSyncOffsetMs,
  keepNormalVoiceSpeed = true,
  onClose,
}) => {
  const [exportScope, setExportScope] = useState<'current' | 'merge_all' | 'all_imported'>(
    'current'
  );
  const [mergeOrderedIds, setMergeOrderedIds] = useState<string[]>([]);
  const [exportName, setExportName] = useState<string>(() =>
    sanitizeExportBaseName(stageTitle, 'khmer_dubbed_story')
  );
  const [exportVideoEnabled, setExportVideoEnabled] = useState<boolean>(true);
  const [videoSectionOpen, setVideoSectionOpen] = useState<boolean>(true);
  const [cleanNoSubtitles, setCleanNoSubtitles] = useState<boolean>(true);

  const [selectedPlatform, setSelectedPlatform] = useState<ExportPlatformId>('auto');
  const [selectedResolutionId, setSelectedResolutionId] = useState<ExportResolutionId>('1080p');
  const [bitrateMode, setBitrateMode] = useState<ExportBitrateMode>('recommended');
  const [codec, setCodec] = useState<ExportCodec>('h264');
  const [format, setFormat] = useState<ExportFormat>('mp4');
  const [fps, setFps] = useState<ExportFrameRate>(30);
  const [speedMode, setSpeedMode] = useState<ExportSpeedMode>('turbo');

  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [alsoExportSrt, setAlsoExportSrt] = useState<boolean>(false);
  const [autoSaveToFolder, setAutoSaveToFolder] = useState<boolean>(true);

  const [outputDir, setOutputDir] = useState<DirectoryHandleLike | null>(null);
  const [folderMessage, setFolderMessage] = useState<string | null>(null);

  // Cover Editor State
  const [editCoverOpen, setEditCoverOpen] = useState<boolean>(false);
  const [coverImageUrl, setCoverImageUrl] = useState<string | null>(null);
  const [coverTimeSec, setCoverTimeSec] = useState<number>(0);

  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    currentIndex: number;
    totalCount: number;
    currentName: string;
  } | null>(null);
  const [batchCompleted, setBatchCompleted] = useState<BatchCompletedItem[]>([]);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [completedExport, setCompletedExport] = useState<{
    result: ExportVideoResult;
    fileName: string;
    previewUrl: string | null;
    metaSummary: string;
  } | null>(null);

  const abortCtrlRef = useRef<AbortController | null>(null);
  const completedBlobUrlRef = useRef<string | null>(null);
  const coverVideoRef = useRef<HTMLVideoElement | null>(null);
  const coverUploadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setExportNote(null);
    setExportSuccess(null);
    setExportName(sanitizeExportBaseName(stageTitle, 'khmer_dubbed_story'));
    setMergeOrderedIds((prev) => {
      const existingIds = importedVideos.map((v) => v.id);
      const kept = prev.filter((id) => existingIds.includes(id));
      const added = existingIds.filter((id) => !kept.includes(id));
      return [...kept, ...added];
    });
    if (importedVideos.length < 2 && exportScope === 'merge_all') {
      setExportScope('current');
    }
    if (importedVideos.length === 0 && exportScope === 'all_imported') {
      setExportScope('current');
    }
    void getSavedOutputDirectory().then((handle) => {
      if (handle) setOutputDir(handle);
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExportingVideo) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isExportingVideo, stageTitle, importedVideos, exportScope, onClose]);

  useEffect(() => {
    return () => {
      if (completedBlobUrlRef.current) {
        URL.revokeObjectURL(completedBlobUrlRef.current);
        completedBlobUrlRef.current = null;
      }
    };
  }, []);

  const naturalW = videoClip?.width || videoWidth || 0;
  const naturalH = videoClip?.height || videoHeight || 0;

  const resolutionOptions = useMemo(() => {
    return RESOLUTION_DROPDOWN_IDS.map((id) =>
      id === 'original'
        ? ORIGINAL_HD_PRESET
        : EXPORT_RESOLUTION_OPTIONS.find((p) => p.id === id)
    ).filter((p): p is ExportResolutionPreset => Boolean(p));
  }, []);

  const activeResolutionPreset =
    resolutionOptions.find((p) => p.id === selectedResolutionId) || ORIGINAL_HD_PRESET;
  const activePlatformPreset =
    EXPORT_PLATFORM_OPTIONS.find((p) => p.id === selectedPlatform) || EXPORT_PLATFORM_OPTIONS[0];
  const effectiveAspectRatio: ExportAspectRatio =
    activePlatformPreset.aspectRatio || aspectRatio;
  const activeDims = resolveExportDimensions(
    activeResolutionPreset,
    effectiveAspectRatio,
    naturalW,
    naturalH
  );

  const safeBaseName = sanitizeExportBaseName(exportName, 'khmer_dubbed_story');
  const effectiveFolderLabel = outputDir ? outputDir.name : 'Downloads';
  const effectiveExt = exportVideoEnabled ? format : 'wav';
  const exportToPreviewPath = `${effectiveFolderLabel}/${safeBaseName}.${effectiveExt}`;

  const orderedMergeVideos = useMemo(() => {
    if (importedVideos.length === 0) return [];
    const byId = new Map(importedVideos.map((v) => [v.id, v]));
    const list = mergeOrderedIds
      .map((id) => byId.get(id))
      .filter((v): v is ImportedMediaItem => Boolean(v));
    for (const v of importedVideos) {
      if (!list.some((x) => x.id === v.id)) list.push(v);
    }
    return list;
  }, [importedVideos, mergeOrderedIds]);

  const effectiveDurationSec = useMemo(() => {
    if ((exportScope === 'all_imported' || exportScope === 'merge_all') && orderedMergeVideos.length > 0) {
      const sum = orderedMergeVideos.reduce((acc, item) => acc + Math.max(0, item.duration || 0), 0);
      return sum > 0 ? sum : totalDuration;
    }
    const maxCue = cues.reduce((m, c) => Math.max(m, c.end), 0);
    return Math.max(totalDuration, videoClip?.clipDuration || 0, maxCue);
  }, [exportScope, orderedMergeVideos, totalDuration, cues, videoClip]);

  const estimatedMb = useMemo(() => {
    if (!exportVideoEnabled) {
      return Math.max(0.2, (effectiveDurationSec * 192_000) / (8 * 1024 * 1024));
    }
    return estimateExportFileSizeMB(
      effectiveDurationSec,
      activeDims.width,
      activeDims.height,
      bitrateMode,
      fps,
      codec
    );
  }, [exportVideoEnabled, effectiveDurationSec, activeDims, bitrateMode, fps, codec]);

  if (!open) return null;

  const handleChooseFolder = async () => {
    setFolderMessage(null);
    const res = await pickAndSaveOutputDirectory();
    if (res.handle) {
      setOutputDir(res.handle);
      setAutoSaveToFolder(true);
      setExportSuccess(
        `បានភ្ជាប់ Folder "${res.handle.name}" — ហ្វាល់ Export ទាំងអស់នឹងរក្សាចូលទីនេះ 100% ស្វ័យប្រវត្តិ។`
      );
    } else if (res.error) {
      setFolderMessage(res.error);
    }
  };

  const handleCaptureCoverFrame = () => {
    const vid = coverVideoRef.current;
    if (!vid || vid.videoWidth <= 0 || vid.videoHeight <= 0) {
      setExportNote('មិនទាន់មាន Frame វីដេអូសម្រាប់ថត Cover ទេ។');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      setCoverImageUrl(dataUrl);
      setExportSuccess('បានថត Cover ពី Frame វីដេអូរួចរាល់!');
    } catch {
      setExportNote('មិនអាចថត Frame ពីវីដេអូនេះបានទេ។');
    }
  };

  const handleUploadCoverImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCoverImageUrl(reader.result);
        setExportSuccess(`បានដាក់ Cover "${file.name}" រួចរាល់!`);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveCoverToPC = async () => {
    let dataUrl = coverImageUrl;
    if (!dataUrl && coverVideoRef.current && coverVideoRef.current.videoWidth > 0) {
      try {
        const vid = coverVideoRef.current;
        const canvas = document.createElement('canvas');
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
          dataUrl = canvas.toDataURL('image/jpeg', 0.92);
          setCoverImageUrl(dataUrl);
        }
      } catch {
        // ignore
      }
    }
    if (!dataUrl) {
      setExportNote('សូម Upload រូប ឬជ្រើស Frame ពីវីដេអូជាមុនសិន។');
      return;
    }
    const blob = await fetch(dataUrl).then((r) => r.blob());
    const saved = await saveFileToDirectoryOrDownload(
      outputDir,
      `${safeBaseName}_cover.jpg`,
      blob
    );
    setExportSuccess(
      saved.savedToFolder
        ? `បានរក្សា Cover "${safeBaseName}_cover.jpg" ចូល Folder "${saved.folderName}"!`
        : `បានទាញយក Cover "${safeBaseName}_cover.jpg" ចូល Downloads!`
    );
  };

  const handleScrubCoverTime = (sec: number) => {
    setCoverTimeSec(sec);
    const vid = coverVideoRef.current;
    if (vid && Number.isFinite(sec)) {
      vid.currentTime = sec;
    }
  };

  const handleExportAudioOnly = async (ctrl: AbortController) => {
    const readyCues = cues.filter((c) => c.audioUrl);
    if (readyCues.length === 0) {
      throw new Error('សូមចុចបង្កើតសំឡេងខ្មែរតាមតួអង្គជាមុនសិន មុននឹង Export Audio (.WAV)។');
    }
    setExportProgress({
      percent: 20,
      phase: 'preparing',
      engineLabel: 'Khmer Audio Mixer',
      label: `កំពុងបង្កើតសំឡេងខ្មែរ ${safeBaseName}.wav...`,
    });
    const wavBlob = await renderMixedDubWav(
      readyCues,
      totalDuration,
      exactSyncLock,
      syncOffsetMs,
      keepNormalVoiceSpeed,
      characters
    );
    if (ctrl.signal.aborted) throw new Error('Export cancelled');
    const saved = await saveFileToDirectoryOrDownload(
      autoSaveToFolder ? outputDir : null,
      `${safeBaseName}.wav`,
      wavBlob
    );
    if (alsoExportSrt && cues.length > 0) {
      await saveFileToDirectoryOrDownload(
        autoSaveToFolder ? outputDir : null,
        `${safeBaseName}.srt`,
        buildSrtFromCues(cues)
      );
    }
    setExportProgress({
      percent: 100,
      phase: 'saving',
      engineLabel: 'Khmer Audio Mixer',
      label: `រួចរាល់ 100%! (${formatFileSize(wavBlob.size)})`,
    });
    setExportSuccess(
      saved.savedToFolder
        ? `បានរក្សាទុក "${safeBaseName}.wav" ចូល Folder "${saved.folderName}" រួចរាល់!`
        : `បានទាញយក "${safeBaseName}.wav" ចូល Downloads រួចរាល់!`
    );
  };

  const handleExportSingleVideo = async (ctrl: AbortController) => {
    const preset = activeResolutionPreset;
    setExportProgress({
      percent: 2,
      phase: 'preparing',
      engineLabel: speedMode === 'turbo' ? 'Turbo Multi-Core' : 'Ultra Sharp Multi-Core',
      label: `កំពុងរៀបចំ Export ${safeBaseName}.${format}...`,
    });

    const rendered = await renderDubbedVideoFile({
      resolution: preset,
      aspectRatio: effectiveAspectRatio,
      platformId: selectedPlatform,
      speedMode,
      bitrateMode,
      codec,
      format,
      fps,
      videoUrl,
      videoBlob: videoClip?.file ?? null,
      videoClipStart: videoClip?.timelineStart,
      videoClipIn: videoClip?.inPoint,
      videoClipDuration: videoClip?.clipDuration,
      audioUrl: includeAudio ? audioUrl : null,
      bgmAudioUrl: includeAudio && videoVocalMode === 'remove_vocal' ? bgmAudioUrl : null,
      cues: includeAudio ? cues : [],
      characters,
      totalDuration,
      stageTitle: safeBaseName,
      baseFileName: safeBaseName,
      exactSyncLock,
      syncOffsetMs,
      keepNormalVoiceSpeed,
      originalAudioMute: !includeAudio || originalAudioMute,
      suppressOriginalAudio: !includeAudio || videoVocalMode === 'remove_vocal',
      duckingLevel: includeAudio ? duckingLevel : 0,
      burnSubtitles: !cleanNoSubtitles,
      signal: ctrl.signal,
      onProgress: (evt) => setExportProgress(evt),
    });

    const fileName = `${safeBaseName}.${rendered.ext}`;
    setExportProgress((prev) => ({
      ...(prev || { phase: 'saving' }),
      percent: 99,
      phase: 'saving',
      label: `កំពុងរក្សាទុក ${fileName} ចូលកុំព្យូទ័រ...`,
    }));

    const useSaveAs = !autoSaveToFolder && isSaveFilePickerSupported();
    const saved = await saveExportResultToPC(
      useSaveAs ? null : outputDir,
      fileName,
      rendered,
      ctrl.signal,
      { allowSaveFilePicker: useSaveAs }
    );

    if (alsoExportSrt && cues.length > 0) {
      await saveFileToDirectoryOrDownload(
        useSaveAs ? null : outputDir,
        `${safeBaseName}.srt`,
        buildSrtFromCues(cues)
      );
    }

    const sizeStr = formatFileSize(rendered.fileSizeBytes);
    const timeStr = `${rendered.elapsedSec.toFixed(1)}s`;
    const metaSummary = [sizeStr, timeStr].filter(Boolean).join(' · ');

    let previewUrl: string | null = rendered.previewUrl || null;
    const previewBlob = saved.blob || rendered.blob;
    if (previewBlob) {
      if (completedBlobUrlRef.current) {
        URL.revokeObjectURL(completedBlobUrlRef.current);
      }
      previewUrl = URL.createObjectURL(previewBlob);
      completedBlobUrlRef.current = previewUrl;
    }
    setCompletedExport({
      result: saved.blob ? { ...rendered, blob: saved.blob } : rendered,
      fileName,
      previewUrl,
      metaSummary,
    });

    setExportProgress({
      percent: 100,
      phase: 'saving',
      engineLabel: rendered.engineLabel,
      label: `រួចរាល់ 100%! (${metaSummary})`,
    });

    if (saved.cancelled) {
      setExportNote('ការ Save File ត្រូវបានបោះបង់ — អ្នកអាចចុច Download ម្តងទៀតខាងក្រោម។');
    } else {
      setExportSuccess(
        saved.savedToFolder
          ? `បានរក្សាទុក "${fileName}" (${metaSummary}) ចូល Folder "${saved.folderName}" រួចរាល់ 100%!`
          : `បានបញ្ចេញ "${fileName}" (${metaSummary}) ចូល Downloads កុំព្យូទ័ររួចរាល់ 100%!`
      );
    }
  };

  const handleExportAllImportedVideos = async (ctrl: AbortController) => {
    const items = importedVideos;
    if (items.length === 0) {
      await handleExportSingleVideo(ctrl);
      return;
    }

    const preset = activeResolutionPreset;
    const savedList: BatchCompletedItem[] = [];
    const usedNames = new Map<string, number>();

    for (let i = 0; i < items.length; i++) {
      if (ctrl.signal.aborted) throw new Error('Export cancelled');
      const item = items[i];
      const isActiveTimelineClip =
        Boolean(videoClip && videoClip.mediaId === item.id) ||
        Boolean(videoUrl && videoUrl === item.url);

      setBatchProgress({
        currentIndex: i + 1,
        totalCount: items.length,
        currentName: item.name,
      });

      const rendered = await renderDubbedVideoFile({
        resolution: preset,
        aspectRatio: effectiveAspectRatio,
        platformId: selectedPlatform,
        speedMode,
        bitrateMode,
        codec,
        format,
        fps,
        videoUrl: item.url,
        videoBlob: item.file,
        videoClipStart: isActiveTimelineClip ? videoClip?.timelineStart : undefined,
        videoClipIn: isActiveTimelineClip ? videoClip?.inPoint : undefined,
        videoClipDuration: isActiveTimelineClip ? videoClip?.clipDuration : undefined,
        audioUrl: includeAudio && isActiveTimelineClip ? audioUrl : null,
        bgmAudioUrl:
          includeAudio && isActiveTimelineClip && videoVocalMode === 'remove_vocal'
            ? bgmAudioUrl
            : null,
        cues: includeAudio && isActiveTimelineClip ? cues : [],
        characters,
        totalDuration: isActiveTimelineClip
          ? Math.max(totalDuration, item.duration || 0)
          : Math.max(2, item.duration || 0),
        stageTitle: item.name,
        baseFileName: sanitizeExportBaseName(item.name, `video_${i + 1}`),
        exactSyncLock,
        syncOffsetMs: isActiveTimelineClip ? syncOffsetMs : 0,
        keepNormalVoiceSpeed,
        originalAudioMute: !includeAudio || (isActiveTimelineClip ? originalAudioMute : false),
        suppressOriginalAudio:
          !includeAudio || (isActiveTimelineClip && videoVocalMode === 'remove_vocal'),
        duckingLevel: includeAudio && isActiveTimelineClip ? duckingLevel : 0,
        burnSubtitles: !cleanNoSubtitles && isActiveTimelineClip,
        signal: ctrl.signal,
        onProgress: (evt) => {
          const itemPct = Math.max(0, Math.min(100, evt.percent));
          const overallPct = Math.round(((i + itemPct / 100) / items.length) * 100);
          setExportProgress({
            ...evt,
            percent: overallPct,
            label: `[${i + 1}/${items.length}] ${item.name} — ${evt.label}`,
          });
        },
      });

      const rawBase = sanitizeExportBaseName(item.name, `video_${i + 1}`);
      const dupCount = (usedNames.get(rawBase) || 0) + 1;
      usedNames.set(rawBase, dupCount);
      const uniqueStem = dupCount > 1 ? `${rawBase}_(${dupCount})` : rawBase;
      const fileName = `${uniqueStem}.${rendered.ext}`;

      const saved = await saveExportResultToPC(
        outputDir,
        fileName,
        rendered,
        ctrl.signal,
        { allowSaveFilePicker: false }
      );

      savedList.push({
        id: item.id,
        fileName,
        width: rendered.width,
        height: rendered.height,
        fileSizeBytes: rendered.fileSizeBytes,
        elapsedSec: rendered.elapsedSec,
        savedToFolder: saved.savedToFolder,
        folderName: saved.folderName,
      });
      setBatchCompleted([...savedList]);

      if (!saved.savedToFolder && i < items.length - 1) {
        await new Promise((r) => window.setTimeout(r, 350));
      }
    }

    if (alsoExportSrt && cues.length > 0) {
      await saveFileToDirectoryOrDownload(
        outputDir,
        `${safeBaseName}.srt`,
        buildSrtFromCues(cues)
      );
    }

    const totalSizeBytes = savedList.reduce((sum, x) => sum + x.fileSizeBytes, 0);
    const folderLabel = savedList.find((x) => x.folderName)?.folderName || outputDir?.name;

    setExportProgress({
      percent: 100,
      phase: 'saving',
      engineLabel: speedMode === 'turbo' ? 'Turbo Multi-Core' : 'Ultra Sharp Multi-Core',
      label: `រួចរាល់ ${savedList.length}/${items.length} វីដេអូ! (${formatFileSize(totalSizeBytes)})`,
    });

    setExportSuccess(
      folderLabel && savedList.every((x) => x.savedToFolder)
        ? `បានបញ្ចូលវីដេអូទាំង ${savedList.length} ហ្វាល់ (${formatFileSize(totalSizeBytes)}) ចូល Folder "${folderLabel}" រួចរាល់ 100%!`
        : `បាន Export វីដេអូទាំង ${savedList.length} ហ្វាល់ (${formatFileSize(totalSizeBytes)}) ចូលកុំព្យូទ័ររួចរាល់ 100%!`
    );
  };

  const moveMergeClip = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= orderedMergeVideos.length) return;
    const next = orderedMergeVideos.map((v) => v.id);
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    setMergeOrderedIds(next);
  };

  const handleExportMergedVideo = async (ctrl: AbortController) => {
    const clips = orderedMergeVideos;
    if (clips.length < 2) {
      await handleExportSingleVideo(ctrl);
      return;
    }

    const preset = activeResolutionPreset;
    const mergedDuration = clips.reduce((s, c) => s + Math.max(0.5, c.duration || 0), 0);

    setExportProgress({
      percent: 2,
      phase: 'preparing',
      engineLabel: speedMode === 'turbo' ? 'Turbo Multi-Core' : 'Ultra Sharp Multi-Core',
      label: `កំពុងបញ្ចូលវីដេអូទាំង ${clips.length} ចូលគ្នាជា ១ ហ្វាល់ (${safeBaseName}.${format})...`,
    });

    const rendered = await renderDubbedVideoFile({
      resolution: preset,
      aspectRatio: effectiveAspectRatio,
      platformId: selectedPlatform,
      speedMode,
      bitrateMode,
      codec,
      format,
      fps,
      videoUrl: clips[0].url,
      mergeVideos: clips.map((c) => ({ url: c.url, blob: c.file, name: c.name })),
      audioUrl: includeAudio ? audioUrl : null,
      bgmAudioUrl: includeAudio && videoVocalMode === 'remove_vocal' ? bgmAudioUrl : null,
      cues: includeAudio ? cues : [],
      characters,
      totalDuration: Math.max(totalDuration, mergedDuration),
      stageTitle: safeBaseName,
      baseFileName: safeBaseName,
      exactSyncLock,
      syncOffsetMs,
      keepNormalVoiceSpeed,
      originalAudioMute: !includeAudio || originalAudioMute,
      suppressOriginalAudio: !includeAudio || videoVocalMode === 'remove_vocal',
      duckingLevel: includeAudio ? duckingLevel : 0,
      burnSubtitles: !cleanNoSubtitles,
      signal: ctrl.signal,
      onProgress: (evt) => setExportProgress(evt),
    });

    const fileName = `${safeBaseName}.${rendered.ext}`;
    setExportProgress((prev) => ({
      ...(prev || { phase: 'saving' }),
      percent: 99,
      phase: 'saving',
      label: `កំពុងរក្សាទុក ${fileName} ចូលកុំព្យូទ័រ...`,
    }));

    const useSaveAs = !autoSaveToFolder && isSaveFilePickerSupported();
    const saved = await saveExportResultToPC(
      useSaveAs ? null : outputDir,
      fileName,
      rendered,
      ctrl.signal,
      { allowSaveFilePicker: useSaveAs }
    );

    if (alsoExportSrt && cues.length > 0) {
      await saveFileToDirectoryOrDownload(
        useSaveAs ? null : outputDir,
        `${safeBaseName}.srt`,
        buildSrtFromCues(cues)
      );
    }

    const sizeStr = formatFileSize(rendered.fileSizeBytes);
    const timeStr = `${rendered.elapsedSec.toFixed(1)}s`;
    const metaSummary = [sizeStr, timeStr].filter(Boolean).join(' · ');

    let previewUrl: string | null = rendered.previewUrl || null;
    const previewBlob = saved.blob || rendered.blob;
    if (previewBlob) {
      if (completedBlobUrlRef.current) {
        URL.revokeObjectURL(completedBlobUrlRef.current);
      }
      previewUrl = URL.createObjectURL(previewBlob);
      completedBlobUrlRef.current = previewUrl;
    }
    setCompletedExport({
      result: saved.blob ? { ...rendered, blob: saved.blob } : rendered,
      fileName,
      previewUrl,
      metaSummary,
    });

    setExportProgress({
      percent: 100,
      phase: 'saving',
      engineLabel: rendered.engineLabel,
      label: `រួចរាល់ 100%! (${metaSummary})`,
    });

    setExportSuccess(
      saved.savedToFolder
        ? `បានបញ្ចូលវីដេអូទាំង ${clips.length} ជា "${fileName}" (${metaSummary}) ចូល Folder "${saved.folderName}" រួចរាល់ 100%!`
        : `បានបញ្ចូលវីដេអូទាំង ${clips.length} ជា "${fileName}" (${metaSummary}) ចូល Downloads រួចរាល់ 100%!`
    );
  };

  const handlePrimaryExport = async () => {
    if (isExportingVideo) return;

    const isMergeAll = exportScope === 'merge_all' && orderedMergeVideos.length >= 2;
    const isBatchAll = exportScope === 'all_imported' && orderedMergeVideos.length > 0;
    if (
      exportVideoEnabled &&
      !isMergeAll &&
      !isBatchAll &&
      !videoUrl &&
      !audioUrl &&
      cues.length === 0
    ) {
      setExportNote('សូមបញ្ចូលវីដេអូ ឬអក្សរ Subtitle ជាមុនសិន មុននឹង Export។');
      return;
    }

    if (outputDir && autoSaveToFolder) {
      const granted = await ensureDirectoryWritePermission(outputDir);
      if (!granted) {
        setFolderMessage(
          'សិទ្ធិចូល Folder ត្រូវបានបិទ — នឹងរក្សាទុកចូល Downloads ដោយស្វ័យប្រវត្តិ (ឬចុចរូប Folder ដើម្បីជ្រើសម្តងទៀត)។'
        );
      }
    }

    if (completedBlobUrlRef.current) {
      URL.revokeObjectURL(completedBlobUrlRef.current);
      completedBlobUrlRef.current = null;
    }
    setCompletedExport(null);
    setBatchCompleted([]);
    setBatchProgress(null);
    setExportNote(null);
    setExportSuccess(null);
    setIsExportingVideo(true);

    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;

    try {
      if (!exportVideoEnabled) {
        await handleExportAudioOnly(ctrl);
      } else if (isMergeAll) {
        await handleExportMergedVideo(ctrl);
      } else if (isBatchAll) {
        await handleExportAllImportedVideos(ctrl);
      } else {
        await handleExportSingleVideo(ctrl);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      if (msg !== 'Export cancelled') {
        setExportNote(`Export Error: ${msg}`);
      }
    } finally {
      abortCtrlRef.current = null;
      setBatchProgress(null);
      setIsExportingVideo(false);
    }
  };

  const handleSaveCompletedAgain = async (useSaveAsPicker: boolean) => {
    if (!completedExport) return;
    setExportNote(null);
    try {
      const saved = await saveExportResultToPC(
        useSaveAsPicker ? null : outputDir,
        completedExport.fileName,
        completedExport.result,
        undefined,
        { allowSaveFilePicker: useSaveAsPicker }
      );
      if (saved.cancelled) return;
      setExportSuccess(
        saved.savedToFolder
          ? `បានរក្សាទុក "${completedExport.fileName}" ចូល "${saved.folderName}" រួចរាល់!`
          : `បានទាញយក "${completedExport.fileName}" ចូល Downloads រួចរាល់!`
      );
    } catch (err) {
      setExportNote(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleQuickSecondaryDownload = async (kind: 'wav' | 'srt' | 'json') => {
    setExportNote(null);
    setExportSuccess(null);
    try {
      if (kind === 'srt') {
        const saved = await saveFileToDirectoryOrDownload(
          outputDir,
          `${safeBaseName}.srt`,
          buildSrtFromCues(cues)
        );
        setExportSuccess(
          saved.savedToFolder
            ? `បានរក្សាទុក "${safeBaseName}.srt" ចូល Folder "${saved.folderName}"!`
            : `បានទាញយក "${safeBaseName}.srt" ចូល Downloads!`
        );
        return;
      }
      if (kind === 'json') {
        const saved = await saveFileToDirectoryOrDownload(
          outputDir,
          `${safeBaseName}_project.json`,
          JSON.stringify({ characters, cues }, null, 2)
        );
        setExportSuccess(
          saved.savedToFolder
            ? `បានរក្សាទុក "${safeBaseName}_project.json" ចូល Folder "${saved.folderName}"!`
            : `បានទាញយក "${safeBaseName}_project.json" ចូល Downloads!`
        );
        return;
      }
      const readyCues = cues.filter((c) => c.audioUrl);
      if (readyCues.length === 0) {
        setExportNote('សូមបង្កើតសំឡេងខ្មែរតាមតួអង្គជាមុនសិន មុននឹង Export .WAV។');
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
      const saved = await saveFileToDirectoryOrDownload(outputDir, `${safeBaseName}.wav`, wavBlob);
      setExportSuccess(
        saved.savedToFolder
          ? `បានរក្សាទុក "${safeBaseName}.wav" ចូល Folder "${saved.folderName}"!`
          : `បានទាញយក "${safeBaseName}.wav" ចូល Downloads!`
      );
    } catch (err) {
      setExportNote(err instanceof Error ? err.message : 'Download failed');
    }
  };

  const progressPct = exportProgress?.percent ?? 0;
  const speedText =
    exportProgress?.speed && exportProgress.speed >= 0.2
      ? `${exportProgress.speed.toFixed(1)}x`
      : null;
  const etaText = formatEta(exportProgress?.etaSec);
  const coverMaxSec = Math.max(1, videoClip?.sourceDuration || totalDuration || 10);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isExportingVideo) onClose();
      }}
    >
      <div className="bg-[#1b1c20] border border-[#2c2e36] rounded-xl max-w-[740px] w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Top Title Bar (Matches CapCut Desktop Reference) */}
        <div className="px-4 py-3 border-b border-[#282a32] flex items-center justify-between gap-3 bg-[#18191d] shrink-0">
          <h3 className="text-[13px] font-semibold text-zinc-100 tracking-tight truncate">
            Export-{safeBaseName}
          </h3>
          <button
            type="button"
            aria-label="Close export modal"
            disabled={isExportingVideo}
            onClick={onClose}
            className="w-7 h-7 rounded-md hover:bg-[#2a2d36] text-zinc-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main 2-Column Body */}
        <div className="grid grid-cols-1 md:grid-cols-[270px_1fr] flex-1 min-h-0 overflow-hidden">
          {/* LEFT COLUMN: Cover / Video Preview + Quick Outputs */}
          <div className="p-4 border-b md:border-b-0 md:border-r border-[#282a32] flex flex-col gap-3 bg-[#17181c] overflow-y-auto">
            <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-black border border-[#2d3039] group">
              {completedExport?.previewUrl ? (
                <video
                  src={completedExport.previewUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full h-full object-contain bg-black"
                />
              ) : coverImageUrl ? (
                <img
                  src={coverImageUrl}
                  alt="Video cover"
                  className="w-full h-full object-cover"
                />
              ) : videoUrl ? (
                <video
                  ref={coverVideoRef}
                  src={videoUrl}
                  muted
                  playsInline
                  preload="metadata"
                  crossOrigin="anonymous"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-zinc-500">
                  <Film className="w-7 h-7 text-cyan-400/70" />
                  <span className="text-[11px] font-km">មិនទាន់មានវីដេអូ</span>
                </div>
              )}

              {!completedExport && (
                <button
                  type="button"
                  disabled={isExportingVideo}
                  onClick={() => setEditCoverOpen((v) => !v)}
                  className="absolute top-2 left-2 px-2.5 py-1 rounded-md bg-black/70 hover:bg-black/85 border border-white/15 text-[11px] font-medium text-white flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit cover</span>
                </button>
              )}
            </div>

            {/* Interactive Cover Editor Panel */}
            {editCoverOpen && !completedExport && (
              <div className="p-2.5 rounded-lg bg-[#21232a] border border-[#323542] space-y-2">
                {videoUrl && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-zinc-400">
                      <span>Frame: {coverTimeSec.toFixed(1)}s</span>
                      <button
                        type="button"
                        onClick={handleCaptureCoverFrame}
                        className="text-cyan-300 hover:text-cyan-200 font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Camera className="w-3 h-3" />
                        <span>Capture</span>
                      </button>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={coverMaxSec}
                      step={0.1}
                      value={Math.min(coverTimeSec, coverMaxSec)}
                      onChange={(e) => handleScrubCoverTime(Number(e.target.value))}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                  </div>
                )}

                <input
                  ref={coverUploadInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleUploadCoverImage}
                  className="hidden"
                />

                <div className="grid grid-cols-3 gap-1.5 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => coverUploadInputRef.current?.click()}
                    className="py-1.5 px-2 rounded bg-[#2a2d36] hover:bg-[#343844] text-zinc-200 flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3 text-cyan-400" />
                    <span>Upload</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveCoverToPC()}
                    className="py-1.5 px-2 rounded bg-[#2a2d36] hover:bg-[#343844] text-zinc-200 flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3 text-emerald-400" />
                    <span>Save</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCoverImageUrl(null);
                      setEditCoverOpen(false);
                    }}
                    className="py-1.5 px-2 rounded bg-[#2a2d36] hover:bg-[#343844] text-zinc-300 flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>
            )}

            {/* Completed Single Video Re-save Controls */}
            {!isExportingVideo && completedExport && (
              <div className="p-2.5 rounded-lg bg-[#1d232b] border border-emerald-500/35 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-300">
                  <span className="truncate font-mono-tabular">{completedExport.fileName}</span>
                  <span className="shrink-0 text-emerald-300 font-semibold">
                    {completedExport.metaSummary}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveCompletedAgain(false)}
                    className="py-1.5 px-2 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/45 text-emerald-200 text-[10.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Download</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveCompletedAgain(true)}
                    className="py-1.5 px-2 rounded bg-[#262a35] hover:bg-[#303544] border border-[#3a3f50] text-cyan-200 text-[10.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    <span>Save As...</span>
                  </button>
                </div>
              </div>
            )}

            {/* Batch / Merge Queue Preview when exporting or joining multiple imported videos */}
            {(exportScope === 'all_imported' || exportScope === 'merge_all') &&
              orderedMergeVideos.length > 0 && (
                <div className="rounded-lg bg-[#202229] border border-[#2e313c] overflow-hidden">
                  <div className="px-2.5 py-1.5 border-b border-[#2b2e38] flex items-center justify-between text-[10.5px] text-zinc-300 font-semibold">
                    <span className="font-km">
                      {exportScope === 'merge_all'
                        ? `បញ្ចូល MP4+MP4 (${orderedMergeVideos.length} → 1)`
                        : `វីដេអូទាំង ${orderedMergeVideos.length} ហ្វាល់`}
                    </span>
                    <span className="font-mono-tabular text-cyan-300">{format.toUpperCase()}</span>
                  </div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-[#282b34]">
                    {orderedMergeVideos.map((item, idx) => {
                      const doneItem = batchCompleted.find((b) => b.id === item.id);
                      const runningThis =
                        isExportingVideo && batchProgress && batchProgress.currentIndex === idx + 1;
                      return (
                        <div
                          key={item.id}
                          className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px]"
                        >
                          <span className="truncate text-zinc-300">
                            {idx + 1}. {item.name}
                          </span>
                          <div className="flex items-center gap-1 shrink-0 font-mono-tabular">
                            {exportScope === 'merge_all' && !isExportingVideo && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveMergeClip(idx, -1)}
                                  className="px-1 rounded bg-[#2a2d36] hover:bg-[#363a46] text-zinc-300 disabled:opacity-30 cursor-pointer"
                                  title="Move up"
                                >
                                  ▲
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === orderedMergeVideos.length - 1}
                                  onClick={() => moveMergeClip(idx, 1)}
                                  className="px-1 rounded bg-[#2a2d36] hover:bg-[#363a46] text-zinc-300 disabled:opacity-30 cursor-pointer"
                                  title="Move down"
                                >
                                  ▼
                                </button>
                              </>
                            )}
                            {doneItem ? (
                              <span className="text-emerald-400">
                                ✓ {formatFileSize(doneItem.fileSizeBytes)}
                              </span>
                            ) : runningThis ? (
                              <span className="text-cyan-300">Exporting...</span>
                            ) : (
                              <span className="text-zinc-500">
                                {item.width && item.height ? `${item.width}×${item.height}` : 'Ready'}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            {/* Quick Secondary Files (.WAV / .SRT / .JSON) */}
            <div className="mt-auto pt-2 border-t border-[#262830] grid grid-cols-3 gap-1.5 text-[10.5px]">
              <button
                type="button"
                disabled={isExportingVideo}
                onClick={() => void handleQuickSecondaryDownload('wav')}
                className="py-1.5 px-2 rounded-md bg-[#23252d] hover:bg-[#2c2f3a] border border-[#323540] text-cyan-200 font-semibold cursor-pointer disabled:opacity-50"
              >
                .WAV
              </button>
              <button
                type="button"
                disabled={isExportingVideo}
                onClick={() => void handleQuickSecondaryDownload('srt')}
                className="py-1.5 px-2 rounded-md bg-[#23252d] hover:bg-[#2c2f3a] border border-[#323540] text-zinc-200 font-semibold cursor-pointer disabled:opacity-50"
              >
                .SRT
              </button>
              <button
                type="button"
                disabled={isExportingVideo}
                onClick={() => void handleQuickSecondaryDownload('json')}
                className="py-1.5 px-2 rounded-md bg-[#23252d] hover:bg-[#2c2f3a] border border-[#323540] text-zinc-200 font-semibold cursor-pointer disabled:opacity-50"
              >
                .JSON
              </button>
            </div>
          </div>

          {/* RIGHT COLUMN: CapCut-Style Scrollable Export Parameters */}
          <div className="p-4 overflow-y-auto space-y-3 text-[12px]">
            {/* Export timeline */}
            <div className="grid grid-cols-[128px_1fr] items-center gap-3">
              <label className="text-zinc-400 font-medium">Export timeline</label>
              {importedVideos.length > 0 ? (
                <select
                  value={exportScope}
                  disabled={isExportingVideo}
                  onChange={(e) =>
                    setExportScope(e.target.value as 'current' | 'merge_all' | 'all_imported')
                  }
                  className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                >
                  <option value="current">Timeline 01 (Current Video)</option>
                  {importedVideos.length >= 2 && (
                    <option value="merge_all">
                      Merge All MP4 ({importedVideos.length} clips → 1 MP4)
                    </option>
                  )}
                  <option value="all_imported">
                    All Separate MP4s ({importedVideos.length} files)
                  </option>
                </select>
              ) : (
                <div className="text-zinc-200 font-medium">Timeline 01</div>
              )}
            </div>

            {/* Name */}
            <div className="grid grid-cols-[128px_1fr] items-center gap-3">
              <label htmlFor="export-name-input" className="text-zinc-400 font-medium">
                Name
              </label>
              <input
                id="export-name-input"
                type="text"
                disabled={isExportingVideo}
                value={exportName}
                onChange={(e) => setExportName(e.target.value)}
                placeholder="1216"
                className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 disabled:opacity-60"
              />
            </div>

            {/* Export to + Folder Picker */}
            <div className="grid grid-cols-[128px_1fr] items-center gap-3">
              <label className="text-zinc-400 font-medium">Export to</label>
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  disabled={isExportingVideo}
                  onClick={() => void handleChooseFolder()}
                  title="ជ្រើសទីតាំង Folder លើកុំព្យូទ័រ"
                  className="flex-1 h-8 px-2.5 rounded-md bg-[#272930] hover:bg-[#2e313a] border border-[#343742] text-zinc-200 text-[12px] text-left truncate cursor-pointer disabled:opacity-60 font-mono-tabular"
                >
                  {exportToPreviewPath}
                </button>
                <button
                  type="button"
                  aria-label="Choose export folder"
                  disabled={isExportingVideo}
                  onClick={() => void handleChooseFolder()}
                  className="w-8 h-8 rounded-md bg-[#272930] hover:bg-[#31343e] border border-[#343742] text-zinc-200 flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <FolderOpen className="w-4 h-4 text-cyan-300" />
                </button>
              </div>
            </div>

            {/* Video Section Checkbox + Collapse */}
            <div className="pt-2 border-t border-[#282a32] space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={exportVideoEnabled}
                    disabled={isExportingVideo}
                    onChange={(e) => {
                      setExportVideoEnabled(e.target.checked);
                      if (e.target.checked) setVideoSectionOpen(true);
                    }}
                    className="w-4 h-4 rounded accent-cyan-400 cursor-pointer"
                  />
                  <span className="text-[12.5px] font-semibold text-white">Video</span>
                </label>
                <button
                  type="button"
                  aria-label="Toggle video settings"
                  onClick={() => setVideoSectionOpen((v) => !v)}
                  className="p-1 rounded hover:bg-[#2a2d36] text-zinc-400 hover:text-white cursor-pointer"
                >
                  {videoSectionOpen ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
              </div>

              {exportVideoEnabled && videoSectionOpen && (
                <div className="pl-6 space-y-2.5">
                  {/* Clean Video / Subtitle Burn Toggle (matches CapCut switch row) */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <span className="text-zinc-300">Clean video</span>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400 font-km">
                        {cleanNoSubtitles ? 'គ្មានអក្សរលើវីដេអូ (លឿន)' : 'បង្កប់អក្សរខ្មែរលើវីដេអូ'}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cleanNoSubtitles}
                        disabled={isExportingVideo}
                        onClick={() => setCleanNoSubtitles((v) => !v)}
                        className={`w-9 h-5 rounded-full transition-colors p-0.5 cursor-pointer disabled:opacity-60 shrink-0 ${
                          cleanNoSubtitles ? 'bg-cyan-400' : 'bg-[#3c3f4a]'
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                            cleanNoSubtitles ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Resolution */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Resolution</label>
                    <select
                      value={selectedResolutionId}
                      disabled={isExportingVideo}
                      onChange={(e) =>
                        setSelectedResolutionId(e.target.value as ExportResolutionId)
                      }
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      {resolutionOptions.map((preset) => {
                        const dims = resolveExportDimensions(
                          preset,
                          effectiveAspectRatio,
                          naturalW,
                          naturalH
                        );
                        const label =
                          preset.id === 'original'
                            ? naturalW > 0 && naturalH > 0
                              ? `Original HD (${dims.width}×${dims.height})`
                              : 'Original HD'
                            : `${preset.label.replace(' Ultra HD', '').replace(' FHD', '')} (${dims.width}×${dims.height})`;
                        return (
                          <option key={preset.id} value={preset.id}>
                            {label}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {/* Platform Size Ratio */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Platform size</label>
                    <select
                      value={selectedPlatform}
                      disabled={isExportingVideo}
                      onChange={(e) => setSelectedPlatform(e.target.value as ExportPlatformId)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value="auto">Original Aspect Ratio</option>
                      <option value="youtube">YouTube (16:9)</option>
                      <option value="facebook">Facebook (4:5)</option>
                      <option value="tiktok">TikTok (9:16)</option>
                    </select>
                  </div>

                  {/* Bit rate */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Bit rate</label>
                    <select
                      value={bitrateMode}
                      disabled={isExportingVideo}
                      onChange={(e) => setBitrateMode(e.target.value as ExportBitrateMode)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value="recommended">Recommended</option>
                      <option value="higher">Higher (Ultra Clear)</option>
                      <option value="lower">Lower (Smaller &amp; Faster)</option>
                    </select>
                  </div>

                  {/* Codec */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Codec</label>
                    <select
                      value={codec}
                      disabled={isExportingVideo}
                      onChange={(e) => setCodec(e.target.value as ExportCodec)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value="h264">H.264 (Recommended · All PC &amp; Phone)</option>
                      <option value="hevc">HEVC (H.265 · Needs HEVC Codec on Windows)</option>
                    </select>
                  </div>

                  {/* Format */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Format</label>
                    <select
                      value={format}
                      disabled={isExportingVideo}
                      onChange={(e) => setFormat(e.target.value as ExportFormat)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value="mp4">mp4</option>
                      <option value="mov">mov</option>
                    </select>
                  </div>

                  {/* Frame rate */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Frame rate</label>
                    <select
                      value={fps}
                      disabled={isExportingVideo}
                      onChange={(e) => setFps(Number(e.target.value) as ExportFrameRate)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value={24}>24fps</option>
                      <option value={25}>25fps</option>
                      <option value={30}>30fps</option>
                      <option value={50}>50fps</option>
                      <option value={60}>60fps</option>
                    </select>
                  </div>

                  {/* Render Speed Mode */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <label className="text-zinc-300">Render speed</label>
                    <select
                      value={speedMode}
                      disabled={isExportingVideo}
                      onChange={(e) => setSpeedMode(e.target.value as ExportSpeedMode)}
                      className="w-full h-8 px-2.5 rounded-md bg-[#272930] border border-[#343742] text-zinc-100 text-[12px] outline-none focus:border-cyan-400 cursor-pointer disabled:opacity-60"
                    >
                      <option value="turbo">Turbo Multi-Core (Fast)</option>
                      <option value="sharp">Ultra Sharp (High Precision)</option>
                    </select>
                  </div>

                  {/* Color space */}
                  <div className="grid grid-cols-[104px_1fr] items-center gap-3">
                    <span className="text-zinc-400">Color space</span>
                    <span className="text-zinc-300">Rec. 709 SDR</span>
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Functional Checkboxes (Audio, Subtitles SRT, Auto Folder Save) */}
            <div className="pt-2.5 border-t border-[#282a32] space-y-2.5">
              <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
                <span className="inline-flex items-center gap-2 text-zinc-200 font-medium">
                  <input
                    type="checkbox"
                    checked={includeAudio}
                    disabled={isExportingVideo}
                    onChange={(e) => setIncludeAudio(e.target.checked)}
                    className="w-4 h-4 rounded accent-cyan-400 cursor-pointer"
                  />
                  <span>Audio (Khmer Dub &amp; Music)</span>
                </span>
                {onChangeSyncOffsetMs && includeAudio && (
                  <span className="text-[10.5px] font-mono-tabular text-cyan-300">
                    Sync: {syncOffsetMs > 0 ? `+${syncOffsetMs}` : syncOffsetMs}ms
                  </span>
                )}
              </label>

              {onChangeSyncOffsetMs && includeAudio && (
                <div className="pl-6 flex items-center gap-2">
                  <input
                    type="range"
                    min={-500}
                    max={500}
                    step={25}
                    value={syncOffsetMs}
                    disabled={isExportingVideo}
                    onChange={(e) => onChangeSyncOffsetMs(Number(e.target.value))}
                    className="flex-1 accent-cyan-400 cursor-pointer disabled:opacity-50"
                  />
                  {syncOffsetMs !== 0 && (
                    <button
                      type="button"
                      disabled={isExportingVideo}
                      onClick={() => onChangeSyncOffsetMs(0)}
                      className="text-[10px] text-zinc-400 hover:text-cyan-300 underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              )}

              <label className="flex items-center gap-2 cursor-pointer select-none text-zinc-200 font-medium">
                <input
                  type="checkbox"
                  checked={alsoExportSrt}
                  disabled={isExportingVideo}
                  onChange={(e) => setAlsoExportSrt(e.target.checked)}
                  className="w-4 h-4 rounded accent-cyan-400 cursor-pointer"
                />
                <span>Export subtitles (.srt) to folder</span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoSaveToFolder}
                  disabled={isExportingVideo}
                  onChange={(e) => setAutoSaveToFolder(e.target.checked)}
                  className="w-4 h-4 mt-0.5 rounded accent-cyan-400 cursor-pointer"
                />
                <div>
                  <span className="text-zinc-200 font-medium block">
                    Auto-save exported files to PC folder
                  </span>
                  <span className="text-[10.5px] text-zinc-500 block">
                    {outputDir
                      ? `Save directly into "${outputDir.name}" (${activeDims.width}×${activeDims.height} · ${fps}fps)`
                      : `Save straight to Downloads automatically (${activeDims.width}×${activeDims.height} · ${fps}fps)`}
                  </span>
                </div>
              </label>
            </div>

            {folderMessage && (
              <div className="p-2 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-[11px] text-cyan-200 font-km">
                {folderMessage}
              </div>
            )}

            {exportNote && (
              <div className="p-2 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 font-km">
                {exportNote}
              </div>
            )}

            {exportSuccess && (
              <div className="p-2 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300 flex items-center gap-2 font-km">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{exportSuccess}</span>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Footer Bar (Matches CapCut Desktop Reference) */}
        <div className="px-4 py-3 border-t border-[#282a32] bg-[#18191d] flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          {isExportingVideo && exportProgress ? (
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-cyan-200 truncate font-km">
                  {exportProgress.label}
                </span>
                <span className="font-mono-tabular text-cyan-300 font-bold shrink-0">
                  {progressPct}%
                  {speedText ? ` · ${speedText}` : ''}
                  {etaText ? ` · ${etaText}` : ''}
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#282b34] rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.max(3, progressPct))}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-[11.5px] text-zinc-400 min-w-0">
              <Film className="w-4 h-4 text-zinc-400 shrink-0" />
              <span className="truncate font-mono-tabular">
                Duration: {formatDurationClock(effectiveDurationSec)} | Size:{' '}
                {formatEstimatedMB(estimatedMb)}
              </span>
            </div>
          )}

          <div className="flex items-center gap-2 shrink-0 justify-end">
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => void handlePrimaryExport()}
              className="h-8 px-6 rounded-md bg-[#00d1eb] hover:bg-[#19ddf6] disabled:opacity-60 text-slate-950 text-[12px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              {isExportingVideo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isExportingVideo
                  ? batchProgress
                    ? `Exporting (${batchProgress.currentIndex}/${batchProgress.totalCount})`
                    : 'Exporting...'
                  : 'Export'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (isExportingVideo) {
                  abortCtrlRef.current?.abort();
                } else {
                  onClose();
                }
              }}
              className="h-8 px-5 rounded-md bg-[#2d2f37] hover:bg-[#373a44] text-zinc-200 text-[12px] font-semibold cursor-pointer transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
