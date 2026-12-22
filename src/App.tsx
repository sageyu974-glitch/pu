import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Bookmark,
  BookmarkPlus,
  ChevronUp,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Globe,
  Languages,
  Laptop,
  Lock,
  Maximize2,
  Mic,
  Minimize2,
  Monitor,
  Move,
  Music,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ScanSearch,
  Scissors,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import { registerSW } from 'virtual:pwa-register';
import {
  DEFAULT_CHARACTERS,
  DEMO_CUES,
  doesCharacterMatchVoiceRole,
  doesVaultCategoryMatchVoiceRole,
  getKhmerVoiceRoleLabel,
  getVaultCategoryForCharacter,
  resolveCueVoiceEffect,
  STORY_EMOTIONS,
  VOX_VOICE_CATEGORIES,
  type AgeGroup,
  type BatchFileItem,
  type Character,
  type CharacterTemplate,
  type ImportedMediaItem,
  type ProjectAsset,
  type SubtitleCue,
  type TimelineTrackHeights,
  type TimelineVideoClip,
  type VocalFingerprint,
  type VoiceEffectId,
  type VoiceEngineMode,
  type VoiceGender,
  type VoxVaultClip,
  type VoxVoiceCategoryId,
} from './types/studio';
import {
  applyRvcVocalShaping,
  buildSrtFromCues,
  computeCueSyncRate,
  concatAudioBuffers,
  cueWindowHasVoiceEnergy,
  decodeAndTrimTtsAudio,
  encodeAudioBufferTo16kWavBase64,
  encodeAudioBufferToCleanWavBase64,
  encodeAudioSliceToWavBase64,
  enforceNonOverlappingCueWindows,
  fileToBase64,
  fitAudioBufferToSubtitleSlot,
  formatTimeShort,
  guessAudioMimeType,
  normalizeVoiceBufferClarity,
  parseFlexibleTimeToSeconds,
  parseSRTCues,
  prepareOptimalReferenceClip,
  prepareSubtitleTextForSpeech,
  processCustomVoiceBlob,
  snapCuesToSpeechEnvelope,
  splitAudioRangeBySpeechGaps,
} from './utils/audioUtils';
import { DubSyncEngine } from './utils/dubSyncEngine';
import {
  fetchVoxCpmMirrorPlan,
  synthesizeVoxCpm2BrowserDirect,
} from './utils/voxCpmClient';
import { applyVoiceChangerToBuffer } from './utils/voiceEffects';
import {
  clearAllAudioBlobs,
  clearCueAudioBlobs,
  clearStudioSession,
  deleteAudioBlob,
  deleteVaultAudioBlob,
  loadAudioBlob,
  loadStudioSession,
  loadStudioSessionBackupFromIdb,
  loadVaultAudioBlob,
  loadVaultClipsMeta,
  saveAudioBlob,
  saveStudioSession,
  saveVaultAudioBlob,
  saveVaultClipsMeta,
} from './utils/studioPersistence';
import { BatchPanel } from './components/BatchPanel';
import { RvcVoicePanel } from './components/RvcVoicePanel';
import { InspectorPanel } from './components/InspectorPanel';
import { TimelinePanel } from './components/TimelinePanel';
import { SubtitleDubTable } from './components/SubtitleDubTable';
import { ScreenRecordBar } from './components/ScreenRecordBar';
import { DesktopToolModal } from './components/DesktopToolModal';
import { ImportMediaModal, type VideoVocalMode } from './components/ImportMediaModal';
import { ResizeHandle } from './components/ResizeHandle';
import {
  VOXCPM_LAYOUT_OPTIONS,
  VoxCpmPanel,
  type VoxCpmLayoutPlacement,
  type VoxCpmPanelSize,
  type VoxCpmWorkspaceTab,
} from './components/VoxCpmPanel';
import {
  VocalRemoverPanel,
  type VocalRemoverResult,
  type VocalStrengthMode,
} from './components/VocalRemoverPanel';
import {
  encodeStereoWavFromBuffer,
  SAFE_CHUNK_SIZE,
  safeReadJsonResponse,
  tryExtractFastStereoAudioForVocalRemover,
  uploadBlobChunkedParallel,
} from './utils/fastMediaUpload';
import { tryExtractInstantBalancedBgmFromFile } from './utils/instantVocalSuppressor';
import {
  applyToolFitScreen,
  isDesktopToolWindow,
  isToolFitScreenEnabled,
  saveToolWindowState,
  setToolFitScreenEnabled,
} from './utils/toolWindowFit';

type TtsCueResult =
  | { ok: true; audio: { blobUrl: string; buffer: AudioBuffer; duration: number } }
  | {
      ok: false;
      status?: number;
      retryAfterSec?: number;
      isDailyQuota?: boolean;
      error: string;
    };

type DrawerTab = 'closed' | 'voices' | 'inspector' | 'batch' | 'voxcpm' | 'vocal_remover';

interface VideoMarkerItem {
  id: string;
  time: number;
}

const VOXCPM_PREFS_KEY = 'khmerdub_voxcpm_prefs_v4';
const VIDEO_MARKERS_KEY = 'khmerdub_video_markers_v1';
const TOP_HEADER_HIDDEN_KEY = 'khmerdub_top_header_hidden_v1';
const PANEL_SIZES_KEY = 'khmerdub_panel_sizes_v1';

interface PanelSizesState {
  videoStageWidth: number;
  stageControlsHeight: number;
  timelineHeight: number;
  timelineToolsWidth: number;
  voxSplitWidth: number;
  voxDockHeight: number;
  drawerWidth: number;
  trackHeights: TimelineTrackHeights;
}

const DEFAULT_TRACK_HEIGHTS: TimelineTrackHeights = {
  video: 44,
  sound: 38,
  subtitle: 38,
  audio: 44,
};

function getDefaultPanelSizes(): PanelSizesState {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  return {
    videoStageWidth: Math.max(380, Math.min(620, Math.round(vw * 0.44))),
    stageControlsHeight: 68,
    timelineHeight: 220,
    timelineToolsWidth: 190,
    voxSplitWidth: 420,
    voxDockHeight: 260,
    drawerWidth: 460,
    trackHeights: { ...DEFAULT_TRACK_HEIGHTS },
  };
}

function loadPanelSizes(): PanelSizesState {
  const defaults = getDefaultPanelSizes();
  try {
    const raw = localStorage.getItem(PANEL_SIZES_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PanelSizesState>;
    const numOr = (v: unknown, fallback: number, min: number, max: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
    const th = (parsed.trackHeights || {}) as Partial<TimelineTrackHeights>;
    const rawStageH = parsed.stageControlsHeight === 148 ? defaults.stageControlsHeight : parsed.stageControlsHeight;
    return {
      videoStageWidth: numOr(parsed.videoStageWidth, defaults.videoStageWidth, 260, 1100),
      stageControlsHeight: numOr(rawStageH, defaults.stageControlsHeight, 56, 360),
      timelineHeight: numOr(parsed.timelineHeight, defaults.timelineHeight, 116, 640),
      timelineToolsWidth: numOr(parsed.timelineToolsWidth, defaults.timelineToolsWidth, 130, 360),
      voxSplitWidth: numOr(parsed.voxSplitWidth, defaults.voxSplitWidth, 260, 760),
      voxDockHeight: numOr(parsed.voxDockHeight, defaults.voxDockHeight, 130, 520),
      drawerWidth: numOr(parsed.drawerWidth, defaults.drawerWidth, 320, 860),
      trackHeights: {
        video: numOr(th.video, DEFAULT_TRACK_HEIGHTS.video, 28, 140),
        sound: numOr(th.sound, DEFAULT_TRACK_HEIGHTS.sound, 26, 120),
        subtitle: numOr(th.subtitle, DEFAULT_TRACK_HEIGHTS.subtitle, 28, 120),
        audio: numOr(th.audio, DEFAULT_TRACK_HEIGHTS.audio, 28, 140),
      },
    };
  } catch {
    return defaults;
  }
}

function loadVideoMarkers(): VideoMarkerItem[] {
  try {
    const raw = localStorage.getItem(VIDEO_MARKERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is VideoMarkerItem =>
          Boolean(m) && typeof m.id === 'string' && typeof m.time === 'number' && Number.isFinite(m.time)
      )
      .sort((a, b) => a.time - b.time);
  } catch {
    return [];
  }
}

interface VoxCpmPrefs {
  keepNormalVoiceSpeed: boolean;
  voiceEngine: VoiceEngineMode;
  layout: VoxCpmLayoutPlacement;
  lastActiveLayout: Exclude<VoxCpmLayoutPlacement, 'hidden'>;
  panelSize: VoxCpmPanelSize;
  activeTab: VoxCpmWorkspaceTab;
  activeVaultCategory: VoxVoiceCategoryId;
}

const VALID_VAULT_CATS = new Set<VoxVoiceCategoryId>([
  'male',
  'female',
  'child',
  'elder_male',
  'elder_female',
]);

function loadVoxCpmPrefs(): VoxCpmPrefs {
  const defaults: VoxCpmPrefs = {
    keepNormalVoiceSpeed: true,
    voiceEngine: 'voxcpm2',
    layout: 'hidden',
    lastActiveLayout: 'split-right',
    panelSize: 'balanced',
    activeTab: 'vault',
    activeVaultCategory: 'male',
  };
  try {
    const raw = localStorage.getItem(VOXCPM_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<VoxCpmPrefs>;
    return {
      keepNormalVoiceSpeed:
        typeof parsed.keepNormalVoiceSpeed === 'boolean'
          ? parsed.keepNormalVoiceSpeed
          : defaults.keepNormalVoiceSpeed,
      voiceEngine: 'voxcpm2',
      layout: parsed.layout || defaults.layout,
      lastActiveLayout:
        parsed.lastActiveLayout && parsed.lastActiveLayout !== ('hidden' as string)
          ? parsed.lastActiveLayout
          : defaults.lastActiveLayout,
      panelSize: parsed.panelSize || defaults.panelSize,
      activeTab: parsed.activeTab === 'clone' ? 'clone' : 'vault',
      activeVaultCategory:
        parsed.activeVaultCategory && VALID_VAULT_CATS.has(parsed.activeVaultCategory)
          ? parsed.activeVaultCategory
          : 'male',
    };
  } catch {
    return defaults;
  }
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function fetchJsonSafe<T extends { error?: string }>(
  url: string,
  init: RequestInit,
  retriesLeft = 2
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
  });
  const raw = await res.text();
  const trimmed = raw.trim();

  if (trimmed.startsWith('<')) {
    if (retriesLeft > 0) {
      await sleepMs(retriesLeft >= 2 ? 700 : 1400);
      return fetchJsonSafe<T>(url, init, retriesLeft - 1);
    }
    return {
      ok: false,
      status: res.status || 502,
      data: {
        error: `ម៉ាស៊ីន Server កំពុងរៀបចំ ឬទំហំស្នើសុំធំពេក (HTTP ${res.status || 502}) — សូមរង់ចាំបន្តិច រួចចុចសាកល្បងម្ដងទៀត។`,
      } as T,
    };
  }

  try {
    const parsed = (trimmed ? JSON.parse(trimmed) : {}) as T;
    return { ok: res.ok, status: res.status, data: parsed };
  } catch {
    return {
      ok: false,
      status: res.status || 502,
      data: {
        error: `Invalid JSON response (HTTP ${res.status}): ${trimmed.slice(0, 120)}`,
      } as T,
    };
  }
}

function sliceHasAudibleSignal(buf: AudioBuffer, startSec: number, endSec: number): boolean {
  const data = buf.getChannelData(0);
  const sr = buf.sampleRate;
  const sIdx = Math.max(0, Math.floor(startSec * sr));
  const eIdx = Math.min(data.length, Math.ceil(endSec * sr));
  const step = Math.max(1, Math.floor((eIdx - sIdx) / 4000));
  for (let i = sIdx; i < eIdx; i += step) {
    if (Math.abs(data[i]) > 0.004) return true;
  }
  return false;
}

function formatStageClock(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

const PLACEHOLDER_KM_TEXT = 'បញ្ចូលអត្ថបទភាសាខ្មែរ...';

function getCueSpeakText(cue: Pick<SubtitleCue, 'kmText' | 'zhText'>): string {
  const km = (cue.kmText || '').trim();
  if (km && km !== PLACEHOLDER_KM_TEXT) return km;
  return (cue.zhText || '').trim();
}

export default function App() {
  const initialSession = useMemo(() => loadStudioSession(), []);
  const initialVoxPrefs = useMemo(() => loadVoxCpmPrefs(), []);
  const initialVaultMeta = useMemo(() => loadVaultClipsMeta(), []);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(
    initialVoxPrefs.layout === 'drawer' ? 'voxcpm' : 'closed'
  );
  const [showSettingsPopover, setShowSettingsPopover] = useState(false);
  const [showVoxLayoutMenu, setShowVoxLayoutMenu] = useState(false);
  const [isTopHeaderHidden, setIsTopHeaderHidden] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(TOP_HEADER_HIDDEN_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [panelSizes, setPanelSizes] = useState<PanelSizesState>(() => loadPanelSizes());
  const [keepNormalVoiceSpeed, setKeepNormalVoiceSpeed] = useState<boolean>(
    initialVoxPrefs.keepNormalVoiceSpeed
  );
  const [voiceEngine, setVoiceEngine] = useState<VoiceEngineMode>('voxcpm2');
  const [voxLayout, setVoxLayout] = useState<VoxCpmLayoutPlacement>(initialVoxPrefs.layout);
  const [voxPanelSize, setVoxPanelSize] = useState<VoxCpmPanelSize>(initialVoxPrefs.panelSize);
  const [voxActiveTab, setVoxActiveTab] = useState<VoxCpmWorkspaceTab>(initialVoxPrefs.activeTab);
  const [activeVaultCategory, setActiveVaultCategory] = useState<VoxVoiceCategoryId>(
    initialVoxPrefs.activeVaultCategory
  );
  const [vaultClips, setVaultClips] = useState<VoxVaultClip[]>(initialVaultMeta);
  const [playingVaultClipId, setPlayingVaultClipId] = useState<string | null>(null);
  const [focusEditCueId, setFocusEditCueId] = useState<string | null>(null);
  const [focusEditTrigger, setFocusEditTrigger] = useState<number>(0);
  const [openVoiceChangerTrigger, setOpenVoiceChangerTrigger] = useState<number>(0);
  const [leftStageSubTab, setLeftStageSubTab] = useState<'video' | 'voxcpm'>('video');
  const lastActiveVoxLayoutRef = useRef<Exclude<VoxCpmLayoutPlacement, 'hidden'>>(
    initialVoxPrefs.lastActiveLayout
  );

  const [characters, setCharacters] = useState<Character[]>(() => {
    const base = initialSession?.characters ? [...initialSession.characters] : [];
    const existingVaultIds = new Set(base.map((c) => c.vaultClipId).filter(Boolean));
    let vaultCount = base.filter((c) => Boolean(c.vaultClipId)).length;
    for (const clip of initialVaultMeta) {
      if (existingVaultIds.has(clip.id)) continue;
      vaultCount += 1;
      const meta = VOX_VOICE_CATEGORIES.find((m) => m.id === clip.categoryId) || VOX_VOICE_CATEGORIES[0];
      base.push({
        id: `char_vault_${clip.id}`,
        charCode: `V${vaultCount}`,
        name: clip.title || `${meta.khLabel} V${vaultCount}`,
        gender: meta.defaultGender,
        ageGroup: meta.defaultAgeGroup,
        color: meta.accentColor,
        voiceName: '',
        emotion: STORY_EMOTIONS[0].value,
        pitchShift: 0,
        stylePrompt: '',
        customSampleUrl: null,
        customSampleName: clip.title,
        vaultClipId: clip.id,
        cloningMode: true,
        voxNormalize: false,
        voxDenoise: false,
      });
    }
    return base.length > 0 ? base : DEFAULT_CHARACTERS;
  });
  const [cues, setCues] = useState<SubtitleCue[]>(() => initialSession?.cues ?? []);
  const [projectAssets, setProjectAssets] = useState<ProjectAsset[]>([]);
  const [batchFiles, setBatchFiles] = useState<BatchFileItem[]>([]);

  // Selection & multi-check
  const [selectedType, setSelectedType] = useState<'cue' | 'character' | null>(() =>
    initialSession?.cues && initialSession.cues.length > 0 ? 'cue' : null
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    () => initialSession?.cues?.[0]?.id ?? null
  );
  const [checkedCueIds, setCheckedCueIds] = useState<string[]>([]);

  // Playback & Timeline
  const [totalDuration, setTotalDuration] = useState<number>(
    () => initialSession?.totalDuration ?? 0
  );
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [pxPerSec, setPxPerSec] = useState<number>(42);
  const [aspectRatio, setAspectRatio] = useState<'fill' | '16/9' | '9/16' | '4/5'>('fill');
  const [stageZoom, setStageZoom] = useState<number>(100);
  const [videoPan, setVideoPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDraggingVideoPan, setIsDraggingVideoPan] = useState<boolean>(false);
  const [showZoomPopover, setShowZoomPopover] = useState<boolean>(false);
  const [showRatioMenu, setShowRatioMenu] = useState<boolean>(false);
  const [showStageToolsPopover, setShowStageToolsPopover] = useState<boolean>(false);
  const [screenRecStatus, setScreenRecStatus] = useState<{
    state: 'idle' | 'recording' | 'paused' | 'processing';
    elapsedSec: number;
  }>({ state: 'idle', elapsedSec: 0 });
  const [isVideoFullscreen, setIsVideoFullscreen] = useState<boolean>(false);
  const [isStageDragOver, setIsStageDragOver] = useState<boolean>(false);
  const [showChineseSub, setShowChineseSub] = useState<boolean>(false);
  const [showVideoSubtitles, setShowVideoSubtitles] = useState<boolean>(false);
  const [isTableExpanded, setIsTableExpanded] = useState<boolean>(false);
  const [autoDuck, setAutoDuck] = useState<boolean>(true);
  const [dubVoiceEnabled, setDubVoiceEnabled] = useState<boolean>(true);
  const [origVolume, setOrigVolume] = useState<number>(0);
  const [exactSyncLock, setExactSyncLock] = useState<boolean>(true);
  const [syncOffsetMs, setSyncOffsetMs] = useState<number>(0);

  // Media Stage & Manual Import Media Bin
  const [importedVideos, setImportedVideos] = useState<ImportedMediaItem[]>([]);
  const [videoClip, setVideoClip] = useState<TimelineVideoClip | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [stageTitle, setStageTitle] = useState<string>(
    () => initialSession?.stageTitle ?? ''
  );
  const [stageHint, setStageHint] = useState<string>(() =>
    initialSession?.cues && initialSession.cues.length > 0
      ? `Restored ${initialSession.cues.length} subtitle lines — ready to preview or dub.`
      : 'Import MP4, MP3 or SRT to transcribe and dub into Khmer'
  );
  const [videoMarkers, setVideoMarkers] = useState<VideoMarkerItem[]>(() => loadVideoMarkers());

  // Batch translation state
  const [targetLang, setTargetLang] = useState<string>('Khmer');
  const [model, setModel] = useState<string>('gemini-4-hydrogen');
  const [zhKmPrecision, setZhKmPrecision] = useState<boolean>(true);
  const [glossaryHint, setGlossaryHint] = useState<string>('');
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');
  const [isBatchRunning, setIsBatchRunning] = useState<boolean>(false);
  const [progressVisible, setProgressVisible] = useState<boolean>(false);
  const [progressLabel, setProgressLabel] = useState<string>('កំពុងបកប្រែ...');
  const [progressPercent, setProgressPercent] = useState<number>(10);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Vocal Remover state (separate workspace that auto-sends cleaned vocals to Batch)
  const [vocalRemoverResult, setVocalRemoverResult] = useState<VocalRemoverResult | null>(null);
  const [vocalStrength, setVocalStrength] = useState<VocalStrengthMode>('balanced');
  const [isVocalRemoving, setIsVocalRemoving] = useState<boolean>(false);
  const [vocalProgressPercent, setVocalProgressPercent] = useState<number>(0);
  const [vocalProgressLabel, setVocalProgressLabel] = useState<string>('');
  const [vocalUploadMBps, setVocalUploadMBps] = useState<number | null>(null);
  const [vocalError, setVocalError] = useState<string | null>(null);
  const [vocalLoadToStage, setVocalLoadToStage] = useState<boolean>(true);
  const [hasLastVocalSource, setHasLastVocalSource] = useState<boolean>(false);

  // Dubbing TTS & RVC Voice state
  const [isDubbingAll, setIsDubbingAll] = useState<boolean>(false);
  const [dubAllStatus, setDubAllStatus] = useState<string>('បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [isAnalyzingVoice, setIsAnalyzingVoice] = useState<boolean>(false);
  const [testingCharId, setTestingCharId] = useState<string | null>(null);
  const [isSpeakingChecked, setIsSpeakingChecked] = useState<boolean>(false);
  const [activeTestCueId, setActiveTestCueId] = useState<string | null>(null);
  const [activeVoiceCharId, setActiveVoiceCharId] = useState<string | null>(
    () =>
      initialSession?.characters.find((c) => Boolean(c.cloningMode || c.vaultClipId || c.customSampleName))
        ?.id ??
      initialSession?.characters?.[0]?.id ??
      (initialVaultMeta[0] ? `char_vault_${initialVaultMeta[0].id}` : DEFAULT_CHARACTERS[0].id)
  );
  const [hasSourceAudioBuffer, setHasSourceAudioBuffer] = useState<boolean>(false);

  // Import Media & Desktop Tool Modals
  const [importMediaOpen, setImportMediaOpen] = useState<boolean>(false);
  const [videoVocalMode, setVideoVocalMode] = useState<VideoVocalMode>(() => {
    try {
      return localStorage.getItem('khmerdub_video_vocal_mode_v1') === 'remove_vocal'
        ? 'remove_vocal'
        : 'keep_vocal';
    } catch {
      return 'keep_vocal';
    }
  });
  const [stageBgmUrl, setStageBgmUrl] = useState<string | null>(null);
  const [isExtractingStageBgm, setIsExtractingStageBgm] = useState<boolean>(false);
  const [stageBgmPercent, setStageBgmPercent] = useState<number>(0);
  const [stageBgmLabel, setStageBgmLabel] = useState<string>('');
  const [stageBgmError, setStageBgmError] = useState<string | null>(null);
  const [desktopToolOpen, setDesktopToolOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('installApp') === '1';
    } catch {
      return false;
    }
  });
  const [toolFitScreen, setToolFitScreen] = useState<boolean>(() => isToolFitScreenEnabled());

  // Refs for media playback & sample-accurate DubSyncEngine
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const bgmAudioRef = useRef<HTMLAudioElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const stageVideoFileRef = useRef<File | null>(null);
  const videoPanDragRef = useRef<{
    active: boolean;
    moved: boolean;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
  }>({
    active: false,
    moved: false,
    startClientX: 0,
    startClientY: 0,
    startPanX: 0,
    startPanY: 0,
  });
  const videoPanSuppressClickRef = useRef<boolean>(false);
  const stageVideoKeyRef = useRef<string>('');
  const stageBgmCacheRef = useRef<Map<string, string>>(new Map());
  const stageBgmAiReadySetRef = useRef<Set<string>>(new Set());
  const stageBgmAbortRef = useRef<AbortController | null>(null);
  const stageBgmActiveJobIdRef = useRef<string | null>(null);
  const stageBgmAiAbortRef = useRef<AbortController | null>(null);
  const stageBgmAiJobIdRef = useRef<string | null>(null);
  const dubSyncEngineRef = useRef<DubSyncEngine>(new DubSyncEngine());
  const sourceAudioBufferRef = useRef<AudioBuffer | null>(null);
  const charRefWavCacheRef = useRef<Map<string, string>>(new Map());
  const charRefHashCacheRef = useRef<Map<string, string>>(new Map());
  const charRefFingerprintCacheRef = useRef<Map<string, VocalFingerprint>>(new Map());
  const animFrameRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(0);
  const transTimerRef = useRef<number | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const testAbortRef = useRef<boolean>(false);
  const speakCheckedAbortRef = useRef<boolean>(false);
  const dubAbortRef = useRef<boolean>(false);
  const playbackTokenRef = useRef<number>(0);
  const lastVocalFileRef = useRef<File | null>(null);
  const vocalAbortRef = useRef<AbortController | null>(null);
  const vocalActiveJobIdRef = useRef<string | null>(null);
  const vocalPollTimerRef = useRef<number | null>(null);
  const vocalCancelledRef = useRef<boolean>(false);

  // Live refs so rAF loop always accesses fresh state
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTime);
  const totalDurationRef = useRef(totalDuration);
  const playbackRateRef = useRef(playbackRate);
  const cuesRef = useRef(cues);
  const charactersRef = useRef(characters);
  const autoDuckRef = useRef(autoDuck);
  const dubVoiceEnabledRef = useRef(dubVoiceEnabled);
  const origVolumeRef = useRef(origVolume);
  const exactSyncLockRef = useRef(exactSyncLock);
  const syncOffsetMsRef = useRef(syncOffsetMs);
  const activeVoiceCharIdRef = useRef(activeVoiceCharId);
  const checkedCueIdsRef = useRef(checkedCueIds);
  const voiceEngineRef = useRef(voiceEngine);
  const keepNormalVoiceSpeedRef = useRef(keepNormalVoiceSpeed);
  const vaultClipsRef = useRef(vaultClips);
  const videoVocalModeRef = useRef(videoVocalMode);
  const stageBgmUrlRef = useRef(stageBgmUrl);
  const isDubbingAllRef = useRef(isDubbingAll);
  const importedVideosRef = useRef(importedVideos);
  const videoClipRef = useRef(videoClip);

  isPlayingRef.current = isPlaying;
  currentTimeRef.current = currentTime;
  totalDurationRef.current = totalDuration;
  playbackRateRef.current = playbackRate;
  cuesRef.current = cues;
  charactersRef.current = characters;
  autoDuckRef.current = autoDuck;
  dubVoiceEnabledRef.current = dubVoiceEnabled;
  origVolumeRef.current = origVolume;
  exactSyncLockRef.current = exactSyncLock;
  syncOffsetMsRef.current = syncOffsetMs;
  activeVoiceCharIdRef.current = activeVoiceCharId;
  checkedCueIdsRef.current = checkedCueIds;
  voiceEngineRef.current = 'voxcpm2';
  keepNormalVoiceSpeedRef.current = keepNormalVoiceSpeed;
  vaultClipsRef.current = vaultClips;
  videoVocalModeRef.current = videoVocalMode;
  stageBgmUrlRef.current = stageBgmUrl;
  isDubbingAllRef.current = isDubbingAll;
  importedVideosRef.current = importedVideos;
  videoClipRef.current = videoClip;

  useEffect(() => {
    dubSyncEngineRef.current.setCharacters(characters);
  }, [characters]);

  useEffect(() => {
    try {
      localStorage.setItem('khmerdub_auto_voice_role_run_v1', 'false');
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('khmerdub_video_vocal_mode_v1', videoVocalMode);
    } catch {
      // Ignore storage errors
    }
  }, [videoVocalMode]);

  useEffect(() => {
    try {
      registerSW({ immediate: true });
    } catch {
      // Service worker optional in restricted environments
    }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('installApp')) {
        url.searchParams.delete('installApp');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    } catch {
      // Ignore history errors
    }
  }, []);

  // Restore user-imported character voice samples, persisted cues, and cue dub audio blobs from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // If localStorage was empty or skipped due to quota, hydrate from IndexedDB session backup
      let activeCues = cuesRef.current;
      let activeChars = charactersRef.current;
      if (activeCues.length === 0) {
        const idbSession = await loadStudioSessionBackupFromIdb().catch(() => null);
        if (!cancelled && idbSession && cuesRef.current.length === 0) {
          if (idbSession.characters.length > 0) {
            activeChars = idbSession.characters;
            charactersRef.current = activeChars;
            setCharacters(activeChars);
          }
          if (idbSession.cues.length > 0) {
            activeCues = idbSession.cues;
            cuesRef.current = activeCues;
            setCues(activeCues);
            setSelectedType('cue');
            setSelectedId(activeCues[0]?.id ?? null);
          }
          if (idbSession.totalDuration > 0) {
            setTotalDuration(idbSession.totalDuration);
          }
          if (idbSession.stageTitle) {
            setStageTitle(idbSession.stageTitle);
          }
        }
      }

      const [charBlobEntries, cueBlobEntries] = await Promise.all([
        Promise.all(
          activeChars.map(async (c) => {
            let blob = await loadAudioBlob(`char:${c.id}`).catch(() => null);
            if (!blob && c.vaultClipId) {
              blob = await loadVaultAudioBlob(c.vaultClipId).catch(() => null);
            }
            return [c.id, blob ? URL.createObjectURL(blob) : null] as const;
          })
        ),
        Promise.all(
          activeCues.map(async (cue) => {
            const blob = await loadAudioBlob(`cue:${cue.id}`).catch(() => null);
            return [cue.id, blob ? URL.createObjectURL(blob) : null] as const;
          })
        ),
      ]);

      if (cancelled) {
        charBlobEntries.forEach(([, url]) => {
          if (url) URL.revokeObjectURL(url);
        });
        cueBlobEntries.forEach(([, url]) => {
          if (url) URL.revokeObjectURL(url);
        });
        return;
      }

      const charMap = new Map(charBlobEntries);
      setCharacters((prev) =>
        prev.map((c) => {
          const url = charMap.get(c.id);
          return url ? { ...c, customSampleUrl: url, cloningMode: true } : c;
        })
      );

      const cueMap = new Map(cueBlobEntries);
      if (cueBlobEntries.length > 0) {
        setCues((prev) =>
          prev.map((cue) => {
            const restoredUrl = cueMap.get(cue.id);
            if (restoredUrl) {
              return { ...cue, audioUrl: restoredUrl, dubStatus: 'ready' };
            }
            if (!cue.audioUrl && cue.dubStatus === 'ready') {
              return { ...cue, dubStatus: 'pending' };
            }
            return cue;
          })
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Restore persisted VoxCPM2 Voice Vault audio blobs from IndexedDB on mount
  useEffect(() => {
    if (initialVaultMeta.length === 0) return;
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        initialVaultMeta.map(async (clip) => {
          const blob = await loadVaultAudioBlob(clip.id);
          return [clip.id, blob ? URL.createObjectURL(blob) : null] as const;
        })
      );
      if (cancelled) {
        entries.forEach(([, url]) => {
          if (url) URL.revokeObjectURL(url);
        });
        return;
      }
      const urlMap = new Map(entries);
      setVaultClips((prev) =>
        prev.map((clip) => {
          const restored = urlMap.get(clip.id);
          return restored ? { ...clip, audioUrl: restored } : clip;
        })
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [initialVaultMeta]);

  // Continuously save VoxCPM2 Voice Vault clip metadata
  useEffect(() => {
    saveVaultClipsMeta(vaultClips);
  }, [vaultClips]);

  // Continuously save video markers
  useEffect(() => {
    try {
      localStorage.setItem(VIDEO_MARKERS_KEY, JSON.stringify(videoMarkers));
    } catch {
      // ignore storage quota failures
    }
  }, [videoMarkers]);

  // Persist top header visibility preference
  useEffect(() => {
    try {
      localStorage.setItem(TOP_HEADER_HIDDEN_KEY, String(isTopHeaderHidden));
    } catch {
      // ignore storage quota failures
    }
  }, [isTopHeaderHidden]);

  // Persist user-dragged panel sizes
  useEffect(() => {
    try {
      localStorage.setItem(PANEL_SIZES_KEY, JSON.stringify(panelSizes));
    } catch {
      // ignore storage quota failures
    }
  }, [panelSizes]);

  // Keep Tool window & panel layout sized cleanly to full PC screen on exit & re-entry
  useEffect(() => {
    if (toolFitScreen) {
      applyToolFitScreen(false);
    }
    const handleViewportResize = () => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      setPanelSizes((prev) => {
        const maxStageW = Math.max(320, vw - 360);
        const maxTimelineH = Math.max(140, Math.round(vh * 0.52));
        const clampedW = Math.max(260, Math.min(maxStageW, prev.videoStageWidth));
        const clampedT = Math.max(116, Math.min(maxTimelineH, prev.timelineHeight));
        if (clampedW === prev.videoStageWidth && clampedT === prev.timelineHeight) return prev;
        return { ...prev, videoStageWidth: clampedW, timelineHeight: clampedT };
      });
    };
    const handleFlushBeforeExit = () => {
      saveToolWindowState(toolFitScreen);
      try {
        localStorage.setItem(PANEL_SIZES_KEY, JSON.stringify(panelSizes));
      } catch {
        // ignore
      }
    };
    const onFitChanged = (e: Event) => {
      const custom = e as CustomEvent<boolean>;
      if (typeof custom.detail === 'boolean') {
        setToolFitScreen(custom.detail);
      }
    };
    window.addEventListener('khmerdub:fit-screen-changed', onFitChanged);
    window.addEventListener('resize', handleViewportResize);
    window.addEventListener('beforeunload', handleFlushBeforeExit);
    window.addEventListener('pagehide', handleFlushBeforeExit);
    return () => {
      window.removeEventListener('khmerdub:fit-screen-changed', onFitChanged);
      window.removeEventListener('resize', handleViewportResize);
      window.removeEventListener('beforeunload', handleFlushBeforeExit);
      window.removeEventListener('pagehide', handleFlushBeforeExit);
    };
  }, [toolFitScreen, panelSizes]);

  const updatePanelSize = useCallback(
    (key: Exclude<keyof PanelSizesState, 'trackHeights'>, delta: number, min: number, max: number) => {
      setPanelSizes((prev) => ({
        ...prev,
        [key]: Math.max(min, Math.min(max, Math.round(prev[key] + delta))),
      }));
    },
    []
  );

  const resetPanelSize = useCallback((key: Exclude<keyof PanelSizesState, 'trackHeights'>) => {
    const defaults = getDefaultPanelSizes();
    setPanelSizes((prev) => ({ ...prev, [key]: defaults[key] }));
  }, []);

  const updateTrackHeight = useCallback(
    (track: keyof TimelineTrackHeights, delta: number) => {
      setPanelSizes((prev) => ({
        ...prev,
        trackHeights: {
          ...prev.trackHeights,
          [track]: Math.max(26, Math.min(140, Math.round(prev.trackHeights[track] + delta))),
        },
      }));
    },
    []
  );

  const resetTrackHeight = useCallback((track: keyof TimelineTrackHeights) => {
    setPanelSizes((prev) => ({
      ...prev,
      trackHeights: {
        ...prev.trackHeights,
        [track]: DEFAULT_TRACK_HEIGHTS[track],
      },
    }));
  }, []);

  // Continuously save session metadata
  useEffect(() => {
    saveStudioSession({
      characters,
      cues,
      totalDuration,
      stageTitle,
      applySelectedCharToAll: false,
    });
  }, [characters, cues, totalDuration, stageTitle]);

  // Continuously save VoxCPM2 engine, speed lock & layout preferences
  useEffect(() => {
    try {
      const payload: VoxCpmPrefs = {
        keepNormalVoiceSpeed,
        voiceEngine: 'voxcpm2',
        layout: voxLayout,
        lastActiveLayout: lastActiveVoxLayoutRef.current,
        panelSize: voxPanelSize,
        activeTab: voxActiveTab,
        activeVaultCategory,
      };
      localStorage.setItem(VOXCPM_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [
    keepNormalVoiceSpeed,
    voiceEngine,
    voxLayout,
    voxPanelSize,
    voxActiveTab,
    activeVaultCategory,
  ]);

  const handleChangeVoxLayout = useCallback(
    (nextLayout: VoxCpmLayoutPlacement) => {
      setVoxLayout(nextLayout);
      setShowVoxLayoutMenu(false);
      if (nextLayout !== 'hidden') {
        lastActiveVoxLayoutRef.current = nextLayout;
      }
      if (nextLayout === 'left-stage') {
        setLeftStageSubTab('voxcpm');
        setIsTableExpanded(false);
      }
      if (nextLayout === 'drawer') {
        setDrawerTab('voxcpm');
      } else if (drawerTab === 'voxcpm') {
        setDrawerTab('closed');
      }
    },
    [drawerTab]
  );

  const handleToggleVoxPanel = useCallback(() => {
    if (voxLayout === 'hidden') {
      handleChangeVoxLayout(lastActiveVoxLayoutRef.current || 'split-right');
    } else {
      handleChangeVoxLayout('hidden');
    }
  }, [voxLayout, handleChangeVoxLayout]);

  // Derived active cue & selections
  const activeCue = useMemo(() => {
    const offsetSec = syncOffsetMs / 1000;
    return (
      cues.find((c) => {
        const s = Math.max(0, c.start + offsetSec);
        const e = Math.max(s + 0.15, c.end + offsetSec);
        return currentTime >= s && currentTime <= e;
      }) || null
    );
  }, [cues, currentTime, syncOffsetMs]);

  const activeSpeaker = useMemo(
    () =>
      activeCue ? characters.find((ch) => ch.id === activeCue.characterId) || null : null,
    [activeCue, characters]
  );

  const activeVideoMarker = useMemo(
    () =>
      videoMarkers.find((m) => Math.abs(m.time - currentTime) <= 0.35) || null,
    [videoMarkers, currentTime]
  );

  const handleToggleMarkerAtPlayhead = useCallback(() => {
    const t = Number(Math.max(0, Math.min(totalDurationRef.current, currentTimeRef.current)).toFixed(2));
    setVideoMarkers((prev) => {
      const existing = prev.find((m) => Math.abs(m.time - t) <= 0.3);
      if (existing) {
        return prev.filter((m) => m.id !== existing.id);
      }
      return [
        ...prev,
        { id: `vm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, time: t },
      ].sort((a, b) => a.time - b.time);
    });
  }, []);

  const handleRemoveVideoMarker = useCallback((markerId: string) => {
    setVideoMarkers((prev) => prev.filter((m) => m.id !== markerId));
  }, []);

  const selectedCue = useMemo(
    () => (selectedType === 'cue' ? cues.find((c) => c.id === selectedId) || null : null),
    [cues, selectedType, selectedId]
  );

  const selectedCharacter = useMemo(
    () =>
      selectedType === 'character'
        ? characters.find((c) => c.id === selectedId) || null
        : null,
    [characters, selectedType, selectedId]
  );

  // Strict Role-Locked Character matching / auto-creation from imported voices & Vault
  const resolveCharacter = useCallback(
    (
      speakerName: string,
      genderRaw: string,
      ageGroupRaw = 'adult',
      emotionRaw = ''
    ): string => {
      const cleanGender: VoiceGender =
        genderRaw.toLowerCase().includes('female') || genderRaw.includes('ស្រី')
          ? 'female'
          : 'male';

      const ageStr = (ageGroupRaw || '').toLowerCase();
      const ageGroup: AgeGroup = ageStr.includes('child') || ageStr.includes('ក្មេង')
        ? 'child'
        : ageStr.includes('elder') || ageStr.includes('ចាស់')
          ? 'elder'
          : ageStr.includes('youth') || ageStr.includes('យុវវ័យ')
            ? 'youth'
            : 'adult';

      const roleLabel = getKhmerVoiceRoleLabel(cleanGender, ageGroup);
      const cleanName = (speakerName || roleLabel).trim();

      const list = charactersRef.current;
      // 1. Prefer an imported user voice strictly matching BOTH gender AND exact age role
      let match =
        list.find(
          (c) =>
            Boolean(c.vaultClipId || c.customSampleUrl || c.cloningMode) &&
            doesCharacterMatchVoiceRole(c, cleanGender, ageGroup) &&
            c.ageGroup === ageGroup
        ) ||
        list.find(
          (c) =>
            Boolean(c.vaultClipId || c.customSampleUrl || c.cloningMode) &&
            doesCharacterMatchVoiceRole(c, cleanGender, ageGroup)
        );
      if (match) return match.id;

      // 2. Check Voice Vault directly for a clip matching this exact role and auto-link it
      const vaultMatch = [...vaultClipsRef.current]
        .sort((a, b) => b.createdAt - a.createdAt)
        .find((clip) => doesVaultCategoryMatchVoiceRole(clip.categoryId, cleanGender, ageGroup));
      if (vaultMatch) {
        const meta =
          VOX_VOICE_CATEGORIES.find((m) => m.id === vaultMatch.categoryId) ||
          VOX_VOICE_CATEGORIES[0];
        const vaultCount = list.filter((c) => Boolean(c.vaultClipId)).length + 1;
        const newVaultChar: Character = {
          id: `char_vault_${vaultMatch.id}`,
          charCode: `V${vaultCount}`,
          name: vaultMatch.title || `${roleLabel} V${vaultCount}`,
          gender: meta.defaultGender,
          ageGroup: meta.defaultAgeGroup,
          color: meta.accentColor,
          voiceName: '',
          emotion: emotionRaw || STORY_EMOTIONS[0].value,
          pitchShift: 0,
          stylePrompt: '',
          customSampleUrl: vaultMatch.audioUrl,
          customSampleName: vaultMatch.title,
          vaultClipId: vaultMatch.id,
          cloningMode: true,
          voxNormalize: false,
          voxDenoise: false,
        };
        charactersRef.current = [...list, newVaultChar];
        setCharacters(charactersRef.current);
        return newVaultChar.id;
      }

      // 3. Reuse an unvoiced character strictly matching gender + age AND compatible speaker name
      const baseTarget = cleanName.split('·')[0].trim().toLowerCase();
      const isGenericRoleName =
        !baseTarget || baseTarget === roleLabel.toLowerCase() || baseTarget === 'speaker';
      match =
        list.find((c) => {
          if (!doesCharacterMatchVoiceRole(c, cleanGender, ageGroup) || c.ageGroup !== ageGroup) {
            return false;
          }
          const cBase = c.name.split('·')[0].trim().toLowerCase();
          return cBase === baseTarget || c.name.toLowerCase() === cleanName.toLowerCase();
        }) ||
        (isGenericRoleName || list.length >= 12
          ? list.find(
              (c) =>
                !Boolean(c.vaultClipId || c.customSampleUrl || c.cloningMode) &&
                doesCharacterMatchVoiceRole(c, cleanGender, ageGroup) &&
                c.ageGroup === ageGroup
            )
          : undefined);
      if (match) return match.id;

      const paletteMale = ['#3b82f6', '#38bdf8', '#6366f1', '#0ea5e9'];
      const paletteFemale = ['#ec4899', '#f472b6', '#a855f7', '#fb7185'];
      const colorPool = cleanGender === 'female' ? paletteFemale : paletteMale;

      const newChar: Character = {
        id: `char_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        charCode: `${cleanGender === 'female' ? 'F' : 'M'}${list.length + 1}`,
        name: cleanName.includes(roleLabel) ? cleanName : `${cleanName} · ${roleLabel}`,
        gender: cleanGender,
        ageGroup,
        color: colorPool[list.length % colorPool.length],
        voiceName: '',
        emotion: emotionRaw || STORY_EMOTIONS[0].value,
        pitchShift: 0,
        stylePrompt: '',
        customSampleUrl: null,
        cloningMode: false,
      };

      charactersRef.current = [...list, newChar];
      setCharacters(charactersRef.current);
      return newChar.id;
    },
    []
  );

  const stopPlayback = useCallback(() => {
    setIsPlaying(false);
    isPlayingRef.current = false;
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    animFrameRef.current = null;

    if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
    if (audioRef.current && !audioRef.current.paused) audioRef.current.pause();
    if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
    dubSyncEngineRef.current.stopActive();
  }, []);

  // Cancel every active voice playback, loop, or preview so 1 button click strictly plays 1 voice
  const stopAllVoicePlayback = useCallback(() => {
    playbackTokenRef.current += 1;
    speakCheckedAbortRef.current = true;
    testAbortRef.current = true;
    stopPlayback();
    setActiveTestCueId(null);
    setTestingCharId(null);
    setPlayingVaultClipId(null);
    setIsSpeakingChecked(false);
  }, [stopPlayback]);

  // =========================================================================
  // DIRECT OWN-VOICE VOXCPM2 SYNTHESIS (STRICT 1:1 CHARACTER LOCK)
  // =========================================================================
  const generateVoiceForCue = useCallback(
    async (
      cue: SubtitleCue,
      overrideChar?: Character,
      persistToCue = true,
      _forceVoxCpm2 = true
    ): Promise<TtsCueResult> => {
      let char =
        overrideChar ||
        charactersRef.current.find((c) => c.id === cue.characterId) ||
        charactersRef.current[0];

      if (!char) {
        return { ok: false, status: 400, error: 'រកមិនឃើញតួអង្គសម្រាប់ឃ្លានេះទេ។' };
      }

      // Strict gender voice lock: if the subtitle role is explicitly ស្រី (female) or ប្រុស (male),
      // never silently synthesize using the opposite gender's voice sample.
      if (!overrideChar && cue.detectedGender && char.gender !== cue.detectedGender) {
        const targetGender: VoiceGender = cue.detectedGender;
        const targetAge: AgeGroup = cue.detectedAgeGroup || 'adult';
        const genderLabel = getKhmerVoiceRoleLabel(targetGender, targetAge);
        const list = charactersRef.current;
        const matchedChar =
          list.find(
            (c) =>
              Boolean(c.customSampleUrl || c.vaultClipId || c.cloningMode) &&
              doesCharacterMatchVoiceRole(c, targetGender, targetAge)
          ) ||
          list.find(
            (c) =>
              Boolean(c.customSampleUrl || c.vaultClipId || c.cloningMode) &&
              c.gender === targetGender
          );
        if (matchedChar) {
          char = matchedChar;
        } else {
          const vaultMatch = [...vaultClipsRef.current]
            .sort((a, b) => b.createdAt - a.createdAt)
            .find((clip) => doesVaultCategoryMatchVoiceRole(clip.categoryId, targetGender, targetAge)) ||
            [...vaultClipsRef.current]
              .sort((a, b) => b.createdAt - a.createdAt)
              .find((clip) => {
                const clipGender: VoiceGender =
                  clip.categoryId === 'female' || clip.categoryId === 'elder_female'
                    ? 'female'
                    : 'male';
                return clipGender === targetGender;
              });
          if (vaultMatch) {
            const meta =
              VOX_VOICE_CATEGORIES.find((m) => m.id === vaultMatch.categoryId) ||
              VOX_VOICE_CATEGORIES[0];
            const vaultCount = list.filter((c) => Boolean(c.vaultClipId)).length + 1;
            const autoChar: Character = {
              id: `char_vault_${vaultMatch.id}`,
              charCode: `${targetGender === 'female' ? 'F' : 'M'}${vaultCount}`,
              name: vaultMatch.title || genderLabel,
              gender: targetGender,
              ageGroup: meta.defaultAgeGroup,
              color: meta.accentColor,
              voiceName: '',
              emotion: STORY_EMOTIONS[0].value,
              pitchShift: 0,
              stylePrompt: '',
              customSampleUrl: vaultMatch.audioUrl,
              customSampleName: vaultMatch.title,
              vaultClipId: vaultMatch.id,
              cloningMode: true,
              voxNormalize: false,
              voxDenoise: false,
            };
            charactersRef.current = [...list, autoChar];
            setCharacters(charactersRef.current);
            char = autoChar;
          } else {
            const msg = `ឃ្លានេះជាតួនាទី «${genderLabel}» — សូមបញ្ចូលសំឡេងគំរូ «${targetGender === 'female' ? 'ស្រី' : 'ប្រុស'}» ជាមុនសិន ដើម្បីកុំឲ្យខុសភេទសំឡេង។`;
            setVoiceError(msg);
            if (persistToCue) {
              setCues((prev) =>
                prev.map((c) => (c.id === cue.id ? { ...c, dubStatus: 'error' } : c))
              );
            }
            return { ok: false, status: 400, error: msg };
          }
        }
      }

      const roleGender: VoiceGender = char.gender || 'male';
      const roleAgeGroup: AgeGroup = char.ageGroup || 'adult';
      const roleLabel = getKhmerVoiceRoleLabel(roleGender, roleAgeGroup);

      const textToSpeakInitial = getCueSpeakText(cue);
      let textToSpeak = textToSpeakInitial;
      if (!textToSpeak) {
        return { ok: false, error: 'មិនមានអត្ថបទសម្រាប់បញ្ចេញសំឡេងទេ។' };
      }

      setVoiceError(null);
      if (persistToCue) {
        cuesRef.current = cuesRef.current.map((c) =>
          c.id === cue.id ? { ...c, dubStatus: 'generating' } : c
        );
        setCues((prev) =>
          prev.map((c) => (c.id === cue.id ? { ...c, dubStatus: 'generating' } : c))
        );
      }

      try {
        // Resolve ONLY user-imported reference sample (character sample or Voice Vault clip)
        const refCacheKey =
          cue.sourceVaultClipId && cue.sourceVaultClipId === char.vaultClipId
            ? `${char.id}:${cue.sourceVaultClipId}`
            : char.id;
        let referenceWavBase64 = charRefWavCacheRef.current.get(refCacheKey) || '';
        let refFingerprint: VocalFingerprint | null =
          charRefFingerprintCacheRef.current.get(refCacheKey) || char.vocalFingerprint || null;

        if (!referenceWavBase64 || !refFingerprint) {
          try {
            const ctx = dubSyncEngineRef.current.ensureContext();
            let refArr: ArrayBuffer | null = null;
            if (char.customSampleUrl) {
              try {
                const refResp = await fetch(char.customSampleUrl);
                if (refResp.ok) refArr = await refResp.arrayBuffer();
              } catch {
                refArr = null;
              }
            }
            if (!refArr) {
              const storedCharBlob = await loadAudioBlob(`char:${char.id}`).catch(() => null);
              if (storedCharBlob) refArr = await storedCharBlob.arrayBuffer();
            }
            const vaultId = char.vaultClipId || (overrideChar ? undefined : cue.sourceVaultClipId);
            if (!refArr && vaultId) {
              const vaultBlob = await loadVaultAudioBlob(vaultId).catch(() => null);
              if (vaultBlob) refArr = await vaultBlob.arrayBuffer();
            }
            if (refArr) {
              const refDecoded = await ctx.decodeAudioData(refArr.slice(0));
              const preparedRef = await prepareOptimalReferenceClip(ctx, refDecoded, 6);
              referenceWavBase64 = preparedRef.wavBase64;
              refFingerprint = preparedRef.fingerprint;
              charRefWavCacheRef.current.set(refCacheKey, referenceWavBase64);
              charRefFingerprintCacheRef.current.set(refCacheKey, refFingerprint);
            }
          } catch {
            referenceWavBase64 = '';
          }
        }

        if (!referenceWavBase64) {
          const msg = `តួអង្គ «${char.name}» មិនទាន់មានសំឡេងគំរូទេ — សូមបញ្ចូលសំឡេងសម្រាប់តួអង្គ «${char.name}» ជាមុនសិន។`;
          setVoiceError(msg);
          if (persistToCue) {
            setCues((prev) =>
              prev.map((c) => (c.id === cue.id ? { ...c, dubStatus: 'error' } : c))
            );
          }
          return { ok: false, status: 400, error: msg };
        }

        // Preserve original voice owner timbre & hint exact pace matching the actor's subtitle slot
        const rawUserStyle = (char.stylePrompt || '').trim();
        const isLegacyAcousticMeta = /^Reference (male|female) timbre/i.test(rawUserStyle);
        const cleanUserStyle = isLegacyAcousticMeta ? '' : rawUserStyle;
        const cueSlotHintDur = Math.max(0.45, cue.end - cue.start);
        const charsPerSec = textToSpeak.length / cueSlotHintDur;
        const paceHint =
          charsPerSec > 20
            ? 'Brisk crisp natural speaking pace with no extra pauses'
            : charsPerSec < 8 && cueSlotHintDur >= 2.0
              ? 'Calm measured natural speaking pace'
              : 'Natural balanced medium speaking pace';
        const controlInstruction = [
          cleanUserStyle,
          `${paceHint}, clear syllable-by-syllable pronunciation, steady timbre matching the reference speaker`,
        ]
          .filter(Boolean)
          .join('. ');

        const usePromptText = Boolean(char.referenceTranscript && char.voxUsePromptText !== false);
        const ctx = dubSyncEngineRef.current.ensureContext();

        const runVoxCpm2Job = async <T extends { error?: string; refHash?: string }>(
          kind: 'tts' | 'asr',
          payload: Record<string, unknown>,
          onStage?: (statusText: string) => void
        ): Promise<{ ok: boolean; status: number; data: T }> => {
          const startJob = async (useHash: boolean) => {
            const cachedHash = useHash ? charRefHashCacheRef.current.get(refCacheKey) : undefined;
            const bodyObj = cachedHash
              ? { kind, refHash: cachedHash, ...payload }
              : { kind, referenceWavBase64, ...payload };
            return fetchJsonSafe<{
              jobId?: string;
              refHash?: string;
              needsRefAudio?: boolean;
              stageLabel?: string;
              error?: string;
            }>('/api/voxcpm2/jobs', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(bodyObj),
            });
          };

          let initRes = await startJob(true);
          if (!initRes.ok && (initRes.status === 409 || initRes.data?.needsRefAudio)) {
            charRefHashCacheRef.current.delete(refCacheKey);
            initRes = await startJob(false);
          }
          if (!initRes.ok || !initRes.data.jobId) {
            return {
              ok: false,
              status: initRes.status,
              data: { error: initRes.data.error || `VoxCPM2 HTTP ${initRes.status}` } as T,
            };
          }

          if (initRes.data.refHash) {
            charRefHashCacheRef.current.set(refCacheKey, initRes.data.refHash);
          }

          const jobId = initRes.data.jobId;
          const startedAt = Date.now();
          let transientErrors = 0;

          while (Date.now() - startedAt < 315_000) {
            if (dubAbortRef.current) {
              void fetch(`/api/voxcpm2/jobs/${encodeURIComponent(jobId)}/cancel`, {
                method: 'POST',
              }).catch(() => {});
              return {
                ok: false,
                status: 499,
                data: { error: 'បានបញ្ឈប់ការបង្កើតសំឡេង។' } as T,
              };
            }

            const poll = await fetchJsonSafe<{
              status?: string;
              stageLabel?: string;
              elapsedSec?: number;
              refHash?: string;
              result?: T;
              error?: string;
            }>(`/api/voxcpm2/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, 1);

            if (!poll.ok) {
              transientErrors += 1;
              if (poll.status === 404 || transientErrors >= 6) {
                return {
                  ok: false,
                  status: poll.status,
                  data: { error: poll.data.error || `VoxCPM2 HTTP ${poll.status}` } as T,
                };
              }
              await sleepMs(1000);
              continue;
            }
            transientErrors = 0;

            if (poll.data.refHash) {
              charRefHashCacheRef.current.set(refCacheKey, poll.data.refHash);
            }

            if (poll.data.status === 'done' && poll.data.result) {
              return { ok: true, status: 200, data: poll.data.result };
            }
            if (poll.data.status === 'error' || poll.data.status === 'cancelled') {
              return {
                ok: false,
                status: 502,
                data: { error: poll.data.error || 'VoxCPM2 generation failed.' } as T,
              };
            }

            if (onStage) {
              const sec = poll.data.elapsedSec ?? Math.round((Date.now() - startedAt) / 1000);
              onStage(`${poll.data.stageLabel || 'VoxCPM2 កំពុងដំណើរការ...'} (${sec}s)`);
            }
            await sleepMs(300);
          }

          return {
            ok: false,
            status: 504,
            data: { error: 'VoxCPM2 request timed out — សូមសាកល្បងម្ដងទៀត។' } as T,
          };
        };

        const synthesizeTextWithVox = async (
          inputText: string
        ): Promise<
          | { ok: true; audio: { buffer: AudioBuffer; blobUrl: string; duration: number } }
          | { ok: false; status: number; error: string }
        > => {
          const chunks = prepareSubtitleTextForSpeech(inputText);
          const bufs: AudioBuffer[] = [];
          const reportStage = (stageText: string) => {
            if (!isDubbingAllRef.current) {
              setDubAllStatus(stageText);
            }
          };
          const plan = await fetchVoxCpmMirrorPlan(false);
          let resolvedPrompt = usePromptText ? (char.referenceTranscript || '').trim() : '';
          if (!plan.preferServer && usePromptText && !resolvedPrompt) {
            const asrRes = await runVoxCpm2Job<{ promptText?: string; error?: string }>(
              'asr',
              {},
              reportStage
            );
            if (asrRes.ok && asrRes.data.promptText) {
              resolvedPrompt = asrRes.data.promptText.trim();
            }
          }

          for (let ci = 0; ci < chunks.length; ci++) {
            const chunkText = chunks[ci];
            const cfgVal = char.voxCfgValue ?? (usePromptText ? 2.35 : 2.15);
            let outAudioBase64: string | undefined;
            let outMimeType = 'audio/wav';
            let lastStatus = 502;
            let lastErr = '';

            let directTried = false;
            let browserQuotaExhausted = false;
            let triedMirrors: string[] = [];

            if (!plan.preferServer) {
              directTried = true;
              const direct = await synthesizeVoxCpm2BrowserDirect({
                refCacheKey,
                referenceWavBase64,
                text: chunkText,
                controlInstruction,
                usePromptText,
                promptText: resolvedPrompt,
                cfgValue: cfgVal,
                doNormalize: false,
                denoise: Boolean(char.voxDenoise),
                onStage: reportStage,
                shouldAbort: () => dubAbortRef.current,
              });
              if (direct.ok) {
                outAudioBase64 = direct.audioBase64;
                outMimeType = direct.mimeType;
              } else if (direct.aborted) {
                return { ok: false, status: 499, error: direct.error };
              } else {
                browserQuotaExhausted = direct.allQuotaExhausted;
                triedMirrors = direct.triedMirrors || [];
                lastErr = direct.error;
              }
            }

            if (!outAudioBase64) {
              const { ok: voxOk, status: voxStatus, data: voxData } = await runVoxCpm2Job<{
                audioBase64?: string;
                mimeType?: string;
                refHash?: string;
                error?: string;
              }>(
                'tts',
                {
                  text: chunkText,
                  controlInstruction,
                  usePromptText,
                  promptText: resolvedPrompt,
                  cfgValue: cfgVal,
                  doNormalize: false,
                  denoise: Boolean(char.voxDenoise),
                  skipZeroGpu: browserQuotaExhausted,
                  excludeMirrors: triedMirrors,
                },
                reportStage
              );
              if (voxOk && voxData.audioBase64) {
                outAudioBase64 = voxData.audioBase64;
                outMimeType = voxData.mimeType || 'audio/wav';
              } else {
                lastStatus = voxStatus;
                lastErr = voxData.error || lastErr || `VoxCPM2 HTTP ${voxStatus}`;
              }
            }

            if (!outAudioBase64 && !directTried && lastStatus !== 499) {
              const direct = await synthesizeVoxCpm2BrowserDirect({
                refCacheKey,
                referenceWavBase64,
                text: chunkText,
                controlInstruction,
                usePromptText,
                promptText: resolvedPrompt,
                cfgValue: cfgVal,
                doNormalize: false,
                denoise: Boolean(char.voxDenoise),
                onStage: reportStage,
                shouldAbort: () => dubAbortRef.current,
              });
              if (direct.ok) {
                outAudioBase64 = direct.audioBase64;
                outMimeType = direct.mimeType;
              }
            }

            if (!outAudioBase64) {
              return {
                ok: false,
                status: lastStatus,
                error: lastErr || `VoxCPM2 HTTP ${lastStatus}`,
              };
            }

            const chunkDecoded = await decodeAndTrimTtsAudio(ctx, outAudioBase64, outMimeType);
            URL.revokeObjectURL(chunkDecoded.blobUrl);
            bufs.push(chunkDecoded.buffer);
          }
          return { ok: true, audio: concatAudioBuffers(ctx, bufs, 0.055) };
        };

        const firstPass = await synthesizeTextWithVox(textToSpeak);
        if (!firstPass.ok) {
          setVoiceError(firstPass.error);
          if (persistToCue) {
            setCues((prev) =>
              prev.map((c) => (c.id === cue.id ? { ...c, dubStatus: 'error' } : c))
            );
          }
          return { ok: false, status: firstPass.status, error: firstPass.error };
        }

        let mergedAudio = firstPass.audio;
        let finalKmText = cue.kmText;

        // Turbo mode: use instant client-side WSOLA fitting (<15ms) for normal duration mismatches;
        // only re-synthesize a second VoxCPM2 pass on truly extreme overflows
        const slotDur = Math.max(0.45, cue.end - cue.start);
        const isNeedsDurationFit = (dur: number) =>
          dur > Math.max(slotDur * 2.8, slotDur + 4.5);

        if (persistToCue && isNeedsDurationFit(mergedAudio.duration)) {
          try {
            const { ok: fitOk, data: fitData } = await fetchJsonSafe<{
              fittedText?: string;
              error?: string;
            }>('/api/fit-subtitle-text', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                zhText: cue.zhText || '',
                currentKmText: textToSpeak,
                targetDurationSec: slotDur,
                actualDurationSec: mergedAudio.duration,
                targetLang: 'Khmer',
              }),
            });
            const fitted = (fitData.fittedText || '').trim();
            if (fitOk && fitted && fitted !== textToSpeak) {
              const nextPass = await synthesizeTextWithVox(fitted);
              if (nextPass.ok) {
                const prevDiff = Math.abs(mergedAudio.duration - slotDur);
                const nextDiff = Math.abs(nextPass.audio.duration - slotDur);
                if (nextDiff < prevDiff || nextPass.audio.duration <= slotDur * 1.25) {
                  URL.revokeObjectURL(mergedAudio.blobUrl);
                  mergedAudio = nextPass.audio;
                  finalKmText = fitted;
                  textToSpeak = fitted;
                } else {
                  URL.revokeObjectURL(nextPass.audio.blobUrl);
                }
              }
            }
          } catch {
            // Keep initial audio cleanly
          }
        }

        URL.revokeObjectURL(mergedAudio.blobUrl);

        // Preserve original voice owner timbre & apply spectral formant transfer matching reference voice
        const preserveTimbre = Math.abs(char.pitchShift || 0) < 0.2;
        const shaped = await applyRvcVocalShaping(
          ctx,
          mergedAudio.buffer,
          preserveTimbre ? 0 : char.pitchShift,
          'adult',
          refFingerprint,
          Boolean(refFingerprint),
          preserveTimbre
        );

        let finalAudio = shaped;
        // Exact 1:1 pitch-preserving WSOLA alignment: neither overflowing nor cutting short
        if (exactSyncLockRef.current) {
          const slotFitted = fitAudioBufferToSubtitleSlot(ctx, finalAudio.buffer, slotDur);
          URL.revokeObjectURL(finalAudio.blobUrl);
          finalAudio = slotFitted;
        }

        if (persistToCue) {
          dubSyncEngineRef.current.setCachedBuffer(cue.id, finalAudio.buffer);
          void fetch(finalAudio.blobUrl)
            .then((r) => r.blob())
            .then((b) => saveAudioBlob(`cue:${cue.id}`, b))
            .catch(() => {});

          const sortedAll = [...cuesRef.current].sort((a, b) => a.start - b.start);
          const idxInSorted = sortedAll.findIndex((c) => c.id === cue.id);
          const nextCueStart =
            idxInSorted >= 0 && idxInSorted + 1 < sortedAll.length
              ? sortedAll[idxInSorted + 1].start
              : Number.MAX_SAFE_INTEGER;
          // In Exact Fit mode, lock cue.end tightly to the original subtitle window (zero drift);
          // only permit tiny tail space before the next speaker if even 1.42x WSOLA still overflows.
          const targetEnd = exactSyncLockRef.current
            ? Math.min(nextCueStart - 0.04, Math.max(cue.end, cue.start + finalAudio.duration))
            : Math.min(
                nextCueStart - 0.06,
                Math.max(cue.end, cue.start + Math.min(finalAudio.duration, slotDur * 1.12))
              );
          const updatedEnd = Number.isFinite(targetEnd)
            ? Math.max(cue.start + 0.3, Number(targetEnd.toFixed(2)))
            : cue.end;

          cuesRef.current = cuesRef.current.map((c) =>
            c.id === cue.id
              ? {
                  ...c,
                  kmText: finalKmText,
                  end: updatedEnd,
                  characterId: char.id,
                  detectedGender: roleGender,
                  detectedAgeGroup: roleAgeGroup,
                  detectedRoleLabel: roleLabel,
                  sourceVaultClipId: char.vaultClipId ?? null,
                  audioUrl: finalAudio.blobUrl,
                  audioDuration: finalAudio.duration,
                  voiceSource: 'ai',
                  dubStatus: 'ready',
                }
              : c
          );
          setCues((prev) =>
            prev.map((c) => {
              if (c.id !== cue.id) return c;
              if (c.audioUrl && c.audioUrl !== finalAudio.blobUrl) {
                URL.revokeObjectURL(c.audioUrl);
              }
              return {
                ...c,
                kmText: finalKmText,
                end: updatedEnd,
                characterId: char.id,
                detectedGender: roleGender,
                detectedAgeGroup: roleAgeGroup,
                detectedRoleLabel: roleLabel,
                sourceVaultClipId: char.vaultClipId ?? null,
                audioUrl: finalAudio.blobUrl,
                audioDuration: finalAudio.duration,
                voiceSource: 'ai',
                dubStatus: 'ready',
              };
            })
          );
          if (Number.isFinite(updatedEnd)) {
            setTotalDuration((prev) => Math.max(prev, Math.ceil(updatedEnd + 2)));
          }
        } else {
          URL.revokeObjectURL(finalAudio.blobUrl);
        }
        return { ok: true, audio: finalAudio };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'VoxCPM2 synthesis failed';
        setVoiceError(msg);
        if (persistToCue) {
          setCues((prev) =>
            prev.map((c) => (c.id === cue.id ? { ...c, dubStatus: 'error' } : c))
          );
        }
        return { ok: false, error: msg };
      }
    },
    []
  );

  const shapeAudioWithVoiceChanger = useCallback(
    async (buffer: AudioBuffer, effectId: VoiceEffectId): Promise<AudioBuffer> => {
      if (!effectId || effectId === 'none') return buffer;
      const ctx = dubSyncEngineRef.current.ensureContext();
      return applyVoiceChangerToBuffer(ctx, buffer, effectId);
    },
    []
  );

  const previewSpeakCue = useCallback(
    async (cue: SubtitleCue) => {
      if (activeTestCueId === cue.id) {
        stopAllVoicePlayback();
        return;
      }

      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;

      setSelectedType('cue');
      setSelectedId(cue.id);

      if (!getCueSpeakText(cue)) {
        setFocusEditCueId(cue.id);
        setFocusEditTrigger((n) => n + 1);
        return;
      }

      const liveCue = cuesRef.current.find((c) => c.id === cue.id) || cue;
      dubAbortRef.current = false;
      setActiveTestCueId(liveCue.id);
      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken) return;

        if (liveCue.audioUrl) {
          const buf = await dubSyncEngineRef.current.ensureBufferForCue(
            liveCue,
            charactersRef.current
          );
          if (playbackTokenRef.current !== myToken) return;
          if (buf) {
            const rate = computeCueSyncRate(
              { ...liveCue, audioDuration: buf.duration },
              exactSyncLockRef.current,
              keepNormalVoiceSpeedRef.current
            );
            await dubSyncEngineRef.current.playBufferAndWait(buf, rate);
            return;
          }
        }

        const res = await generateVoiceForCue(liveCue, undefined, true);
        if (playbackTokenRef.current !== myToken) return;
        if (res.ok) {
          const latestCue = cuesRef.current.find((c) => c.id === liveCue.id) || liveCue;
          const effectId = resolveCueVoiceEffect(latestCue, charactersRef.current);
          const playBuf = await shapeAudioWithVoiceChanger(res.audio.buffer, effectId);
          if (playbackTokenRef.current !== myToken) return;
          const rate = computeCueSyncRate(
            { ...latestCue, audioDuration: playBuf.duration },
            exactSyncLockRef.current,
            keepNormalVoiceSpeedRef.current
          );
          await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
        }
      } finally {
        if (playbackTokenRef.current === myToken) {
          setActiveTestCueId((curr) => (curr === liveCue.id ? null : curr));
        }
      }
    },
    [activeTestCueId, generateVoiceForCue, shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleRegenerateCue = useCallback(
    async (cue: SubtitleCue) => {
      stopAllVoicePlayback();
      dubAbortRef.current = false;
      const myToken = playbackTokenRef.current;
      const liveCue = cuesRef.current.find((c) => c.id === cue.id) || cue;
      setSelectedType('cue');
      setSelectedId(liveCue.id);
      setActiveTestCueId(liveCue.id);
      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken) return;
        const res = await generateVoiceForCue(liveCue, undefined, true);
        if (playbackTokenRef.current !== myToken) return;
        if (res.ok) {
          const latestCue = cuesRef.current.find((c) => c.id === liveCue.id) || liveCue;
          const effectId = resolveCueVoiceEffect(latestCue, charactersRef.current);
          const playBuf = await shapeAudioWithVoiceChanger(res.audio.buffer, effectId);
          if (playbackTokenRef.current !== myToken) return;
          const rate = computeCueSyncRate(
            { ...latestCue, audioDuration: playBuf.duration },
            exactSyncLockRef.current,
            keepNormalVoiceSpeedRef.current
          );
          await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
        }
      } finally {
        if (playbackTokenRef.current === myToken) {
          setActiveTestCueId((curr) => (curr === liveCue.id ? null : curr));
        }
      }
    },
    [generateVoiceForCue, shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleTestCharacterVoice = useCallback(
    async (char: Character) => {
      if (testingCharId === char.id) {
        stopAllVoicePlayback();
        return;
      }

      stopAllVoicePlayback();
      dubAbortRef.current = false;
      const myToken = playbackTokenRef.current;
      setVoiceError(null);
      testAbortRef.current = false;
      setTestingCharId(char.id);

      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken || testAbortRef.current) return;

        // Strictly test ONE single line (selected cue if assigned to this char, otherwise 1 sample phrase)
        const selectedOwnCue =
          selectedType === 'cue' && selectedId
            ? cuesRef.current.find(
                (c) =>
                  c.id === selectedId &&
                  c.characterId === char.id &&
                  getCueSpeakText(c).length > 0
              ) || null
            : null;

        if (selectedOwnCue) {
          setActiveTestCueId(selectedOwnCue.id);
          if (selectedOwnCue.audioUrl && selectedOwnCue.dubStatus === 'ready') {
            const cachedBuf = await dubSyncEngineRef.current.ensureBufferForCue(
              selectedOwnCue,
              charactersRef.current
            );
            if (playbackTokenRef.current !== myToken || testAbortRef.current) return;
            if (cachedBuf) {
              const rate = computeCueSyncRate(
                { ...selectedOwnCue, audioDuration: cachedBuf.duration },
                exactSyncLockRef.current,
                keepNormalVoiceSpeedRef.current
              );
              await dubSyncEngineRef.current.playBufferAndWait(cachedBuf, rate);
              return;
            }
          }
          const res = await generateVoiceForCue(selectedOwnCue, char, true);
          if (playbackTokenRef.current !== myToken || testAbortRef.current) return;
          if (res.ok) {
            const latestCue = cuesRef.current.find((c) => c.id === selectedOwnCue.id) || selectedOwnCue;
            const effectId = resolveCueVoiceEffect(latestCue, charactersRef.current);
            const playBuf = await shapeAudioWithVoiceChanger(res.audio.buffer, effectId);
            if (playbackTokenRef.current !== myToken || testAbortRef.current) return;
            const rate = computeCueSyncRate(
              { ...latestCue, audioDuration: playBuf.duration },
              exactSyncLockRef.current,
              keepNormalVoiceSpeedRef.current
            );
            await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
          }
          return;
        }

        const sampleByAge: Record<AgeGroup, string> = {
          child: 'សួស្តីពូមីង! នេះជាសំឡេងតួអង្គកុមារដែលនិយាយរឿងពីរោះៗ។',
          youth: 'សួស្តី! នេះជាសំឡេងតួអង្គយុវវ័យដ៏រស់រវើកក្នុងសាច់រឿង។',
          adult: 'សូមស្វាគមន៍មកកាន់ការនិទានរឿងភាសាខ្មែរដ៏ពីរោះរណ្តំ។',
          elder: 'កូនចៅអើយ នេះជាសំឡេងលោកតាលោកយាយចាស់ទុំក្នុងសាច់រឿង។',
        };
        const sampleCue: SubtitleCue = {
          id: `sample_${char.id}`,
          start: 0,
          end: 4,
          characterId: char.id,
          zhText: '',
          kmText: sampleByAge[char.ageGroup] || sampleByAge.adult,
          emotion: char.emotion,
          voiceSource: 'ai',
          dubStatus: 'pending',
          audioUrl: null,
        };
        const res = await generateVoiceForCue(sampleCue, char, false);
        if (playbackTokenRef.current !== myToken || testAbortRef.current) return;
        if (!res.ok) throw new Error(res.error || 'Test voice error');
        await dubSyncEngineRef.current.playBufferAndWait(res.audio.buffer, 1.0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Test voice error';
        setVoiceError(msg);
      } finally {
        if (playbackTokenRef.current === myToken) {
          setTestingCharId((curr) => (curr === char.id ? null : curr));
          setActiveTestCueId(null);
        }
      }
    },
    [
      generateVoiceForCue,
      selectedId,
      selectedType,
      shapeAudioWithVoiceChanger,
      stopAllVoicePlayback,
      testingCharId,
    ]
  );

  const handlePlayCharacterSample = useCallback(
    async (char: Character) => {
      setVoiceError(null);
      if (!char.customSampleUrl) return;
      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      try {
        const ctx = await dubSyncEngineRef.current.ensureResumedContext();
        const resp = await fetch(char.customSampleUrl);
        const arrBuf = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        const clarityOnly = Boolean(char.vaultClipId && char.pitchShift === 0);
        const shaped = await applyRvcVocalShaping(
          ctx,
          decoded,
          char.pitchShift,
          char.ageGroup,
          null,
          false,
          clarityOnly
        );
        URL.revokeObjectURL(shaped.blobUrl);
        if (playbackTokenRef.current !== myToken) return;
        await dubSyncEngineRef.current.playOneShotBuffer(shaped.buffer, 1.0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'មិនអាចចាក់សំឡេងគំរូបានទេ';
        setVoiceError(msg);
      }
    },
    [shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleUseCharacterSampleForCue = useCallback(
    async (cueId: string, charId: string) => {
      setVoiceError(null);
      const char = charactersRef.current.find((c) => c.id === charId);
      if (!char?.customSampleUrl) return;
      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      try {
        const ctx = await dubSyncEngineRef.current.ensureResumedContext();
        const resp = await fetch(char.customSampleUrl);
        const arrBuf = await resp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        const clarityOnly = Boolean(char.vaultClipId && char.pitchShift === 0);
        const shaped = await applyRvcVocalShaping(
          ctx,
          decoded,
          char.pitchShift,
          char.ageGroup,
          null,
          false,
          clarityOnly
        );
        dubSyncEngineRef.current.setCachedBuffer(cueId, shaped.buffer);
        void fetch(shaped.blobUrl)
          .then((r) => r.blob())
          .then((b) => saveAudioBlob(`cue:${cueId}`, b))
          .catch(() => {});

        const roleLabel = getKhmerVoiceRoleLabel(char.gender, char.ageGroup);
        setCues((prev) =>
          prev.map((c) => {
            if (c.id !== cueId) return c;
            if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
            return {
              ...c,
              characterId: char.id,
              detectedGender: char.gender,
              detectedAgeGroup: char.ageGroup,
              detectedRoleLabel: roleLabel,
              sourceVaultClipId: char.vaultClipId ?? null,
              audioUrl: shaped.blobUrl,
              audioDuration: shaped.duration,
              voiceSource: 'custom',
              dubStatus: 'ready',
            };
          })
        );
        if (playbackTokenRef.current !== myToken) return;
        const cueObj = cuesRef.current.find((c) => c.id === cueId);
        const effectId = resolveCueVoiceEffect(
          { characterId: char.id, voiceEffect: cueObj?.voiceEffect },
          charactersRef.current
        );
        const playBuf = await shapeAudioWithVoiceChanger(shaped.buffer, effectId);
        if (playbackTokenRef.current !== myToken) return;
        await dubSyncEngineRef.current.playOneShotBuffer(playBuf, 1.0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'មិនអាចភ្ជាប់សំឡេងតួអង្គចូលឃ្លាបានទេ';
        setVoiceError(msg);
      }
    },
    [shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleAttachCustomCueAudio = useCallback(
    async (
      cueId: string,
      blob: Blob,
      preserveTimbre = false,
      sourceVaultClipId?: string | null,
      overrideCharId?: string
    ) => {
      setVoiceError(null);
      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      try {
        const targetCue = cuesRef.current.find((c) => c.id === cueId);
        const char =
          charactersRef.current.find((c) => c.id === (overrideCharId || targetCue?.characterId)) ||
          charactersRef.current[0];

        const ctx = await dubSyncEngineRef.current.ensureResumedContext();
        const processed = await processCustomVoiceBlob(
          ctx,
          blob,
          preserveTimbre ? 0 : char?.pitchShift || 0,
          preserveTimbre ? 'adult' : char?.ageGroup || 'adult',
          preserveTimbre
        );
        dubSyncEngineRef.current.setCachedBuffer(cueId, processed.buffer);
        void fetch(processed.blobUrl)
          .then((r) => r.blob())
          .then((b) => saveAudioBlob(`cue:${cueId}`, b))
          .catch(() => {});

        const roleLabel = char ? getKhmerVoiceRoleLabel(char.gender, char.ageGroup) : undefined;
        cuesRef.current = cuesRef.current.map((c) =>
          c.id === cueId
            ? {
                ...c,
                characterId: overrideCharId || c.characterId,
                detectedGender: char?.gender ?? c.detectedGender,
                detectedAgeGroup: char?.ageGroup ?? c.detectedAgeGroup,
                detectedRoleLabel: roleLabel ?? c.detectedRoleLabel,
                sourceVaultClipId:
                  sourceVaultClipId !== undefined ? sourceVaultClipId : c.sourceVaultClipId,
                audioUrl: processed.blobUrl,
                audioDuration: processed.duration,
                voiceSource: 'custom',
                dubStatus: 'ready',
              }
            : c
        );
        setCues((prev) =>
          prev.map((c) => {
            if (c.id !== cueId) return c;
            if (c.audioUrl && c.audioUrl !== processed.blobUrl) URL.revokeObjectURL(c.audioUrl);
            return {
              ...c,
              characterId: overrideCharId || c.characterId,
              detectedGender: char?.gender ?? c.detectedGender,
              detectedAgeGroup: char?.ageGroup ?? c.detectedAgeGroup,
              detectedRoleLabel: roleLabel ?? c.detectedRoleLabel,
              sourceVaultClipId:
                sourceVaultClipId !== undefined ? sourceVaultClipId : c.sourceVaultClipId,
              audioUrl: processed.blobUrl,
              audioDuration: processed.duration,
              voiceSource: 'custom',
              dubStatus: 'ready',
            };
          })
        );

        if (playbackTokenRef.current !== myToken) return;
        const latestCue = cuesRef.current.find((c) => c.id === cueId);
        const effectId = resolveCueVoiceEffect(
          {
            characterId: overrideCharId || latestCue?.characterId || char?.id || '',
            voiceEffect: latestCue?.voiceEffect,
          },
          charactersRef.current
        );
        const playBuf = await shapeAudioWithVoiceChanger(processed.buffer, effectId);
        if (playbackTokenRef.current !== myToken) return;
        await dubSyncEngineRef.current.playOneShotBuffer(playBuf, 1.0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'មិនអាចអានឯកសារសំឡេងនេះបានទេ';
        setVoiceError(msg);
      }
    },
    [shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleAttachCharacterSample = useCallback(
    async (
      charId: string,
      blob: Blob,
      label: string,
      options?: { vaultClipId?: string }
    ) => {
      setVoiceError(null);
      setIsAnalyzingVoice(true);
      try {
        const char = charactersRef.current.find((c) => c.id === charId);
        const ctx = await dubSyncEngineRef.current.ensureResumedContext();
        const processed = await processCustomVoiceBlob(
          ctx,
          blob,
          0,
          'adult',
          true
        );
        const cleanRefWav = await encodeAudioBufferToCleanWavBase64(processed.buffer, 8, 24000);
        charRefWavCacheRef.current.set(charId, cleanRefWav);
        charRefHashCacheRef.current.delete(charId);
        if (options?.vaultClipId) {
          charRefWavCacheRef.current.set(`${charId}:${options.vaultClipId}`, cleanRefWav);
          charRefHashCacheRef.current.delete(`${charId}:${options.vaultClipId}`);
        }
        void fetch(processed.blobUrl)
          .then((r) => r.blob())
          .then((b) => saveAudioBlob(`char:${charId}`, b))
          .catch(() => {});

        const updatedChars = charactersRef.current.map((c) => {
          if (c.id !== charId) return c;
          if (c.customSampleUrl) URL.revokeObjectURL(c.customSampleUrl);
          return {
            ...c,
            customSampleUrl: processed.blobUrl,
            customSampleName: label,
            cloningMode: true,
            pitchShift: 0,
            voiceName: '',
            vocalFingerprint: processed.fingerprint,
            vaultClipId: options?.vaultClipId ?? c.vaultClipId,
          };
        });
        charactersRef.current = updatedChars;
        setCharacters(updatedChars);
        setActiveVoiceCharId(charId);
        activeVoiceCharIdRef.current = charId;

        setCues((prev) =>
          prev.map((c) => {
            if (c.voiceSource !== 'ai') return c;
            if (c.characterId !== charId) return c;
            dubSyncEngineRef.current.clearBuffer(c.id);
            void deleteAudioBlob(`cue:${c.id}`);
            if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
            return { ...c, audioUrl: null, audioDuration: undefined, dubStatus: 'pending' };
          })
        );

        stopAllVoicePlayback();
        const myToken = playbackTokenRef.current;
        if (playbackTokenRef.current === myToken) {
          await dubSyncEngineRef.current.playOneShotBuffer(processed.buffer, 1.0);
        }

        const { ok: analyzeOk, data } = await fetchJsonSafe<{
          styleDescription?: string;
          khmerSummary?: string;
          referenceTranscript?: string;
          error?: string;
        }>('/api/analyze-voice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            b64Data: processed.analysisWavBase64,
            mimeType: 'audio/wav',
            characterName: char?.name || '',
            ageGroup: char?.ageGroup || 'adult',
            gender: char?.gender || 'male',
          }),
        });
        if (!analyzeOk) return;

        setCharacters((prev) =>
          prev.map((c) => {
            if (c.id !== charId) return c;
            const transcript = (data.referenceTranscript || c.referenceTranscript || '').trim() || null;
            return {
              ...c,
              referenceTranscript: transcript,
              voxUsePromptText: Boolean(transcript && transcript.length >= 3),
              customVoiceProfile: data.khmerSummary || c.customVoiceProfile || null,
              cloningMode: true,
            };
          })
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Custom voice sample error';
        setVoiceError(
          `${msg} (ចំណាំ៖ សំឡេងគំរូរបស់អ្នកត្រូវបានភ្ជាប់រួចរាល់ — អាចចុច "ស្តាប់គំរូ" ឬបង្កើតសំឡេងខ្មែរបាន។)`
        );
      } finally {
        setIsAnalyzingVoice(false);
      }
    },
    [stopAllVoicePlayback]
  );

  const handleClearCharacterSample = useCallback((charId: string) => {
    charRefWavCacheRef.current.delete(charId);
    charRefHashCacheRef.current.delete(charId);
    void deleteAudioBlob(`char:${charId}`);
    setCharacters((prev) =>
      prev.map((c) => {
        if (c.id !== charId) return c;
        if (c.customSampleUrl) URL.revokeObjectURL(c.customSampleUrl);
        return {
          ...c,
          customSampleUrl: null,
          customSampleName: null,
          customVoiceProfile: null,
          referenceTranscript: null,
          vocalFingerprint: null,
          vaultClipId: null,
          cloningMode: false,
          voxUsePromptText: false,
        };
      })
    );
  }, []);

  const handleExtractSampleFromCue = useCallback(
    async (cue: SubtitleCue, charId: string) => {
      const sourceBuf = sourceAudioBufferRef.current;
      if (!sourceBuf) {
        setVoiceError('សូមផ្ទុកឯកសារវីដេអូ ឬ MP3 ជាមុនសិន ដើម្បីកាត់សំឡេងមក Clone។');
        return;
      }
      setVoiceError(null);
      try {
        const start = Math.max(0, Math.min(sourceBuf.duration - 0.6, cue.start));
        const end = Math.min(sourceBuf.duration, Math.max(start + 1.2, cue.end), start + 8);
        const wavB64 = await encodeAudioSliceToWavBase64(sourceBuf, start, end);
        const bin = atob(wavB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const wavBlob = new Blob([bytes], { type: 'audio/wav' });
        const cueIdx = cuesRef.current.findIndex((c) => c.id === cue.id);
        await handleAttachCharacterSample(
          charId,
          wavBlob,
          `Video #${cueIdx >= 0 ? cueIdx + 1 : 1}`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'មិនអាចកាត់សំឡេងពីវីដេអូបានទេ';
        setVoiceError(msg);
      }
    },
    [handleAttachCharacterSample]
  );

  const handleRunVoxCpmAsr = useCallback(async (charId: string) => {
    const char = charactersRef.current.find((c) => c.id === charId);
    if (!char?.customSampleUrl) return;
    setVoiceError(null);
    try {
      let refWav = charRefWavCacheRef.current.get(charId) || '';
      if (!refWav) {
        const ctx = dubSyncEngineRef.current.ensureContext();
        const refResp = await fetch(char.customSampleUrl);
        const refArr = await refResp.arrayBuffer();
        const decoded = await ctx.decodeAudioData(refArr.slice(0));
        refWav = await encodeAudioBufferTo16kWavBase64(decoded, 6);
        charRefWavCacheRef.current.set(charId, refWav);
      }

      const initRes = await fetchJsonSafe<{
        jobId?: string;
        refHash?: string;
        error?: string;
      }>('/api/voxcpm2/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'asr', referenceWavBase64: refWav }),
      });
      if (!initRes.ok || !initRes.data.jobId) {
        throw new Error(initRes.data.error || `VoxCPM2 ASR HTTP ${initRes.status}`);
      }
      if (initRes.data.refHash) {
        charRefHashCacheRef.current.set(charId, initRes.data.refHash);
      }

      const jobId = initRes.data.jobId;
      const startedAt = Date.now();
      let asrData: { promptText?: string; error?: string } | null = null;
      while (Date.now() - startedAt < 240_000) {
        const poll = await fetchJsonSafe<{
          status?: string;
          result?: { promptText?: string };
          error?: string;
        }>(`/api/voxcpm2/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, 1);
        if (!poll.ok) {
          throw new Error(poll.data.error || `VoxCPM2 ASR HTTP ${poll.status}`);
        }
        if (poll.data.status === 'done' && poll.data.result) {
          asrData = poll.data.result;
          break;
        }
        if (poll.data.status === 'error' || poll.data.status === 'cancelled') {
          throw new Error(poll.data.error || 'VoxCPM2 ASR failed');
        }
        await sleepMs(300);
      }
      if (!asrData) {
        throw new Error('VoxCPM2 ASR timed out — សូមសាកល្បងម្ដងទៀត។');
      }

      const transcript = (asrData.promptText || '').trim();
      setCharacters((prev) =>
        prev.map((c) =>
          c.id === charId
            ? {
                ...c,
                referenceTranscript: transcript,
                voxUsePromptText: Boolean(transcript),
              }
            : c
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'VoxCPM2 ASR failed';
      setVoiceError(msg);
    }
  }, []);

  const handleUpdateCharacter = useCallback((charId: string, patch: Partial<Character>) => {
    const nextChars = charactersRef.current.map((c) =>
      c.id === charId ? { ...c, ...patch } : c
    );
    charactersRef.current = nextChars;
    dubSyncEngineRef.current.setCharacters(nextChars);
    setCharacters(nextChars);
    if (
      patch.voiceName !== undefined ||
      patch.pitchShift !== undefined ||
      patch.ageGroup !== undefined ||
      patch.emotion !== undefined ||
      patch.stylePrompt !== undefined ||
      patch.cloningMode !== undefined ||
      patch.voxCfgValue !== undefined ||
      patch.voxDenoise !== undefined ||
      patch.voxNormalize !== undefined ||
      patch.voxUsePromptText !== undefined ||
      patch.referenceTranscript !== undefined
    ) {
      setCues((prev) =>
        prev.map((c) => {
          if (c.characterId !== charId || c.voiceSource !== 'ai') return c;
          dubSyncEngineRef.current.clearBuffer(c.id);
          void deleteAudioBlob(`cue:${c.id}`);
          if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
          return {
            ...c,
            audioUrl: null,
            audioDuration: undefined,
            dubStatus: 'pending',
          };
        })
      );
    }
  }, []);

  const handleCloneDubSingleCue = useCallback(
    async (
      cue: SubtitleCue,
      explicitCharId?: string,
      saveToVaultCategory?: VoxVoiceCategoryId
    ) => {
      stopAllVoicePlayback();
      dubAbortRef.current = false;
      const myToken = playbackTokenRef.current;
      const liveCue = cuesRef.current.find((c) => c.id === cue.id) || cue;
      const targetChar =
        (explicitCharId ? charactersRef.current.find((c) => c.id === explicitCharId) : undefined) ||
        charactersRef.current.find((c) => c.id === liveCue.characterId) ||
        charactersRef.current[0];
      if (!targetChar) return;

      setSelectedType('cue');
      setSelectedId(liveCue.id);
      setActiveTestCueId(liveCue.id);
      setDubAllStatus('កំពុងចាប់ផ្ដើម VoxCPM2...');
      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken) return;
        const res = await generateVoiceForCue(liveCue, targetChar, true, true);
        if (playbackTokenRef.current !== myToken) return;
        if (res.ok) {
          const targetVaultCat = saveToVaultCategory ?? getVaultCategoryForCharacter(targetChar);
          try {
            const audioBlob = await fetch(res.audio.blobUrl).then((r) => r.blob());
            const cueIdx = cuesRef.current.findIndex((c) => c.id === liveCue.id);
            const snippet = (liveCue.kmText || liveCue.zhText || '').trim().slice(0, 24);
            const clipTitle = snippet
              ? `${targetChar.name} · #${cueIdx >= 0 ? cueIdx + 1 : 1} (${snippet})`
              : `${targetChar.name} · Line #${cueIdx >= 0 ? cueIdx + 1 : 1}`;
            const durationSec = Number(res.audio.duration.toFixed(2));
            const clipId = `vault_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            await saveVaultAudioBlob(clipId, audioBlob);
            const vaultUrl = URL.createObjectURL(audioBlob);
            const newVaultClip: VoxVaultClip = {
              id: clipId,
              categoryId: targetVaultCat,
              title: clipTitle,
              durationSec,
              createdAt: Date.now(),
              audioUrl: vaultUrl,
              mimeType: audioBlob.type || 'audio/wav',
            };
            setVaultClips((prev) => [newVaultClip, ...prev]);
            setActiveVaultCategory(targetVaultCat);
          } catch {
            // Non-fatal if vault archive copy fails
          }

          if (playbackTokenRef.current !== myToken) return;
          const latestCue = cuesRef.current.find((c) => c.id === liveCue.id) || liveCue;
          const effectId = resolveCueVoiceEffect(
            { ...latestCue, characterId: targetChar.id },
            charactersRef.current
          );
          const playBuf = await shapeAudioWithVoiceChanger(res.audio.buffer, effectId);
          if (playbackTokenRef.current !== myToken) return;
          const rate = computeCueSyncRate(
            { ...latestCue, audioDuration: playBuf.duration },
            exactSyncLockRef.current,
            keepNormalVoiceSpeedRef.current
          );
          await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
        }
      } finally {
        setDubAllStatus('បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា');
        if (playbackTokenRef.current === myToken) {
          setActiveTestCueId((curr) => (curr === liveCue.id ? null : curr));
        }
      }
    },
    [generateVoiceForCue, shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  // =========================================================================
  // PLAYBACK LOOP & SAMPLE-ACCURATE TIME-LOCK SYNCHRONIZATION
  // =========================================================================

  const syncVolumeAndCueAudio = useCallback((timeSec: number) => {
    const offsetSec = syncOffsetMsRef.current / 1000;
    const cueNow = cuesRef.current.find((c) => {
      const s = Math.max(0, c.start + offsetSec);
      const e = Math.max(s + 0.15, c.end + offsetSec);
      return timeSec >= s && timeSec <= e;
    });

    const baseVol = origVolumeRef.current;
    const isDubPlayingNow = Boolean(
      cueNow?.audioUrl || dubSyncEngineRef.current.getActiveCueId()
    );
    const shouldDuck = Boolean(dubVoiceEnabledRef.current && autoDuckRef.current && isDubPlayingNow);
    const effectiveKeepVol = shouldDuck ? 0 : baseVol;
    const effectiveBgmVol = shouldDuck ? Number((baseVol * 0.38).toFixed(3)) : baseVol;
    const isRemoveVocalMode = videoVocalModeRef.current === 'remove_vocal';
    const isRemoveVocalReady = Boolean(isRemoveVocalMode && stageBgmUrlRef.current);

    const clip = videoClipRef.current;
    const inVideoClip = clip
      ? timeSec >= clip.timelineStart && timeSec < clip.timelineStart + clip.clipDuration
      : true;

    if (videoRef.current) {
      videoRef.current.muted = isRemoveVocalMode || !inVideoClip;
      if (!videoRef.current.paused) {
        videoRef.current.volume = isRemoveVocalMode || !inVideoClip ? 0 : effectiveKeepVol;
      }
    }
    if (audioRef.current && !audioRef.current.paused) audioRef.current.volume = effectiveKeepVol;

    if (bgmAudioRef.current) {
      if (isRemoveVocalReady && inVideoClip) {
        bgmAudioRef.current.muted = false;
        bgmAudioRef.current.volume = effectiveBgmVol;
        if (
          isPlayingRef.current &&
          videoRef.current &&
          !videoRef.current.paused &&
          !videoRef.current.ended
        ) {
          if (bgmAudioRef.current.paused) {
            bgmAudioRef.current.playbackRate = playbackRateRef.current;
            bgmAudioRef.current.currentTime = videoRef.current.currentTime;
            bgmAudioRef.current.play().catch(() => {});
          } else if (
            Math.abs(bgmAudioRef.current.currentTime - videoRef.current.currentTime) > 0.18
          ) {
            bgmAudioRef.current.currentTime = videoRef.current.currentTime;
          }
        }
      } else if (!bgmAudioRef.current.paused) {
        bgmAudioRef.current.pause();
      }
    }

    if (isPlayingRef.current) {
      if (dubVoiceEnabledRef.current) {
        dubSyncEngineRef.current.syncToTimeline({
          timelineSec: timeSec,
          cues: cuesRef.current,
          characters: charactersRef.current,
          globalRate: playbackRateRef.current,
          exactSyncLock: exactSyncLockRef.current,
          syncOffsetMs: syncOffsetMsRef.current,
          keepNormalVoiceSpeed: keepNormalVoiceSpeedRef.current,
        });
      } else {
        dubSyncEngineRef.current.stopActive();
      }
    }
  }, []);

  const tick = useCallback(
    (now: number) => {
      if (!isPlayingRef.current) return;
      const dt = (now - lastTickRef.current) / 1000;
      lastTickRef.current = now;

      let nextTime = currentTimeRef.current;
      const vid = videoRef.current;
      const aud = audioRef.current;
      const clip = videoClipRef.current;

      if (videoUrl && vid && clip) {
        const clipStart = clip.timelineStart;
        const clipEnd = clip.timelineStart + clip.clipDuration;
        if (!vid.paused && !vid.ended && currentTimeRef.current >= clipStart && currentTimeRef.current < clipEnd) {
          nextTime = clipStart + (vid.currentTime - clip.inPoint);
          if (nextTime >= clipEnd) {
            vid.pause();
            if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
            nextTime = clipEnd;
          }
        } else {
          nextTime += dt * playbackRateRef.current;
          if (nextTime >= clipStart && nextTime < clipEnd) {
            const srcTime = clip.inPoint + (nextTime - clipStart);
            vid.playbackRate = playbackRateRef.current;
            vid.currentTime = srcTime;
            vid.play().catch(() => {});
            if (
              videoVocalModeRef.current === 'remove_vocal' &&
              stageBgmUrlRef.current &&
              bgmAudioRef.current
            ) {
              bgmAudioRef.current.playbackRate = playbackRateRef.current;
              bgmAudioRef.current.currentTime = srcTime;
              bgmAudioRef.current.play().catch(() => {});
            }
          } else if (!vid.paused) {
            vid.pause();
            if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
          }
        }
      } else if (videoUrl && vid && !vid.paused && !vid.ended) {
        nextTime = vid.currentTime;
      } else if (audioUrl && aud && !aud.paused && !aud.ended) {
        nextTime = aud.currentTime;
      } else {
        nextTime += dt * playbackRateRef.current;
      }

      if (nextTime >= totalDurationRef.current) {
        nextTime = totalDurationRef.current;
        setCurrentTime(nextTime);
        currentTimeRef.current = nextTime;
        stopPlayback();
        return;
      }

      setCurrentTime(nextTime);
      currentTimeRef.current = nextTime;
      syncVolumeAndCueAudio(nextTime);

      if (isPlayingRef.current) {
        animFrameRef.current = requestAnimationFrame(tick);
      }
    },
    [videoUrl, audioUrl, stopPlayback, syncVolumeAndCueAudio]
  );

  const startPlayback = useCallback(() => {
    const startAt = currentTimeRef.current >= totalDurationRef.current ? 0 : currentTimeRef.current;
    if (startAt !== currentTimeRef.current) {
      setCurrentTime(startAt);
      currentTimeRef.current = startAt;
    }

    dubSyncEngineRef.current.ensureContext();
    dubSyncEngineRef.current.prewarmCues(
      cuesRef.current,
      startAt,
      syncOffsetMsRef.current,
      charactersRef.current
    );
    setIsPlaying(true);
    isPlayingRef.current = true;
    lastTickRef.current = performance.now();

    if (videoUrl && videoRef.current) {
      const clip = videoClipRef.current;
      const clipStart = clip ? clip.timelineStart : 0;
      const clipEnd = clip ? clip.timelineStart + clip.clipDuration : totalDurationRef.current;
      const inPoint = clip ? clip.inPoint : 0;
      const insideClip = !clip || (startAt >= clipStart && startAt < clipEnd);

      const removeMode = videoVocalModeRef.current === 'remove_vocal';
      const removeReady = Boolean(removeMode && stageBgmUrlRef.current);
      videoRef.current.muted = removeMode || !insideClip;
      videoRef.current.volume = removeMode || !insideClip ? 0 : origVolumeRef.current;
      videoRef.current.playbackRate = playbackRateRef.current;
      if (insideClip) {
        const srcAt = inPoint + (startAt - clipStart);
        videoRef.current.currentTime = srcAt;
        videoRef.current.play().catch(() => {});
        if (removeReady && bgmAudioRef.current) {
          bgmAudioRef.current.muted = false;
          bgmAudioRef.current.playbackRate = playbackRateRef.current;
          bgmAudioRef.current.currentTime = srcAt;
          bgmAudioRef.current.play().catch(() => {});
        }
      } else {
        videoRef.current.pause();
        videoRef.current.currentTime = inPoint;
      }
    } else if (audioUrl && audioRef.current) {
      audioRef.current.playbackRate = playbackRateRef.current;
      audioRef.current.currentTime = startAt;
      audioRef.current.play().catch(() => {});
    }

    syncVolumeAndCueAudio(startAt);
    animFrameRef.current = requestAnimationFrame(tick);
  }, [videoUrl, audioUrl, tick, syncVolumeAndCueAudio]);

  useEffect(() => {
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (transTimerRef.current) clearInterval(transTimerRef.current);
      dubSyncEngineRef.current.stopActive();
    };
  }, []);

  useEffect(() => {
    if (!isVideoFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsVideoFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVideoFullscreen]);

  const handleScrub = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(totalDurationRef.current, sec));
      setCurrentTime(clamped);
      currentTimeRef.current = clamped;
      const clip = videoClipRef.current;
      if (videoRef.current && videoUrl) {
        if (clip) {
          const clipStart = clip.timelineStart;
          const clipEnd = clip.timelineStart + clip.clipDuration;
          if (clamped >= clipStart && clamped < clipEnd) {
            const srcAt = clip.inPoint + (clamped - clipStart);
            videoRef.current.currentTime = srcAt;
            if (bgmAudioRef.current && stageBgmUrlRef.current) {
              bgmAudioRef.current.currentTime = srcAt;
            }
          } else {
            if (!videoRef.current.paused) videoRef.current.pause();
            if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
            videoRef.current.currentTime = clamped < clipStart ? clip.inPoint : clip.inPoint + clip.clipDuration;
          }
        } else {
          videoRef.current.currentTime = clamped;
          if (bgmAudioRef.current && stageBgmUrlRef.current) bgmAudioRef.current.currentTime = clamped;
        }
      } else {
        if (bgmAudioRef.current && stageBgmUrlRef.current) bgmAudioRef.current.currentTime = clamped;
      }
      if (audioRef.current && audioUrl) audioRef.current.currentTime = clamped;
      dubSyncEngineRef.current.stopActive();
      if (isPlayingRef.current) {
        syncVolumeAndCueAudio(clamped);
      }
    },
    [videoUrl, audioUrl, syncVolumeAndCueAudio]
  );

  const speakCueIdsSequentially = useCallback(
    async (cueIds: string[], overrideCharId?: string) => {
      const targetCues = cuesRef.current.filter((c) => cueIds.includes(c.id));
      if (targetCues.length === 0) return;

      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      setVoiceError(null);
      speakCheckedAbortRef.current = false;
      setIsSpeakingChecked(true);

      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) return;

        const explicitOverrideChar = overrideCharId
          ? charactersRef.current.find((c) => c.id === overrideCharId)
          : undefined;

        const resolveTargetCharForCue = (cueItem: SubtitleCue) =>
          explicitOverrideChar ||
          charactersRef.current.find((ch) => ch.id === cueItem.characterId) ||
          charactersRef.current[0];

        const prefetchPromises = new Map<string, Promise<TtsCueResult>>();
        const scheduleNextPrefetch = (currentIdx: number) => {
          if (
            playbackTokenRef.current !== myToken ||
            speakCheckedAbortRef.current ||
            currentIdx + 1 >= targetCues.length
          ) {
            return;
          }
          const nextRaw = targetCues[currentIdx + 1];
          const nextLive = cuesRef.current.find((c) => c.id === nextRaw.id) || nextRaw;
          const nextChar = resolveTargetCharForCue(nextLive);
          const nextReady =
            Boolean(nextLive.audioUrl) &&
            nextLive.dubStatus === 'ready' &&
            (nextLive.voiceSource === 'custom' ||
              !explicitOverrideChar ||
              nextLive.characterId === nextChar.id);
          if (nextReady || prefetchPromises.has(nextLive.id) || !getCueSpeakText(nextLive)) return;
          const hasVoice = Boolean(
            nextChar && (nextChar.customSampleUrl || nextChar.vaultClipId || nextChar.cloningMode)
          );
          if (!hasVoice) return;
          prefetchPromises.set(nextLive.id, generateVoiceForCue(nextLive, nextChar, true));
        };

        let spokePrevious = false;

        for (let idx = 0; idx < targetCues.length; idx++) {
          const cue = targetCues[idx];
          if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
          if (spokePrevious) {
            await sleepMs(45);
            if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
          }
          const liveCue = cuesRef.current.find((c) => c.id === cue.id) || cue;
          const targetChar = resolveTargetCharForCue(liveCue);

          setActiveTestCueId(liveCue.id);
          setSelectedType('cue');
          setSelectedId(liveCue.id);
          setCurrentTime(liveCue.start);
          currentTimeRef.current = liveCue.start;
          if (videoRef.current && videoUrl) videoRef.current.currentTime = liveCue.start;
          if (audioRef.current && audioUrl) audioRef.current.currentTime = liveCue.start;

          const canPlayExisting =
            Boolean(liveCue.audioUrl) &&
            liveCue.dubStatus === 'ready' &&
            (liveCue.voiceSource === 'custom' ||
              !explicitOverrideChar ||
              liveCue.characterId === targetChar.id);

          if (canPlayExisting) {
            const cachedBuf = await dubSyncEngineRef.current.ensureBufferForCue(
              liveCue,
              charactersRef.current
            );
            if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
            if (cachedBuf) {
              scheduleNextPrefetch(idx);
              const rate = computeCueSyncRate(
                { ...liveCue, audioDuration: cachedBuf.duration },
                exactSyncLockRef.current,
                keepNormalVoiceSpeedRef.current
              );
              await dubSyncEngineRef.current.playBufferAndWait(cachedBuf, rate);
              spokePrevious = true;
              continue;
            }
          }

          const inflight = prefetchPromises.get(liveCue.id);
          prefetchPromises.delete(liveCue.id);
          let res = inflight
            ? await inflight
            : await generateVoiceForCue(liveCue, targetChar, true);

          if (
            !res.ok &&
            res.status === 429 &&
            !res.isDailyQuota &&
            playbackTokenRef.current === myToken &&
            !speakCheckedAbortRef.current
          ) {
            const waitSec = Math.min(Math.max(res.retryAfterSec ?? 15, 5), 35);
            for (let s = waitSec; s > 0; s--) {
              if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
              setVoiceError(
                `លើសល្បឿនស្នើសុំ RPM — កំពុងរង់ចាំ ${s}s រួចបន្តដោយស្វ័យប្រវត្តិ...`
              );
              await sleepMs(1000);
            }
            if (playbackTokenRef.current === myToken && !speakCheckedAbortRef.current) {
              setVoiceError(null);
              res = await generateVoiceForCue(liveCue, targetChar, true);
            }
          }

          if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
          if (res.ok) {
            spokePrevious = true;
            scheduleNextPrefetch(idx);
            const latestCue = cuesRef.current.find((c) => c.id === liveCue.id) || liveCue;
            const effectId = resolveCueVoiceEffect(
              { ...latestCue, characterId: targetChar.id },
              charactersRef.current
            );
            const playBuf = await shapeAudioWithVoiceChanger(res.audio.buffer, effectId);
            if (playbackTokenRef.current !== myToken || speakCheckedAbortRef.current) break;
            const rate = computeCueSyncRate(
              { ...latestCue, audioDuration: playBuf.duration },
              exactSyncLockRef.current,
              keepNormalVoiceSpeedRef.current
            );
            await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
          } else if (res.status === 400 && targetCues.length > 1) {
            continue;
          } else {
            break;
          }
        }
      } finally {
        if (playbackTokenRef.current === myToken) {
          setIsSpeakingChecked(false);
          setActiveTestCueId(null);
        }
      }
    },
    [
      audioUrl,
      generateVoiceForCue,
      shapeAudioWithVoiceChanger,
      stopAllVoicePlayback,
      videoUrl,
    ]
  );

  const handleSpeakCheckedCues = useCallback(
    async (overrideCharId?: string) => {
      if (isSpeakingChecked) {
        stopAllVoicePlayback();
        return;
      }
      const targetIds =
        checkedCueIdsRef.current.length > 0
          ? checkedCueIdsRef.current
          : selectedId
            ? [selectedId]
            : [];
      if (targetIds.length === 0) return;
      await speakCueIdsSequentially(targetIds, overrideCharId);
    },
    [isSpeakingChecked, selectedId, speakCueIdsSequentially, stopAllVoicePlayback]
  );

  const handleAssignCharacterToChecked = useCallback(
    (characterId: string, autoSpeak = false) => {
      if (!characterId) return;
      const targetIds =
        checkedCueIdsRef.current.length > 0
          ? checkedCueIdsRef.current
          : selectedId
            ? [selectedId]
            : [];
      if (targetIds.length === 0) return;

      const assignedChar = charactersRef.current.find((ch) => ch.id === characterId);
      const roleLabel = assignedChar
        ? getKhmerVoiceRoleLabel(assignedChar.gender, assignedChar.ageGroup)
        : undefined;

      for (const id of targetIds) {
        dubSyncEngineRef.current.clearBuffer(id);
        void deleteAudioBlob(`cue:${id}`);
      }

      const nextCues = cuesRef.current.map((c) => {
        if (!targetIds.includes(c.id)) return c;
        if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
        return {
          ...c,
          characterId,
          detectedGender: assignedChar?.gender ?? c.detectedGender,
          detectedAgeGroup: assignedChar?.ageGroup ?? c.detectedAgeGroup,
          detectedRoleLabel: roleLabel ?? c.detectedRoleLabel,
          sourceVaultClipId: assignedChar?.vaultClipId ?? null,
          audioUrl: null,
          audioDuration: undefined,
          voiceSource: 'ai' as const,
          dubStatus: 'pending' as const,
        };
      });
      cuesRef.current = nextCues;
      setCues(nextCues);

      if (autoSpeak) {
        window.setTimeout(() => {
          void speakCueIdsSequentially(targetIds, characterId);
        }, 60);
      }
    },
    [selectedId, speakCueIdsSequentially]
  );

  const handleUpdateCueVoiceEffect = useCallback(
    (cueId: string, voiceEffect: VoiceEffectId | 'inherit') => {
      // Strictly 1-line-only manual Voice Changer: normalize 'inherit' to 'none' so no effect ever leaks
      const normalized: VoiceEffectId = voiceEffect === 'inherit' ? 'none' : voiceEffect;
      cuesRef.current = cuesRef.current.map((c) =>
        c.id === cueId ? { ...c, voiceEffect: normalized } : c
      );
      setCues(cuesRef.current);
      dubSyncEngineRef.current.clearCompletedForCue(cueId);
      setSelectedType('cue');
      setSelectedId(cueId);
    },
    []
  );

  const handlePreviewCueVoiceEffect = useCallback(
    async (cueId: string, effectId: VoiceEffectId) => {
      const targetCue = cuesRef.current.find((c) => c.id === cueId);
      if (!targetCue?.audioUrl) return;
      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      setActiveTestCueId(cueId);
      try {
        await dubSyncEngineRef.current.ensureResumedContext();
        if (playbackTokenRef.current !== myToken) return;
        const rawBuf = await dubSyncEngineRef.current.ensureRawBufferForCue(targetCue);
        if (!rawBuf || playbackTokenRef.current !== myToken) return;
        const playBuf = await shapeAudioWithVoiceChanger(rawBuf, effectId);
        if (playbackTokenRef.current !== myToken) return;
        const rate = computeCueSyncRate(
          { ...targetCue, audioDuration: playBuf.duration },
          exactSyncLockRef.current,
          keepNormalVoiceSpeedRef.current
        );
        await dubSyncEngineRef.current.playBufferAndWait(playBuf, rate);
      } finally {
        if (playbackTokenRef.current === myToken) {
          setActiveTestCueId((curr) => (curr === cueId ? null : curr));
        }
      }
    },
    [shapeAudioWithVoiceChanger, stopAllVoicePlayback]
  );

  const handleDubAllLines = async (
    explicitCharId?: string,
    onlyCueIds?: string[],
    forceVoxCpm2 = false
  ) => {
    const isCheckedSubset = Boolean(onlyCueIds && onlyCueIds.length > 0);
    // When an explicit character is passed without onlyCueIds, scope strictly to that character's own assigned cues
    const cueSnapshot = isCheckedSubset
      ? cuesRef.current.filter((c) => onlyCueIds!.includes(c.id))
      : explicitCharId
        ? cuesRef.current.filter((c) => c.characterId === explicitCharId)
        : cuesRef.current;
    if (isDubbingAll || cueSnapshot.length === 0) return;

    stopAllVoicePlayback();
    dubAbortRef.current = false;
    setVoiceError(null);
    setIsDubbingAll(true);
    isDubbingAllRef.current = true;
    setDrawerTab('closed');
    await dubSyncEngineRef.current.ensureResumedContext();

    const explicitOverrideChar =
      isCheckedSubset && explicitCharId
        ? charactersRef.current.find((c) => c.id === explicitCharId)
        : undefined;

    const pendingCues = cueSnapshot.filter((cue) => {
      const targetCharId = explicitOverrideChar ? explicitOverrideChar.id : cue.characterId;
      const alreadyDone =
        (cue.voiceSource === 'custom' && Boolean(cue.audioUrl)) ||
        (!isCheckedSubset &&
          Boolean(cue.audioUrl) &&
          cue.dubStatus === 'ready' &&
          cue.characterId === targetCharId);
      return !alreadyDone;
    });

    if (pendingCues.length === 0) {
      isDubbingAllRef.current = false;
      setIsDubbingAll(false);
      setDubAllStatus('បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា');
      return;
    }

    let completedCount = 0;
    let fatalStop = false;
    let rateLimitUntil = 0;

    const processCueItem = async (cue: SubtitleCue) => {
      if (dubAbortRef.current || fatalStop) return;
      const now = Date.now();
      if (rateLimitUntil > now) {
        await sleepMs(rateLimitUntil - now);
        if (dubAbortRef.current || fatalStop) return;
      }

      setActiveTestCueId(cue.id);
      let res = await generateVoiceForCue(cue, explicitOverrideChar, true, forceVoxCpm2);

      if (!res.ok && res.status === 429 && !res.isDailyQuota && !dubAbortRef.current) {
        const waitSec = Math.min(Math.max(res.retryAfterSec ?? 12, 4), 30);
        rateLimitUntil = Math.max(rateLimitUntil, Date.now() + waitSec * 1000);
        for (let s = waitSec; s > 0; s--) {
          if (dubAbortRef.current || fatalStop) break;
          setDubAllStatus(`លើសកំណត់ RPM — រង់ចាំ ${s}s រួចបន្តដោយស្វ័យប្រវត្តិ...`);
          await sleepMs(1000);
        }
        if (!dubAbortRef.current && !fatalStop) {
          res = await generateVoiceForCue(cue, explicitOverrideChar, true, forceVoxCpm2);
        }
      }

      if (
        !res.ok &&
        res.status !== 400 &&
        res.status !== 403 &&
        res.status !== 429 &&
        res.status !== 499 &&
        !dubAbortRef.current
      ) {
        // Automatic single retry on transient mirror drop so lines don't get stuck red
        await sleepMs(600);
        if (!dubAbortRef.current && !fatalStop) {
          res = await generateVoiceForCue(cue, explicitOverrideChar, true, forceVoxCpm2);
        }
      }

      if (!res.ok && (res.status === 429 || res.status === 403)) {
        fatalStop = true;
      }

      completedCount += 1;
      setDubAllStatus(
        `កំពុងបង្កើតសំឡេងខ្មែរ ${completedCount} / ${pendingCues.length}...`
      );
    };

    try {
      // High-speed 4-worker parallel synthesis pool spread across distinct idle VoxCPM2 mirrors
      const workerCount = Math.min(4, pendingCues.length);
      let nextIdx = 0;
      setDubAllStatus(
        `VoxCPM2 Turbo (${workerCount}×) កំពុងបង្កើតសំឡេង 0 / ${pendingCues.length}...`
      );
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (dubAbortRef.current || fatalStop) break;
          const idx = nextIdx++;
          if (idx >= pendingCues.length) break;
          await processCueItem(pendingCues[idx]);
        }
      });
      await Promise.all(workers);
    } finally {
      setActiveTestCueId(null);
      isDubbingAllRef.current = false;
      setIsDubbingAll(false);
      setDubAllStatus('បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា');
    }
  };

  // =========================================================================
  // MEDIA & BATCH FILE IMPORT
  // =========================================================================
  const attachAudioFileToStage = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    if (videoRef.current) videoRef.current.pause();
    setVideoClip(null);
    videoClipRef.current = null;
    setVideoUrl(null);
    setAudioUrl(url);
    setStageTitle(file.name);
    setStageHint('Audio synced to Timeline. Click TRANSCRIBE to translate.');

    const probe = new Audio(url);
    probe.onloadedmetadata = () => {
      const dur = probe.duration || 30;
      setTotalDuration((prev) => Math.max(10, Math.ceil(dur), prev));
      setProjectAssets((prev) => {
        if (prev.some((a) => a.name === file.name)) return prev;
        return [
          ...prev,
          { id: String(Date.now()), name: file.name, kind: 'audio', url, duration: dur },
        ];
      });
    };

    void (async () => {
      try {
        const buf = await file.arrayBuffer();
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const decoded = await ctx.decodeAudioData(buf);
        await ctx.close().catch(() => {});
        sourceAudioBufferRef.current = decoded;
        setHasSourceAudioBuffer(true);
      } catch {
        // Ignore if browser cannot decode
      }
    })();
  }, []);

  const addFilesToBatch = useCallback(
    (fileList: FileList): BatchFileItem[] => {
      const added: BatchFileItem[] = [];
      for (const file of Array.from(fileList)) {
        const lower = file.name.toLowerCase();
        const isAudio =
          lower.endsWith('.mp3') ||
          lower.endsWith('.wav') ||
          lower.endsWith('.m4a') ||
          lower.endsWith('.ogg');
        const isSrt = lower.endsWith('.srt');
        if (!isAudio && !isSrt) continue;

        const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const localAudioUrl = isAudio ? URL.createObjectURL(file) : undefined;
        const item: BatchFileItem = {
          id,
          file,
          name: file.name,
          type: isAudio ? 'mp3' : 'srt',
          duration: 0,
          status: 'Ready to translate',
          done: false,
          resultSrt: '',
          generatedCues: [],
          audioUrl: localAudioUrl,
          sourceBadge: 'upload',
        };
        added.push(item);

        if (isAudio && localAudioUrl) {
          attachAudioFileToStage(file);
          const tempAudio = new Audio(localAudioUrl);
          tempAudio.onloadedmetadata = () => {
            setBatchFiles((prev) =>
              prev.map((x) => (x.id === id ? { ...x, duration: tempAudio.duration } : x))
            );
          };
        }
      }
      if (added.length > 0) {
        setBatchFiles((prev) => [...prev, ...added]);
        setBatchError(null);
      }
      return added;
    },
    [attachAudioFileToStage]
  );

  // =========================================================================
  // VOCAL REMOVER PIPELINE -> AUTO-SEND CLEANED VOCALS TO BATCH (NO AUTO-RUN)
  // =========================================================================
  const clearVocalPollTimer = useCallback(() => {
    if (vocalPollTimerRef.current !== null) {
      window.clearTimeout(vocalPollTimerRef.current);
      vocalPollTimerRef.current = null;
    }
  }, []);

  const addCleanedVocalToBatch = useCallback(
    (file: File, localAudioUrl: string, durationSec: number) => {
      const id = `vr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const item: BatchFileItem = {
        id,
        file,
        name: file.name,
        type: 'mp3',
        duration: durationSec > 0 ? durationSec : 0,
        status: 'សំឡេងសុទ្ធពី Vocal Remover — រួចរាល់សម្រាប់បកប្រែ',
        done: false,
        resultSrt: '',
        generatedCues: [],
        audioUrl: localAudioUrl,
        sourceBadge: 'vocal_remover',
      };
      setBatchFiles((prev) => [...prev, item]);
      setBatchError(null);

      // Decode cleaned vocal into sourceAudioBufferRef for voice matching without replacing Stage video
      void (async () => {
        try {
          const buf = await file.arrayBuffer();
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          const decoded = await ctx.decodeAudioData(buf);
          await ctx.close().catch(() => {});
          sourceAudioBufferRef.current = decoded;
          setHasSourceAudioBuffer(true);
          if (durationSec <= 0 && decoded.duration > 0) {
            setBatchFiles((prev) =>
              prev.map((x) => (x.id === id ? { ...x, duration: decoded.duration } : x))
            );
          }
        } catch {
          // Ignore browser decode edge cases
        }
      })();
    },
    []
  );

  const handleCancelVocalRemover = useCallback(() => {
    vocalCancelledRef.current = true;
    clearVocalPollTimer();
    if (vocalAbortRef.current) {
      try {
        vocalAbortRef.current.abort();
      } catch {
        // ignore
      }
      vocalAbortRef.current = null;
    }
    const activeJobId = vocalActiveJobIdRef.current;
    vocalActiveJobIdRef.current = null;
    if (activeJobId) {
      void fetch(`/api/vocal-remover/jobs/${encodeURIComponent(activeJobId)}/cancel`, {
        method: 'POST',
      }).catch(() => {});
    }
    setIsVocalRemoving(false);
    setVocalUploadMBps(null);
    setVocalProgressPercent(0);
    setVocalProgressLabel('');
  }, [clearVocalPollTimer]);

  useEffect(() => {
    return () => {
      clearVocalPollTimer();
      if (vocalAbortRef.current) {
        try {
          vocalAbortRef.current.abort();
        } catch {
          // ignore
        }
      }
    };
  }, [clearVocalPollTimer]);

  const handleRunVocalRemover = useCallback(
    async (file: File, strengthOverride?: VocalStrengthMode) => {
      const usedStrength = strengthOverride ?? vocalStrength;
      vocalCancelledRef.current = false;
      clearVocalPollTimer();
      if (vocalAbortRef.current) {
        try {
          vocalAbortRef.current.abort();
        } catch {
          // ignore
        }
      }
      const abortCtrl = new AbortController();
      vocalAbortRef.current = abortCtrl;

      lastVocalFileRef.current = file;
      setHasLastVocalSource(true);
      setVocalError(null);
      setIsVocalRemoving(true);
      setVocalProgressPercent(4);
      setVocalProgressLabel('កំពុងរៀបចំប្រព័ន្ធ Turbo Vocal Remover...');
      setVocalUploadMBps(null);

      // Optionally load the dropped video directly onto the Stage preview
      const lower = file.name.toLowerCase();
      const isVideoFile =
        file.type.startsWith('video/') ||
        lower.endsWith('.mp4') ||
        lower.endsWith('.webm') ||
        lower.endsWith('.mov') ||
        lower.endsWith('.m4v') ||
        lower.endsWith('.mkv') ||
        lower.endsWith('.avi');

      if (vocalLoadToStage && isVideoFile) {
        stopPlayback();
        const url = URL.createObjectURL(file);
        const fKey = `${file.name}:${file.size}:${file.lastModified}`;
        const mediaId = `media_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        stageVideoFileRef.current = file;
        stageVideoKeyRef.current = fKey;
        const cachedBgm = stageBgmCacheRef.current.get(fKey) || null;
        setStageBgmUrl(cachedBgm);
        stageBgmUrlRef.current = cachedBgm;
        if (audioRef.current) audioRef.current.pause();
        setAudioUrl(null);
        setVideoUrl(url);
        const initClip: TimelineVideoClip = {
          id: `vclip_${Date.now()}`,
          mediaId,
          name: file.name,
          url,
          file,
          fileKey: fKey,
          sourceDuration: 30,
          timelineStart: 0,
          inPoint: 0,
          clipDuration: 30,
          width: 0,
          height: 0,
        };
        setVideoClip(initClip);
        videoClipRef.current = initClip;
        setAspectRatio('fill');
        setCurrentTime(0);
        currentTimeRef.current = 0;
        setStageTitle(file.name);
        setStageHint('Video loaded via Vocal Remover — cleaning background music...');
        const probe = document.createElement('video');
        probe.src = url;
        probe.onloadedmetadata = () => {
          const dur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 30;
          const w = probe.videoWidth || 0;
          const h = probe.videoHeight || 0;
          setImportedVideos((prev) => [
            ...prev.filter((m) => m.fileKey !== fKey),
            {
              id: mediaId,
              file,
              fileKey: fKey,
              name: file.name,
              url,
              duration: dur,
              width: w,
              height: h,
              createdAt: Date.now(),
            },
          ]);
          setVideoClip((prev) => {
            if (!prev || prev.id !== initClip.id) return prev;
            const next = { ...prev, sourceDuration: dur, clipDuration: dur, width: w, height: h };
            videoClipRef.current = next;
            return next;
          });
          setTotalDuration((prev) => Math.max(10, Math.ceil(dur), prev));
          setProjectAssets((prev) => [
            ...prev.filter((a) => a.name !== file.name),
            { id: String(Date.now()), name: file.name, kind: 'video', url, duration: dur },
          ]);
        };
      }

      try {
        // 1. TURBO FAST-PATH: For videos 4MB–160MB, extract lossless Stereo 32kHz WAV locally in ~0.5s
        //    so we skip uploading 80-95% of video pixels while keeping full stereo phase for 40dB vocal removal!
        let uploadBlob: Blob = file;
        let uploadFilename = file.name;
        let fastExtractedPct = 0;

        if (isVideoFile && file.size >= 4 * 1024 * 1024 && file.size <= 160 * 1024 * 1024) {
          setVocalProgressPercent(7);
          setVocalProgressLabel('កំពុងស្រង់សំឡេងល្បឿនលឿនពីវីដេអូ (មិនចាំបាច់ Upload រូបភាពធំ)...');
          const extracted = await tryExtractFastStereoAudioForVocalRemover(file, abortCtrl.signal);
          if (vocalCancelledRef.current || abortCtrl.signal.aborted) return;
          if (extracted) {
            uploadBlob = extracted.blob;
            uploadFilename = file.name.replace(/\.[^.]+$/, '') + '.wav';
            fastExtractedPct = Math.round(extracted.savedRatio * 100);
          }
        }

        // 2. Initialize chunked session & stream via 4 parallel 6MB chunks (100% immune to Cloud Run 32MB 413!)
        setVocalProgressPercent(10);
        setVocalProgressLabel(
          fastExtractedPct > 0
            ? `បង្រួមទំហំបាន ${fastExtractedPct}%! កំពុងបញ្ជូន Turbo 4-Stream...`
            : 'កំពុងបញ្ជូនឯកសារតាមប្រព័ន្ធ Turbo 4-Stream...'
        );

        let initResp = await fetch('/api/vocal-remover/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortCtrl.signal,
          body: JSON.stringify({
            filename: uploadFilename,
            totalSize: uploadBlob.size,
            strength: usedStrength,
          }),
        });
        if (initResp.status === 502 || initResp.status === 503 || initResp.status === 504) {
          await new Promise((r) => window.setTimeout(r, 800));
          initResp = await fetch('/api/vocal-remover/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: abortCtrl.signal,
            body: JSON.stringify({
              filename: uploadFilename,
              totalSize: uploadBlob.size,
              strength: usedStrength,
            }),
          });
        }
        const { data: initParsed } = await safeReadJsonResponse<{
          jobId?: string;
          chunkSize?: number;
          error?: string;
        }>(initResp);
        const initData = initParsed ?? {};
        if (!initResp.ok || !initData.jobId) {
          throw new Error(
            initData.error ||
              (initResp.status >= 502
                ? 'ម៉ាស៊ីនមេកំពុងចាប់ផ្ដើមឡើងវិញបណ្ដោះអាសន្ន — សូមចុចសំអាតម្ដងទៀត!'
                : `មិនអាចចាប់ផ្ដើម Vocal Remover បានទេ (${initResp.status})`)
          );
        }

        const jobId = initData.jobId;
        const chunkSize = initData.chunkSize || SAFE_CHUNK_SIZE;
        vocalActiveJobIdRef.current = jobId;

        await uploadBlobChunkedParallel({
          blob: uploadBlob,
          chunkSize,
          concurrency: 4,
          signal: abortCtrl.signal,
          buildChunkUrl: (offset) =>
            `/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/chunk?offset=${offset}`,
          onProgress: (info) => {
            const pct = Math.min(34, Math.max(10, Math.round(10 + info.ratio * 24)));
            setVocalProgressPercent(pct);
            setVocalUploadMBps(info.speedMBps);
            const loadedMB = (info.loadedBytes / (1024 * 1024)).toFixed(1);
            const totalMB = (info.totalBytes / (1024 * 1024)).toFixed(1);
            setVocalProgressLabel(
              fastExtractedPct > 0
                ? `បញ្ជូនសំឡេងរហ័ស (${loadedMB} / ${totalMB} MB · បង្រួម ${fastExtractedPct}%)...`
                : `បញ្ជូន Turbo 4-Stream (${loadedMB} / ${totalMB} MB)...`
            );
          },
        });

        if (vocalCancelledRef.current || abortCtrl.signal.aborted) return;

        // 3. Start native C99 STFT / MDX-Net Vocal Separator immediately
        setVocalUploadMBps(null);
        setVocalProgressPercent(36);
        setVocalProgressLabel('កំពុងសំអាតសំឡេងភ្លេង និងទាញយកសាច់សំឡេងមនុស្ស...');

        const startResp = await fetch(
          `/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/start`,
          {
            method: 'POST',
            signal: abortCtrl.signal,
          }
        );
        const { data: startParsed } = await safeReadJsonResponse<{ error?: string }>(startResp);
        if (!startResp.ok) {
          throw new Error(startParsed?.error || `មិនអាចដំណើរការសំអាតភ្លេងបានទេ (${startResp.status})`);
        }

        // 4. Poll job status until separation finishes (auto-retries transient 502/503/504 responses)
        type VocalStatusResp = {
          jobId: string;
          status: 'uploading' | 'processing' | 'done' | 'error' | 'cancelled';
          phase?: string;
          percent: number;
          stageLabel?: string;
          durationSec: number;
          vocalsSizeBytes: number;
          bgmSizeBytes: number;
          vocalsPeaks: number[];
          bgmPeaks: number[];
          vocalsUrl: string | null;
          bgmUrl: string | null;
          originalUrl: string | null;
          error?: string;
        };

        const finalStatus = await new Promise<VocalStatusResp>((resolve, reject) => {
          let transientRetries = 0;
          const poll = async () => {
            if (vocalCancelledRef.current || abortCtrl.signal.aborted) {
              reject(new Error('CANCELLED'));
              return;
            }
            try {
              const resp = await fetch(`/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/status`, {
                signal: abortCtrl.signal,
              });
              const { data } = await safeReadJsonResponse<VocalStatusResp & { error?: string }>(resp);
              if (resp.status === 502 || resp.status === 503 || resp.status === 504 || (!data && resp.ok)) {
                transientRetries++;
                if (transientRetries <= 6) {
                  vocalPollTimerRef.current = window.setTimeout(poll, 750);
                  return;
                }
                reject(new Error('ម៉ាស៊ីនមេកំពុងមមាញឹកបណ្ដោះអាសន្ន (503) — សូមសាកល្បងម្ដងទៀត។'));
                return;
              }
              if (!resp.ok || !data) {
                reject(new Error(data?.error || `Status check failed (${resp.status})`));
                return;
              }
              transientRetries = 0;
              const mappedPct = Math.min(95, Math.max(36, Math.round(35 + (data.percent || 0) * 0.6)));
              setVocalProgressPercent(mappedPct);
              if (data.stageLabel) setVocalProgressLabel(data.stageLabel);

              if (data.status === 'done') {
                resolve(data);
                return;
              }
              if (data.status === 'error') {
                reject(new Error(data.error || 'ការសំអាតសំឡេងភ្លេងមិនជោគជ័យ។'));
                return;
              }
              if (data.status === 'cancelled') {
                reject(new Error('CANCELLED'));
                return;
              }

              vocalPollTimerRef.current = window.setTimeout(poll, 300);
            } catch (err) {
              if (abortCtrl.signal.aborted) {
                reject(new Error('CANCELLED'));
              } else {
                transientRetries++;
                if (transientRetries <= 4) {
                  vocalPollTimerRef.current = window.setTimeout(poll, 750);
                  return;
                }
                reject(err instanceof Error ? err : new Error('Status poll failed'));
              }
            }
          };
          void poll();
        });

        if (vocalCancelledRef.current || abortCtrl.signal.aborted) return;
        vocalActiveJobIdRef.current = null;

        if (!finalStatus.vocalsUrl || !finalStatus.bgmUrl || !finalStatus.originalUrl) {
          throw new Error('មិនទទួលបានឯកសារសំឡេងក្រោយសំអាតទេ។');
        }

        // 5. Fetch cleaned vocals MP3 -> package as File -> Auto-send to Batch (WITHOUT auto-translating)
        setVocalProgressPercent(97);
        setVocalProgressLabel('កំពុងបញ្ជូនសំឡេងមនុស្សសុទ្ធទៅផ្ទាំង Batch ស្វ័យប្រវត្តិ...');

        const vocalsBlobRes = await fetch(finalStatus.vocalsUrl, { signal: abortCtrl.signal });
        if (!vocalsBlobRes.ok) {
          throw new Error('មិនអាចទាញយកសំឡេងមនុស្សសុទ្ធពីម៉ាស៊ីនមេបានទេ។');
        }
        const vocalsBlob = await vocalsBlobRes.blob();
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'audio';
        const cleanFileName = `${baseName}_vocals_clean.mp3`;
        const cleanVocalsFile = new File([vocalsBlob], cleanFileName, {
          type: 'audio/mpeg',
          lastModified: Date.now(),
        });
        const localBatchAudioUrl = URL.createObjectURL(cleanVocalsFile);

        addCleanedVocalToBatch(cleanVocalsFile, localBatchAudioUrl, finalStatus.durationSec);

        // Also cache BGM (music-only) for instant Stage Remove vocal toggling if this file is loaded on Stage
        const fKey = `${file.name}:${file.size}:${file.lastModified}`;
        if (finalStatus.bgmUrl) {
          void fetch(finalStatus.bgmUrl)
            .then((r) => (r.ok ? r.blob() : null))
            .then((b) => {
              if (!b) return;
              const localBgm = URL.createObjectURL(b);
              stageBgmCacheRef.current.set(fKey, localBgm);
              stageBgmAiReadySetRef.current.add(fKey);
              if (stageVideoKeyRef.current === fKey) {
                setStageBgmUrl(localBgm);
                stageBgmUrlRef.current = localBgm;
                syncVolumeAndCueAudio(currentTimeRef.current);
              }
            })
            .catch(() => {});
        }

        setVocalRemoverResult({
          jobId,
          sourceName: file.name,
          strength: usedStrength,
          durationSec: finalStatus.durationSec,
          vocalsUrl: finalStatus.vocalsUrl,
          bgmUrl: finalStatus.bgmUrl,
          originalUrl: finalStatus.originalUrl,
          vocalsPeaks: finalStatus.vocalsPeaks || [],
          bgmPeaks: finalStatus.bgmPeaks || [],
          vocalsSizeBytes: finalStatus.vocalsSizeBytes || vocalsBlob.size,
          bgmSizeBytes: finalStatus.bgmSizeBytes || 0,
          sentToBatchName: cleanFileName,
        });

        if (vocalLoadToStage && isVideoFile) {
          setStageHint('សំអាតភ្លេងរួចរាល់! សំឡេងមនុស្សសុទ្ធត្រូវបានបញ្ជូនទៅ Batch ស្វ័យប្រវត្តិ។');
        }

        setVocalProgressPercent(100);
        setVocalProgressLabel('រួចរាល់ 100% — បានបញ្ជូនទៅ Batch!');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'CANCELLED' && !abortCtrl.signal.aborted) {
          setVocalError(msg);
        }
      } finally {
        vocalActiveJobIdRef.current = null;
        vocalAbortRef.current = null;
        clearVocalPollTimer();
        setIsVocalRemoving(false);
        setVocalUploadMBps(null);
      }
    },
    [
      vocalStrength,
      vocalLoadToStage,
      clearVocalPollTimer,
      addCleanedVocalToBatch,
      stopPlayback,
    ]
  );

  const handleProcessStageVideoForVocalRemover = useCallback(async () => {
    if (!videoUrl) return;
    try {
      setVocalError(null);
      setIsVocalRemoving(true);
      setVocalProgressPercent(2);
      setVocalProgressLabel('កំពុងទាញយកវីដេអូពី Stage...');
      const resp = await fetch(videoUrl);
      if (!resp.ok) throw new Error('មិនអាចអានវីដេអូពី Stage បានទេ។');
      const blob = await resp.blob();
      const name = stageTitle || 'stage_video.mp4';
      const file = new File([blob], name, { type: blob.type || 'video/mp4' });
      await handleRunVocalRemover(file);
    } catch (err) {
      setIsVocalRemoving(false);
      setVocalError(err instanceof Error ? err.message : 'មិនអាចដំណើរការវីដេអូពី Stage បានទេ។');
    }
  }, [videoUrl, stageTitle, handleRunVocalRemover]);

  const handleReprocessLastVocalFile = useCallback(() => {
    if (!lastVocalFileRef.current) return;
    void handleRunVocalRemover(lastVocalFileRef.current, vocalStrength);
  }, [handleRunVocalRemover, vocalStrength]);

  // =========================================================================
  // PARALLEL AUDIO & SRT TRANSLATION (FAST + HIGH ZH->KM ACCURACY)
  // =========================================================================
  const updateBatchItem = (id: string, patch: Partial<BatchFileItem>) => {
    setBatchFiles((prev) => prev.map((bf) => (bf.id === id ? { ...bf, ...patch } : bf)));
  };

  const handleCancelBatch = useCallback(() => {
    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
    }
    if (transTimerRef.current) {
      clearInterval(transTimerRef.current);
      transTimerRef.current = null;
    }
    setIsBatchRunning(false);
    setProgressLabel('បានបញ្ឈប់ការបកប្រែ');
  }, []);

  const postTranslationWithRetry = async <
    T extends { error?: string; retryAfterSec?: number; isDailyQuota?: boolean },
  >(
    endpoint: string,
    payload: Record<string, unknown>,
    batchId: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; status: number; data: T }> => {
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Translation cancelled', 'AbortError');
      }
      const res = await fetchJsonSafe<T>(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify(payload),
      });
      if (res.ok) return res;

      const canAutoRetry =
        attempt < maxRetries &&
        (res.status === 503 || (res.status === 429 && !res.data.isDailyQuota));
      if (!canAutoRetry) {
        return res;
      }

      const waitSec = Math.min(Math.max(res.data.retryAfterSec ?? (attempt + 1) * 3, 2), 15);
      for (let s = waitSec; s > 0; s--) {
        if (signal?.aborted) {
          throw new DOMException('Translation cancelled', 'AbortError');
        }
        const msg =
          res.status === 503
            ? `ម៉ាស៊ីន AI មមាញឹក — សាកល្បងម្ដងទៀតក្នុង ${s}s...`
            : `លើសល្បឿនបណ្ដោះអាសន្ន — រង់ចាំ ${s}s ដើម្បីបន្ត...`;
        setProgressLabel(msg);
        updateBatchItem(batchId, { status: msg, isError: false });
        await sleepMs(1000);
      }
    }
    if (signal?.aborted) {
      throw new DOMException('Translation cancelled', 'AbortError');
    }
    return fetchJsonSafe<T>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(payload),
    });
  };

  const getEffectiveTranslationModel = () =>
    model === 'gemini-3.1-flash-lite' ? 'gemini-3.5-flash-lite' : model;

  const polishZhKmContinuity = async (
    rawCues: SubtitleCue[],
    batchId: string,
    signal?: AbortSignal
  ): Promise<SubtitleCue[]> => {
    if (!zhKmPrecision || rawCues.length <= 1 || signal?.aborted) {
      return rawCues;
    }
    const POLISH_CHUNK = 65;
    const activeModel = getEffectiveTranslationModel();
    const polished = [...rawCues];

    try {
      const batches: Array<{ startIdx: number; items: SubtitleCue[] }> = [];
      for (let i = 0; i < polished.length; i += POLISH_CHUNK) {
        batches.push({ startIdx: i, items: polished.slice(i, i + POLISH_CHUNK) });
      }

      let cursor = 0;
      const workers = Array.from({ length: Math.min(2, batches.length) }, async () => {
        while (cursor < batches.length) {
          if (signal?.aborted) return;
          const b = batches[cursor++];
          const payloadCues = b.items.map((cue, localIdx) => {
            const globalIdx = b.startIdx + localIdx;
            const ch = charactersRef.current.find((x) => x.id === cue.characterId);
            return {
              idx: globalIdx,
              speakerName:
                (ch?.name ? ch.name.split('·')[0].trim() : '') ||
                cue.detectedRoleLabel ||
                'Speaker',
              gender: cue.detectedGender || ch?.gender || 'male',
              ageGroup: cue.detectedAgeGroup || ch?.ageGroup || 'adult',
              durationSec: Number(Math.max(0.5, cue.end - cue.start).toFixed(2)),
              zhText: cue.zhText || '',
              kmText: cue.kmText || '',
            };
          });

          const { ok, data } = await postTranslationWithRetry<{
            items?: Array<{
              idx: number;
              speakerName?: string;
              gender?: string;
              ageGroup?: string;
              roleLabel?: string;
              emotion?: string;
              translatedText?: string;
            }>;
            error?: string;
            retryAfterSec?: number;
            isDailyQuota?: boolean;
          }>(
            '/api/polish-zh-km-continuity',
            {
              cues: payloadCues,
              targetLang,
              model: activeModel,
              glossaryHint,
            },
            batchId,
            signal
          );

          if (!ok || !Array.isArray(data.items)) continue;
          const map = new Map(data.items.map((it) => [Number(it.idx), it]));
          for (let localIdx = 0; localIdx < b.items.length; localIdx++) {
            const globalIdx = b.startIdx + localIdx;
            const hit = map.get(globalIdx);
            if (!hit) continue;
            const prev = polished[globalIdx];
            const gender: VoiceGender = String(hit.gender || '')
              .toLowerCase()
              .includes('female')
              ? 'female'
              : 'male';
            const ageRaw = String(hit.ageGroup || prev.detectedAgeGroup || 'adult').toLowerCase();
            const ageGroup: AgeGroup = ageRaw.includes('child')
              ? 'child'
              : ageRaw.includes('elder')
                ? 'elder'
                : ageRaw.includes('youth')
                  ? 'youth'
                  : 'adult';
            const roleLabel = hit.roleLabel || getKhmerVoiceRoleLabel(gender, ageGroup);
            const cleanKm = String(hit.translatedText || '').trim() || prev.kmText;
            const nextCharId = resolveCharacter(
              hit.speakerName || roleLabel,
              gender,
              ageGroup,
              hit.emotion || prev.emotion || ''
            );
            polished[globalIdx] = {
              ...prev,
              characterId: nextCharId,
              detectedGender: gender,
              detectedAgeGroup: ageGroup,
              detectedRoleLabel: roleLabel,
              emotion: hit.emotion || prev.emotion || '',
              kmText: cleanKm,
            };
          }
        }
      });

      await Promise.all(workers);
    } catch {
      // Fall back gracefully to raw parallel cues if continuity polish hits transient interruption
      return rawCues;
    }

    return polished;
  };

  const translateAudioChunk = async ({
    b64Data,
    mimeType,
    offsetSec,
    batchId,
    signal,
  }: {
    b64Data: string;
    mimeType: string;
    offsetSec: number;
    batchId: string;
    signal?: AbortSignal;
  }): Promise<SubtitleCue[]> => {
    const { ok, status, data } = await postTranslationWithRetry<{
      cues?: Array<{
        id?: string;
        start: number;
        end: number;
        speakerName: string;
        gender: string;
        ageGroup?: string;
        roleLabel?: string;
        emotion?: string;
        zhText: string;
        kmText: string;
      }>;
      error?: string;
      retryAfterSec?: number;
      isDailyQuota?: boolean;
    }>(
      '/api/translate-audio',
      {
        b64Data,
        mimeType,
        offsetSec,
        targetLang,
        model: getEffectiveTranslationModel(),
        glossaryHint,
        zhKmPrecision,
      },
      batchId,
      signal
    );
    if (!ok) throw new Error(data.error || `Audio translation HTTP ${status}`);

    const rawCues = Array.isArray(data.cues) ? data.cues : [];
    return rawCues.map((c) => {
      const detectedGender: VoiceGender = String(c.gender || '')
        .toLowerCase()
        .includes('female')
        ? 'female'
        : 'male';
      const ageRaw = String(c.ageGroup || 'adult').toLowerCase();
      const detectedAgeGroup: AgeGroup = ageRaw.includes('child')
        ? 'child'
        : ageRaw.includes('elder')
          ? 'elder'
          : ageRaw.includes('youth')
            ? 'youth'
            : 'adult';
      const detectedRoleLabel =
        c.roleLabel || getKhmerVoiceRoleLabel(detectedGender, detectedAgeGroup);
      return {
        id: c.id || `cue_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        start: c.start,
        end: c.end,
        characterId: resolveCharacter(
          c.speakerName,
          detectedGender,
          detectedAgeGroup,
          c.emotion || ''
        ),
        detectedGender,
        detectedAgeGroup,
        detectedRoleLabel,
        zhText: c.zhText || '',
        kmText: c.kmText || '',
        emotion: c.emotion || '',
        voiceSource: 'ai' as const,
        dubStatus: 'pending' as const,
        audioUrl: null,
      };
    });
  };

  const processBatchAudioFile = async (
    bf: BatchFileItem,
    signal?: AbortSignal
  ): Promise<SubtitleCue[]> => {
    const parsedStart = parseFlexibleTimeToSeconds(rangeStart);
    const parsedEnd = parseFlexibleTimeToSeconds(rangeEnd);

    updateBatchItem(bf.id, { status: 'កំពុងវិភាគរលកសំឡេង MP3...', isError: false });
    setProgressLabel(`កំពុងរៀបចំសំឡេង ${bf.name}...`);
    setProgressPercent(12);

    let decoded: AudioBuffer | null = null;
    try {
      const arrayBuf = await bf.file.arrayBuffer();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const decodeCtx = new AudioCtx();
      decoded = await decodeCtx.decodeAudioData(arrayBuf);
      await decodeCtx.close().catch(() => {});
    } catch (decodeErr) {
      console.warn('Browser audio decode fallback:', decodeErr);
      decoded = null;
    }

    if (signal?.aborted) {
      throw new DOMException('Translation cancelled', 'AbortError');
    }

    if (!decoded) {
      if (bf.file.size > 38 * 1024 * 1024) {
        throw new Error(
          'ឯកសារសំឡេងធំជាង 38MB ហើយ Browser មិនអាចបំបែកបាន — សូមបម្លែងជា MP3 តូចជាងនេះ។'
        );
      }
      setProgressLabel(`កំពុងបកប្រែ ${bf.name} (Direct)...`);
      setProgressPercent(40);
      const b64 = await fileToBase64(bf.file);
      const segCues = enforceNonOverlappingCueWindows(
        await translateAudioChunk({
          b64Data: b64,
          mimeType: guessAudioMimeType(bf.file),
          offsetSec: 0,
          batchId: bf.id,
          signal,
        })
      );
      if (segCues.length === 0) {
        throw new Error('រកមិនឃើញសំឡេងនិយាយក្នុងឯកសារនេះទេ');
      }
      const resultSrt = buildSrtFromCues(segCues);
      updateBatchItem(bf.id, { generatedCues: segCues, resultSrt });
      return segCues;
    }

    sourceAudioBufferRef.current = decoded;
    setHasSourceAudioBuffer(true);

    const totalAudioDur = decoded.duration;
    const startAt =
      parsedStart !== null && parsedStart >= 0 && parsedStart < totalAudioDur ? parsedStart : 0;
    const endAt =
      parsedEnd !== null && parsedEnd > startAt && parsedEnd <= totalAudioDur
        ? parsedEnd
        : totalAudioDur;

    // Speech-aware ~22s slicing at real silent pauses + 16kHz WAV for fast, crisp Mandarin transcription
    const slices = splitAudioRangeBySpeechGaps(decoded, startAt, endAt, {
      targetChunkSec: 22,
      minChunkSec: 12,
      maxChunkSec: 27,
    });

    if (slices.length === 0) {
      throw new Error('រកមិនឃើញសំឡេងនិយាយក្នុង MP3/WAV នេះទេ');
    }

    const CONCURRENCY = Math.min(3, slices.length);
    const sliceResults: SubtitleCue[][] = new Array(slices.length).fill(null).map(() => []);
    let nextIdx = 0;
    let completed = 0;
    let inFlight = 0;
    let firstError: unknown = null;

    setProgressPercent(18);
    setProgressLabel(
      `កំពុងបកប្រែលឿន (${CONCURRENCY}x Parallel · 0/${slices.length} កំណាត់)`
    );
    updateBatchItem(bf.id, {
      status: `កំពុងបកប្រែលឿន ${slices.length} កំណាត់...`,
      isError: false,
    });

    const workers = Array.from({ length: CONCURRENCY }, async (_, workerIdx) => {
      if (workerIdx > 0) await sleepMs(workerIdx * 120);
      while (true) {
        if (signal?.aborted || firstError) return;
        const myIdx = nextIdx++;
        if (myIdx >= slices.length) return;

        const sl = slices[myIdx];
        inFlight++;
        try {
          if (sliceHasAudibleSignal(decoded, sl.start, sl.end)) {
            const wavB64 = await encodeAudioSliceToWavBase64(decoded, sl.start, sl.end, 16000);
            if (signal?.aborted) return;
            const segCues = await translateAudioChunk({
              b64Data: wavB64,
              mimeType: 'audio/wav',
              offsetSec: sl.start,
              batchId: bf.id,
              signal,
            });
            sliceResults[myIdx] = segCues.filter(
              (c) =>
                Boolean(c.zhText.trim()) ||
                (c.end - c.start >= 0.45 && cueWindowHasVoiceEnergy(decoded, c.start, c.end))
            );
          }

          completed++;
          const mergedSoFar = sliceResults
            .flat()
            .filter(Boolean)
            .sort((a, b) => a.start - b.start);

          const hasPolishStage = zhKmPrecision && slices.length > 1;
          const maxChunkPct = hasPolishStage ? 88 : 96;
          const pctDone = 18 + Math.round((completed / slices.length) * (maxChunkPct - 18));
          setProgressPercent(pctDone);
          setProgressLabel(
            `កំពុងបកប្រែលឿន ${completed}/${slices.length} កំណាត់ (${mergedSoFar.length} ឃ្លា)`
          );
          updateBatchItem(bf.id, {
            status: `បានបកប្រែ ${completed}/${slices.length} កំណាត់...`,
            isError: false,
          });

          if (mergedSoFar.length > 0) {
            const snappedLive = enforceNonOverlappingCueWindows(
              snapCuesToSpeechEnvelope(mergedSoFar, decoded)
            );
            cuesRef.current = snappedLive;
            setCues(snappedLive);
            setTotalDuration((prev) => Math.max(prev, Math.ceil(totalAudioDur)));
          }
        } catch (err) {
          if (!firstError) firstError = err;
          return;
        } finally {
          inFlight = Math.max(0, inFlight - 1);
        }
      }
    });

    await Promise.all(workers);
    if (signal?.aborted) {
      throw new DOMException('Translation cancelled', 'AbortError');
    }
    if (firstError) {
      throw firstError instanceof Error ? firstError : new Error(String(firstError));
    }

    let mergedFinal = enforceNonOverlappingCueWindows(
      snapCuesToSpeechEnvelope(
        sliceResults.flat().sort((a, b) => a.start - b.start),
        decoded
      )
    );

    if (mergedFinal.length === 0) {
      throw new Error('រកមិនឃើញសំឡេងនិយាយក្នុង MP3/WAV នេះទេ');
    }

    // Fast cross-slice continuity & speaker clustering pass (~1.5-2.5s)
    if (zhKmPrecision && slices.length > 1 && mergedFinal.length > 1 && !signal?.aborted) {
      setProgressPercent(91);
      setProgressLabel(`កំពុងផ្ទៀងផ្ទាត់តួអង្គ និងពាក្យខ្មែរ (${mergedFinal.length} ឃ្លា)...`);
      updateBatchItem(bf.id, { status: 'កំពុងផ្ទៀងផ្ទាត់តួអង្គ និងភាពត្រឹមត្រូវ...', isError: false });
      mergedFinal = await polishZhKmContinuity(mergedFinal, bf.id, signal);
      mergedFinal = enforceNonOverlappingCueWindows(
        snapCuesToSpeechEnvelope(mergedFinal, decoded)
      );
    }

    const resultSrt = buildSrtFromCues(mergedFinal);
    updateBatchItem(bf.id, {
      duration: totalAudioDur,
      generatedCues: mergedFinal,
      resultSrt,
    });
    setTotalDuration((prev) => Math.max(prev, Math.ceil(totalAudioDur)));
    return mergedFinal;
  };

  const processBatchSrtFile = async (
    bf: BatchFileItem,
    signal?: AbortSignal
  ): Promise<SubtitleCue[]> => {
    updateBatchItem(bf.id, { status: 'កំពុងបកប្រែ SRT លឿន...', isError: false });
    setProgressLabel(`កំពុងបកប្រែ ${bf.name}...`);
    setProgressPercent(15);

    const rawText = await bf.file.text();
    const parsed = parseSRTCues(rawText);
    if (parsed.length === 0) throw new Error('ឯកសារ SRT ទទេ ឬមិនត្រឹមត្រូវ');

    const CHUNK_SIZE = 40;
    const chunks: (typeof parsed)[] = [];
    for (let i = 0; i < parsed.length; i += CHUNK_SIZE) {
      chunks.push(parsed.slice(i, i + CHUNK_SIZE));
    }

    const newCues: Array<SubtitleCue | null> = new Array(parsed.length).fill(null);
    let maxEnd = totalDuration;
    const CONCURRENCY = Math.min(3, chunks.length);
    let nextChunk = 0;
    let completed = 0;
    let firstError: unknown = null;

    const workers = Array.from({ length: CONCURRENCY }, async (_, workerIdx) => {
      if (workerIdx > 0) await sleepMs(workerIdx * 100);
      while (true) {
        if (signal?.aborted || firstError) return;
        const c = nextChunk++;
        if (c >= chunks.length) return;
        const chunkItems = chunks[c];

        try {
          const payloadLines = chunkItems.map((p) => ({
            idx: p.idx,
            text: p.text,
            durationSec: Number(Math.max(0.6, p.end - p.start).toFixed(2)),
          }));
          const { ok, status, data } = await postTranslationWithRetry<{
            items?: Array<{
              idx: number;
              speakerName?: string;
              gender?: string;
              ageGroup?: string;
              roleLabel?: string;
              emotion?: string;
              translatedText?: string;
            }>;
            error?: string;
            retryAfterSec?: number;
            isDailyQuota?: boolean;
          }>(
            '/api/translate-srt',
            {
              lines: payloadLines,
              targetLang,
              model: getEffectiveTranslationModel(),
              glossaryHint,
              zhKmPrecision,
            },
            bf.id,
            signal
          );
          if (!ok) throw new Error(data.error || `SRT HTTP ${status}`);

          const items = Array.isArray(data.items) ? data.items : [];
          const map = new Map(items.map((x) => [x.idx, x]));

          chunkItems.forEach((orig, j) => {
            const hit = map.get(orig.idx) || items[j] || {};
            if (orig.end > maxEnd) maxEnd = Math.ceil(orig.end + 2);
            const detectedGender: VoiceGender = String(hit.gender || '')
              .toLowerCase()
              .includes('female')
              ? 'female'
              : 'male';
            const ageRaw = String(hit.ageGroup || 'adult').toLowerCase();
            const detectedAgeGroup: AgeGroup = ageRaw.includes('child')
              ? 'child'
              : ageRaw.includes('elder')
                ? 'elder'
                : ageRaw.includes('youth')
                  ? 'youth'
                  : 'adult';
            const detectedRoleLabel =
              hit.roleLabel || getKhmerVoiceRoleLabel(detectedGender, detectedAgeGroup);
            const charId = resolveCharacter(
              hit.speakerName || detectedRoleLabel,
              detectedGender,
              detectedAgeGroup,
              hit.emotion || ''
            );
            newCues[orig.idx] = {
              id: `cue_${Date.now()}_${orig.idx}`,
              start: orig.start,
              end: orig.end,
              characterId: charId,
              detectedGender,
              detectedAgeGroup,
              detectedRoleLabel,
              zhText: orig.text,
              kmText: String(hit.translatedText || '').trim(),
              emotion: hit.emotion || '',
              voiceSource: 'ai',
              dubStatus: 'pending',
              audioUrl: null,
            };
          });

          completed++;
          const maxChunkPct = zhKmPrecision && chunks.length > 1 ? 88 : 96;
          setProgressPercent(15 + Math.round((completed / chunks.length) * (maxChunkPct - 15)));
          setProgressLabel(`កំពុងបកប្រែ SRT ${completed}/${chunks.length}...`);
          updateBatchItem(bf.id, {
            status: `កំពុងបកប្រែ SRT ${completed}/${chunks.length}...`,
            isError: false,
          });
        } catch (err) {
          if (!firstError) firstError = err;
          return;
        }
      }
    });

    await Promise.all(workers);
    if (signal?.aborted) {
      throw new DOMException('Translation cancelled', 'AbortError');
    }
    if (firstError) {
      throw firstError instanceof Error ? firstError : new Error(String(firstError));
    }

    let finalCues = enforceNonOverlappingCueWindows(
      newCues.filter((x): x is SubtitleCue => x !== null)
    );
    if (zhKmPrecision && chunks.length > 1 && finalCues.length > 1 && !signal?.aborted) {
      setProgressPercent(92);
      setProgressLabel(`កំពុងផ្ទៀងផ្ទាត់តួអង្គ និងពាក្យខ្មែរ (${finalCues.length} ឃ្លា)...`);
      finalCues = enforceNonOverlappingCueWindows(
        await polishZhKmContinuity(finalCues, bf.id, signal)
      );
    }

    const resultSrt = buildSrtFromCues(finalCues);
    updateBatchItem(bf.id, { generatedCues: finalCues, resultSrt });
    setTotalDuration((prev) => Math.max(prev, maxEnd));
    return finalCues;
  };

  const runBatchItems = async (filesToRun: BatchFileItem[]) => {
    if (isBatchRunning || filesToRun.length === 0) return;

    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
    }
    const batchAbort = new AbortController();
    batchAbortRef.current = batchAbort;

    setBatchError(null);
    setIsBatchRunning(true);
    setProgressVisible(true);
    setProgressLabel('កំពុងចាប់ផ្តើមបកប្រែលឿន...');
    setProgressPercent(8);
    setElapsedSeconds(0);

    const startMs = Date.now();
    if (transTimerRef.current) clearInterval(transTimerRef.current);
    transTimerRef.current = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startMs) / 1000));
    }, 250);

    let combinedCues: SubtitleCue[] = [];
    for (const bf of filesToRun) {
      if (batchAbort.signal.aborted) break;
      try {
        const fileCues =
          bf.type === 'mp3'
            ? await processBatchAudioFile(bf, batchAbort.signal)
            : await processBatchSrtFile(bf, batchAbort.signal);
        combinedCues = combinedCues.concat(fileCues);
        updateBatchItem(bf.id, {
          done: true,
          isError: false,
          status: `បានបញ្ចប់ (${fileCues.length} ឃ្លា)`,
        });
      } catch (err) {
        if ((err instanceof DOMException && err.name === 'AbortError') || batchAbort.signal.aborted) {
          updateBatchItem(bf.id, { status: 'បានបញ្ឈប់', isError: false });
          break;
        }
        const msg = err instanceof Error ? err.message : 'Translation failed';
        setBatchError(msg);
        updateBatchItem(bf.id, { status: `Error: ${msg}`, isError: true });
      }
    }

    if (transTimerRef.current) {
      clearInterval(transTimerRef.current);
      transTimerRef.current = null;
    }

    if (combinedCues.length > 0) {
      void clearCueAudioBlobs();
      const cleanCombined = enforceNonOverlappingCueWindows(combinedCues);
      setProgressLabel(`បកប្រែរួចរាល់ (${cleanCombined.length} ឃ្លា)`);
      setProgressPercent(100);
      cuesRef.current = cleanCombined;
      setCues(cleanCombined);
      setCheckedCueIds([]);
      setSelectedType('cue');
      setSelectedId(cleanCombined[0].id);
      setCurrentTime(0);
    } else if (batchAbort.signal.aborted) {
      setProgressLabel('បានបញ្ឈប់ការបកប្រែ');
    } else {
      setProgressLabel('ការបកប្រែមិនជោគជ័យ — សូមពិនិត្យ Error ខាងលើ');
    }

    if (batchAbortRef.current === batchAbort) {
      batchAbortRef.current = null;
    }
    setIsBatchRunning(false);
  };

  const handleRunBatch = () => runBatchItems(batchFiles);

  const handleAddFilesAndRun = (fileList: FileList) => {
    const added = addFilesToBatch(fileList);
    if (added.length > 0) {
      void runBatchItems(added);
    }
  };

  const handleCancelStageBgmExtract = useCallback(() => {
    const activeJobId = stageBgmActiveJobIdRef.current;
    stageBgmActiveJobIdRef.current = null;
    if (stageBgmAbortRef.current) {
      stageBgmAbortRef.current.abort();
      stageBgmAbortRef.current = null;
    }
    if (activeJobId) {
      void fetch(`/api/vocal-remover/jobs/${encodeURIComponent(activeJobId)}/cancel`, {
        method: 'POST',
      }).catch(() => {});
    }

    const activeAiJobId = stageBgmAiJobIdRef.current;
    stageBgmAiJobIdRef.current = null;
    if (stageBgmAiAbortRef.current) {
      stageBgmAiAbortRef.current.abort();
      stageBgmAiAbortRef.current = null;
    }
    if (activeAiJobId) {
      void fetch(`/api/vocal-remover/jobs/${encodeURIComponent(activeAiJobId)}/cancel`, {
        method: 'POST',
      }).catch(() => {});
    }

    setIsExtractingStageBgm(false);
    setStageBgmPercent(0);
    setStageBgmLabel('');
  }, []);

  useEffect(() => {
    return () => {
      handleCancelStageBgmExtract();
    };
  }, [handleCancelStageBgmExtract]);

  const startStageBgmAiUpgrade = useCallback(
    async (file: File, fileKey: string, decodedBuffer?: AudioBuffer | null) => {
      if (stageBgmAiReadySetRef.current.has(fileKey)) return;
      if (videoVocalModeRef.current !== 'remove_vocal' || stageVideoKeyRef.current !== fileKey) {
        return;
      }
      if (decodedBuffer && decodedBuffer.duration > 180) return;

      const prevAiJobId = stageBgmAiJobIdRef.current;
      stageBgmAiJobIdRef.current = null;
      if (stageBgmAiAbortRef.current) {
        stageBgmAiAbortRef.current.abort();
        stageBgmAiAbortRef.current = null;
      }
      if (prevAiJobId) {
        void fetch(`/api/vocal-remover/jobs/${encodeURIComponent(prevAiJobId)}/cancel`, {
          method: 'POST',
        }).catch(() => {});
      }

      const aiAbort = new AbortController();
      stageBgmAiAbortRef.current = aiAbort;

      try {
        let uploadBlob: Blob = file;
        let uploadFilename = file.name;
        if (decodedBuffer) {
          uploadBlob = await encodeStereoWavFromBuffer(decodedBuffer, 44100);
          uploadFilename = file.name.replace(/\.[^.]+$/, '') + '_44k.wav';
        } else if (file.size >= 4 * 1024 * 1024 && file.size <= 160 * 1024 * 1024) {
          const extracted = await tryExtractFastStereoAudioForVocalRemover(file, aiAbort.signal);
          if (extracted) {
            uploadBlob = extracted.blob;
            uploadFilename = file.name.replace(/\.[^.]+$/, '') + '.wav';
          }
        }
        if (aiAbort.signal.aborted || videoVocalModeRef.current !== 'remove_vocal') return;

        const initResp = await fetch('/api/vocal-remover/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: aiAbort.signal,
          body: JSON.stringify({
            filename: uploadFilename,
            totalSize: uploadBlob.size,
            strength: 'stage_bgm_ai',
          }),
        });
        const { data: initParsed } = await safeReadJsonResponse<{
          jobId?: string;
          chunkSize?: number;
        }>(initResp);
        const initData = initParsed ?? {};
        if (!initResp.ok || !initData.jobId) return;

        const jobId = initData.jobId;
        stageBgmAiJobIdRef.current = jobId;
        const chunkSize = initData.chunkSize || SAFE_CHUNK_SIZE;

        await uploadBlobChunkedParallel({
          blob: uploadBlob,
          chunkSize,
          concurrency: 4,
          signal: aiAbort.signal,
          buildChunkUrl: (offset) =>
            `/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/chunk?offset=${offset}`,
        });
        if (aiAbort.signal.aborted || videoVocalModeRef.current !== 'remove_vocal') return;

        const startResp = await fetch(`/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/start`, {
          method: 'POST',
          signal: aiAbort.signal,
        });
        if (!startResp.ok) return;

        const bgmUrl = await new Promise<string | null>((resolve) => {
          let transientRetries = 0;
          const poll = async () => {
            if (aiAbort.signal.aborted || videoVocalModeRef.current !== 'remove_vocal') {
              resolve(null);
              return;
            }
            try {
              const resp = await fetch(`/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/status`, {
                signal: aiAbort.signal,
              });
              const { data } = await safeReadJsonResponse<{
                status: string;
                bgmUrl?: string | null;
              }>(resp);
              if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
                transientRetries++;
                if (transientRetries <= 4) {
                  window.setTimeout(poll, 800);
                  return;
                }
                resolve(null);
                return;
              }
              if (!resp.ok || !data) {
                resolve(null);
                return;
              }
              transientRetries = 0;
              if (data.status === 'done') {
                resolve(data.bgmUrl || null);
                return;
              }
              if (data.status === 'error' || data.status === 'cancelled') {
                resolve(null);
                return;
              }
              window.setTimeout(poll, 450);
            } catch {
              resolve(null);
            }
          };
          void poll();
        });

        if (!bgmUrl || aiAbort.signal.aborted) return;
        const bgmResp = await fetch(bgmUrl, { signal: aiAbort.signal });
        if (!bgmResp.ok) return;
        const bgmBlob = await bgmResp.blob();
        if (aiAbort.signal.aborted) return;

        const aiLocalUrl = URL.createObjectURL(bgmBlob);
        const prevUrl = stageBgmCacheRef.current.get(fileKey);
        stageBgmCacheRef.current.set(fileKey, aiLocalUrl);
        stageBgmAiReadySetRef.current.add(fileKey);

        if (stageVideoKeyRef.current === fileKey && videoVocalModeRef.current === 'remove_vocal') {
          setStageBgmUrl(aiLocalUrl);
          stageBgmUrlRef.current = aiLocalUrl;
          setStageHint('Remove vocal (AI) រួចរាល់ 100% — កាត់ផ្ដាច់សំឡេងមនុស្សដាច់ស្អាត ទុកតែភ្លេងសុទ្ធ!');
          syncVolumeAndCueAudio(currentTimeRef.current);
          if (prevUrl && prevUrl !== aiLocalUrl && prevUrl.startsWith('blob:')) {
            window.setTimeout(() => URL.revokeObjectURL(prevUrl), 1500);
          }
        }
      } catch {
        // Keep fast Stage 1 music-only track seamlessly active if background AI skips/aborts
      } finally {
        if (stageBgmAiAbortRef.current === aiAbort) {
          stageBgmAiAbortRef.current = null;
          stageBgmAiJobIdRef.current = null;
        }
      }
    },
    [syncVolumeAndCueAudio]
  );

  const extractStageMusicOnlyTrack = useCallback(
    async (file: File, fileKey: string, preDecodedBuffer?: AudioBuffer | null) => {
      const cached = stageBgmCacheRef.current.get(fileKey);
      if (cached) {
        setStageBgmUrl(cached);
        stageBgmUrlRef.current = cached;
        setStageBgmError(null);
        setIsExtractingStageBgm(false);
        if (origVolumeRef.current <= 0) {
          setOrigVolume(0.85);
          origVolumeRef.current = 0.85;
        }
        syncVolumeAndCueAudio(currentTimeRef.current);
        if (!stageBgmAiReadySetRef.current.has(fileKey)) {
          const existingBuf =
            preDecodedBuffer ??
            (stageVideoKeyRef.current === fileKey ? sourceAudioBufferRef.current : null);
          setStageHint('Remove vocal សកម្ម — កំពុងបង្កើនគុណភាព AI កាត់សំឡេងដាច់ស្អាត...');
          void startStageBgmAiUpgrade(file, fileKey, existingBuf);
        }
        return;
      }

      handleCancelStageBgmExtract();
      const abortCtrl = new AbortController();
      stageBgmAbortRef.current = abortCtrl;
      setIsExtractingStageBgm(true);
      setStageBgmError(null);
      setStageBgmPercent(15);
      setStageBgmLabel('កំពុងកាត់ផ្ដាច់សំឡេងមនុស្សភ្លាមៗ (ទុកតែភ្លេង)...');

      try {
        // Stage 1 — INSTANT ZERO-UPLOAD PATH (~0.3s–1.0s): Browser STFT Mid-Eraser
        const existingBuf =
          preDecodedBuffer ??
          (stageVideoKeyRef.current === fileKey ? sourceAudioBufferRef.current : null);
        const instantResult = await tryExtractInstantBalancedBgmFromFile(
          file,
          existingBuf,
          abortCtrl.signal,
          (ratio) => {
            setStageBgmPercent(Math.min(95, Math.max(15, Math.round(15 + ratio * 80))));
          }
        );
        if (abortCtrl.signal.aborted) return;

        if (instantResult) {
          if (stageVideoKeyRef.current === fileKey && !sourceAudioBufferRef.current) {
            sourceAudioBufferRef.current = instantResult.decodedBuffer;
            setHasSourceAudioBuffer(true);
          }
          const localBgmUrl = URL.createObjectURL(instantResult.bgmBlob);
          stageBgmCacheRef.current.set(fileKey, localBgmUrl);
          if (stageVideoKeyRef.current === fileKey) {
            setStageBgmUrl(localBgmUrl);
            stageBgmUrlRef.current = localBgmUrl;
            if (origVolumeRef.current <= 0) {
              setOrigVolume(0.85);
              origVolumeRef.current = 0.85;
            }
            setStageHint('Remove vocal សកម្ម (ទុកតែភ្លេង) — កំពុងបង្កើន AI កាត់សំឡេងដាច់ស្អាត...');
            syncVolumeAndCueAudio(currentTimeRef.current);
          }
          if (stageBgmAbortRef.current === abortCtrl) {
            stageBgmAbortRef.current = null;
          }
          setIsExtractingStageBgm(false);
          setStageBgmPercent(100);
          setStageBgmLabel('រួចរាល់ — ភ្លេងសុទ្ធ!');

          // Stage 2 — Silent background AI MDX-Net (kuielab_a_vocals) upgrade for 100% pure music
          void startStageBgmAiUpgrade(file, fileKey, instantResult.decodedBuffer);
          return;
        }

        // 2. FAST SERVER FALLBACK (Only for huge >220MB files or MKV/AC3 codecs):
        // Uses 20x-realtime compiled C99 'stage_bgm' mode (no heavy ONNX wait!)
        let uploadBlob: Blob = file;
        let uploadFilename = file.name;
        if (file.size >= 4 * 1024 * 1024 && file.size <= 160 * 1024 * 1024) {
          setStageBgmPercent(18);
          const extracted = await tryExtractFastStereoAudioForVocalRemover(file, abortCtrl.signal);
          if (abortCtrl.signal.aborted) return;
          if (extracted) {
            uploadBlob = extracted.blob;
            uploadFilename = file.name.replace(/\.[^.]+$/, '') + '.wav';
          }
        }

        const initResp = await fetch('/api/vocal-remover/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortCtrl.signal,
          body: JSON.stringify({
            filename: uploadFilename,
            totalSize: uploadBlob.size,
            strength: 'stage_bgm',
          }),
        });
        const { data: initParsed } = await safeReadJsonResponse<{
          jobId?: string;
          chunkSize?: number;
          error?: string;
        }>(initResp);
        const initData = initParsed ?? {};
        if (!initResp.ok || !initData.jobId) {
          throw new Error(initData.error || `មិនអាចចាប់ផ្ដើម Remove vocal បានទេ (${initResp.status})`);
        }

        const jobId = initData.jobId;
        const chunkSize = initData.chunkSize || SAFE_CHUNK_SIZE;
        stageBgmActiveJobIdRef.current = jobId;

        await uploadBlobChunkedParallel({
          blob: uploadBlob,
          chunkSize,
          concurrency: 4,
          signal: abortCtrl.signal,
          buildChunkUrl: (offset) =>
            `/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/chunk?offset=${offset}`,
          onProgress: (info) => {
            setStageBgmPercent(Math.min(34, Math.max(10, Math.round(10 + info.ratio * 24))));
            setStageBgmLabel('កំពុងបញ្ជូនសំឡេងវីដេអូ...');
          },
        });
        if (abortCtrl.signal.aborted) return;

        setStageBgmPercent(36);
        setStageBgmLabel('កំពុងបិទសំឡេងមនុស្ស ទុកតែសំឡេងភ្លេង...');
        const startResp = await fetch(`/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/start`, {
          method: 'POST',
          signal: abortCtrl.signal,
        });
        const { data: startParsed } = await safeReadJsonResponse<{ error?: string }>(startResp);
        if (!startResp.ok) {
          throw new Error(startParsed?.error || `មិនអាចដំណើរការ Remove vocal បានទេ (${startResp.status})`);
        }

        const bgmUrl = await new Promise<string>((resolve, reject) => {
          let transientRetries = 0;
          const poll = async () => {
            if (abortCtrl.signal.aborted) {
              reject(new Error('CANCELLED'));
              return;
            }
            try {
              const resp = await fetch(`/api/vocal-remover/jobs/${encodeURIComponent(jobId)}/status`, {
                signal: abortCtrl.signal,
              });
              const { data } = await safeReadJsonResponse<{
                status: string;
                percent: number;
                stageLabel?: string;
                bgmUrl?: string | null;
                error?: string;
              }>(resp);
              if (resp.status === 502 || resp.status === 503 || resp.status === 504 || (!data && resp.ok)) {
                transientRetries++;
                if (transientRetries <= 5) {
                  window.setTimeout(poll, 750);
                  return;
                }
                reject(new Error('ម៉ាស៊ីនមេកំពុងមមាញឹកបណ្ដោះអាសន្ន (503) — សូមសាកល្បងម្ដងទៀត។'));
                return;
              }
              if (!resp.ok || !data) {
                reject(new Error(data?.error || `Status error (${resp.status})`));
                return;
              }
              transientRetries = 0;
              setStageBgmPercent(Math.min(95, Math.max(36, Math.round(35 + (data.percent || 0) * 0.6))));
              if (data.stageLabel) setStageBgmLabel(data.stageLabel);

              if (data.status === 'done') {
                if (!data.bgmUrl) {
                  reject(new Error('មិនទទួលបានសំឡេងភ្លេងក្រោយដំណើរការទេ។'));
                } else {
                  resolve(data.bgmUrl);
                }
                return;
              }
              if (data.status === 'error') {
                reject(new Error(data.error || 'មិនអាចបិទសំឡេងមនុស្សចោលបានទេ។'));
                return;
              }
              if (data.status === 'cancelled') {
                reject(new Error('CANCELLED'));
                return;
              }
              window.setTimeout(poll, 320);
            } catch (err) {
              if (abortCtrl.signal.aborted) {
                reject(new Error('CANCELLED'));
              } else {
                transientRetries++;
                if (transientRetries <= 4) {
                  window.setTimeout(poll, 750);
                  return;
                }
                reject(err instanceof Error ? err : new Error('Status check failed'));
              }
            }
          };
          void poll();
        });

        if (abortCtrl.signal.aborted) return;
        setStageBgmPercent(97);
        setStageBgmLabel('កំពុងភ្ជាប់សំឡេងភ្លេងសុទ្ធចូលវីដេអូ...');
        const bgmResp = await fetch(bgmUrl, { signal: abortCtrl.signal });
        if (!bgmResp.ok) throw new Error('មិនអាចទាញយកសំឡេងភ្លេងសុទ្ធបានទេ។');
        const bgmBlob = await bgmResp.blob();
        const localBgmUrl = URL.createObjectURL(bgmBlob);

        stageBgmCacheRef.current.set(fileKey, localBgmUrl);
        if (stageVideoKeyRef.current === fileKey) {
          setStageBgmUrl(localBgmUrl);
          stageBgmUrlRef.current = localBgmUrl;
          if (origVolumeRef.current <= 0) {
            setOrigVolume(0.85);
            origVolumeRef.current = 0.85;
          }
          setStageHint('Remove vocal រួចរាល់ — វីដេអូកំពុងចាក់តែសំឡេងភ្លេងសុទ្ធ!');
          syncVolumeAndCueAudio(currentTimeRef.current);
        }
        setStageBgmPercent(100);
        setStageBgmLabel('រួចរាល់ — សំឡេងភ្លេងសុទ្ធ!');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'CANCELLED' && !abortCtrl.signal.aborted) {
          setStageBgmError(msg);
        }
      } finally {
        if (stageBgmAbortRef.current === abortCtrl) {
          stageBgmAbortRef.current = null;
          stageBgmActiveJobIdRef.current = null;
          setIsExtractingStageBgm(false);
        }
      }
    },
    [handleCancelStageBgmExtract, startStageBgmAiUpgrade, syncVolumeAndCueAudio]
  );

  const handleChangeVideoVocalMode = useCallback(
    (nextMode: VideoVocalMode) => {
      setVideoVocalMode(nextMode);
      videoVocalModeRef.current = nextMode;
      setStageBgmError(null);

      if (origVolumeRef.current <= 0) {
        setOrigVolume(0.85);
        origVolumeRef.current = 0.85;
      }

      if (nextMode === 'keep_vocal') {
        handleCancelStageBgmExtract();
        if (bgmAudioRef.current && !bgmAudioRef.current.paused) {
          bgmAudioRef.current.pause();
        }
        if (videoRef.current) {
          videoRef.current.muted = false;
        }
        setStageHint('Keep vocal — កំពុងបើកសំឡេងដើមទាំងអស់ (សំឡេងមនុស្ស + ភ្លេង)');
        syncVolumeAndCueAudio(currentTimeRef.current);
        return;
      }

      // Switched to 'remove_vocal' — immediately mute original video vocals while extracting/playing music
      if (videoRef.current) {
        videoRef.current.muted = true;
      }

      if (stageBgmUrlRef.current) {
        syncVolumeAndCueAudio(currentTimeRef.current);
        setStageHint('Remove vocal — កំពុងបិទសំឡេងមនុស្ស ទុកតែសំឡេងភ្លេងសុទ្ធ');
        if (
          stageVideoFileRef.current &&
          stageVideoKeyRef.current &&
          !stageBgmAiReadySetRef.current.has(stageVideoKeyRef.current)
        ) {
          void startStageBgmAiUpgrade(
            stageVideoFileRef.current,
            stageVideoKeyRef.current,
            sourceAudioBufferRef.current
          );
        }
        return;
      }

      if (stageVideoFileRef.current) {
        void extractStageMusicOnlyTrack(stageVideoFileRef.current, stageVideoKeyRef.current);
      } else if (videoUrl) {
        void (async () => {
          try {
            const resp = await fetch(videoUrl);
            if (!resp.ok) return;
            const blob = await resp.blob();
            const fallbackFile = new File([blob], stageTitle || 'stage_video.mp4', {
              type: blob.type || 'video/mp4',
            });
            const fKey = `${fallbackFile.name}:${fallbackFile.size}:blob`;
            stageVideoFileRef.current = fallbackFile;
            stageVideoKeyRef.current = fKey;
            await extractStageMusicOnlyTrack(fallbackFile, fKey);
          } catch {
            // ignore
          }
        })();
      }
    },
    [
      handleCancelStageBgmExtract,
      extractStageMusicOnlyTrack,
      startStageBgmAiUpgrade,
      syncVolumeAndCueAudio,
      videoUrl,
      stageTitle,
    ]
  );

  useEffect(() => {
    syncVolumeAndCueAudio(currentTimeRef.current);
  }, [stageBgmUrl, videoVocalMode, syncVolumeAndCueAudio]);

  const placeMediaItemOnVideoTrack = useCallback(
    (mediaOrId: string | ImportedMediaItem, dropTimeSec = 0) => {
      const item =
        typeof mediaOrId === 'string'
          ? importedVideosRef.current.find((m) => m.id === mediaOrId)
          : mediaOrId;
      if (!item) return;

      stopPlayback();
      handleCancelStageBgmExtract();

      const snapStart = dropTimeSec < 0.25 ? 0 : Number(dropTimeSec.toFixed(2));
      const clipDur = item.duration > 0 ? Number(item.duration.toFixed(2)) : 30;
      const newClip: TimelineVideoClip = {
        id: `vclip_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        mediaId: item.id,
        name: item.name,
        url: item.url,
        file: item.file,
        fileKey: item.fileKey,
        sourceDuration: clipDur,
        timelineStart: snapStart,
        inPoint: 0,
        clipDuration: clipDur,
        width: item.width,
        height: item.height,
      };

      stageVideoFileRef.current = item.file;
      stageVideoKeyRef.current = item.fileKey;
      const cachedBgm = stageBgmCacheRef.current.get(item.fileKey) || null;
      setStageBgmUrl(cachedBgm);
      stageBgmUrlRef.current = cachedBgm;
      setStageBgmError(null);

      if (audioRef.current) audioRef.current.pause();
      setAudioUrl(null);
      setVideoClip(newClip);
      videoClipRef.current = newClip;
      setVideoUrl(item.url);
      setAspectRatio('fill');
      setCurrentTime(snapStart);
      currentTimeRef.current = snapStart;
      setStageTitle(item.name);
      setStageHint(
        videoVocalModeRef.current === 'remove_vocal'
          ? 'Remove vocal សកម្ម — កំពុងបិទសំឡេងមនុស្ស ទុកតែសំឡេងភ្លេង...'
          : 'បានដាក់វីដេអូចូល Video Track — អាចអូសផ្លាស់ទី ឬពង្រីក/បង្រួមប្រវែងបាន។'
      );
      if (videoVocalModeRef.current === 'remove_vocal' && origVolumeRef.current <= 0) {
        setOrigVolume(0.85);
        origVolumeRef.current = 0.85;
      }

      const maxCueEnd = cuesRef.current.reduce((m, c) => Math.max(m, c.end), 0);
      setTotalDuration(Math.max(10, Math.ceil(snapStart + clipDur), Math.ceil(maxCueEnd)));

      void (async () => {
        let decoded: AudioBuffer | null = null;
        try {
          if (item.file.size <= 220 * 1024 * 1024) {
            const buf = await item.file.arrayBuffer();
            const AudioCtx =
              window.AudioContext ||
              (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            const ctx = new AudioCtx();
            try {
              decoded = await ctx.decodeAudioData(buf);
            } finally {
              await ctx.close().catch(() => {});
            }
            if (decoded && stageVideoKeyRef.current === item.fileKey) {
              sourceAudioBufferRef.current = decoded;
              setHasSourceAudioBuffer(true);
            }
          }
        } catch {
          // Video may have no audio track or unsupported browser codec
        }
        if (
          videoVocalModeRef.current === 'remove_vocal' &&
          stageVideoKeyRef.current === item.fileKey &&
          (!cachedBgm || !stageBgmAiReadySetRef.current.has(item.fileKey))
        ) {
          void extractStageMusicOnlyTrack(item.file, item.fileKey, decoded);
        }
      })();
    },
    [stopPlayback, handleCancelStageBgmExtract, extractStageMusicOnlyTrack]
  );

  const registerVideoFilesToMediaBin = useCallback(
    (fileList: FileList, autoPlaceAtSec?: number) => {
      const batchCandidates: File[] = [];
      let addedVideoCount = 0;

      for (const file of Array.from(fileList)) {
        const lower = file.name.toLowerCase();
        const isVideoFile =
          file.type.startsWith('video/') ||
          lower.endsWith('.mp4') ||
          lower.endsWith('.webm') ||
          lower.endsWith('.mov') ||
          lower.endsWith('.m4v') ||
          lower.endsWith('.mkv') ||
          lower.endsWith('.avi');

        if (isVideoFile) {
          addedVideoCount++;
          const fKey = `${file.name}:${file.size}:${file.lastModified}`;
          const existing = importedVideosRef.current.find((m) => m.fileKey === fKey);
          if (existing) {
            if (autoPlaceAtSec !== undefined && addedVideoCount === 1) {
              placeMediaItemOnVideoTrack(existing, autoPlaceAtSec);
            }
            continue;
          }

          const url = URL.createObjectURL(file);
          const mediaId = `media_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const initialItem: ImportedMediaItem = {
            id: mediaId,
            file,
            fileKey: fKey,
            name: file.name,
            url,
            duration: 0,
            width: 0,
            height: 0,
            createdAt: Date.now(),
          };
          importedVideosRef.current = [...importedVideosRef.current, initialItem];
          setImportedVideos(importedVideosRef.current);

          const shouldAutoPlaceThis = autoPlaceAtSec !== undefined && addedVideoCount === 1;
          if (shouldAutoPlaceThis) {
            placeMediaItemOnVideoTrack(initialItem, autoPlaceAtSec);
          }

          const probe = document.createElement('video');
          probe.src = url;
          probe.onloadedmetadata = () => {
            const dur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 30;
            const w = probe.videoWidth || 0;
            const h = probe.videoHeight || 0;
            importedVideosRef.current = importedVideosRef.current.map((m) =>
              m.id === mediaId ? { ...m, duration: dur, width: w, height: h } : m
            );
            setImportedVideos(importedVideosRef.current);
            setProjectAssets((prev) => [
              ...prev.filter((a) => a.name !== file.name),
              { id: mediaId, name: file.name, kind: 'video', url, duration: dur },
            ]);
            setVideoClip((prev) => {
              if (!prev || prev.mediaId !== mediaId) return prev;
              const nextClipDur =
                prev.inPoint === 0 && prev.sourceDuration === 30 && prev.clipDuration === 30
                  ? Number(dur.toFixed(2))
                  : Math.min(prev.clipDuration, Math.max(0.5, dur - prev.inPoint));
              const updated: TimelineVideoClip = {
                ...prev,
                sourceDuration: dur,
                clipDuration: nextClipDur,
                width: w,
                height: h,
              };
              videoClipRef.current = updated;
              const maxCueEnd = cuesRef.current.reduce((m, c) => Math.max(m, c.end), 0);
              setTotalDuration((td) =>
                Math.max(10, td, Math.ceil(updated.timelineStart + updated.clipDuration), Math.ceil(maxCueEnd))
              );
              return updated;
            });
          };
        } else if (
          file.type.startsWith('audio/') ||
          lower.endsWith('.mp3') ||
          lower.endsWith('.wav') ||
          lower.endsWith('.m4a') ||
          lower.endsWith('.ogg') ||
          lower.endsWith('.srt')
        ) {
          batchCandidates.push(file);
        }
      }

      if (addedVideoCount > 0 && autoPlaceAtSec === undefined) {
        setStageHint(
          `បានបញ្ចូល ${addedVideoCount} វីដេអូទៅក្នុង Import Media — ចាប់ទាញដាក់លើ Video Track ដោយខ្លួនឯង។`
        );
      }

      if (batchCandidates.length > 0) {
        const dt = new DataTransfer();
        batchCandidates.forEach((f) => dt.items.add(f));
        addFilesToBatch(dt.files);
      }
    },
    [placeMediaItemOnVideoTrack]
  );

  const handleMediaImport = (fileList: FileList) => {
    registerVideoFilesToMediaBin(fileList, undefined);
  };

  const handleDropFilesToVideoTrack = useCallback(
    (fileList: FileList, dropTimeSec: number) => {
      registerVideoFilesToMediaBin(fileList, dropTimeSec);
    },
    [registerVideoFilesToMediaBin]
  );

  const handleUpdateVideoClipTiming = useCallback(
    (timelineStart: number, inPoint: number, clipDuration: number) => {
      const prev = videoClipRef.current;
      if (!prev) return;
      const clampedStart = Math.max(0, Number(timelineStart.toFixed(2)));
      const clampedIn = Math.max(0, Math.min(prev.sourceDuration - 0.5, Number(inPoint.toFixed(2))));
      const clampedDur = Math.max(
        0.5,
        Math.min(prev.sourceDuration - clampedIn, Number(clipDuration.toFixed(2)))
      );
      const updated: TimelineVideoClip = {
        ...prev,
        timelineStart: clampedStart,
        inPoint: clampedIn,
        clipDuration: clampedDur,
      };
      videoClipRef.current = updated;
      setVideoClip(updated);

      const maxCueEnd = cuesRef.current.reduce((m, c) => Math.max(m, c.end), 0);
      setTotalDuration((td) =>
        Math.max(10, Math.ceil(updated.timelineStart + updated.clipDuration), Math.ceil(maxCueEnd), td)
      );

      const nowTime = currentTimeRef.current;
      if (videoRef.current) {
        if (nowTime >= clampedStart && nowTime < clampedStart + clampedDur) {
          const srcAt = clampedIn + (nowTime - clampedStart);
          videoRef.current.currentTime = srcAt;
          if (bgmAudioRef.current && stageBgmUrlRef.current) {
            bgmAudioRef.current.currentTime = srcAt;
          }
        } else if (!videoRef.current.paused) {
          videoRef.current.pause();
          if (bgmAudioRef.current && !bgmAudioRef.current.paused) bgmAudioRef.current.pause();
        }
      }
      syncVolumeAndCueAudio(nowTime);
    },
    [syncVolumeAndCueAudio]
  );

  const handleRemoveVideoClip = useCallback(() => {
    stopPlayback();
    handleCancelStageBgmExtract();
    if (videoRef.current) {
      videoRef.current.pause();
    }
    if (bgmAudioRef.current) {
      bgmAudioRef.current.pause();
    }
    setVideoClip(null);
    videoClipRef.current = null;
    setVideoUrl(null);
    setStageBgmUrl(null);
    stageBgmUrlRef.current = null;
    stageVideoFileRef.current = null;
    stageVideoKeyRef.current = '';
    setStageTitle('');
    setStageHint('បានដកវីដេអូចេញពី Video Track — ចាប់ទាញវីដេអូពី Import Media មកដាក់វិញបានគ្រប់ពេល។');
  }, [stopPlayback, handleCancelStageBgmExtract]);

  const handleRemoveImportedMedia = useCallback(
    (mediaId: string) => {
      const target = importedVideosRef.current.find((m) => m.id === mediaId);
      if (videoClipRef.current?.mediaId === mediaId) {
        handleRemoveVideoClip();
      }
      importedVideosRef.current = importedVideosRef.current.filter((m) => m.id !== mediaId);
      setImportedVideos(importedVideosRef.current);
      if (target) {
        setProjectAssets((prev) => prev.filter((a) => a.id !== mediaId && a.name !== target.name));
        URL.revokeObjectURL(target.url);
      }
    },
    [handleRemoveVideoClip]
  );

  // =========================================================================
  // CRUD & TIMELINE EDITING HANDLERS
  // =========================================================================
  const handleLoadDemo = () => {
    stopPlayback();
    void clearCueAudioBlobs();
    setVideoClip(null);
    videoClipRef.current = null;
    setVideoUrl(null);
    setAudioUrl(null);
    setStageTitle('The Moonlit Sword — Episode 1');
    setStageHint('Demo story loaded. Use your imported voices in Voice Vault or Subtitles.');
    setCues(DEMO_CUES);
    setCheckedCueIds([]);
    setTotalDuration(28);
    setCurrentTime(0);
    setSelectedType('cue');
    setSelectedId('cue_1');
  };

  const handleDeleteCharacter = (charId: string) => {
    const remaining = charactersRef.current.filter((c) => c.id !== charId);
    if (remaining.length === 0) return;

    const doomed = charactersRef.current.find((c) => c.id === charId);
    if (doomed?.customSampleUrl) URL.revokeObjectURL(doomed.customSampleUrl);
    void deleteAudioBlob(`char:${charId}`);

    const fallbackId = remaining[0].id;
    setCharacters(remaining);
    setCues((prev) =>
      prev.map((c) => {
        if (c.characterId !== charId) return c;
        if (c.voiceSource === 'ai') {
          dubSyncEngineRef.current.clearBuffer(c.id);
          void deleteAudioBlob(`cue:${c.id}`);
          if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
          return {
            ...c,
            characterId: fallbackId,
            audioUrl: null,
            audioDuration: undefined,
            dubStatus: 'pending',
          };
        }
        return { ...c, characterId: fallbackId };
      })
    );

    if (selectedType === 'character' && selectedId === charId) {
      setSelectedId(fallbackId);
    }
    if (activeVoiceCharIdRef.current === charId) {
      setActiveVoiceCharId(fallbackId);
    }
  };

  const handleAddCharacter = (template?: CharacterTemplate) => {
    const idx = characters.length + 1;
    const isFemale = template ? template.gender === 'female' : idx % 2 === 1;
    let uniqueTemplateName = template?.name || '';
    if (template) {
      const existingSame = characters.filter(
        (c) => c.name === template.name || c.name.startsWith(`${template.name} `)
      ).length;
      if (existingSame > 0) {
        uniqueTemplateName = `${template.name} ${existingSame + 1}`;
      }
    }
    const newChar: Character = template
      ? {
          id: `char_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          charCode: template.charCode,
          name: uniqueTemplateName,
          gender: template.gender,
          ageGroup: template.ageGroup,
          color: template.color,
          voiceName: '',
          emotion: template.emotion,
          pitchShift: 0,
          stylePrompt: '',
          customSampleUrl: null,
          cloningMode: false,
        }
      : {
          id: `char_${Date.now()}`,
          charCode: `V${idx}`,
          name: isFemale ? `សំឡេងស្រីទី ${idx}` : `សំឡេងប្រុសទី ${idx}`,
          gender: isFemale ? 'female' : 'male',
          ageGroup: 'adult',
          color: isFemale ? '#f472b6' : '#60a5fa',
          voiceName: '',
          emotion: STORY_EMOTIONS[0].value,
          pitchShift: 0,
          stylePrompt: '',
          customSampleUrl: null,
          cloningMode: false,
        };
    setCharacters((prev) => [...prev, newChar]);
    setSelectedType('character');
    setSelectedId(newChar.id);
    setActiveVoiceCharId(newChar.id);
  };

  const triggerInlineEditCue = useCallback((cueId: string) => {
    setFocusEditCueId(cueId);
    setFocusEditTrigger((n) => n + 1);
  }, []);

  const handleAddCue = () => {
    const lastEnd = cues.length ? cues[cues.length - 1].end : 0;
    const activeChar =
      charactersRef.current.find((c) => c.id === activeVoiceCharIdRef.current) ||
      charactersRef.current[0] ||
      DEFAULT_CHARACTERS[0];
    const roleGender: VoiceGender = activeChar.gender || 'male';
    const roleAgeGroup: AgeGroup = activeChar.ageGroup || 'adult';
    const roleLabel = getKhmerVoiceRoleLabel(roleGender, roleAgeGroup);
    const newCue: SubtitleCue = {
      id: `cue_${Date.now()}`,
      start: Number((lastEnd + 0.3).toFixed(2)),
      end: Number((lastEnd + 4.3).toFixed(2)),
      characterId: activeChar.id,
      detectedGender: roleGender,
      detectedAgeGroup: roleAgeGroup,
      detectedRoleLabel: roleLabel,
      sourceVaultClipId: activeChar.vaultClipId ?? null,
      zhText: '',
      kmText: 'បញ្ចូលអត្ថបទភាសាខ្មែរ...',
      emotion: '',
      voiceSource: 'ai',
      dubStatus: 'pending',
      audioUrl: null,
    };
    const nextCues = [...cuesRef.current, newCue];
    cuesRef.current = nextCues;
    setCues(nextCues);
    setTotalDuration((prev) => Math.max(prev, Math.ceil(newCue.end + 2)));
    setSelectedType('cue');
    setSelectedId(newCue.id);
    if (voxLayout === 'drawer' || voxLayout === 'full') {
      handleChangeVoxLayout('hidden');
    }
    setDrawerTab('closed');
    triggerInlineEditCue(newCue.id);
  };

  const handleDeleteSelectedOrChecked = () => {
    const toDelete =
      checkedCueIds.length > 0
        ? new Set(checkedCueIds)
        : selectedCue
          ? new Set([selectedCue.id])
          : new Set<string>();
    if (toDelete.size === 0) return;

    toDelete.forEach((id) => {
      dubSyncEngineRef.current.clearBuffer(id);
      void deleteAudioBlob(`cue:${id}`);
    });

    const remaining = cues.filter((c) => !toDelete.has(c.id));
    setCues(remaining);
    setCheckedCueIds([]);
    if (selectedId && toDelete.has(selectedId)) {
      setSelectedType(remaining.length > 0 ? 'cue' : null);
      setSelectedId(remaining[0]?.id || null);
    }
  };

  const handleSplitAtPlayhead = () => {
    const target =
      cues.find((c) => currentTime > c.start + 0.2 && currentTime < c.end - 0.2) || selectedCue;
    if (!target) return;
    const splitPoint =
      currentTime > target.start + 0.2 && currentTime < target.end - 0.2
        ? Number(currentTime.toFixed(2))
        : Number(((target.start + target.end) / 2).toFixed(2));
    if (splitPoint <= target.start + 0.15 || splitPoint >= target.end - 0.15) return;

    const firstHalf: SubtitleCue = {
      ...target,
      end: splitPoint,
      audioUrl: null,
      audioDuration: undefined,
      dubStatus: 'pending',
    };
    const secondHalf: SubtitleCue = {
      ...target,
      id: `cue_${Date.now()}_split`,
      start: splitPoint,
      audioUrl: null,
      audioDuration: undefined,
      dubStatus: 'pending',
    };
    dubSyncEngineRef.current.clearBuffer(target.id);
    void deleteAudioBlob(`cue:${target.id}`);

    setCues((prev) => prev.flatMap((c) => (c.id === target.id ? [firstHalf, secondHalf] : [c])));
    setSelectedType('cue');
    setSelectedId(secondHalf.id);
  };

  const handleSnapSync = () => {
    if (!sourceAudioBufferRef.current) return;
    setCues((prev) => snapCuesToSpeechEnvelope(prev, sourceAudioBufferRef.current!));
  };

  const handleFitAllAudioExact = async () => {
    const readyCues = cuesRef.current.filter((c) => Boolean(c.audioUrl));
    if (readyCues.length === 0) return;
    const ctx = await dubSyncEngineRef.current.ensureResumedContext();
    let adjustedCount = 0;
    const updates = new Map<string, { url: string; duration: number }>();

    for (const cue of readyCues) {
      const slotDur = Math.max(0.35, cue.end - cue.start);
      const rawBuf = await dubSyncEngineRef.current.ensureRawBufferForCue(cue);
      if (!rawBuf) continue;
      if (Math.abs(rawBuf.duration - slotDur) <= 0.08) continue;
      const fitted = fitAudioBufferToSubtitleSlot(ctx, rawBuf, slotDur);
      if (Math.abs(fitted.duration - rawBuf.duration) <= 0.03) {
        URL.revokeObjectURL(fitted.blobUrl);
        continue;
      }
      dubSyncEngineRef.current.setCachedBuffer(cue.id, fitted.buffer);
      void fetch(fitted.blobUrl)
        .then((r) => r.blob())
        .then((b) => saveAudioBlob(`cue:${cue.id}`, b))
        .catch(() => {});
      updates.set(cue.id, { url: fitted.blobUrl, duration: fitted.duration });
      adjustedCount += 1;
    }

    if (updates.size > 0) {
      cuesRef.current = cuesRef.current.map((c) => {
        const u = updates.get(c.id);
        return u ? { ...c, audioUrl: u.url, audioDuration: u.duration } : c;
      });
      setCues((prev) =>
        prev.map((c) => {
          const u = updates.get(c.id);
          if (!u) return c;
          if (c.audioUrl && c.audioUrl !== u.url) {
            URL.revokeObjectURL(c.audioUrl);
          }
          return { ...c, audioUrl: u.url, audioDuration: u.duration };
        })
      );
    }
    setDubAllStatus(
      adjustedCount > 0
        ? `បានតម្រឹមសំឡេងត្រូវឃ្លា 1:1 (${adjustedCount} ឃ្លា)`
        : 'សំឡេងទាំងអស់ត្រូវឃ្លា 1:1 រួចហើយ'
    );
    window.setTimeout(() => {
      if (!isDubbingAllRef.current) {
        setDubAllStatus('បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា');
      }
    }, 2800);
  };

  const handleUpdateCueTiming = useCallback((cueId: string, newStart: number, newEnd: number) => {
    const safeStart = Math.max(0, Number(newStart.toFixed(2)));
    const safeEnd = Math.max(safeStart + 0.25, Number(newEnd.toFixed(2)));
    setCues((prev) =>
      prev.map((c) => (c.id === cueId ? { ...c, start: safeStart, end: safeEnd } : c))
    );
    setTotalDuration((prev) => Math.max(prev, Math.ceil(safeEnd + 2)));
  }, []);

  const toggleCheckCue = (cueId: string) => {
    setCheckedCueIds((prev) =>
      prev.includes(cueId) ? prev.filter((id) => id !== cueId) : [...prev, cueId]
    );
  };

  const toggleCheckAll = () => {
    setCheckedCueIds((prev) =>
      prev.length === cues.length ? [] : cues.map((c) => c.id)
    );
  };

  const measureBlobDurationSec = useCallback(async (blob: Blob): Promise<number> => {
    try {
      const ctx = dubSyncEngineRef.current.ensureContext();
      const arr = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      return Number(decoded.duration.toFixed(2));
    } catch {
      return 0;
    }
  }, []);

  const persistNewVaultClip = useCallback(
    async (categoryId: VoxVoiceCategoryId, blob: Blob, rawTitle: string) => {
      const durationSec = await measureBlobDurationSec(blob);
      const id = `vault_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const cleanTitle = rawTitle.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || 'Voice Clip';
      await saveVaultAudioBlob(id, blob);
      const audioUrl = URL.createObjectURL(blob);
      const nextClip: VoxVaultClip = {
        id,
        categoryId,
        title: cleanTitle,
        durationSec,
        createdAt: Date.now(),
        audioUrl,
        mimeType: blob.type || 'audio/wav',
      };
      setVaultClips((prev) => [nextClip, ...prev]);
      vaultClipsRef.current = [nextClip, ...vaultClipsRef.current];
      return nextClip;
    },
    [measureBlobDurationSec]
  );

  const handleAddVaultClips = useCallback(
    async (categoryId: VoxVoiceCategoryId, files: File[]) => {
      setVoiceError(null);
      for (const file of files) {
        try {
          await persistNewVaultClip(categoryId, file, file.name);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to store audio clip';
          setVoiceError(msg);
        }
      }
    },
    [persistNewVaultClip]
  );

  const handleRecordVaultClip = useCallback(
    async (categoryId: VoxVoiceCategoryId, blob: Blob, title: string) => {
      setVoiceError(null);
      try {
        await persistNewVaultClip(categoryId, blob, title);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to save recorded clip';
        setVoiceError(msg);
      }
    },
    [persistNewVaultClip]
  );

  const handleExtractCueToVault = useCallback(
    async (categoryId: VoxVoiceCategoryId, cue: SubtitleCue) => {
      const sourceBuf = sourceAudioBufferRef.current;
      if (!sourceBuf) {
        setVoiceError('សូមផ្ទុកឯកសារវីដេអូ ឬ MP3 ជាមុនសិន ដើម្បីកាត់សំឡេងរក្សាទុក។');
        return;
      }
      setVoiceError(null);
      try {
        const start = Math.max(0, Math.min(sourceBuf.duration - 0.5, cue.start));
        const end = Math.min(sourceBuf.duration, Math.max(start + 1.0, cue.end), start + 12);
        const wavB64 = await encodeAudioSliceToWavBase64(sourceBuf, start, end);
        const bin = atob(wavB64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const wavBlob = new Blob([bytes], { type: 'audio/wav' });
        const cueIdx = cuesRef.current.findIndex((c) => c.id === cue.id);
        const snippet = (cue.kmText || cue.zhText || '').trim().slice(0, 24);
        const label = snippet
          ? `Line #${cueIdx >= 0 ? cueIdx + 1 : 1} · ${snippet}`
          : `Video Line #${cueIdx >= 0 ? cueIdx + 1 : 1}`;
        await persistNewVaultClip(categoryId, wavBlob, label);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to extract clip from video';
        setVoiceError(msg);
      }
    },
    [persistNewVaultClip]
  );

  const handlePlayVaultClip = useCallback(
    async (clip: VoxVaultClip) => {
      if (playingVaultClipId === clip.id) {
        stopAllVoicePlayback();
        return;
      }
      setVoiceError(null);
      stopAllVoicePlayback();
      const myToken = playbackTokenRef.current;
      setPlayingVaultClipId(clip.id);
      try {
        const ctx = await dubSyncEngineRef.current.ensureResumedContext();
        let blob = await loadVaultAudioBlob(clip.id);
        if (!blob && clip.audioUrl) {
          const resp = await fetch(clip.audioUrl);
          blob = await resp.blob();
        }
        if (!blob) {
          throw new Error('Audio clip data not found in local storage.');
        }
        const arrBuf = await blob.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        const clearPreview = normalizeVoiceBufferClarity(ctx, decoded, 0.165);
        if (playbackTokenRef.current !== myToken) return;
        await dubSyncEngineRef.current.playBufferAndWait(clearPreview, 1.0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to play audio clip';
        setVoiceError(msg);
      } finally {
        if (playbackTokenRef.current === myToken) {
          setPlayingVaultClipId((curr) => (curr === clip.id ? null : curr));
        }
      }
    },
    [playingVaultClipId, stopAllVoicePlayback]
  );

  const handleRenameVaultClip = useCallback((clipId: string, nextTitle: string) => {
    const clean = nextTitle.trim();
    if (!clean) return;
    setVaultClips((prev) =>
      prev.map((clip) => (clip.id === clipId ? { ...clip, title: clean } : clip))
    );
  }, []);

  const handleDeleteVaultClip = useCallback(
    (clipId: string) => {
      if (playingVaultClipId === clipId) {
        dubSyncEngineRef.current.stopActive();
        setPlayingVaultClipId(null);
      }
      void deleteVaultAudioBlob(clipId);
      setVaultClips((prev) => {
        const target = prev.find((c) => c.id === clipId);
        if (target?.audioUrl) URL.revokeObjectURL(target.audioUrl);
        return prev.filter((c) => c.id !== clipId);
      });
    },
    [playingVaultClipId]
  );

  const handleApplyVaultClipToCharacter = useCallback(
    async (clip: VoxVaultClip, charId?: string) => {
      const targetId = charId || activeVoiceCharIdRef.current || charactersRef.current[0]?.id;
      if (!targetId) return;
      let blob = await loadVaultAudioBlob(clip.id);
      if (!blob && clip.audioUrl) {
        const resp = await fetch(clip.audioUrl);
        blob = await resp.blob();
      }
      if (!blob) {
        setVoiceError('Saved clip audio could not be loaded.');
        return;
      }
      const catMeta = VOX_VOICE_CATEGORIES.find((c) => c.id === clip.categoryId);
      if (catMeta) {
        handleUpdateCharacter(targetId, {
          gender: catMeta.defaultGender,
          ageGroup: catMeta.defaultAgeGroup,
          pitchShift: 0,
          voiceName: '',
          vaultClipId: clip.id,
        });
      }
      setVoxActiveTab('clone');
      await handleAttachCharacterSample(targetId, blob, clip.title, {
        vaultClipId: clip.id,
      });
    },
    [handleAttachCharacterSample, handleUpdateCharacter]
  );

  const resolveOrCreateCharacterForCategory = useCallback(
    (categoryId: VoxVoiceCategoryId, clip?: VoxVaultClip): Character => {
      const meta = VOX_VOICE_CATEGORIES.find((c) => c.id === categoryId) || VOX_VOICE_CATEGORIES[0];
      const list = charactersRef.current;

      if (clip) {
        const byClip = list.find((c) => c.vaultClipId === clip.id);
        if (byClip) return byClip;

        const vaultCount = list.filter((c) => Boolean(c.vaultClipId)).length + 1;
        const newVaultChar: Character = {
          id: `char_vault_${clip.id}`,
          charCode: `V${vaultCount}`,
          name: clip.title || `${meta.khLabel} V${vaultCount}`,
          gender: meta.defaultGender,
          ageGroup: meta.defaultAgeGroup,
          color: meta.accentColor,
          voiceName: '',
          emotion: STORY_EMOTIONS[0].value,
          pitchShift: 0,
          stylePrompt: '',
          customSampleName: clip.title,
          vaultClipId: clip.id,
          cloningMode: true,
          voxNormalize: false,
          voxDenoise: false,
        };
        const updated = [...list, newVaultChar];
        charactersRef.current = updated;
        setCharacters(updated);
        return newVaultChar;
      }

      const matched =
        list.find(
          (c) =>
            !c.vaultClipId &&
            getVaultCategoryForCharacter(c) === categoryId &&
            Boolean(c.customSampleUrl)
        ) || list.find((c) => !c.vaultClipId && getVaultCategoryForCharacter(c) === categoryId);
      if (matched) return matched;

      const newChar: Character = {
        id: `char_${categoryId}_${Date.now()}`,
        charCode: `V${list.length + 1}`,
        name: `${meta.khLabel} (${meta.enLabel})`,
        gender: meta.defaultGender,
        ageGroup: meta.defaultAgeGroup,
        color: meta.accentColor,
        voiceName: '',
        emotion: STORY_EMOTIONS[0].value,
        pitchShift: 0,
        stylePrompt: '',
        customSampleUrl: null,
        cloningMode: false,
      };
      const updated = [...list, newChar];
      charactersRef.current = updated;
      setCharacters(updated);
      return newChar;
    },
    []
  );

  const activateVaultCategoryVoice = useCallback(
    async (categoryId: VoxVoiceCategoryId, specificClip?: VoxVaultClip): Promise<string> => {
      void dubSyncEngineRef.current.ensureResumedContext();
      setActiveVaultCategory(categoryId);

      const candidateClip =
        specificClip ||
        vaultClipsRef.current
          .filter((c) => c.categoryId === categoryId)
          .sort((a, b) => b.createdAt - a.createdAt)[0];

      if (candidateClip) {
        const meta =
          VOX_VOICE_CATEGORIES.find((c) => c.id === candidateClip.categoryId || c.id === categoryId) ||
          VOX_VOICE_CATEGORIES[0];
        const char = resolveOrCreateCharacterForCategory(meta.id, candidateClip);
        setActiveVoiceCharId(char.id);
        activeVoiceCharIdRef.current = char.id;

        try {
          let blob = await loadVaultAudioBlob(candidateClip.id);
          if (!blob && candidateClip.audioUrl) {
            blob = await fetch(candidateClip.audioUrl).then((r) => r.blob());
          }
          if (blob) {
            const ctx = dubSyncEngineRef.current.ensureContext();
            const processed = await processCustomVoiceBlob(ctx, blob, 0, 'adult', true);
            const cleanRefWav = await encodeAudioBufferToCleanWavBase64(processed.buffer, 6, 24000);
            charRefWavCacheRef.current.set(char.id, cleanRefWav);
            charRefWavCacheRef.current.set(`${char.id}:${candidateClip.id}`, cleanRefWav);
            charRefFingerprintCacheRef.current.set(char.id, processed.fingerprint);
            charRefFingerprintCacheRef.current.set(`${char.id}:${candidateClip.id}`, processed.fingerprint);
            void fetch(processed.blobUrl)
              .then((r) => r.blob())
              .then((b) => saveAudioBlob(`char:${char.id}`, b))
              .catch(() => {});

            const nextChars = charactersRef.current.map((c) => {
              if (c.id !== char.id) return c;
              if (c.customSampleUrl && c.customSampleUrl !== processed.blobUrl) {
                URL.revokeObjectURL(c.customSampleUrl);
              }
              return {
                ...c,
                name: candidateClip.title || c.name,
                voiceName: '',
                pitchShift: 0,
                customSampleUrl: processed.blobUrl,
                customSampleName: candidateClip.title,
                vaultClipId: candidateClip.id,
                cloningMode: true,
                vocalFingerprint: processed.fingerprint,
                voxNormalize: false,
                voxDenoise: Boolean(c.voxDenoise),
              };
            });
            charactersRef.current = nextChars;
            setCharacters(nextChars);

            if (!char.referenceTranscript) {
              void fetchJsonSafe<{
                khmerSummary?: string;
                referenceTranscript?: string;
                error?: string;
              }>('/api/analyze-voice', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  b64Data: processed.analysisWavBase64,
                  mimeType: 'audio/wav',
                  characterName: candidateClip.title || char.name,
                  ageGroup: meta.defaultAgeGroup,
                  gender: meta.defaultGender,
                }),
              })
                .then(({ ok: aOk, data: aData }) => {
                  if (!aOk) return;
                  setCharacters((prev) =>
                    prev.map((c) => {
                      if (c.id !== char.id) return c;
                      const transcript =
                        (aData.referenceTranscript || c.referenceTranscript || '').trim() || null;
                      return {
                        ...c,
                        customVoiceProfile: aData.khmerSummary || c.customVoiceProfile,
                        referenceTranscript: transcript,
                        voxUsePromptText: Boolean(transcript && transcript.length >= 3),
                      };
                    })
                  );
                })
                .catch(() => {});
            }
          }
        } catch {
          // Non-fatal; character remains bound cleanly to clip
        }

        return char.id;
      }

      const char = resolveOrCreateCharacterForCategory(categoryId);
      setActiveVoiceCharId(char.id);
      activeVoiceCharIdRef.current = char.id;
      return char.id;
    },
    [resolveOrCreateCharacterForCategory]
  );

  const handleApplyVaultClipToCue = useCallback(
    async (clip: VoxVaultClip, cueId: string) => {
      let blob = await loadVaultAudioBlob(clip.id);
      if (!blob && clip.audioUrl) {
        const resp = await fetch(clip.audioUrl);
        blob = await resp.blob();
      }
      if (!blob) {
        setVoiceError('Saved clip audio could not be loaded.');
        return;
      }
      const lockedCharId = await activateVaultCategoryVoice(clip.categoryId, clip);
      await handleAttachCustomCueAudio(cueId, blob, true, clip.id, lockedCharId);
    },
    [activateVaultCategoryVoice, handleAttachCustomCueAudio]
  );

  const handleSaveCharacterSampleToVault = useCallback(
    async (charId: string, categoryId: VoxVoiceCategoryId) => {
      const char = charactersRef.current.find((c) => c.id === charId);
      if (!char?.customSampleUrl) return;
      setVoiceError(null);
      try {
        let blob = await loadAudioBlob(`char:${charId}`);
        if (!blob && char.customSampleUrl) {
          blob = await fetch(char.customSampleUrl).then((r) => r.blob());
        }
        if (!blob) throw new Error('Character voice sample blob not found.');
        await persistNewVaultClip(
          categoryId,
          blob,
          char.customSampleName || char.name || 'Cloned Sample'
        );
        setActiveVaultCategory(categoryId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to save sample to Voice Vault';
        setVoiceError(msg);
      }
    },
    [persistNewVaultClip]
  );

  const handleSelectVaultCategory = useCallback(
    (categoryId: VoxVoiceCategoryId) => {
      void activateVaultCategoryVoice(categoryId);
    },
    [activateVaultCategoryVoice]
  );

  const handleDirectToSubtitles = useCallback(
    async (categoryId: VoxVoiceCategoryId, specificClip?: VoxVaultClip) => {
      void dubSyncEngineRef.current.ensureResumedContext();
      setVoiceError(null);

      const categoryClip =
        specificClip ||
        vaultClipsRef.current
          .filter((c) => c.categoryId === categoryId)
          .sort((a, b) => b.createdAt - a.createdAt)[0];

      if (!categoryClip) {
        const meta = VOX_VOICE_CATEGORIES.find((m) => m.id === categoryId) || VOX_VOICE_CATEGORIES[0];
        setVoiceError(
          `មិនទាន់មានសំឡេងគំរូនៅក្នុង ${meta.khLabel} (${meta.enLabel}) ទេ — សូមបញ្ចូល Upload Audio ឬ Record ជាមុនសិន។`
        );
        return;
      }

      const charId = await activateVaultCategoryVoice(categoryId, categoryClip);
      const assignedChar = charactersRef.current.find((ch) => ch.id === charId);
      const targetGender: VoiceGender = assignedChar?.gender || 'male';
      const targetAgeGroup: AgeGroup = assignedChar?.ageGroup || 'adult';
      const roleLabel = getKhmerVoiceRoleLabel(targetGender, targetAgeGroup);

      if (voxLayout === 'drawer' || voxLayout === 'full') {
        handleChangeVoxLayout('hidden');
      }
      setDrawerTab('closed');

      const allCues = cuesRef.current;
      const checkedValidIds = checkedCueIdsRef.current.filter((id) =>
        allCues.some((c) => c.id === id)
      );

      let targetCueIds: string[] = [];

      if (checkedValidIds.length > 0) {
        // Priority 1: User explicitly checked line(s) (e.g., #17) -> assign & speak those exact lines
        targetCueIds = checkedValidIds;
      } else if (!specificClip) {
        // Priority 2: Category-level Subtitles → button with no checked lines -> assign all lines matching this exact gender
        const roleMatched = allCues.filter((c) => {
          if (c.detectedGender) return c.detectedGender === targetGender;
          const ch = charactersRef.current.find((x) => x.id === c.characterId);
          return ch?.gender === targetGender;
        });
        if (roleMatched.length > 0) {
          // Prefer generating lines that don't yet have ready audio from this exact voice clip,
          // or regenerate all matching lines if user clicked again while all already exist.
          const pendingMatched = roleMatched.filter(
            (c) => !(c.audioUrl && c.dubStatus === 'ready' && c.sourceVaultClipId === categoryClip.id)
          );
          targetCueIds = (pendingMatched.length > 0 ? pendingMatched : roleMatched).map((c) => c.id);
        } else {
          const fallbackCueId =
            selectedType === 'cue' && selectedId && allCues.some((c) => c.id === selectedId)
              ? selectedId
              : allCues[0]?.id || null;
          if (fallbackCueId) targetCueIds = [fallbackCueId];
        }
      } else {
        // Priority 3: Specific clip card Subtitles → button with no checked lines -> target selected cue
        const singleId =
          selectedType === 'cue' && selectedId && allCues.some((c) => c.id === selectedId)
            ? selectedId
            : allCues[0]?.id || null;
        if (singleId) targetCueIds = [singleId];
      }

      if (targetCueIds.length === 0) {
        const newCue: SubtitleCue = {
          id: `cue_${Date.now()}`,
          start: 0,
          end: 4.0,
          characterId: charId,
          detectedGender: targetGender,
          detectedAgeGroup: targetAgeGroup,
          detectedRoleLabel: roleLabel,
          sourceVaultClipId: categoryClip.id,
          zhText: '',
          kmText: '',
          emotion: '',
          voiceSource: 'ai',
          dubStatus: 'pending',
          audioUrl: null,
        };
        cuesRef.current = [newCue];
        setCues([newCue]);
        setTotalDuration((prev) => Math.max(prev, Math.ceil(newCue.end + 2)));
        setSelectedType('cue');
        setSelectedId(newCue.id);
        triggerInlineEditCue(newCue.id);
        return;
      }

      const targetIdSet = new Set(targetCueIds);
      for (const id of targetCueIds) {
        dubSyncEngineRef.current.clearBuffer(id);
        void deleteAudioBlob(`cue:${id}`);
      }

      const nextCues = cuesRef.current.map((c) => {
        if (!targetIdSet.has(c.id)) return c;
        if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
        return {
          ...c,
          characterId: charId,
          detectedGender: targetGender,
          detectedAgeGroup: targetAgeGroup,
          detectedRoleLabel: roleLabel,
          sourceVaultClipId: categoryClip.id,
          audioUrl: null,
          audioDuration: undefined,
          voiceSource: 'ai' as const,
          dubStatus: 'pending' as const,
        };
      });
      cuesRef.current = nextCues;
      setCues(nextCues);

      const primaryCueId = targetCueIds[0];
      setSelectedType('cue');
      setSelectedId(primaryCueId);

      // Immediately synthesize & drop audio straight into the bottom Timeline Generated Audio track!
      const speakableIds = targetCueIds.filter((id) => {
        const c = cuesRef.current.find((x) => x.id === id);
        if (!c) return false;
        const txt = getCueSpeakText(c);
        return Boolean(txt && txt !== 'បញ្ចូលអត្ថបទភាសាខ្មែរ...');
      });

      if (speakableIds.length > 0) {
        void handleDubAllLines(charId, speakableIds, true);
      } else {
        triggerInlineEditCue(primaryCueId);
      }
    },
    [
      activateVaultCategoryVoice,
      handleChangeVoxLayout,
      handleDubAllLines,
      selectedId,
      selectedType,
      triggerInlineEditCue,
      voxLayout,
    ]
  );

  const handleSetImportedVoiceToSubtitles = useCallback(
    async (selectionKey: string) => {
      void dubSyncEngineRef.current.ensureResumedContext();
      setVoiceError(null);
      if (!selectionKey) {
        setDrawerTab('voxcpm');
        return;
      }

      if (selectionKey.startsWith('vault:')) {
        const clipId = selectionKey.slice(6);
        const clip = vaultClipsRef.current.find((v) => v.id === clipId);
        if (clip) {
          await handleDirectToSubtitles(clip.categoryId, clip);
          return;
        }
      }

      const charId = selectionKey.startsWith('char:') ? selectionKey.slice(5) : selectionKey;
      const targetChar = charactersRef.current.find((c) => c.id === charId);
      if (!targetChar) return;
      const roleLabel = getKhmerVoiceRoleLabel(targetChar.gender, targetChar.ageGroup);

      if (voxLayout !== 'hidden') {
        handleChangeVoxLayout('hidden');
      }
      setActiveVoiceCharId(targetChar.id);
      activeVoiceCharIdRef.current = targetChar.id;

      // Strictly 1-click = 1-cue: assign ONLY the single selected cue
      let targetCueId: string | null =
        selectedType === 'cue' &&
        selectedId &&
        cuesRef.current.some((c) => c.id === selectedId)
          ? selectedId
          : cuesRef.current[0]?.id || null;

      if (!targetCueId) {
        const starterCue: SubtitleCue = {
          id: `cue_${Date.now()}`,
          start: 0,
          end: 4.0,
          characterId: targetChar.id,
          detectedGender: targetChar.gender,
          detectedAgeGroup: targetChar.ageGroup,
          detectedRoleLabel: roleLabel,
          sourceVaultClipId: targetChar.vaultClipId ?? null,
          zhText: '',
          kmText: '',
          emotion: '',
          voiceSource: 'ai',
          dubStatus: 'pending',
          audioUrl: null,
        };
        cuesRef.current = [starterCue];
        setCues([starterCue]);
        setTotalDuration((prev) => Math.max(prev, 6));
        setSelectedType('cue');
        setSelectedId(starterCue.id);
        targetCueId = starterCue.id;
      } else {
        dubSyncEngineRef.current.clearBuffer(targetCueId);
        void deleteAudioBlob(`cue:${targetCueId}`);
        const nextCues = cuesRef.current.map((c) => {
          if (c.id !== targetCueId) return c;
          if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
          return {
            ...c,
            characterId: targetChar.id,
            detectedGender: targetChar.gender,
            detectedAgeGroup: targetChar.ageGroup,
            detectedRoleLabel: roleLabel,
            sourceVaultClipId: targetChar.vaultClipId ?? null,
            audioUrl: null,
            audioDuration: undefined,
            voiceSource: 'ai' as const,
            dubStatus: 'pending' as const,
          };
        });
        cuesRef.current = nextCues;
        setCues(nextCues);
        setSelectedType('cue');
        setSelectedId(targetCueId);
      }

      const firstBoundCue = cuesRef.current.find((c) => c.id === targetCueId);
      if (!firstBoundCue || !getCueSpeakText(firstBoundCue)) {
        triggerInlineEditCue(targetCueId);
      }
    },
    [
      handleChangeVoxLayout,
      handleDirectToSubtitles,
      selectedId,
      selectedType,
      triggerInlineEditCue,
      voxLayout,
    ]
  );

  const handleQuickImportVoiceToSubtitles = useCallback(
    async (file: File, gender: VoiceGender) => {
      void dubSyncEngineRef.current.ensureResumedContext();
      const catId: VoxVoiceCategoryId = gender === 'female' ? 'female' : 'male';
      const title = file.name.replace(/\.[^.]+$/, '') || (gender === 'female' ? 'សំឡេងស្រី' : 'សំឡេងប្រុស');
      const saved = await persistNewVaultClip(catId, file, title);
      if (saved) {
        await handleDirectToSubtitles(catId, saved);
      }
    },
    [handleDirectToSubtitles, persistNewVaultClip]
  );

  const handleJumpToMinute = useCallback(
    (timeInput: string) => {
      const trimmed = timeInput.trim().toLowerCase();
      if (!trimmed) return;
      let sec = 0;
      if (trimmed.endsWith('s')) {
        const secs = Number(trimmed.slice(0, -1));
        if (!Number.isFinite(secs)) return;
        sec = secs;
      } else if (trimmed.endsWith('m') || /^\d+(\.\d+)?$/.test(trimmed)) {
        const mins = Number(trimmed.replace(/m$/, ''));
        if (!Number.isFinite(mins)) return;
        sec = mins * 60;
      } else {
        const parsed = parseFlexibleTimeToSeconds(trimmed);
        if (parsed === null || !Number.isFinite(parsed)) return;
        sec = parsed;
      }
      const maxDur = Math.max(
        totalDurationRef.current,
        cuesRef.current.reduce((m, c) => Math.max(m, c.end), 0),
        1
      );
      const clampedSec = Math.max(0, Math.min(maxDur, sec));
      handleScrub(clampedSec);

      const list = cuesRef.current;
      if (list.length > 0) {
        const match =
          list.find((c) => clampedSec >= c.start && clampedSec <= c.end) ||
          list.reduce((best, curr) =>
            Math.abs(curr.start - clampedSec) < Math.abs(best.start - clampedSec) ? curr : best
          );
        if (match) {
          setSelectedType('cue');
          setSelectedId(match.id);
        }
      }
    },
    [handleScrub]
  );

  const handleChangePlaybackRate = useCallback(
    (rate: number) => {
      const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1.0;
      setPlaybackRate(safeRate);
      playbackRateRef.current = safeRate;
      if (videoRef.current) videoRef.current.playbackRate = safeRate;
      if (audioRef.current) audioRef.current.playbackRate = safeRate;
      if (bgmAudioRef.current) bgmAudioRef.current.playbackRate = safeRate;
      if (isPlayingRef.current) {
        dubSyncEngineRef.current.stopActive();
        syncVolumeAndCueAudio(currentTimeRef.current);
      }
    },
    [syncVolumeAndCueAudio]
  );

  const handleToggleKeepNormalVoiceSpeed = useCallback(
    (next: boolean) => {
      setKeepNormalVoiceSpeed(next);
      keepNormalVoiceSpeedRef.current = next;
      if (isPlayingRef.current) {
        dubSyncEngineRef.current.stopActive();
        syncVolumeAndCueAudio(currentTimeRef.current);
      }
    },
    [syncVolumeAndCueAudio]
  );

  const handleWalkToNextSubtitle = useCallback(() => {
    const sorted = [...cuesRef.current].sort((a, b) => a.start - b.start);
    if (sorted.length === 0) return;
    const now = currentTimeRef.current;
    const nextCue = sorted.find((c) => c.start > now + 0.08) || sorted[0];
    setSelectedType('cue');
    setSelectedId(nextCue.id);
    handleScrub(nextCue.start);
  }, [handleScrub]);

  const handleSubtitleCueTextEntered = useCallback(
    async (cueId: string, kmText: string) => {
      dubSyncEngineRef.current.clearBuffer(cueId);
      void deleteAudioBlob(`cue:${cueId}`);

      const existing = cuesRef.current.find((c) => c.id === cueId);
      if (!existing) return;

      const updatedCue: SubtitleCue = {
        ...existing,
        kmText,
        audioUrl: null,
        audioDuration: undefined,
        voiceSource: 'ai',
        dubStatus: 'pending',
      };

      cuesRef.current = cuesRef.current.map((c) => {
        if (c.id !== cueId) return c;
        if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
        return updatedCue;
      });
      setCues(cuesRef.current);
    },
    []
  );

  const handleAssignCharacterToSingleCue = useCallback((cueId: string, characterId: string) => {
    void dubSyncEngineRef.current.ensureResumedContext();
    dubSyncEngineRef.current.clearBuffer(cueId);
    void deleteAudioBlob(`cue:${cueId}`);
    const assignedChar = charactersRef.current.find((ch) => ch.id === characterId);
    const roleLabel = assignedChar
      ? getKhmerVoiceRoleLabel(assignedChar.gender, assignedChar.ageGroup)
      : undefined;
    const nextCues = cuesRef.current.map((c) => {
      if (c.id !== cueId) return c;
      if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
      return {
        ...c,
        characterId,
        detectedGender: assignedChar?.gender ?? c.detectedGender,
        detectedAgeGroup: assignedChar?.ageGroup ?? c.detectedAgeGroup,
        detectedRoleLabel: roleLabel ?? c.detectedRoleLabel,
        sourceVaultClipId: assignedChar?.vaultClipId ?? null,
        audioUrl: null,
        audioDuration: undefined,
        voiceSource: 'ai' as const,
        dubStatus: 'pending' as const,
      };
    });
    cuesRef.current = nextCues;
    setCues(nextCues);
    setSelectedType('cue');
    setSelectedId(cueId);
  }, []);

  // Switch strictly ONE subtitle line's gender/age role (e.g. ប្រុស ↔ ស្រី)
  // and lock its character + voice sample strictly to the matching gender.
  const handleSwitchCueRole = useCallback(
    (cueId: string, nextGender: VoiceGender, nextAgeGroup: AgeGroup = 'adult') => {
      void dubSyncEngineRef.current.ensureResumedContext();
      dubSyncEngineRef.current.clearBuffer(cueId);
      void deleteAudioBlob(`cue:${cueId}`);

      const roleLabel = getKhmerVoiceRoleLabel(nextGender, nextAgeGroup);
      const list = charactersRef.current;

      // 1. Prefer a voiced character matching BOTH gender and age role
      let matchedChar =
        list.find(
          (c) =>
            Boolean(c.customSampleUrl || c.vaultClipId || c.cloningMode) &&
            doesCharacterMatchVoiceRole(c, nextGender, nextAgeGroup)
        ) ||
        // 2. Fallback to any voiced character matching the exact gender
        list.find(
          (c) =>
            Boolean(c.customSampleUrl || c.vaultClipId || c.cloningMode) &&
            c.gender === nextGender
        );

      // 3. Otherwise look in Voice Vault for an exact-role or same-gender voice clip
      if (!matchedChar) {
        const sortedVault = [...vaultClipsRef.current].sort((a, b) => b.createdAt - a.createdAt);
        const vaultClip =
          sortedVault.find((clip) =>
            doesVaultCategoryMatchVoiceRole(clip.categoryId, nextGender, nextAgeGroup)
          ) ||
          sortedVault.find((clip) => {
            const clipGender: VoiceGender =
              clip.categoryId === 'female' || clip.categoryId === 'elder_female'
                ? 'female'
                : 'male';
            return clipGender === nextGender;
          });

        if (vaultClip) {
          const existingForVault = list.find(
            (c) => c.vaultClipId === vaultClip.id && c.gender === nextGender
          );
          if (existingForVault) {
            matchedChar = existingForVault;
          } else {
            const meta =
              VOX_VOICE_CATEGORIES.find((m) => m.id === vaultClip.categoryId) ||
              VOX_VOICE_CATEGORIES[0];
            const vaultCount = list.filter((c) => Boolean(c.vaultClipId)).length + 1;
            const newVaultChar: Character = {
              id: `char_vault_${vaultClip.id}_${nextGender}`,
              charCode: `${nextGender === 'female' ? 'F' : 'M'}${vaultCount}`,
              name: vaultClip.title || roleLabel,
              gender: nextGender,
              ageGroup: nextAgeGroup,
              color: meta.accentColor,
              voiceName: '',
              emotion: STORY_EMOTIONS[0].value,
              pitchShift: 0,
              stylePrompt: '',
              customSampleUrl: vaultClip.audioUrl,
              customSampleName: vaultClip.title,
              vaultClipId: vaultClip.id,
              cloningMode: true,
              voxNormalize: false,
              voxDenoise: false,
            };
            charactersRef.current = [...list, newVaultChar];
            setCharacters(charactersRef.current);
            matchedChar = newVaultChar;
          }
        }
      }

      // 4. Otherwise reuse/create an unvoiced character strictly matching this exact gender + age
      if (!matchedChar) {
        matchedChar =
          list.find(
            (c) => doesCharacterMatchVoiceRole(c, nextGender, nextAgeGroup) && c.ageGroup === nextAgeGroup
          ) || list.find((c) => c.gender === nextGender);
      }

      if (!matchedChar) {
        const nextIdx = list.length + 1;
        const newRoleChar: Character = {
          id: `char_role_${nextGender}_${nextAgeGroup}_${Date.now()}`,
          charCode: `${nextGender === 'female' ? 'F' : 'M'}${nextIdx}`,
          name: roleLabel,
          gender: nextGender,
          ageGroup: nextAgeGroup,
          color: nextGender === 'female' ? '#ec4899' : '#38bdf8',
          voiceName: '',
          emotion: STORY_EMOTIONS[0].value,
          pitchShift: 0,
          stylePrompt: '',
          customSampleUrl: null,
          cloningMode: false,
        };
        charactersRef.current = [...list, newRoleChar];
        setCharacters(charactersRef.current);
        matchedChar = newRoleChar;
      }

      const assignedId = matchedChar.id;
      const assignedVaultId = matchedChar.vaultClipId ?? null;
      const nextCues = cuesRef.current.map((c) => {
        if (c.id !== cueId) return c;
        if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
        return {
          ...c,
          characterId: assignedId,
          detectedGender: nextGender,
          detectedAgeGroup: nextAgeGroup,
          detectedRoleLabel: roleLabel,
          sourceVaultClipId: assignedVaultId,
          audioUrl: null,
          audioDuration: undefined,
          voiceSource: 'ai' as const,
          dubStatus: 'pending' as const,
        };
      });
      cuesRef.current = nextCues;
      setCues(nextCues);
      setSelectedType('cue');
      setSelectedId(cueId);
    },
    []
  );

  const activeVoxChar =
    characters.find((c) => c.id === activeVoiceCharId) ||
    selectedCharacter ||
    characters[0] ||
    null;

  const renderVoxCpmPanel = (forcedLayout?: VoxCpmLayoutPlacement) => (
    <VoxCpmPanel
      layout={forcedLayout ?? voxLayout}
      panelSize={voxPanelSize}
      voiceEngine={voiceEngine}
      activeTab={voxActiveTab}
      activeVaultCategory={activeVaultCategory}
      vaultClips={vaultClips}
      playingVaultClipId={playingVaultClipId}
      characters={characters}
      cues={cues}
      selectedCue={selectedCue}
      selectedCueIndex={selectedCue ? cues.findIndex((c) => c.id === selectedCue.id) : -1}
      checkedCueIds={checkedCueIds}
      activeCharacter={activeVoxChar}
      hasSourceAudioBuffer={hasSourceAudioBuffer}
      isDubbingAll={isDubbingAll}
      dubAllStatus={dubAllStatus}
      isAnalyzingVoice={isAnalyzingVoice}
      testingCharId={testingCharId}
      voiceError={voiceError}
      onChangeLayout={handleChangeVoxLayout}
      onChangePanelSize={setVoxPanelSize}
      onChangeVoiceEngine={() => {
        setVoiceEngine('voxcpm2');
        voiceEngineRef.current = 'voxcpm2';
      }}
      onChangeActiveTab={setVoxActiveTab}
      onSelectVaultCategory={handleSelectVaultCategory}
      onDirectToSubtitles={handleDirectToSubtitles}
      onAddVaultClips={handleAddVaultClips}
      onRecordVaultClip={handleRecordVaultClip}
      onExtractCueToVault={handleExtractCueToVault}
      onPlayVaultClip={handlePlayVaultClip}
      onRenameVaultClip={handleRenameVaultClip}
      onDeleteVaultClip={handleDeleteVaultClip}
      onApplyVaultClipToCharacter={handleApplyVaultClipToCharacter}
      onApplyVaultClipToCue={handleApplyVaultClipToCue}
      onSaveCharacterSampleToVault={handleSaveCharacterSampleToVault}
      onSelectCharacter={(cid) => {
        setActiveVoiceCharId(cid);
        activeVoiceCharIdRef.current = cid;
        setSelectedType('character');
        setSelectedId(cid);
      }}
      onAddCharacter={() => handleAddCharacter()}
      onUpdateCharacter={handleUpdateCharacter}
      onUpdateCueVoiceEffect={handleUpdateCueVoiceEffect}
      onPreviewCueVoiceEffect={(cueId, eff) => {
        void handlePreviewCueVoiceEffect(cueId, eff);
      }}
      onAssignCharacterToCue={handleAssignCharacterToSingleCue}
      onAttachSampleToCharacter={async (cid, file, label) => {
        await handleAttachCharacterSample(cid, file, label);
      }}
      onClearCharacterSample={handleClearCharacterSample}
      onPlayCharacterSample={handlePlayCharacterSample}
      onExtractSampleFromCue={async (cue, cid) => {
        await handleExtractSampleFromCue(cue, cid);
      }}
      onRunVoxCpmAsr={handleRunVoxCpmAsr}
      onCloneDubSingleCue={handleCloneDubSingleCue}
      onCloneDubCheckedCues={async (cid) => {
        if (checkedCueIdsRef.current.length === 0) return;
        await handleDubAllLines(cid, checkedCueIdsRef.current, true);
      }}
      onCloneDubCharacterLines={async (cid) => {
        const ownIds = cuesRef.current
          .filter((c) => c.characterId === cid)
          .map((c) => c.id);
        if (ownIds.length > 0) {
          await handleDubAllLines(cid, ownIds, true);
        }
      }}
      onCloneDubAllSubtitles={async () => {
        await handleDubAllLines(undefined, undefined, true);
      }}
      onStopDubbing={() => {
        dubAbortRef.current = true;
      }}
      onDismissVoiceError={() => setVoiceError(null)}
      onClose={() => handleChangeVoxLayout('hidden')}
    />
  );

  return (
    <div className="flex flex-col h-screen bg-[#090d14] text-zinc-100 select-none overflow-hidden">
      {/* Hidden Global Media File Input */}
      <input
        ref={mediaInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,.srt,.mp3,.mp4,.mov,.webm,.mkv,.m4v,.wav,.m4a,.ogg"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            handleMediaImport(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* ==================== TOP STUDIO HEADER BAR (COLLAPSIBLE / HIDDEN BY DEFAULT) ==================== */}
      {!isTopHeaderHidden && (
      <header className="h-12 bg-[#0b1019] border-b border-[#1c2433] px-4 flex items-center justify-between gap-4 shrink-0 relative z-30">
        {/* Left Brand */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-cyan-400 to-teal-500 flex items-center justify-center text-slate-950 shadow-[0_0_14px_rgba(34,211,238,0.3)]">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="text-sm font-bold tracking-wide text-white whitespace-nowrap">
            KHMERDUB STUDIO
          </span>
          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-[10px] font-bold text-cyan-300 tracking-wider">
            PRO
          </span>
        </div>

        {/* Right Studio Controls Cluster */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleLoadDemo}
            className="px-3 py-1.5 rounded-md bg-[#121825] hover:bg-[#192235] border border-[#222c40] text-xs text-zinc-200 cursor-pointer whitespace-nowrap"
          >
            Demo Story
          </button>

          <button
            type="button"
            onClick={() => setImportMediaOpen(true)}
            className="px-3 py-1.5 rounded-md bg-[#121825] hover:bg-[#192235] border border-[#222c40] text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5 text-cyan-400" />
            <span>Import Media</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                videoVocalMode === 'remove_vocal'
                  ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
                  : 'bg-cyan-500/15 text-cyan-200 border border-cyan-400/30'
              }`}
            >
              {videoVocalMode === 'remove_vocal' ? 'Remove vocal' : 'Keep vocal'}
            </span>
          </button>

          <div
            title={stageTitle || 'No Media Loaded'}
            className={`hidden md:flex items-center px-3 py-1.5 rounded-md bg-[#101622] border border-[#1e2738] text-xs max-w-[200px] truncate ${
              stageTitle ? 'text-zinc-300' : 'text-zinc-500'
            }`}
          >
            {stageTitle || 'No Media Loaded'}
          </div>

          <button
            type="button"
            onClick={() =>
              setDrawerTab((d) => (d === 'vocal_remover' ? 'closed' : 'vocal_remover'))
            }
            title="Vocal Remover — បញ្ចូលវីដេអូ សំអាតភ្លេង ទុកតែសំឡេងមនុស្ស ហើយបញ្ជូនទៅ Batch អូតូ"
            className={`px-3 py-1.5 rounded-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${
              drawerTab === 'vocal_remover'
                ? 'bg-violet-500/20 border-violet-400/70 text-violet-200'
                : isVocalRemoving
                ? 'bg-violet-500/15 border-violet-400/50 text-violet-200'
                : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-200'
            }`}
          >
            <AudioLines
              className={`w-3.5 h-3.5 text-violet-400 ${isVocalRemoving ? 'animate-pulse' : ''}`}
            />
            <span>
              {isVocalRemoving ? `Vocal ${vocalProgressPercent}%` : 'Vocal Remover'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setDrawerTab((d) => (d === 'voices' ? 'closed' : 'voices'))}
            className={`px-3 py-1.5 rounded-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
              drawerTab === 'voices'
                ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-300'
                : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-200'
            }`}
          >
            <Mic className="w-3.5 h-3.5 text-emerald-400" />
            <span>Voices</span>
          </button>

          <button
            type="button"
            onClick={() => setOpenVoiceChangerTrigger((n) => n + 1)}
            title="បើករបារ Voice Changer លើតារាង Subtitle"
            className="px-3 py-1.5 rounded-md border border-violet-500/45 bg-[#1b152c] hover:bg-violet-500/25 text-violet-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-violet-300" />
            <span>Voice Changer</span>
          </button>

          {/* VoxCPM2 Voice Studio & Layout Placement Controls */}
          <div className="relative flex items-center">
            <button
              type="button"
              onClick={handleToggleVoxPanel}
              title="Toggle VoxCPM2 Voice Clone Studio"
              className={`px-2.5 py-1.5 rounded-l-md border text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                voxLayout !== 'hidden'
                  ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-200'
                  : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-200'
              }`}
            >
              <Globe className="w-3.5 h-3.5 text-cyan-400" />
              <span>VoxCPM2</span>
            </button>
            <button
              type="button"
              aria-label="Choose VoxCPM2 Layout Placement"
              title="Choose where to place VoxCPM2 Studio in AppTool layout"
              onClick={() => {
                setShowVoxLayoutMenu((v) => !v);
                setShowSettingsPopover(false);
              }}
              className={`px-1.5 py-1.5 rounded-r-md border border-l-0 text-xs flex items-center gap-1 cursor-pointer ${
                showVoxLayoutMenu || voxLayout !== 'hidden'
                  ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-200'
                  : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-300'
              }`}
            >
              {voxLayout === 'left-stage' ? (
                <PanelLeft className="w-3.5 h-3.5" />
              ) : voxLayout === 'bottom-dock' ? (
                <PanelBottom className="w-3.5 h-3.5" />
              ) : (
                <PanelRight className="w-3.5 h-3.5" />
              )}
            </button>

            {showVoxLayoutMenu && (
              <div className="absolute right-0 top-10 w-64 p-2.5 rounded-xl bg-[#111724] border border-[#27334d] shadow-2xl space-y-2 z-50 text-xs">
                <div className="flex items-center justify-between px-1">
                  <span className="font-semibold text-zinc-100">VoxCPM2 Placement</span>
                  <button
                    type="button"
                    onClick={() => setShowVoxLayoutMenu(false)}
                    className="text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-1">
                  {VOXCPM_LAYOUT_OPTIONS.map((opt) => {
                    const active = voxLayout === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleChangeVoxLayout(opt.id)}
                        className={`w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] flex items-center justify-between cursor-pointer transition-colors ${
                          active
                            ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-200 font-semibold'
                            : 'bg-[#0b1019] hover:bg-[#172033] border border-[#1d2638] text-zinc-200'
                        }`}
                      >
                        <span>{opt.title.replace('Place VoxCPM2 Studio ', '').replace('Open VoxCPM2 Studio ', '').replace('Dock VoxCPM2 Studio ', '').replace('Expand VoxCPM2 Studio ', '')}</span>
                        <span className="text-[10px] text-zinc-400">{opt.label}</span>
                      </button>
                    );
                  })}
                  {voxLayout !== 'hidden' && (
                    <button
                      type="button"
                      onClick={() => handleChangeVoxLayout('hidden')}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] bg-[#1a1218] hover:bg-[#2a1822] border border-rose-500/30 text-rose-300 cursor-pointer"
                    >
                      Hide VoxCPM2 Panel
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            aria-label="Audio & Sync Settings"
            onClick={() => {
              setShowSettingsPopover((s) => !s);
              setShowVoxLayoutMenu(false);
            }}
            className={`p-1.5 rounded-md border cursor-pointer ${
              showSettingsPopover
                ? 'bg-cyan-500/15 border-cyan-400/60 text-cyan-300'
                : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-300'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              const next = true;
              setToolFitScreen(next);
              setToolFitScreenEnabled(next);
              const resized = applyToolFitScreen(true);
              if (
                !resized &&
                !isDesktopToolWindow() &&
                typeof document !== 'undefined' &&
                document.documentElement.requestFullscreen &&
                !document.fullscreenElement
              ) {
                void document.documentElement.requestFullscreen().catch(() => {});
              } else if (!resized && typeof document !== 'undefined' && document.fullscreenElement) {
                void document.exitFullscreen().catch(() => {});
              }
            }}
            title="រក្សាទំហំ Tool ស្មើនឹងអេក្រង់កុំព្យូទ័រ (Fit Full Screen)"
            className={`px-2 py-1.5 rounded-md border text-[11px] font-km font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap ${
              toolFitScreen
                ? 'bg-cyan-500/15 border-cyan-500/45 text-cyan-200 hover:bg-cyan-500/25'
                : 'bg-[#121825] hover:bg-[#192235] border-[#222c40] text-zinc-300'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5 text-cyan-400" />
            <span>ពេញអេក្រង់</span>
          </button>

          <button
            type="button"
            onClick={() => setDesktopToolOpen(true)}
            title="ទាញយក Tool ប្រើប្រាស់លើកុំព្យូទ័រ (Download PC Desktop App)"
            className="px-2.5 py-1.5 rounded-md bg-[#121825] hover:bg-[#192235] border border-cyan-500/35 text-cyan-200 hover:text-cyan-100 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Laptop className="w-3.5 h-3.5 text-cyan-400" />
            <span className="font-km">ទាញយក Tool</span>
          </button>

          <button
            type="button"
            onClick={() => setIsTopHeaderHidden(true)}
            title="លាក់ផ្ទាំងខាងលើដើម្បីបង្ហាញអក្សរឲ្យធំ (Hide Top Bar)"
            className="px-2 py-1.5 rounded-md bg-[#121825] hover:bg-[#192235] border border-[#222c40] text-[11px] font-km text-zinc-300 hover:text-cyan-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <ChevronUp className="w-3.5 h-3.5" />
            <span>លាក់</span>
          </button>
        </div>

        {/* Audio & Sync Settings Popover */}
        {showSettingsPopover && (
          <div className="absolute right-4 top-13 w-72 p-3.5 rounded-xl bg-[#111724] border border-[#27334d] shadow-2xl space-y-3 z-50 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-100">Sync &amp; Audio Mixer</span>
              <button
                type="button"
                onClick={() => setShowSettingsPopover(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-400">Sync Offset</span>
                <span className="font-mono-tabular text-cyan-300">
                  {syncOffsetMs >= 0 ? `+${syncOffsetMs}` : syncOffsetMs}ms
                </span>
              </div>
              <input
                type="range"
                min={-500}
                max={500}
                step={25}
                value={syncOffsetMs}
                onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-zinc-400">Original Audio / BGM</span>
                <span className="font-mono-tabular text-zinc-200">
                  {Math.round(origVolume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={origVolume}
                onChange={(e) => setOrigVolume(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[#1e273a]">
              <span className="text-[11px] text-zinc-400">Loaded Assets ({projectAssets.length})</span>
              <button
                type="button"
                onClick={() => {
                  setSyncOffsetMs(0);
                  setShowSettingsPopover(false);
                }}
                className="text-[11px] text-cyan-300 hover:underline cursor-pointer"
              >
                Reset Offset
              </button>
            </div>
          </div>
        )}
      </header>
      )}

      {/* ==================== UPPER WORKSPACE (LEFT STAGE + SUBTITLE TABLE + VOXCPM2 PLACEMENTS) ==================== */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
        {voxLayout === 'full' ? (
          <div className="flex-1 min-h-0 flex flex-col">
            {renderVoxCpmPanel()}
          </div>
        ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* LEFT COLUMN: ENLARGED RESIZABLE VIDEO STAGE OR VOXCPM2 */}
        {!isTableExpanded && voxLayout === 'left-stage' && leftStageSubTab === 'voxcpm' ? (
          <>
            <section
              style={{ width: `${panelSizes.videoStageWidth}px` }}
              className="min-w-[260px] max-w-[76%] bg-[#0c1018] flex flex-col shrink-0 min-h-0"
            >
              <div className="h-9 px-2.5 bg-[#0e131d] border-b border-[#1c2433] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#090d14] border border-[#1d2638]">
                  <button
                    type="button"
                    onClick={() => setLeftStageSubTab('video')}
                    className="px-2 py-0.5 rounded text-[10.5px] font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
                  >
                    Video Stage
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeftStageSubTab('voxcpm')}
                    className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-cyan-500 text-slate-950 cursor-pointer"
                  >
                    VoxCPM2
                  </button>
                </div>
                <span className="text-[10.5px] text-zinc-400 truncate">Left Slot</span>
              </div>
              <div className="flex-1 min-h-0 flex flex-col">
                {renderVoxCpmPanel()}
              </div>
            </section>
            <ResizeHandle
              direction="horizontal"
              onDragDelta={(dx) =>
                updatePanelSize(
                  'videoStageWidth',
                  dx,
                  260,
                  Math.max(420, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 240)
                )
              }
              onReset={() => resetPanelSize('videoStageWidth')}
              title="ទាញឆ្វេង/ស្ដាំ កែទំហំផ្ទាំងវីដេអូ"
            />
          </>
        ) : !isTableExpanded && (
        <>
        <section
          style={
            isVideoFullscreen
              ? undefined
              : { width: `${panelSizes.videoStageWidth}px` }
          }
          className={
            isVideoFullscreen
              ? 'fixed inset-0 z-50 bg-black flex flex-col min-h-0'
              : 'min-w-[260px] max-w-[76%] bg-[#0c1018] flex flex-col shrink-0 min-h-0'
          }
        >
          {voxLayout === 'left-stage' && !isVideoFullscreen && (
            <div className="h-9 px-2.5 bg-[#0e131d] border-b border-[#1c2433] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#090d14] border border-[#1d2638]">
                <button
                  type="button"
                  onClick={() => setLeftStageSubTab('video')}
                  className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-cyan-500 text-slate-950 cursor-pointer"
                >
                  Video Stage
                </button>
                <button
                  type="button"
                  onClick={() => setLeftStageSubTab('voxcpm')}
                  className="px-2 py-0.5 rounded text-[10.5px] font-medium text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  VoxCPM2
                </button>
              </div>
              <span className="text-[10.5px] text-zinc-400 truncate">Left Slot</span>
            </div>
          )}
          {/* Stage Top Control Bar */}
          <div className="h-9 px-2.5 bg-[#0e131d] border-b border-[#1c2433] flex items-center justify-between gap-1.5 text-[11px] shrink-0 overflow-x-auto">
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setImportMediaOpen(true)}
                title="Import Media — ជ្រើសរើសវីដេអូ និងកំណត់ Remove vocal / Keep vocal"
                className="px-2 py-1 rounded bg-[#141c2b] hover:bg-[#1a2438] border border-[#232f45] text-cyan-300 font-semibold text-[10px] tracking-wider uppercase cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1"
              >
                <FolderOpen className="w-3 h-3" />
                <span>Import Media</span>
              </button>

              {/* Always-visible Video Audio Mode Segmented Switch: Keep vocal | Remove vocal */}
              <div
                role="group"
                aria-label="Video Vocal Mode"
                className="inline-flex items-center p-0.5 rounded-md bg-[#090d14] border border-[#222c40] shrink-0"
              >
                <button
                  type="button"
                  onClick={() => handleChangeVideoVocalMode('keep_vocal')}
                  title="Keep vocal — រក្សាសំឡេងមនុស្ស និងភ្លេងដើមទាំងអស់"
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                    videoVocalMode === 'keep_vocal'
                      ? 'bg-cyan-500 text-slate-950'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Keep vocal
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeVideoVocalMode('remove_vocal')}
                  title="Remove vocal — បិទសំឡេងមនុស្សចោល ទុកតែសំឡេងភ្លេងសុទ្ធ"
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer whitespace-nowrap flex items-center gap-1 transition-colors ${
                    videoVocalMode === 'remove_vocal'
                      ? 'bg-violet-500 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Music className="w-2.5 h-2.5" />
                  <span>
                    {isExtractingStageBgm ? `Remove ${stageBgmPercent}%` : 'Remove vocal'}
                  </span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = origVolume > 0 ? 0 : 0.85;
                  setOrigVolume(next);
                  origVolumeRef.current = next;
                  syncVolumeAndCueAudio(currentTimeRef.current);
                }}
                title={
                  origVolume > 0
                    ? `Audio ON (${Math.round(origVolume * 100)}%) — ចុចដើម្បី Mute`
                    : 'Audio Muted — ចុចដើម្បីបើកសំឡេង'
                }
                className={`p-1 rounded border cursor-pointer shrink-0 ${
                  origVolume > 0
                    ? 'bg-[#141c2b] border-[#25324a] text-cyan-300 hover:text-white'
                    : 'bg-[#121622] border-[#22293b] text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {origVolume > 0 ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setShowVideoSubtitles((v) => !v)}
                title={
                  showVideoSubtitles
                    ? 'បិទផ្ទាំងអក្សរលើវីដេអូ (Hide Subtitle Overlay)'
                    : 'បង្ហាញផ្ទាំងអក្សរលើវីដេអូ (Show Subtitle Overlay)'
                }
                className={`px-2 py-1 rounded text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  showVideoSubtitles
                    ? 'bg-amber-400/20 text-amber-300 border border-amber-400/40'
                    : 'bg-[#141c2b] text-zinc-400 hover:text-zinc-200 border border-[#232f45]'
                }`}
              >
                {showVideoSubtitles ? (
                  <Eye className="w-3 h-3" />
                ) : (
                  <EyeOff className="w-3 h-3" />
                )}
                <span>CC</span>
              </button>
            </div>
          </div>

          {/* Stage Vertical Playback Content: Video Stage + Vertical Transport Stack */}
          <div className="flex-1 flex flex-col min-h-0 bg-black">
            {/* Full-Bleed Video Viewport (fills entire screen/stage, covers black bars, supports drag-and-drop) */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!isStageDragOver) setIsStageDragOver(true);
              }}
              onDragLeave={() => setIsStageDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsStageDragOver(false);
                const mediaId =
                  e.dataTransfer.getData('application/x-khmerdub-media') ||
                  e.dataTransfer.getData('text/plain');
                if (mediaId && importedVideosRef.current.some((m) => m.id === mediaId.trim())) {
                  placeMediaItemOnVideoTrack(mediaId.trim(), 0);
                  return;
                }
                if (e.dataTransfer.files?.length) {
                  handleMediaImport(e.dataTransfer.files);
                  setImportMediaOpen(true);
                }
              }}
              className={`flex-1 flex items-center justify-center overflow-hidden min-h-0 relative ${
                aspectRatio === 'fill' ? 'p-0' : 'p-2 bg-[#080b11]'
              } ${isStageDragOver ? 'ring-2 ring-inset ring-cyan-400 bg-cyan-950/20' : ''}`}
            >
              <div
                style={{
                  transform: `translate(${videoPan.x}px, ${videoPan.y}px) scale(${stageZoom / 100})`,
                }}
                className={`relative bg-black overflow-hidden flex items-center justify-center ${
                  isDraggingVideoPan ? '' : 'transition-transform duration-150'
                } ${
                  aspectRatio === 'fill'
                    ? 'w-full h-full'
                    : aspectRatio === '9/16'
                      ? 'h-full max-h-full aspect-[9/16] rounded-lg border border-[#222b3d]'
                      : aspectRatio === '4/5'
                        ? 'h-full max-h-full aspect-[4/5] rounded-lg border border-[#222b3d]'
                        : 'w-full max-w-full aspect-video rounded-lg border border-[#222b3d]'
                }`}
              >
                {videoUrl ? (
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    muted={videoVocalMode === 'remove_vocal'}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      videoPanDragRef.current = {
                        active: true,
                        moved: false,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        startPanX: videoPan.x,
                        startPanY: videoPan.y,
                      };
                      setIsDraggingVideoPan(true);
                    }}
                    onPointerMove={(e) => {
                      const d = videoPanDragRef.current;
                      if (!d.active) return;
                      const dx = e.clientX - d.startClientX;
                      const dy = e.clientY - d.startClientY;
                      if (!d.moved && Math.hypot(dx, dy) > 5) {
                        d.moved = true;
                      }
                      if (d.moved) {
                        const clamp = (v: number) => Math.max(-420, Math.min(420, Math.round(v)));
                        setVideoPan({
                          x: clamp(d.startPanX + dx),
                          y: clamp(d.startPanY + dy),
                        });
                      }
                    }}
                    onPointerUp={(e) => {
                      const d = videoPanDragRef.current;
                      if (!d.active) return;
                      d.active = false;
                      setIsDraggingVideoPan(false);
                      try {
                        e.currentTarget.releasePointerCapture(e.pointerId);
                      } catch {
                        // ignore
                      }
                      if (d.moved) {
                        videoPanSuppressClickRef.current = true;
                        window.setTimeout(() => {
                          videoPanSuppressClickRef.current = false;
                        }, 80);
                      }
                    }}
                    onPointerCancel={() => {
                      videoPanDragRef.current.active = false;
                      setIsDraggingVideoPan(false);
                    }}
                    onClick={() => {
                      if (videoPanSuppressClickRef.current) {
                        videoPanSuppressClickRef.current = false;
                        return;
                      }
                      if (isPlaying) stopPlayback();
                      else startPlayback();
                    }}
                    onDoubleClick={() => setIsVideoFullscreen((v) => !v)}
                    onLoadedMetadata={(e) => {
                      const vid = e.currentTarget;
                      vid.muted = videoVocalModeRef.current === 'remove_vocal';
                      const clip = videoClipRef.current;
                      if (clip) {
                        if (currentTimeRef.current >= clip.timelineStart && currentTimeRef.current < clip.timelineStart + clip.clipDuration) {
                          vid.currentTime = clip.inPoint + (currentTimeRef.current - clip.timelineStart);
                        }
                      } else if (Number.isFinite(vid.duration) && vid.duration > 0) {
                        setTotalDuration((td) => Math.max(10, td, Math.ceil(vid.duration)));
                      }
                    }}
                    title="ចុចដើម្បី Play/Pause ឬ ចាប់ទាញចុះឡើងដើម្បីកែទីតាំងវីដេអូ"
                    className={`w-full h-full object-cover transition-opacity duration-75 touch-none select-none ${
                      isDraggingVideoPan ? 'cursor-grabbing' : 'cursor-grab'
                    } ${
                      videoClip &&
                      (currentTime < videoClip.timelineStart ||
                        currentTime >= videoClip.timelineStart + videoClip.clipDuration)
                        ? 'opacity-0'
                        : 'opacity-100'
                    }`}
                    playsInline
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setImportMediaOpen(true)}
                    title={`${stageTitle} — ${stageHint}`}
                    aria-label="Video Marker — Import Video or Audio"
                    className="w-full h-full bg-gradient-to-b from-[#131a29] via-[#101622] to-[#0a0e16] flex items-center justify-center relative cursor-pointer group focus:outline-none"
                  >
                    <div className="absolute inset-0 opacity-20 bg-[radial-gradient(circle_at_center,_#06b6d4_0%,_transparent_65%)]" />
                    {/* Clean Video Marker Emblem inside the frame (all cluttering text hidden) */}
                    <div className="relative flex items-center justify-center w-14 h-14 rounded-2xl bg-[#0e1523]/80 border border-cyan-400/25 group-hover:border-cyan-400/60 group-hover:bg-[#131e31] transition-colors">
                      <span className="absolute -top-1 -left-1 w-2 h-2 border-t-2 border-l-2 border-cyan-400/70 rounded-tl-sm" />
                      <span className="absolute -top-1 -right-1 w-2 h-2 border-t-2 border-r-2 border-cyan-400/70 rounded-tr-sm" />
                      <span className="absolute -bottom-1 -left-1 w-2 h-2 border-b-2 border-l-2 border-cyan-400/70 rounded-bl-sm" />
                      <span className="absolute -bottom-1 -right-1 w-2 h-2 border-b-2 border-r-2 border-cyan-400/70 rounded-br-sm" />
                      <Film className="w-6 h-6 text-cyan-400/80 group-hover:text-cyan-300 transition-colors" />
                    </div>
                  </button>
                )}

                {audioUrl && <audio ref={audioRef} src={audioUrl} className="hidden" />}
                <audio
                  ref={bgmAudioRef}
                  src={stageBgmUrl || undefined}
                  preload="auto"
                  onCanPlay={() => {
                    if (videoVocalModeRef.current === 'remove_vocal' && stageBgmUrlRef.current) {
                      syncVolumeAndCueAudio(currentTimeRef.current);
                    }
                  }}
                  className="hidden"
                />

                {/* Subtle Live Music-Only Extraction Progress Indicator */}
                {isExtractingStageBgm && (
                  <div className="absolute top-2 left-2 px-2 py-1 rounded-md bg-violet-950/90 border border-violet-400/50 text-violet-100 text-[10px] font-km flex items-center gap-1.5 pointer-events-none shadow-lg">
                    <span className="w-2 h-2 rounded-full bg-violet-400 animate-ping" />
                    <span>{stageBgmLabel || 'កំពុងបិទសំឡេងមនុស្ស...'} ({stageBgmPercent}%)</span>
                  </div>
                )}

                {/* Subtle Active Video Marker Indicator (top-right corner only when playhead hits a marker) */}
                {activeVideoMarker && (
                  <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-amber-500/90 text-slate-950 font-mono-tabular text-[10px] font-bold flex items-center gap-1 pointer-events-none">
                    <Bookmark className="w-2.5 h-2.5 fill-current" />
                    <span>{formatStageClock(activeVideoMarker.time)}</span>
                  </div>
                )}

                {/* Live Story Subtitle Overlay (hidden by default so video stays unobstructed) */}
                {showVideoSubtitles && activeCue && (
                  <div className="absolute bottom-2 left-2 right-2 flex flex-col items-center text-center pointer-events-none gap-0.5">
                    {showChineseSub && activeCue.zhText && (
                      <div className="px-1.5 py-0.5 rounded bg-black/65 text-zinc-200 text-[10px] leading-tight line-clamp-1">
                        {activeCue.zhText}
                      </div>
                    )}
                    <div className="font-km px-2 py-0.5 rounded bg-black/75 text-[#fde047] font-semibold text-[11px] shadow leading-tight line-clamp-2">
                      {activeCue.kmText || '(No Khmer translation yet)'}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* CapCut-Style Preview Bar Directly Below Video (Full · Zoom · Ratio · Pan Reset | Fullscreen) */}
            <div className="h-8 px-2.5 bg-[#12141a] border-t border-[#1d222d] flex items-center justify-between gap-2 shrink-0 relative z-20">
              <div className="flex items-center gap-2 min-w-0 text-[10.5px] font-mono-tabular">
                <span className="text-zinc-400 truncate">
                  {stageZoom !== 100
                    ? `Zoom ${stageZoom}%`
                    : aspectRatio === 'fill'
                      ? 'Full Fill'
                      : aspectRatio === '9/16'
                        ? 'TikTok 9:16'
                        : aspectRatio === '4/5'
                          ? 'Facebook 4:5'
                          : 'YouTube 16:9'}
                </span>
                {(videoPan.x !== 0 || videoPan.y !== 0) && (
                  <button
                    type="button"
                    onClick={() => setVideoPan({ x: 0, y: 0 })}
                    title="Reset ទីតាំងវីដេអូទៅកណ្ដាលវិញ"
                    className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/40 text-cyan-200 hover:bg-cyan-500/25 text-[10px] flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Move className="w-2.5 h-2.5" />
                    <span>{videoPan.y !== 0 ? `Y:${videoPan.y}` : `X:${videoPan.x}`} · Reset</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0 relative">
                {/* Full button */}
                <button
                  type="button"
                  onClick={() => {
                    setAspectRatio((r) => (r === 'fill' ? '16/9' : 'fill'));
                    setShowRatioMenu(false);
                    setShowZoomPopover(false);
                  }}
                  title="បង្ហាញពេញអេក្រង់វីដេអូ (Full Fill)"
                  className={`px-1.5 py-[1px] rounded-[2px] border text-[10px] font-medium leading-tight cursor-pointer transition-colors ${
                    aspectRatio === 'fill'
                      ? 'border-cyan-400 text-cyan-300 bg-cyan-500/15'
                      : 'border-zinc-400/75 text-zinc-200 hover:border-white hover:text-white'
                  }`}
                >
                  Full
                </button>

                {/* Focus / Zoom button */}
                <div className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      setShowZoomPopover((v) => !v);
                      setShowRatioMenu(false);
                    }}
                    title={`ពង្រីក/បង្រួមវីដេអូ (Zoom ${stageZoom}%)`}
                    className={`p-1 rounded cursor-pointer transition-colors ${
                      stageZoom !== 100 || showZoomPopover
                        ? 'text-cyan-300 bg-cyan-500/15'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    <ScanSearch className="w-3.5 h-3.5" />
                  </button>

                  {showZoomPopover && (
                    <div className="absolute bottom-8 right-0 bg-[#151922] border border-[#2a3346] rounded-md shadow-xl p-1.5 flex items-center gap-1 text-[11px] z-40 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setStageZoom((z) => Math.max(70, z - 10))}
                        className="w-6 h-6 rounded bg-[#1d2330] hover:bg-[#273042] text-zinc-200 cursor-pointer"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => setStageZoom(100)}
                        title="Reset 100%"
                        className="px-1.5 font-mono-tabular text-cyan-300 hover:underline cursor-pointer"
                      >
                        {stageZoom}%
                      </button>
                      <button
                        type="button"
                        onClick={() => setStageZoom((z) => Math.min(200, z + 10))}
                        className="w-6 h-6 rounded bg-[#1d2330] hover:bg-[#273042] text-zinc-200 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  )}
                </div>

                {/* Ratio button */}
                <div className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      setShowRatioMenu((v) => !v);
                      setShowZoomPopover(false);
                    }}
                    title="ជ្រើសរើសខ្នាតវីដេអូ (Aspect Ratio)"
                    className={`px-1.5 py-[1px] rounded-[2px] border text-[10px] font-medium leading-tight cursor-pointer transition-colors ${
                      aspectRatio !== 'fill' || showRatioMenu
                        ? 'border-cyan-400 text-cyan-300 bg-cyan-500/15'
                        : 'border-zinc-400/75 text-zinc-200 hover:border-white hover:text-white'
                    }`}
                  >
                    Ratio
                  </button>

                  {showRatioMenu && (
                    <div className="absolute bottom-8 right-0 w-36 bg-[#151922] border border-[#2a3346] rounded-md shadow-xl p-1 flex flex-col gap-0.5 text-[11px] z-40">
                      <button
                        type="button"
                        onClick={() => {
                          setAspectRatio('fill');
                          setShowRatioMenu(false);
                        }}
                        className={`px-2 py-1 rounded text-left flex items-center justify-between cursor-pointer ${
                          aspectRatio === 'fill'
                            ? 'bg-cyan-500/20 text-cyan-200 font-semibold'
                            : 'text-zinc-300 hover:bg-[#1e2534]'
                        }`}
                      >
                        <span>Original (Full)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAspectRatio('16/9');
                          setShowRatioMenu(false);
                        }}
                        className={`px-2 py-1 rounded text-left flex items-center gap-1.5 cursor-pointer ${
                          aspectRatio === '16/9'
                            ? 'bg-cyan-500/20 text-cyan-200 font-semibold'
                            : 'text-zinc-300 hover:bg-[#1e2534]'
                        }`}
                      >
                        <Monitor className="w-3 h-3" />
                        <span>YouTube (16:9)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAspectRatio('9/16');
                          setShowRatioMenu(false);
                        }}
                        className={`px-2 py-1 rounded text-left flex items-center gap-1.5 cursor-pointer ${
                          aspectRatio === '9/16'
                            ? 'bg-cyan-500/20 text-cyan-200 font-semibold'
                            : 'text-zinc-300 hover:bg-[#1e2534]'
                        }`}
                      >
                        <Smartphone className="w-3 h-3" />
                        <span>TikTok (9:16)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAspectRatio('4/5');
                          setShowRatioMenu(false);
                        }}
                        className={`px-2 py-1 rounded text-left flex items-center gap-1.5 cursor-pointer ${
                          aspectRatio === '4/5'
                            ? 'bg-cyan-500/20 text-cyan-200 font-semibold'
                            : 'text-zinc-300 hover:bg-[#1e2534]'
                        }`}
                      >
                        <Smartphone className="w-3 h-3" />
                        <span>Facebook (4:5)</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Hairline divider */}
                <span className="w-px h-3.5 bg-zinc-700/80 mx-0.5" />

                {/* Fullscreen toggle button */}
                <button
                  type="button"
                  onClick={() => {
                    setIsVideoFullscreen((v) => !v);
                    setShowRatioMenu(false);
                    setShowZoomPopover(false);
                  }}
                  title={isVideoFullscreen ? 'ចេញពី Full Screen (Esc)' : 'ពង្រីកវីដេអូពេញអេក្រង់'}
                  className={`p-1 rounded cursor-pointer transition-colors ${
                    isVideoFullscreen
                      ? 'text-cyan-300 bg-cyan-500/15'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  {isVideoFullscreen ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Visible Vertical Drag Bar to pull video frame up/down in both Normal & Fullscreen */}
            <ResizeHandle
              direction="vertical"
              className="h-2.5 bg-[#151a24] hover:bg-cyan-500/35 border-y border-[#242e42]"
              onDragDelta={(dy) =>
                updatePanelSize('stageControlsHeight', -dy, 56, 360)
              }
              onReset={() => resetPanelSize('stageControlsHeight')}
              title="ចាប់ទាញឡើង/ចុះ ដើម្បីពង្រីក ឬបង្រួមផ្ទាំងវីដេអូ"
            />

            {/* Minimal Centered Play Bar + Collapsible Hidden Tools Popover */}
            <div className="relative shrink-0">
              <div
                style={{ height: `${panelSizes.stageControlsHeight}px` }}
                className="bg-[#0e131d] px-3 py-1.5 flex flex-col justify-center gap-1.5 shrink-0 overflow-hidden"
              >
                {/* Row 1: Compact Seek Bar & Timecode */}
                <div className="flex items-center gap-2 text-[10.5px] font-mono-tabular">
                  <span className="text-cyan-300 font-semibold shrink-0">
                    {formatStageClock(currentTime)}
                  </span>
                  <div className="relative flex-1 flex items-center">
                    {videoMarkers.length > 0 && (
                      <div className="pointer-events-none absolute inset-x-0 -top-1.5 h-2">
                        {videoMarkers.map((marker) => {
                          const pct = Math.min(
                            100,
                            Math.max(0, (marker.time / Math.max(1, totalDuration)) * 100)
                          );
                          const isNear = Math.abs(marker.time - currentTime) <= 0.35;
                          return (
                            <button
                              key={marker.id}
                              type="button"
                              onClick={() => handleScrub(marker.time)}
                              title={`Jump to marker ${formatStageClock(marker.time)}`}
                              style={{ left: `${pct}%` }}
                              className={`pointer-events-auto absolute -translate-x-1/2 top-0 w-1.5 h-2 rounded-sm cursor-pointer transition-transform hover:scale-125 ${
                                isNear ? 'bg-amber-400' : 'bg-cyan-400/75 hover:bg-amber-300'
                              }`}
                            />
                          );
                        })}
                      </div>
                    )}
                    <input
                      type="range"
                      aria-label="Seek timeline"
                      min={0}
                      max={Math.max(1, totalDuration)}
                      step={0.05}
                      value={currentTime}
                      onChange={(e) => handleScrub(Number(e.target.value))}
                      className="w-full"
                    />
                  </div>
                  <span className="text-zinc-400 shrink-0">
                    {formatStageClock(totalDuration)}
                  </span>
                </div>

                {/* Row 2: Centered Play Video Button + Discreet Hidden-Tools Toggle at Corner */}
                <div className="flex items-center justify-between gap-2">
                  <div className="w-8 shrink-0" />

                  <button
                    type="button"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    onClick={() => (isPlaying ? stopPlayback() : startPlayback())}
                    className="h-7 px-5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-[11.5px] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 shadow-[0_0_12px_rgba(6,182,212,0.22)]"
                  >
                    {isPlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    <span>{isPlaying ? 'Pause' : 'Play'}</span>
                  </button>

                  <div className="flex items-center justify-end min-w-8 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowStageToolsPopover((v) => !v)}
                      title={
                        showStageToolsPopover
                          ? 'លាក់ឧបករណ៍បន្ថែម'
                          : 'បើកឧបករណ៍បន្ថែម (Marker · Speed · Voice · ថតវីដេអូ HD)'
                      }
                      aria-expanded={showStageToolsPopover}
                      className={`h-7 px-2 rounded-md border flex items-center gap-1 cursor-pointer transition-colors ${
                        screenRecStatus.state === 'recording' || screenRecStatus.state === 'paused'
                          ? 'bg-rose-500/20 border-rose-500/60 text-rose-200'
                          : screenRecStatus.state === 'processing'
                            ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                            : showStageToolsPopover
                              ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                              : 'bg-[#121825] hover:bg-[#1a2335] border-[#222c40] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {(screenRecStatus.state === 'recording' || screenRecStatus.state === 'paused') && (
                        <>
                          <span
                            className={`w-2 h-2 rounded-full bg-rose-500 ${
                              screenRecStatus.state === 'recording' ? 'animate-pulse' : 'opacity-50'
                            }`}
                          />
                          <span className="font-mono-tabular text-[10px] font-bold">
                            {`${String(Math.floor(screenRecStatus.elapsedSec / 60)).padStart(2, '0')}:${String(Math.floor(screenRecStatus.elapsedSec % 60)).padStart(2, '0')}`}
                          </span>
                        </>
                      )}
                      {screenRecStatus.state === 'processing' && (
                        <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                      )}
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Hidden Floating Tools & Recording Drawer (kept mounted via CSS hidden so recording never drops) */}
              <div
                className={
                  showStageToolsPopover
                    ? 'absolute bottom-full right-2 left-2 mb-2 z-50 rounded-lg bg-[#0c111b]/95 border border-[#24314a] shadow-[0_14px_38px_rgba(0,0,0,0.72)] backdrop-blur-md overflow-hidden'
                    : 'hidden'
                }
              >
                <div className="px-2.5 py-1.5 bg-[#101725] border-b border-[#1d273b] flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-zinc-200 font-km flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3 h-3 text-cyan-400" />
                    <span>ឧបករណ៍បន្ថែម &amp; ថតវីដេអូ HD</span>
                  </span>
                  <button
                    type="button"
                    aria-label="Close stage tools"
                    onClick={() => setShowStageToolsPopover(false)}
                    className="p-0.5 rounded text-zinc-400 hover:text-white hover:bg-[#1b2438] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="p-2.5 flex flex-col gap-2 max-h-[60vh] overflow-y-auto">
                  {/* Hidden Transport / Marker / Speed / Voice Controls */}
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={handleToggleMarkerAtPlayhead}
                      title={
                        activeVideoMarker
                          ? 'Remove video marker at playhead'
                          : 'Insert video marker at playhead'
                      }
                      className={`h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                        activeVideoMarker
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
                          : 'bg-[#141b29] hover:bg-[#1b2438] border-[#232d42] text-zinc-200 hover:text-cyan-300'
                      }`}
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      <span>Marker{videoMarkers.length > 0 ? ` (${videoMarkers.length})` : ''}</span>
                    </button>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <select
                        aria-label="Playback Speed"
                        value={playbackRate}
                        onChange={(e) => handleChangePlaybackRate(Number(e.target.value) || 1.0)}
                        className="h-7 bg-[#141b29] border border-[#232d42] rounded-md px-1.5 text-[11px] font-mono-tabular text-zinc-200 cursor-pointer shrink-0"
                      >
                        <option value={0.75}>0.75x</option>
                        <option value={1}>1x</option>
                        <option value={1.25}>1.25x</option>
                        <option value={1.5}>1.5x</option>
                        <option value={2}>2x</option>
                        <option value={3}>3x</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => handleToggleKeepNormalVoiceSpeed(!keepNormalVoiceSpeed)}
                        title="រក្សាសំឡេងនិយាយនៅល្បឿនធម្មតា 1.0x ទោះបីវីដេអូដើរលឿនក៏ដោយ"
                        className={`h-7 px-2 rounded-md border text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                          keepNormalVoiceSpeed
                            ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                            : 'bg-[#141b29] border-[#232d42] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <span>Normal Voice</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const next = !dubVoiceEnabled;
                          setDubVoiceEnabled(next);
                          dubVoiceEnabledRef.current = next;
                          if (!next) dubSyncEngineRef.current.stopActive();
                        }}
                        className={`h-7 px-2.5 rounded-md text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                          dubVoiceEnabled
                            ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                            : 'bg-[#1a2233] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {dubVoiceEnabled ? (
                          <Volume2 className="w-3.5 h-3.5" />
                        ) : (
                          <VolumeX className="w-3.5 h-3.5" />
                        )}
                        <span>Dub Voice: {dubVoiceEnabled ? 'On' : 'Off'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Video Markers Jump Strip */}
                  {videoMarkers.length > 0 && (
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                      {videoMarkers.map((marker) => {
                        const isNear = Math.abs(marker.time - currentTime) <= 0.35;
                        return (
                          <div
                            key={marker.id}
                            className={`flex items-center rounded border text-[10px] font-mono-tabular shrink-0 ${
                              isNear
                                ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                                : 'bg-[#121825] border-[#222c40] text-zinc-300'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => handleScrub(marker.time)}
                              className="px-1.5 py-0.5 flex items-center gap-1 hover:text-cyan-300 cursor-pointer whitespace-nowrap"
                              title={`Jump to ${formatStageClock(marker.time)}`}
                            >
                              <Bookmark className="w-2.5 h-2.5 text-amber-400" />
                              <span>{formatStageClock(marker.time)}</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove marker at ${formatStageClock(marker.time)}`}
                              onClick={() => handleRemoveVideoMarker(marker.id)}
                              className="pr-1 pl-0.5 py-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Compact Stage & Sync Tools Row */}
                  <div className="pt-1.5 border-t border-[#182030] flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Import Video / Audio (Remove vocal / Keep vocal)"
                        onClick={() => setImportMediaOpen(true)}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-[#1b2438] text-zinc-300 hover:text-cyan-300 flex items-center justify-center cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Show/Hide Original Chinese Subtitles"
                        onClick={() => setShowChineseSub((v) => !v)}
                        className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer ${
                          showChineseSub
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : 'bg-[#121825] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Languages className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Toggle Auto-Duck Original Audio"
                        onClick={() => setAutoDuck((v) => !v)}
                        className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer ${
                          autoDuck
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-[#121825] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Toggle Exact Sync Lock"
                        onClick={() => setExactSyncLock((v) => !v)}
                        className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer ${
                          exactSyncLock
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-[#121825] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Lock className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Split Cue at Playhead"
                        onClick={handleSplitAtPlayhead}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-[#1b2438] text-zinc-300 hover:text-amber-300 flex items-center justify-center cursor-pointer"
                      >
                        <Scissors className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Snap Sync to Speech Envelope"
                        disabled={!hasSourceAudioBuffer || cues.length === 0}
                        onClick={handleSnapSync}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-[#1b2438] disabled:opacity-35 text-zinc-300 hover:text-teal-300 flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="+ Add Line"
                        onClick={handleAddCue}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-[#1b2438] text-zinc-300 hover:text-cyan-300 flex items-center justify-center cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Open VoxCPM2 Voice Studio"
                        onClick={handleToggleVoxPanel}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-[#1b2438] text-zinc-300 hover:text-cyan-300 flex items-center justify-center cursor-pointer"
                      >
                        <Globe className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Delete Selected Cue"
                        onClick={handleDeleteSelectedOrChecked}
                        className="w-7 h-7 rounded bg-[#121825] hover:bg-rose-500/20 text-zinc-300 hover:text-rose-400 flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* HD Screen & Stage Recording Bar */}
                <ScreenRecordBar
                  cues={cues}
                  characters={characters}
                  totalDuration={totalDuration}
                  currentTimeRef={currentTimeRef}
                  stageTitle={stageTitle}
                  aspectRatio={
                    aspectRatio === '16/9'
                      ? '16:9'
                      : aspectRatio === '9/16'
                        ? '9:16'
                        : aspectRatio === '4/5'
                          ? '4:5'
                          : 'fill'
                  }
                  onSelectPlatformRatio={setAspectRatio}
                  videoRef={videoRef}
                  bgmAudioRef={bgmAudioRef}
                  dubEngine={dubSyncEngineRef.current}
                  videoPan={videoPan}
                  stageZoom={stageZoom}
                  showVideoSubtitles={showVideoSubtitles}
                  showChineseSub={showChineseSub}
                  videoVocalMode={videoVocalMode}
                  origVolume={origVolume}
                  dubVoiceEnabled={dubVoiceEnabled}
                  exactSyncLock={exactSyncLock}
                  syncOffsetMs={syncOffsetMs}
                  keepNormalVoiceSpeed={keepNormalVoiceSpeed}
                  onRecordingStateChange={setScreenRecStatus}
                />
              </div>
            </div>
          </div>
        </section>
        {!isVideoFullscreen && (
          <ResizeHandle
            direction="horizontal"
            onDragDelta={(dx) =>
              updatePanelSize(
                'videoStageWidth',
                dx,
                260,
                Math.max(420, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 240)
              )
            }
            onReset={() => resetPanelSize('videoStageWidth')}
            title="ទាញឆ្វេង/ស្ដាំ កែទំហំផ្ទាំងវីដេអូ និងតារាង Subtitle"
          />
        )}
        </>
        )}

        {/* RIGHT: SUBTITLE & DUBBING TABLE */}
        <SubtitleDubTable
          cues={cues}
          characters={characters}
          vaultClips={vaultClips}
          selectedCueId={selectedType === 'cue' ? selectedId : null}
          checkedCueIds={checkedCueIds}
          activeTestCueId={activeTestCueId}
          activeTimelineCueId={activeCue?.id || null}
          activeVoiceCharId={activeVoiceCharId}
          applySelectedCharToAll={false}
          playbackRate={playbackRate}
          keepNormalVoiceSpeed={keepNormalVoiceSpeed}
          isTopHeaderHidden={isTopHeaderHidden}
          showChineseSub={showChineseSub}
          isTableExpanded={isTableExpanded}
          targetLang={targetLang}
          model={model}
          rangeStart={rangeStart}
          rangeEnd={rangeEnd}
          batchFiles={batchFiles}
          isBatchRunning={isBatchRunning}
          progressVisible={progressVisible}
          progressLabel={progressLabel}
          progressPercent={progressPercent}
          elapsedSeconds={elapsedSeconds}
          batchError={batchError}
          voiceError={voiceError}
          onToggleChineseSub={setShowChineseSub}
          onToggleExpandTable={() => setIsTableExpanded((v) => !v)}
          onToggleTopHeaderHidden={() => setIsTopHeaderHidden((v) => !v)}
          onSetImportedVoiceToSubtitles={(key) => void handleSetImportedVoiceToSubtitles(key)}
          onQuickImportVoiceToSubtitles={(file, gender) =>
            void handleQuickImportVoiceToSubtitles(file, gender)
          }
          onJumpToMinute={handleJumpToMinute}
          onChangePlaybackRate={handleChangePlaybackRate}
          onToggleKeepNormalVoiceSpeed={handleToggleKeepNormalVoiceSpeed}
          onWalkToNextSubtitle={handleWalkToNextSubtitle}
          onTargetLangChange={setTargetLang}
          onModelChange={setModel}
          onRangeStartChange={setRangeStart}
          onRangeEndChange={setRangeEnd}
          onAddFilesAndRun={handleAddFilesAndRun}
          onRunBatch={handleRunBatch}
          onRemoveBatchFile={(id) =>
            setBatchFiles((prev) => prev.filter((x) => x.id !== id))
          }
          onSelectCue={(cue) => {
            setSelectedType('cue');
            setSelectedId(cue.id);
            handleScrub(cue.start);
          }}
          onToggleCheckCue={toggleCheckCue}
          onToggleCheckAll={toggleCheckAll}
          onAssignCharacter={handleAssignCharacterToSingleCue}
          onSwitchCueRole={handleSwitchCueRole}
          onUpdateCueText={(cueId, kmText) => {
            void handleSubtitleCueTextEntered(cueId, kmText);
          }}
          onSpeakCue={previewSpeakCue}
          isSpeakingChecked={isSpeakingChecked}
          onSpeakCheckedCues={() => void handleSpeakCheckedCues()}
          onAssignCharacterToChecked={(charId) => handleAssignCharacterToChecked(charId, false)}
          onUpdateCueVoiceEffect={handleUpdateCueVoiceEffect}
          onPreviewCueVoiceEffect={(cueId, eff) => {
            void handlePreviewCueVoiceEffect(cueId, eff);
          }}
          onRegenerateCue={handleRegenerateCue}
          onAddLine={handleAddCue}
          onOpenEditInspector={() => setDrawerTab('inspector')}
          onDeleteSelectedOrChecked={handleDeleteSelectedOrChecked}
          onRetryDubAll={() => handleDubAllLines()}
          onDismissVoiceError={() => setVoiceError(null)}
          onDismissBatchError={() => setBatchError(null)}
          activeVaultCategory={activeVaultCategory}
          focusEditCueId={focusEditCueId}
          focusEditTrigger={focusEditTrigger}
          openVoiceChangerTrigger={openVoiceChangerTrigger}
        />

        {/* SPLIT-RIGHT PLACEMENT: VOXCPM2 SIDE-BY-SIDE PANEL */}
        {voxLayout === 'split-right' && (
          <>
            <ResizeHandle
              direction="horizontal"
              onDragDelta={(dx) => updatePanelSize('voxSplitWidth', -dx, 260, 760)}
              onReset={() => resetPanelSize('voxSplitWidth')}
              title="ទាញឆ្វេង/ស្ដាំ កែទំហំផ្ទាំង VoxCPM2"
            />
            <aside
              style={{ width: `${panelSizes.voxSplitWidth}px` }}
              className="max-w-[60%] bg-[#0b0f17] flex flex-col shrink-0 min-h-0"
            >
              {renderVoxCpmPanel()}
            </aside>
          </>
        )}
        </div>
        )}

        {/* BOTTOM-DOCK PLACEMENT: VOXCPM2 HORIZONTAL WORKSPACE PANEL */}
        {voxLayout === 'bottom-dock' && (
          <>
            <ResizeHandle
              direction="vertical"
              onDragDelta={(dy) => updatePanelSize('voxDockHeight', -dy, 130, 520)}
              onReset={() => resetPanelSize('voxDockHeight')}
              title="ទាញឡើង/ចុះ កែទំហំផ្ទាំង VoxCPM2"
            />
            <section
              style={{ height: `${panelSizes.voxDockHeight}px` }}
              className="bg-[#0b0f17] flex flex-col shrink-0 min-h-0"
            >
              {renderVoxCpmPanel()}
            </section>
          </>
        )}

        {/* ==================== SLIDE-OVER STUDIO DRAWER (RVC CLONE / LINE EDITOR / BATCH / VOXCPM2) ==================== */}
        {drawerTab !== 'closed' && (
          <div className="fixed inset-0 z-40 flex justify-end bg-black/45">
            <div
              className="flex-1"
              onClick={() => {
                setDrawerTab('closed');
                if (voxLayout === 'drawer') setVoxLayout('hidden');
              }}
              aria-hidden="true"
            />
            <ResizeHandle
              direction="horizontal"
              onDragDelta={(dx) => updatePanelSize('drawerWidth', -dx, 320, 860)}
              onReset={() => resetPanelSize('drawerWidth')}
              title="ទាញឆ្វេង/ស្ដាំ កែទំហំ Drawer"
            />
            <aside
              style={{ width: `${panelSizes.drawerWidth}px` }}
              className="max-w-full bg-[#111520] shadow-2xl flex flex-col h-full"
            >
              <div className="h-11 px-3 border-b border-[#1f283b] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1 bg-[#0b0f17] p-1 rounded-lg border border-[#1d2538] overflow-x-auto">
                  <button
                    type="button"
                    onClick={() => setDrawerTab('vocal_remover')}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap flex items-center gap-1 ${
                      drawerTab === 'vocal_remover'
                        ? 'bg-violet-500/25 text-violet-200'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <AudioLines className="w-3 h-3" />
                    <span>Vocal Remover</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('batch')}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      drawerTab === 'batch'
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Batch ({batchFiles.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => handleChangeVoxLayout('drawer')}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      drawerTab === 'voxcpm'
                        ? 'bg-cyan-500/25 text-cyan-200'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    VoxCPM2
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('inspector')}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      drawerTab === 'inspector'
                        ? 'bg-cyan-500/20 text-cyan-300'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Editor
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('voices')}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      drawerTab === 'voices'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Voices
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setDrawerTab('closed');
                    if (voxLayout === 'drawer') setVoxLayout('hidden');
                  }}
                  aria-label="Close drawer"
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-[#1b2234] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div
                className={`flex-1 min-h-0 ${
                  drawerTab === 'voxcpm' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto p-3.5'
                }`}
              >
                {drawerTab === 'voxcpm' && renderVoxCpmPanel('drawer')}
                {drawerTab === 'voices' && (
                  <RvcVoicePanel
                    characters={characters}
                    cues={cues}
                    checkedCueIds={checkedCueIds}
                    selectedType={selectedType}
                    selectedId={selectedId}
                    activeVoiceCharId={activeVoiceCharId}
                    voiceError={voiceError}
                    isDubbingAll={isDubbingAll}
                    dubAllStatus={dubAllStatus}
                    testingCharId={testingCharId}
                    onDismissVoiceError={() => setVoiceError(null)}
                    onSelectCharacter={(charId) => {
                      setSelectedType('character');
                      setSelectedId(charId);
                      setActiveVoiceCharId(charId);
                      setDrawerTab('inspector');
                    }}
                    onAddCharacter={handleAddCharacter}
                    onDeleteCharacter={handleDeleteCharacter}
                    onTestCharacterVoice={handleTestCharacterVoice}
                    onPlayCharacterSample={handlePlayCharacterSample}
                    onAttachCharacterSample={handleAttachCharacterSample}
                    onUpdateCharacter={handleUpdateCharacter}
                    onDubAllLines={(onlyCharId) =>
                      handleDubAllLines(
                        onlyCharId,
                        checkedCueIds.length > 0 && !onlyCharId ? checkedCueIds : undefined
                      )
                    }
                  />
                )}

                {drawerTab === 'inspector' && (
                  <InspectorPanel
                    selectedType={selectedType}
                    selectedCue={selectedCue}
                    selectedCharacter={selectedCharacter}
                    characters={characters}
                    cues={cues}
                    currentTime={currentTime}
                    exactSyncLock={exactSyncLock}
                    isAnalyzingVoice={isAnalyzingVoice}
                    testingCharId={testingCharId}
                    onUpdateCue={(id, patch) => {
                      const needsRevoice =
                        patch.kmText !== undefined ||
                        patch.characterId !== undefined ||
                        patch.emotion !== undefined;
                      if (needsRevoice) {
                        dubSyncEngineRef.current.clearBuffer(id);
                        void deleteAudioBlob(`cue:${id}`);
                      }
                      const assignedChar = patch.characterId
                        ? charactersRef.current.find((ch) => ch.id === patch.characterId)
                        : undefined;
                      const roleLabel = assignedChar
                        ? getKhmerVoiceRoleLabel(assignedChar.gender, assignedChar.ageGroup)
                        : undefined;
                      cuesRef.current = cuesRef.current.map((c) => {
                        if (c.id !== id) return c;
                        const charPatch = assignedChar
                          ? {
                              detectedGender: assignedChar.gender,
                              detectedAgeGroup: assignedChar.ageGroup,
                              detectedRoleLabel: roleLabel,
                              sourceVaultClipId: assignedChar.vaultClipId ?? null,
                            }
                          : {};
                        if (needsRevoice) {
                          if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
                          return {
                            ...c,
                            ...patch,
                            ...charPatch,
                            audioUrl: null,
                            audioDuration: undefined,
                            voiceSource: 'ai',
                            dubStatus: 'pending',
                          };
                        }
                        return { ...c, ...patch, ...charPatch };
                      });
                      setCues(cuesRef.current);
                    }}
                    onUpdateCueVoiceEffect={handleUpdateCueVoiceEffect}
                    onPreviewCueVoiceEffect={(cueId, eff) => {
                      void handlePreviewCueVoiceEffect(cueId, eff);
                    }}
                    onDeleteCue={(id) => {
                      dubSyncEngineRef.current.clearBuffer(id);
                      void deleteAudioBlob(`cue:${id}`);
                      setCues((prev) => prev.filter((c) => c.id !== id));
                      setSelectedType(null);
                      setSelectedId(null);
                    }}
                    onSpeakCue={previewSpeakCue}
                    onAttachCustomCueAudio={handleAttachCustomCueAudio}
                    onUseCharacterSampleForCue={handleUseCharacterSampleForCue}
                    onUpdateCharacter={(id, patch) => {
                      const nextChars = charactersRef.current.map((c) =>
                        c.id === id ? { ...c, ...patch } : c
                      );
                      charactersRef.current = nextChars;
                      dubSyncEngineRef.current.setCharacters(nextChars);
                      setCharacters(nextChars);
                      if (
                        patch.voiceName !== undefined ||
                        patch.pitchShift !== undefined ||
                        patch.ageGroup !== undefined ||
                        patch.emotion !== undefined ||
                        patch.stylePrompt !== undefined ||
                        patch.cloningMode !== undefined
                      ) {
                        setCues((prev) =>
                          prev.map((c) => {
                            if (c.characterId !== id || c.voiceSource !== 'ai') return c;
                            dubSyncEngineRef.current.clearBuffer(c.id);
                            void deleteAudioBlob(`cue:${c.id}`);
                            if (c.audioUrl) URL.revokeObjectURL(c.audioUrl);
                            return {
                              ...c,
                              audioUrl: null,
                              audioDuration: undefined,
                              dubStatus: 'pending',
                            };
                          })
                        );
                      }
                    }}
                    onTestCharacterVoice={handleTestCharacterVoice}
                    onPlayCharacterSample={handlePlayCharacterSample}
                    onAttachCharacterSample={handleAttachCharacterSample}
                    onClearCharacterSample={handleClearCharacterSample}
                  />
                )}

                {drawerTab === 'vocal_remover' && (
                  <VocalRemoverPanel
                    result={vocalRemoverResult}
                    strength={vocalStrength}
                    isProcessing={isVocalRemoving}
                    progressPercent={vocalProgressPercent}
                    progressLabel={vocalProgressLabel}
                    uploadMBps={vocalUploadMBps}
                    errorMessage={vocalError}
                    batchCount={batchFiles.length}
                    isBatchRunning={isBatchRunning}
                    hasStageVideo={Boolean(videoUrl)}
                    stageVideoTitle={stageTitle}
                    loadVideoToStage={vocalLoadToStage}
                    onLoadVideoToStageChange={setVocalLoadToStage}
                    onStrengthChange={setVocalStrength}
                    onProcessFile={(file, strengthOverride) => {
                      void handleRunVocalRemover(file, strengthOverride);
                    }}
                    onProcessStageVideo={() => {
                      void handleProcessStageVideoForVocalRemover();
                    }}
                    onReprocessLastFile={handleReprocessLastVocalFile}
                    hasLastSourceFile={hasLastVocalSource}
                    onCancel={handleCancelVocalRemover}
                    onOpenBatchTab={() => setDrawerTab('batch')}
                    onRunBatchTranslate={handleRunBatch}
                  />
                )}

                {drawerTab === 'batch' && (
                  <BatchPanel
                    batchFiles={batchFiles}
                    targetLang={targetLang}
                    model={model}
                    zhKmPrecision={zhKmPrecision}
                    glossaryHint={glossaryHint}
                    rangeStart={rangeStart}
                    rangeEnd={rangeEnd}
                    isBatchRunning={isBatchRunning}
                    progressVisible={progressVisible}
                    progressLabel={progressLabel}
                    progressPercent={progressPercent}
                    elapsedSeconds={elapsedSeconds}
                    errorBanner={batchError}
                    onTargetLangChange={setTargetLang}
                    onModelChange={setModel}
                    onZhKmPrecisionChange={setZhKmPrecision}
                    onGlossaryHintChange={setGlossaryHint}
                    onRangeStartChange={setRangeStart}
                    onRangeEndChange={setRangeEnd}
                    onAddFiles={addFilesToBatch}
                    onRemoveFile={(id) =>
                      setBatchFiles((prev) => {
                        const target = prev.find((x) => x.id === id);
                        if (target?.audioUrl?.startsWith('blob:')) {
                          URL.revokeObjectURL(target.audioUrl);
                        }
                        return prev.filter((x) => x.id !== id);
                      })
                    }
                    onLoadScript={(loadedCues) => {
                      void clearCueAudioBlobs();
                      cuesRef.current = loadedCues;
                      setCues(loadedCues);
                      setCheckedCueIds([]);
                      setSelectedType('cue');
                      setSelectedId(loadedCues[0]?.id || null);
                      setCurrentTime(0);
                      setDrawerTab('closed');
                    }}
                    onRunBatch={handleRunBatch}
                    onCancelBatch={handleCancelBatch}
                    onOpenVocalRemover={() => setDrawerTab('vocal_remover')}
                  />
                )}
              </div>
            </aside>
          </div>
        )}
      </div>

      {/* ==================== RESIZABLE HORIZONTAL SPLIT ABOVE BOTTOM TIMELINE ==================== */}
      <ResizeHandle
        direction="vertical"
        onDragDelta={(dy) => updatePanelSize('timelineHeight', -dy, 116, 640)}
        onReset={() => resetPanelSize('timelineHeight')}
        title="ទាញឡើង/ចុះ កែទំហំ Timeline និងផ្ទាំងខាងលើ"
      />

      {/* ==================== BOTTOM TOOLS + 4-TRACK NLE TIMELINE ==================== */}
      <TimelinePanel
        cues={cues}
        characters={characters}
        totalDuration={totalDuration}
        currentTime={currentTime}
        pxPerSec={pxPerSec}
        selectedType={selectedType}
        selectedId={selectedId}
        checkedCount={checkedCueIds.length}
        isDubbingAll={isDubbingAll}
        exactSyncLock={exactSyncLock}
        autoDuck={autoDuck}
        hasSourceAudioBuffer={hasSourceAudioBuffer}
        hasLoadedMedia={Boolean(videoClip || videoUrl || audioUrl || hasSourceAudioBuffer)}
        stageTitle={stageTitle}
        voxLayout={voxLayout}
        panelHeight={panelSizes.timelineHeight}
        toolsWidth={panelSizes.timelineToolsWidth}
        trackHeights={panelSizes.trackHeights}
        videoClip={videoClip}
        importedMediaCount={importedVideos.length}
        onDragToolsWidth={(dx) => updatePanelSize('timelineToolsWidth', dx, 130, 360)}
        onResetToolsWidth={() => resetPanelSize('timelineToolsWidth')}
        onDragTrackHeight={updateTrackHeight}
        onResetTrackHeight={resetTrackHeight}
        onDropMediaToVideoTrack={placeMediaItemOnVideoTrack}
        onDropFilesToVideoTrack={handleDropFilesToVideoTrack}
        onUpdateVideoClipTiming={handleUpdateVideoClipTiming}
        onRemoveVideoClip={handleRemoveVideoClip}
        onZoomChange={setPxPerSec}
        onScrub={handleScrub}
        onSelectCue={(cue) => {
          setSelectedType('cue');
          setSelectedId(cue.id);
          handleScrub(cue.start);
        }}
        onUpdateCueTiming={handleUpdateCueTiming}
        onOpenSubtitleVoiceAttach={(cueId) => {
          const targetId =
            cueId ||
            (selectedType === 'cue' ? selectedId : null) ||
            cuesRef.current[0]?.id ||
            null;
          if (targetId) {
            setSelectedType('cue');
            setSelectedId(targetId);
          }
          setDrawerTab('inspector');
        }}
        onGenerateVoiceAll={() => handleDubAllLines()}
        onStopGenerateVoice={() => {
          dubAbortRef.current = true;
        }}
        onBatchDubChecked={() => {
          const targetIds =
            checkedCueIds.length > 0
              ? checkedCueIds
              : cues.filter((c) => !c.audioUrl).map((c) => c.id);
          void handleDubAllLines(undefined, targetIds.length > 0 ? targetIds : undefined);
        }}
        onSnapSync={handleSnapSync}
        onFitAllAudioExact={() => {
          void handleFitAllAudioExact();
        }}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onToggleSyncLock={setExactSyncLock}
        onToggleAutoDuck={setAutoDuck}
        onSelectCloneChar={(cid) => {
          if (cid && selectedType === 'cue' && selectedId) {
            handleAssignCharacterToSingleCue(selectedId, cid);
          }
        }}
        onOpenTool={(tool) => {
          if (tool === 'import') {
            setImportMediaOpen((prev) => !prev);
          } else if (tool === 'voices') {
            setDrawerTab('voices');
          } else if (tool === 'inspector') {
            setDrawerTab('inspector');
          } else if (tool === 'batch') {
            setDrawerTab('batch');
          } else if (tool === 'voxcpm') {
            handleToggleVoxPanel();
          }
        }}
        videoVocalMode={videoVocalMode}
        isExtractingBgm={isExtractingStageBgm}
        onToggleVideoVocalMode={() =>
          handleChangeVideoVocalMode(
            videoVocalMode === 'remove_vocal' ? 'keep_vocal' : 'remove_vocal'
          )
        }
      />

      {/* IMPORT MEDIA FLOATING WINDOW (Draggable, Resizable, Manual Drop onto Video Track) */}
      <ImportMediaModal
        open={importMediaOpen}
        videoVocalMode={videoVocalMode}
        hasStageVideo={Boolean(videoUrl)}
        stageTitle={stageTitle}
        hasExtractedBgm={Boolean(stageBgmUrl)}
        isExtractingBgm={isExtractingStageBgm}
        extractPercent={stageBgmPercent}
        extractLabel={stageBgmLabel}
        extractError={stageBgmError}
        origVolume={origVolume}
        importedMediaItems={importedVideos}
        activeVideoMediaId={videoClip?.mediaId ?? null}
        onChangeVideoVocalMode={handleChangeVideoVocalMode}
        onChangeOrigVolume={(vol) => {
          setOrigVolume(vol);
          origVolumeRef.current = vol;
          syncVolumeAndCueAudio(currentTimeRef.current);
        }}
        onImportFiles={handleMediaImport}
        onPlaceMediaOnTrack={(mediaId) => placeMediaItemOnVideoTrack(mediaId, 0)}
        onRemoveMediaItem={handleRemoveImportedMedia}
        onCancelExtractBgm={handleCancelStageBgmExtract}
        onClose={() => setImportMediaOpen(false)}
      />

      {/* DESKTOP TOOL INSTALL & PC LAUNCHER MODAL */}
      <DesktopToolModal
        open={desktopToolOpen}
        onClose={() => setDesktopToolOpen(false)}
      />
    </div>
  );
}
