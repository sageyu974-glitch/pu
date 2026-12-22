import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckSquare,
  Columns2,
  Loader2,
  Maximize2,
  Mic,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Pencil,
  Play,
  Plus,
  Save,
  Scissors,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  getVaultCategoryForCharacter,
  resolveCueVoiceEffect,
  VOICE_EFFECT_OPTIONS,
  VOX_VOICE_CATEGORIES,
  type Character,
  type SubtitleCue,
  type VoiceEffectId,
  type VoiceEngineMode,
  type VoxVaultClip,
  type VoxVoiceCategoryId,
} from '../types/studio';

export type VoxCpmLayoutPlacement =
  | 'hidden'
  | 'left-stage'
  | 'split-right'
  | 'bottom-dock'
  | 'drawer'
  | 'full';

export type VoxCpmPanelSize = 'compact' | 'balanced' | 'wide';
export type VoxCpmWorkspaceTab = 'vault' | 'clone';

export const VOXCPM_LAYOUT_OPTIONS: Array<{
  id: Exclude<VoxCpmLayoutPlacement, 'hidden'>;
  label: string;
  title: string;
}> = [
  { id: 'left-stage', label: 'Left', title: 'Place VoxCPM2 Studio in Left Stage column' },
  { id: 'split-right', label: 'Right', title: 'Place VoxCPM2 Studio as Split Right panel' },
  { id: 'bottom-dock', label: 'Bottom', title: 'Dock VoxCPM2 Studio in Bottom workspace' },
  { id: 'drawer', label: 'Drawer', title: 'Open VoxCPM2 Studio in Slide-over Drawer' },
  { id: 'full', label: 'Full', title: 'Expand VoxCPM2 Studio to Full Workspace' },
];

const VOICE_DESIGN_PRESETS: Array<{ label: string; instruction: string }> = [
  {
    label: 'Narrator',
    instruction: 'Warm, calm and cinematic storytelling narrator with steady natural pacing',
  },
  {
    label: 'Heroic Male',
    instruction: 'Confident young male lead, clear chest resonance, expressive dramatic emotion',
  },
  {
    label: 'Gentle Female',
    instruction: 'Soft, warm and affectionate young woman voice with melodious cadence',
  },
  {
    label: 'Child',
    instruction: 'Bright, cheerful and innocent young child voice, lively and crisp',
  },
  {
    label: 'Wise Elder',
    instruction: 'Deep, seasoned elderly mentor voice, warm and thoughtful delivery',
  },
  {
    label: 'Urgent Action',
    instruction: 'Intense, fast-paced and urgent emotional voice with high energy',
  },
];

function formatClipDuration(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${rem}`;
}

function formatSavedDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

interface VoxCpmPanelProps {
  layout: VoxCpmLayoutPlacement;
  panelSize: VoxCpmPanelSize;
  voiceEngine: VoiceEngineMode;
  activeTab: VoxCpmWorkspaceTab;
  activeVaultCategory: VoxVoiceCategoryId;
  vaultClips: VoxVaultClip[];
  playingVaultClipId: string | null;
  characters: Character[];
  cues: SubtitleCue[];
  selectedCue: SubtitleCue | null;
  selectedCueIndex: number;
  checkedCueIds: string[];
  activeCharacter: Character | null;
  hasSourceAudioBuffer: boolean;
  isDubbingAll: boolean;
  dubAllStatus: string;
  isAnalyzingVoice: boolean;
  testingCharId: string | null;
  voiceError: string | null;
  onChangeLayout: (nextLayout: VoxCpmLayoutPlacement) => void;
  onChangePanelSize: (nextSize: VoxCpmPanelSize) => void;
  onChangeVoiceEngine: (engine: VoiceEngineMode) => void;
  onChangeActiveTab: (tab: VoxCpmWorkspaceTab) => void;
  onSelectVaultCategory: (categoryId: VoxVoiceCategoryId) => void;
  onDirectToSubtitles: (categoryId: VoxVoiceCategoryId, clip?: VoxVaultClip) => Promise<void> | void;
  onAddVaultClips: (categoryId: VoxVoiceCategoryId, files: File[]) => Promise<void>;
  onRecordVaultClip: (categoryId: VoxVoiceCategoryId, blob: Blob, title: string) => Promise<void>;
  onExtractCueToVault: (categoryId: VoxVoiceCategoryId, cue: SubtitleCue) => Promise<void>;
  onPlayVaultClip: (clip: VoxVaultClip) => Promise<void>;
  onRenameVaultClip: (clipId: string, nextTitle: string) => void;
  onDeleteVaultClip: (clipId: string) => void;
  onApplyVaultClipToCharacter: (clip: VoxVaultClip, charId?: string) => Promise<void>;
  onApplyVaultClipToCue: (clip: VoxVaultClip, cueId: string) => Promise<void>;
  onSaveCharacterSampleToVault: (charId: string, categoryId: VoxVoiceCategoryId) => Promise<void>;
  onSelectCharacter: (charId: string) => void;
  onAddCharacter: () => void;
  onUpdateCharacter: (charId: string, patch: Partial<Character>) => void;
  onUpdateCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId | 'inherit') => void;
  onPreviewCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId) => void;
  onAssignCharacterToCue: (cueId: string, charId: string) => void;
  onAttachSampleToCharacter: (charId: string, file: Blob, label: string) => Promise<void>;
  onClearCharacterSample: (charId: string) => void;
  onPlayCharacterSample: (char: Character) => void;
  onExtractSampleFromCue: (cue: SubtitleCue, charId: string) => Promise<void>;
  onRunVoxCpmAsr: (charId: string) => Promise<void>;
  onCloneDubSingleCue: (
    cue: SubtitleCue,
    charId?: string,
    saveToVaultCategory?: VoxVoiceCategoryId
  ) => Promise<void>;
  onCloneDubCheckedCues: (charId?: string) => Promise<void>;
  onCloneDubCharacterLines: (charId: string) => Promise<void>;
  onCloneDubAllSubtitles: () => Promise<void>;
  onStopDubbing: () => void;
  onDismissVoiceError: () => void;
  onClose: () => void;
}

export const VoxCpmPanel: React.FC<VoxCpmPanelProps> = ({
  layout,
  panelSize,
  voiceEngine,
  activeTab,
  activeVaultCategory,
  vaultClips,
  playingVaultClipId,
  characters,
  cues,
  selectedCue,
  selectedCueIndex,
  checkedCueIds,
  activeCharacter,
  hasSourceAudioBuffer,
  isDubbingAll,
  dubAllStatus,
  isAnalyzingVoice,
  testingCharId,
  voiceError,
  onChangeLayout,
  onChangePanelSize,
  onChangeVoiceEngine,
  onChangeActiveTab,
  onSelectVaultCategory,
  onDirectToSubtitles,
  onAddVaultClips,
  onRecordVaultClip,
  onExtractCueToVault,
  onPlayVaultClip,
  onRenameVaultClip,
  onDeleteVaultClip,
  onApplyVaultClipToCharacter,
  onApplyVaultClipToCue,
  onSaveCharacterSampleToVault,
  onSelectCharacter,
  onAddCharacter,
  onUpdateCharacter,
  onUpdateCueVoiceEffect,
  onPreviewCueVoiceEffect,
  onAssignCharacterToCue,
  onAttachSampleToCharacter,
  onClearCharacterSample,
  onPlayCharacterSample,
  onExtractSampleFromCue,
  onRunVoxCpmAsr,
  onCloneDubSingleCue,
  onCloneDubCheckedCues,
  onCloneDubCharacterLines,
  onCloneDubAllSubtitles,
  onStopDubbing,
  onDismissVoiceError,
  onClose,
}) => {
  const [isRecordingChar, setIsRecordingChar] = useState(false);
  const [isRecordingVault, setIsRecordingVault] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [isRunningAsr, setIsRunningAsr] = useState(false);
  const [isSavingRefToVault, setIsSavingRefToVault] = useState(false);
  const [isDubbingSingle, setIsDubbingSingle] = useState(false);
  const [vaultSearch, setVaultSearch] = useState('');
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [isUploadingVault, setIsUploadingVault] = useState(false);
  const [draftCueFx, setDraftCueFx] = useState<VoiceEffectId>('none');

  const targetChar = activeCharacter || characters[0] || null;
  const [cloneVaultTarget, setCloneVaultTarget] = useState<VoxVoiceCategoryId>(() =>
    getVaultCategoryForCharacter(targetChar)
  );

  useEffect(() => {
    setCloneVaultTarget(getVaultCategoryForCharacter(targetChar));
  }, [targetChar?.id, targetChar?.gender, targetChar?.ageGroup]);

  useEffect(() => {
    setDraftCueFx(selectedCue ? resolveCueVoiceEffect(selectedCue, characters) : 'none');
  }, [selectedCue?.id, selectedCue?.voiceEffect, characters]);

  const sampleUploadRef = useRef<HTMLInputElement>(null);
  const vaultUploadRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const ownCueCount = targetChar
    ? cues.filter((c) => c.characterId === targetChar.id).length
    : 0;

  const currentCategoryMeta = useMemo(
    () =>
      VOX_VOICE_CATEGORIES.find((c) => c.id === activeVaultCategory) || VOX_VOICE_CATEGORIES[0],
    [activeVaultCategory]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<VoxVoiceCategoryId, number> = {
      male: 0,
      female: 0,
      child: 0,
      elder_male: 0,
      elder_female: 0,
    };
    for (const clip of vaultClips) {
      if (counts[clip.categoryId] !== undefined) {
        counts[clip.categoryId] += 1;
      }
    }
    return counts;
  }, [vaultClips]);

  const activeCategoryClips = useMemo(() => {
    const query = vaultSearch.trim().toLowerCase();
    return vaultClips
      .filter((clip) => clip.categoryId === activeVaultCategory)
      .filter((clip) => (!query ? true : clip.title.toLowerCase().includes(query)))
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [vaultClips, activeVaultCategory, vaultSearch]);

  const startMicRecorder = async (
    mode: 'char' | 'vault',
    onRecorded: (blob: Blob) => Promise<void>
  ) => {
    setMicError(null);
    const activeNow = mode === 'char' ? isRecordingChar : isRecordingVault;
    if (activeNow) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsRecordingChar(false);
      setIsRecordingVault(false);
      return;
    }

    if (isRecordingChar || isRecordingVault) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsRecordingChar(false);
      setIsRecordingVault(false);
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError('Browser មិនគាំទ្រការថត Microphone ទេ។');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recordChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size >= 200) {
          await onRecorded(blob);
        }
      };

      recorder.start();
      if (mode === 'char') setIsRecordingChar(true);
      else setIsRecordingVault(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone access denied';
      setMicError(`មិនអាចបើក Microphone បានទេ: ${msg}`);
    }
  };

  const handleToggleRecordCharSample = async () => {
    if (!targetChar) return;
    await startMicRecorder('char', async (blob) => {
      await onAttachSampleToCharacter(targetChar.id, blob, 'ថតផ្ទាល់ (VoxCPM2 Mic)');
    });
  };

  const handleToggleRecordVaultClip = async () => {
    const cat = currentCategoryMeta;
    const nextIdx = categoryCounts[cat.id] + 1;
    await startMicRecorder('vault', async (blob) => {
      await onRecordVaultClip(cat.id, blob, `${cat.enLabel} Voice #${nextIdx}`);
    });
  };

  const handleCommitRename = () => {
    if (editingClipId && editingTitle.trim()) {
      onRenameVaultClip(editingClipId, editingTitle.trim());
    }
    setEditingClipId(null);
    setEditingTitle('');
  };

  const renderLayoutIcon = (id: Exclude<VoxCpmLayoutPlacement, 'hidden'>) => {
    switch (id) {
      case 'left-stage':
        return <PanelLeft className="w-3 h-3" />;
      case 'split-right':
        return <PanelRight className="w-3 h-3" />;
      case 'bottom-dock':
        return <PanelBottom className="w-3 h-3" />;
      case 'drawer':
        return <Columns2 className="w-3 h-3" />;
      case 'full':
        return <Maximize2 className="w-3 h-3" />;
    }
  };

  const showSizeControls =
    layout === 'split-right' || layout === 'bottom-dock' || layout === 'left-stage';
  const isWideWorkspace = layout === 'bottom-dock' || layout === 'full';

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0b0f17] text-zinc-100">
      <input
        ref={sampleUploadRef}
        type="file"
        accept="audio/*,.wav,.mp3,.ogg,.m4a"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file && targetChar) {
            await onAttachSampleToCharacter(targetChar.id, file, file.name);
          }
          e.target.value = '';
        }}
      />

      <input
        ref={vaultUploadRef}
        type="file"
        multiple
        accept="audio/*,.wav,.mp3,.ogg,.m4a,.webm"
        className="hidden"
        onChange={async (e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) {
            setIsUploadingVault(true);
            try {
              await onAddVaultClips(activeVaultCategory, files);
            } finally {
              setIsUploadingVault(false);
            }
          }
          e.target.value = '';
        }}
      />

      {/* Row 1: VoxCPM2 Header + Layout Placement Switcher */}
      <div className="px-3 py-1.5 bg-[#0f1520] border-b border-[#1c2433] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="text-xs font-semibold text-zinc-100 truncate">VoxCPM2</span>
          <span className="text-[11px] text-zinc-500 hidden sm:inline">·</span>
          <span className="text-[11px] text-zinc-400 hidden sm:inline truncate">
            Voice Library &amp; Cloning
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            role="group"
            aria-label="VoxCPM2 Layout Placement"
            className="flex items-center gap-0.5 p-0.5 rounded-md bg-[#090d14] border border-[#1d2638]"
          >
            {VOXCPM_LAYOUT_OPTIONS.map((opt) => {
              const active = layout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeLayout(opt.id)}
                  title={opt.title}
                  className={`px-2 py-1 rounded text-[10.5px] font-medium flex items-center gap-1 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400 ${
                    active
                      ? 'bg-cyan-500 text-slate-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#141c2b]'
                  }`}
                >
                  {renderLayoutIcon(opt.id)}
                  <span className="hidden md:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {showSizeControls && (
            <div
              role="group"
              aria-label="VoxCPM2 Panel Size"
              className="flex items-center gap-0.5 p-0.5 rounded-md bg-[#090d14] border border-[#1d2638]"
            >
              {(['compact', 'balanced', 'wide'] as VoxCpmPanelSize[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => onChangePanelSize(sz)}
                  title={`Panel size: ${sz}`}
                  className={`px-1.5 py-1 rounded text-[10px] font-mono-tabular uppercase cursor-pointer transition-colors ${
                    panelSize === sz
                      ? 'bg-[#1c283d] text-cyan-300 font-semibold'
                      : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  {sz === 'compact' ? 'S' : sz === 'balanced' ? 'M' : 'L'}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Hide VoxCPM2 panel"
            title="Hide VoxCPM2 panel"
            className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-[#182133] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: Workspace Mode Tabs (Voice Vault vs Clone & Subtitles) + Engine Selector */}
      <div className="px-3 py-1.5 bg-[#0c111b] border-b border-[#192130] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div
          role="tablist"
          aria-label="VoxCPM2 Sections"
          className="flex items-center gap-0.5 p-0.5 rounded-md bg-[#090d14] border border-[#1d2638]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'vault'}
            onClick={() => onChangeActiveTab('vault')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
              activeTab === 'vault'
                ? 'bg-cyan-500 text-slate-950 font-semibold'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <span>Voice Vault</span>
            <span
              className={`font-mono-tabular text-[10px] ${
                activeTab === 'vault' ? 'text-slate-900' : 'text-zinc-500'
              }`}
            >
              {vaultClips.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'clone'}
            onClick={() => onChangeActiveTab('clone')}
            className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
              activeTab === 'clone'
                ? 'bg-cyan-500 text-slate-950 font-semibold'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            Clone &amp; Subtitles
          </button>
        </div>

        <div
          role="group"
          aria-label="Subtitle Voice Engine"
          className="flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          <span className="text-[10.5px] font-semibold text-emerald-300 whitespace-nowrap">
            VoxCPM2 · Direct Own Voice
          </span>
        </div>
      </div>

      {(voiceError || micError) && (
        <div className="mx-3 mt-2.5 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-[11px] text-rose-200 flex items-start justify-between gap-2 shrink-0">
          <span className="font-km leading-snug">{micError || voiceError}</span>
          <button
            type="button"
            onClick={() => {
              setMicError(null);
              if (voiceError) onDismissVoiceError();
            }}
            aria-label="Dismiss error"
            className="text-rose-300 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ==================== TAB 1: 5-CATEGORY VOICE VAULT FRAMEWORK ==================== */}
      {activeTab === 'vault' ? (
        <div
          className={`flex-1 min-h-0 flex ${
            isWideWorkspace ? 'flex-row overflow-hidden' : 'flex-col overflow-hidden'
          }`}
        >
          {/* Category Selector Rail / Grid */}
          <nav
            aria-label="VoxCPM2 Voice Categories"
            className={
              isWideWorkspace
                ? 'w-56 border-r border-[#1c2433] bg-[#0d121c] p-2.5 flex flex-col gap-1 overflow-y-auto shrink-0'
                : 'px-3 py-2.5 border-b border-[#182030] bg-[#0d121c] grid grid-cols-2 sm:grid-cols-3 gap-1.5 shrink-0'
            }
          >
            {VOX_VOICE_CATEGORIES.map((cat) => {
              const isActive = cat.id === activeVaultCategory;
              const count = categoryCounts[cat.id];
              return (
                <div
                  key={cat.id}
                  className={`rounded-md border flex items-stretch overflow-hidden transition-colors ${
                    isActive
                      ? 'bg-[#152033] border-cyan-500/70 text-zinc-50'
                      : 'bg-[#0b0f17] hover:bg-[#121927] border-[#1b2434] text-zinc-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (isActive) {
                        void onDirectToSubtitles(cat.id);
                      } else {
                        onSelectVaultCategory(cat.id);
                      }
                    }}
                    title={
                      isActive
                        ? `Go to Subtitles using ${cat.enLabel} (VoxCPM2)`
                        : `Open ${cat.enLabel} clips & activate VoxCPM2 voice`
                    }
                    className="flex-1 min-w-0 px-2.5 py-2 text-left flex items-center justify-between gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-400"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: cat.accentColor }}
                      />
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-semibold leading-tight truncate">
                          {cat.enLabel}
                        </div>
                        <div className="text-[10px] font-km text-zinc-400 leading-tight truncate">
                          {cat.khLabel}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`font-mono-tabular text-[11px] shrink-0 ${
                        isActive ? 'text-cyan-300 font-semibold' : 'text-zinc-500'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDirectToSubtitles(cat.id)}
                    title={`Select ${cat.enLabel} and enter subtitle script`}
                    aria-label={`Use ${cat.enLabel} in Subtitles`}
                    className={`px-1.5 border-l flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                      isActive
                        ? 'border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/30 text-cyan-300'
                        : 'border-[#1b2434] hover:bg-[#1a2538] text-zinc-400 hover:text-cyan-300'
                    }`}
                  >
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </nav>

          {/* Selected Category Audio Assets Stage */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {/* Category Header + Actions */}
            <div className="px-3 py-2.5 border-b border-[#182030] bg-[#0b0f17] space-y-2 shrink-0">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: currentCategoryMeta.accentColor }}
                  />
                  <span className="text-xs font-semibold text-zinc-100 truncate">
                    {currentCategoryMeta.enLabel}
                  </span>
                  <span className="text-zinc-600">·</span>
                  <span className="text-[11.5px] font-km text-zinc-300 truncate">
                    {currentCategoryMeta.khLabel}
                  </span>
                  <span className="text-[11px] font-mono-tabular text-zinc-400 whitespace-nowrap shrink-0">
                    {categoryCounts[activeVaultCategory]} clips
                  </span>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => void onDirectToSubtitles(activeVaultCategory)}
                    title={
                      checkedCueIds.length > 0
                        ? `ដាក់សំឡេង ${currentCategoryMeta.khLabel} ចូលឃ្លាដែលបានធីក (${checkedCueIds.length}) ហើយបង្កើតសំឡេងចូល Timeline ភ្លាមៗ`
                        : `ដាក់សំឡេង ${currentCategoryMeta.khLabel} ចូល Subtitles ហើយបង្កើតសំឡេងចូល Timeline ភ្លាមៗ`
                    }
                    className="px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>
                      {checkedCueIds.length > 0
                        ? `Subtitles (${checkedCueIds.length})`
                        : 'Subtitles'}
                    </span>
                    <ArrowRight className="w-3 h-3" />
                  </button>

                  <button
                    type="button"
                    disabled={isUploadingVault}
                    onClick={() => vaultUploadRef.current?.click()}
                    className="px-2.5 py-1 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {isUploadingVault ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Upload className="w-3 h-3" />
                    )}
                    <span>Upload Audio</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleRecordVaultClip}
                    className={`px-2.5 py-1 rounded-md border text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 ${
                      isRecordingVault
                        ? 'bg-rose-500 text-white border-rose-400'
                        : 'bg-[#121825] hover:bg-rose-500/15 border-[#232e44] text-zinc-200'
                    }`}
                  >
                    {isRecordingVault ? (
                      <>
                        <Square className="w-3 h-3 fill-current" />
                        <span>Stop</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-3 h-3 text-rose-400" />
                        <span>Record</span>
                      </>
                    )}
                  </button>

                  {hasSourceAudioBuffer && selectedCue && (
                    <button
                      type="button"
                      onClick={() => void onExtractCueToVault(activeVaultCategory, selectedCue)}
                      title={`Save audio slice from Subtitle #${selectedCueIndex + 1} into ${currentCategoryMeta.enLabel}`}
                      className="px-2 py-1 rounded-md bg-[#121825] hover:bg-emerald-500/15 border border-[#232e44] text-[11px] font-medium text-emerald-300 flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Scissors className="w-3 h-3" />
                      <span>Cut Line #{selectedCueIndex + 1}</span>
                    </button>
                  )}
                </div>
              </div>

              {categoryCounts[activeVaultCategory] > 0 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={vaultSearch}
                    onChange={(e) => setVaultSearch(e.target.value)}
                    placeholder={`Filter ${currentCategoryMeta.enLabel.toLowerCase()} clips...`}
                    aria-label={`Filter ${currentCategoryMeta.enLabel} audio clips`}
                    className="w-full bg-[#090d14] border border-[#1d273b] rounded-md pl-8 pr-3 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-cyan-400"
                  />
                </div>
              )}
            </div>

            {/* Category Clips Viewport */}
            <div className="flex-1 min-h-0 overflow-y-auto">
              {categoryCounts[activeVaultCategory] === 0 ? (
                <div className="p-6 text-center flex flex-col items-center justify-center min-h-[200px]">
                  <p className="text-xs font-semibold text-zinc-200">
                    No audio clips in {currentCategoryMeta.enLabel} ({currentCategoryMeta.khLabel})
                  </p>
                  <p className="text-[11px] text-zinc-400 mt-1 max-w-xs leading-relaxed">
                    Upload MP3/WAV samples or record a voice clip here. Saved clips stay stored in
                    your browser even after closing the tool.
                  </p>
                  <div className="flex items-center gap-2 mt-4">
                    <button
                      type="button"
                      onClick={() => vaultUploadRef.current?.click()}
                      className="px-3 py-1.5 rounded-md bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload First Clip</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleRecordVaultClip}
                      className="px-3 py-1.5 rounded-md bg-[#121825] hover:bg-[#192338] border border-[#243047] text-zinc-200 text-[11px] font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Mic className="w-3.5 h-3.5 text-rose-400" />
                      <span>Record Voice</span>
                    </button>
                  </div>
                </div>
              ) : activeCategoryClips.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-400">
                  No clips matching &ldquo;{vaultSearch}&rdquo;
                </div>
              ) : (
                <div className="divide-y divide-[#161f2e]">
                  {activeCategoryClips.map((clip) => {
                    const isPlayingClip = playingVaultClipId === clip.id;
                    const isEditing = editingClipId === clip.id;
                    const isUsedInSubtitles = characters.some(
                      (ch) => ch.vaultClipId === clip.id
                    );
                    return (
                      <div
                        key={clip.id}
                        className={`px-3 py-2 hover:bg-[#111826] transition-colors flex items-center justify-between gap-2.5 ${
                          isUsedInSubtitles ? 'bg-[#0f1c26]' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <button
                            type="button"
                            disabled={!clip.audioUrl}
                            onClick={() => void onPlayVaultClip(clip)}
                            aria-label={isPlayingClip ? `Stop ${clip.title}` : `Play ${clip.title}`}
                            className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 cursor-pointer transition-colors disabled:opacity-40 ${
                              isPlayingClip
                                ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                                : 'bg-[#121a29] hover:bg-[#1b273d] border-[#24314a] text-cyan-300'
                            }`}
                          >
                            {isPlayingClip ? (
                              <Square className="w-3 h-3 fill-current" />
                            ) : (
                              <Play className="w-3 h-3 fill-current ml-0.5" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingTitle}
                                  onChange={(e) => setEditingTitle(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleCommitRename();
                                    if (e.key === 'Escape') {
                                      setEditingClipId(null);
                                      setEditingTitle('');
                                    }
                                  }}
                                  onBlur={handleCommitRename}
                                  className="w-full bg-[#090d14] border border-cyan-400 rounded px-2 py-0.5 text-xs text-zinc-100 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={handleCommitRename}
                                  aria-label="Save clip name"
                                  className="p-1 text-emerald-400 hover:text-emerald-300 cursor-pointer shrink-0"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5 min-w-0">
                                <div
                                  onDoubleClick={() => {
                                    setEditingClipId(clip.id);
                                    setEditingTitle(clip.title);
                                  }}
                                  title="Double-click to rename"
                                  className="text-xs font-medium text-zinc-100 truncate cursor-text"
                                >
                                  {clip.title}
                                </div>
                                {isUsedInSubtitles && (
                                  <span className="px-1 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[9px] font-km shrink-0">
                                    Subtitle
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="text-[10.5px] font-mono-tabular text-zinc-400 flex items-center gap-1.5 truncate">
                              <span>{formatClipDuration(clip.durationSec)}</span>
                              <span className="text-zinc-600">·</span>
                              <span>{formatSavedDate(clip.createdAt)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={!clip.audioUrl}
                            onClick={() => void onDirectToSubtitles(clip.categoryId, clip)}
                            title={
                              checkedCueIds.length > 0
                                ? `ដាក់សំឡេង "${clip.title}" ចូលឃ្លាដែលបានធីក (${checkedCueIds.length}) ហើយបង្កើតសំឡេងចូល Timeline ភ្លាមៗ`
                                : `ដាក់សំឡេង "${clip.title}" ចូល Subtitles ហើយបង្កើតសំឡេងចូល Timeline ភ្លាមៗ`
                            }
                            className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/40 text-emerald-300 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <span>
                              {checkedCueIds.length > 0
                                ? `Subtitles (${checkedCueIds.length})`
                                : 'Subtitles'}
                            </span>
                            <ArrowRight className="w-3 h-3" />
                          </button>

                          <button
                            type="button"
                            disabled={!clip.audioUrl}
                            onClick={() => void onApplyVaultClipToCharacter(clip, targetChar?.id)}
                            title={
                              targetChar
                                ? `Load this ${currentCategoryMeta.enLabel} voice into Clone & Subtitles (${targetChar.name})`
                                : 'Use in VoxCPM2 Clone'
                            }
                            className="px-2 py-1 rounded bg-[#142334] hover:bg-[#1a3047] disabled:opacity-40 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <UserCheck className="w-3 h-3" />
                            <span>Clone</span>
                          </button>

                          {selectedCue && (
                            <button
                              type="button"
                              disabled={!clip.audioUrl}
                              onClick={() => void onApplyVaultClipToCue(clip, selectedCue.id)}
                              title={`Attach directly to Subtitle Line #${selectedCueIndex + 1}`}
                              className="px-2 py-1 rounded bg-[#121a29] hover:bg-emerald-500/15 disabled:opacity-40 border border-[#24314a] text-emerald-300 text-[10.5px] font-mono-tabular cursor-pointer whitespace-nowrap"
                            >
                              → #{selectedCueIndex + 1}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setEditingClipId(clip.id);
                              setEditingTitle(clip.title);
                            }}
                            aria-label={`Rename ${clip.title}`}
                            title="Rename clip"
                            className="p-1 rounded hover:bg-[#1b2436] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteVaultClip(clip.id)}
                            aria-label={`Delete ${clip.title}`}
                            title="Delete clip"
                            className="p-1 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ==================== TAB 2: VOXCPM2 CLONE & SUBTITLES CONTROLS ==================== */
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3.5">
          {/* Section 1: Target Character & Role Scope */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-zinc-200 font-km">
                ១. ជ្រើសតួអង្គសម្រាប់ Clone សំឡេង
              </span>
              <button
                type="button"
                onClick={onAddCharacter}
                className="px-2 py-1 rounded bg-[#141d2e] hover:bg-[#1c2840] border border-[#26334d] text-[10.5px] text-cyan-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                <span className="font-km">បន្ថែមតួ</span>
              </button>
            </div>

            {targetChar && (
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: targetChar.color }}
                />
                <select
                  aria-label="Select character for VoxCPM2 cloning"
                  value={targetChar.id}
                  onChange={(e) => onSelectCharacter(e.target.value)}
                  className="flex-1 min-w-0 bg-[#121826] border border-[#253147] rounded-md px-2.5 py-1.5 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400 cursor-pointer"
                >
                  {characters.map((ch) => (
                    <option key={ch.id} value={ch.id} className="bg-[#0e131d]">
                      {ch.name}
                      {ch.customSampleUrl ? ' ✓ (Sample)' : ''}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] font-mono-tabular text-zinc-400 whitespace-nowrap shrink-0">
                  {ownCueCount} lines
                </span>
              </div>
            )}

            {targetChar && selectedCue && (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[10.5px] text-zinc-400 font-km truncate">
                  ឃ្លាដែលបានជ្រើស៖ #{selectedCueIndex + 1}
                </span>
                <button
                  type="button"
                  onClick={() => onAssignCharacterToCue(selectedCue.id, targetChar.id)}
                  className="px-2 py-1 rounded bg-[#142334] hover:bg-[#1a3047] border border-cyan-500/40 text-cyan-200 text-[10.5px] font-km font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  កំណត់តួនេះឲ្យឃ្លា #{selectedCueIndex + 1}
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-[#182030]" />

          {/* Section 2: Reference Audio Cloning */}
          {targetChar && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-zinc-200 font-km">
                  ២. សំឡេងគំរូ Clone (Reference Audio)
                </span>
                {targetChar.customSampleUrl && (
                  <span className="text-[10.5px] text-emerald-400 font-km truncate max-w-[160px]">
                    {targetChar.customSampleName || 'បានភ្ជាប់សំឡេង'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={handleToggleRecordCharSample}
                  className={`py-1.5 px-2 rounded-md border text-[11px] font-km font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                    isRecordingChar
                      ? 'bg-rose-500 text-white border-rose-400'
                      : 'bg-[#121825] hover:bg-rose-500/15 border-[#232e44] text-zinc-200'
                  }`}
                >
                  {isRecordingChar ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>ឈប់ថត</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3 h-3 text-rose-400" />
                      <span>ថតផ្ទាល់</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => sampleUploadRef.current?.click()}
                  className="py-1.5 px-2 rounded-md bg-[#121825] hover:bg-[#192338] border border-[#232e44] text-[11px] font-km font-medium text-zinc-200 flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3 text-cyan-400" />
                  <span>បញ្ចូល MP3</span>
                </button>

                <button
                  type="button"
                  disabled={!hasSourceAudioBuffer || !selectedCue}
                  onClick={() =>
                    selectedCue && void onExtractSampleFromCue(selectedCue, targetChar.id)
                  }
                  title="កាត់សំឡេងដើមពីវីដេអូត្រង់ឃ្លាដែលបានជ្រើសមក Clone"
                  className="py-1.5 px-2 rounded-md bg-[#121825] hover:bg-emerald-500/15 disabled:opacity-40 border border-[#232e44] text-[11px] font-km font-medium text-emerald-300 flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Scissors className="w-3 h-3" />
                  <span>កាត់ពីវីដេអូ</span>
                </button>
              </div>

              {targetChar.customSampleUrl && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onPlayCharacterSample(targetChar)}
                        className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[10.5px] font-km font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Volume2 className="w-3 h-3" />
                        <span>ស្តាប់សំឡេងគំរូ</span>
                      </button>
                      <button
                        type="button"
                        disabled={isRunningAsr || isAnalyzingVoice}
                        onClick={async () => {
                          setIsRunningAsr(true);
                          try {
                            await onRunVoxCpmAsr(targetChar.id);
                          } finally {
                            setIsRunningAsr(false);
                          }
                        }}
                        title="ដកស្រង់អត្ថបទពីសំឡេងគំរូដោយ VoxCPM2 ASR"
                        className="px-2 py-1 rounded bg-[#141d2e] hover:bg-[#1c283e] disabled:opacity-50 border border-[#26334d] text-cyan-300 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        {isRunningAsr || isAnalyzingVoice ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Wand2 className="w-3 h-3" />
                        )}
                        <span>Auto ASR</span>
                      </button>
                      <button
                        type="button"
                        disabled={isSavingRefToVault}
                        onClick={async () => {
                          setIsSavingRefToVault(true);
                          try {
                            await onSaveCharacterSampleToVault(targetChar.id, cloneVaultTarget);
                          } finally {
                            setIsSavingRefToVault(false);
                          }
                        }}
                        title="Save this reference sample to Voice Vault"
                        className="px-2 py-1 rounded bg-[#141d2e] hover:bg-cyan-500/15 disabled:opacity-50 border border-[#26334d] text-zinc-200 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        {isSavingRefToVault ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3 text-cyan-400" />
                        )}
                        <span>Save to Vault</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onClearCharacterSample(targetChar.id)}
                      title="លុបសំឡេងគំរូ"
                      className="p-1 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <label className="flex items-center gap-2 text-[10.5px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(targetChar.voxUsePromptText)}
                      onChange={(e) =>
                        onUpdateCharacter(targetChar.id, { voxUsePromptText: e.target.checked })
                      }
                      className="accent-cyan-400"
                    />
                    <span>Use Reference Transcript (Ultimate Clone)</span>
                  </label>

                  {targetChar.voxUsePromptText && (
                    <input
                      type="text"
                      value={targetChar.referenceTranscript || ''}
                      onChange={(e) =>
                        onUpdateCharacter(targetChar.id, { referenceTranscript: e.target.value })
                      }
                      placeholder="Reference spoken transcript (click Auto ASR above)..."
                      className="w-full bg-[#090d14] border border-[#243047] rounded px-2.5 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-400"
                    />
                  )}
                </div>
              )}
            </div>
          )}

          <div className="border-t border-[#182030]" />

          {/* Section 3: Voice Design & Synthesis Controls */}
          {targetChar && (
            <div className="space-y-2">
              <span className="text-[11px] font-semibold text-zinc-200 font-km block">
                ៣. Voice Design &amp; អារម្មណ៍សំឡេង (VoxCPM2 Control)
              </span>

              <div className="flex flex-wrap gap-1">
                {VOICE_DESIGN_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      onUpdateCharacter(targetChar.id, { stylePrompt: preset.instruction })
                    }
                    className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer transition-colors ${
                      targetChar.stylePrompt === preset.instruction
                        ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                        : 'bg-[#121825] hover:bg-[#1a2335] border-[#222d42] text-zinc-300'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <textarea
                rows={2}
                aria-label="VoxCPM2 Voice Design Instruction"
                value={targetChar.stylePrompt}
                onChange={(e) => onUpdateCharacter(targetChar.id, { stylePrompt: e.target.value })}
                placeholder="Describe tone, age, gender, emotion, speaking speed..."
                className="w-full bg-[#090d14] border border-[#243047] rounded-md px-2.5 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-cyan-400 resize-none"
              />

              <div className="grid grid-cols-2 gap-3 pt-0.5">
                <div className="space-y-1">
                  <div className="flex justify-between text-[10.5px]">
                    <span className="text-zinc-400">CFG Scale</span>
                    <span className="font-mono-tabular text-cyan-300">
                      {(targetChar.voxCfgValue ?? 2.0).toFixed(1)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.0}
                    max={3.5}
                    step={0.1}
                    value={targetChar.voxCfgValue ?? 2.0}
                    onChange={(e) =>
                      onUpdateCharacter(targetChar.id, { voxCfgValue: Number(e.target.value) })
                    }
                    className="w-full"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[10.5px]">
                    <span className="text-zinc-400">Pitch Shift</span>
                    <span className="font-mono-tabular text-emerald-300">
                      {targetChar.pitchShift > 0
                        ? `+${targetChar.pitchShift}`
                        : targetChar.pitchShift}{' '}
                      st
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-6}
                    max={6}
                    step={0.5}
                    value={targetChar.pitchShift}
                    onChange={(e) =>
                      onUpdateCharacter(targetChar.id, { pitchShift: Number(e.target.value) })
                    }
                    className="w-full"
                  />
                </div>
              </div>

              <div className="flex items-center gap-4 text-[10.5px] text-zinc-300 pt-0.5">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(targetChar.voxDenoise)}
                    onChange={(e) =>
                      onUpdateCharacter(targetChar.id, { voxDenoise: e.target.checked })
                    }
                    className="accent-cyan-400"
                  />
                  <span>Denoise Ref</span>
                </label>

                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(targetChar.voxNormalize)}
                    onChange={(e) =>
                      onUpdateCharacter(targetChar.id, { voxNormalize: e.target.checked })
                    }
                    className="accent-cyan-400"
                  />
                  <span>Normalize Text</span>
                </label>
              </div>

              <div className="pt-1 flex items-center justify-between gap-1.5 flex-wrap">
                <label className="text-[10.5px] text-violet-200 font-km font-semibold shrink-0">
                  {selectedCue ? `Voice Changer (#${selectedCueIndex + 1}):` : 'Voice Changer:'}
                </label>
                <div className="flex items-center gap-1 flex-1 min-w-[170px]">
                  <select
                    disabled={!selectedCue}
                    aria-label="Voice Changer for selected subtitle line only"
                    value={draftCueFx}
                    onChange={(e) => setDraftCueFx(e.target.value as VoiceEffectId)}
                    className={`flex-1 min-w-0 rounded px-2 py-1 text-[10.5px] font-km border focus:outline-none cursor-pointer disabled:opacity-45 ${
                      selectedCue && resolveCueVoiceEffect(selectedCue, characters) !== 'none'
                        ? 'bg-violet-500/15 border-violet-400/60 text-violet-200 font-semibold'
                        : 'bg-[#090d14] border-[#243047] text-zinc-200'
                    }`}
                  >
                    {VOICE_EFFECT_OPTIONS.map((eff) => (
                      <option key={eff.id} value={eff.id} className="bg-[#0e131d]">
                        {eff.khLabel} ({eff.enLabel})
                      </option>
                    ))}
                  </select>
                  {onPreviewCueVoiceEffect && (
                    <button
                      type="button"
                      disabled={!selectedCue || !selectedCue.audioUrl}
                      onClick={() => {
                        if (selectedCue) onPreviewCueVoiceEffect(selectedCue.id, draftCueFx);
                      }}
                      title="សាកស្តាប់ Voice Changer លើឃ្លានេះ"
                      className="px-1.5 py-1 rounded text-[10px] font-km font-semibold bg-[#142033] hover:bg-cyan-500/20 border border-[#24354f] text-cyan-200 cursor-pointer shrink-0 disabled:opacity-40"
                    >
                      សាក
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!selectedCue || !onUpdateCueVoiceEffect}
                    onClick={() => {
                      if (selectedCue && onUpdateCueVoiceEffect) {
                        onUpdateCueVoiceEffect(selectedCue.id, draftCueFx);
                      }
                    }}
                    title="ចុចដាក់ Voice Changer លើតែឃ្លាដែលបានជ្រើស ១ គត់"
                    className={`px-2 py-1 rounded text-[10.5px] font-km font-semibold cursor-pointer shrink-0 disabled:opacity-40 transition-colors ${
                      selectedCue && draftCueFx !== resolveCueVoiceEffect(selectedCue, characters)
                        ? 'bg-violet-500 hover:bg-violet-400 text-white'
                        : 'bg-[#1a2234] hover:bg-violet-500/30 text-violet-200'
                    }`}
                  >
                    ដាក់
                  </button>
                  {selectedCue && resolveCueVoiceEffect(selectedCue, characters) !== 'none' && onUpdateCueVoiceEffect && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftCueFx('none');
                        onUpdateCueVoiceEffect(selectedCue.id, 'none');
                      }}
                      title="ដក Voice Changer ចេញពីឃ្លានេះ"
                      aria-label="Clear Voice Changer from selected line"
                      className="p-1 rounded hover:bg-rose-500/25 text-violet-300 hover:text-rose-300 cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="border-t border-[#182030]" />

          {/* Section 4: Direct Subtitle Cloning & Injection Actions */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-zinc-200 font-km">
                ៤. នាំសំឡេង Clone ចូលក្នុង Subtitles
              </span>
              <span className="text-[10.5px] font-mono-tabular text-zinc-400">
                {cues.filter((c) => Boolean(c.audioUrl)).length}/{cues.length} ready
              </span>
            </div>

            {selectedCue && (
              <div className="px-2.5 py-1.5 rounded-md bg-[#0e1420] border border-[#1d273b] text-[11px] space-y-0.5">
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span>Selected Line #{selectedCueIndex + 1}</span>
                  <span className="font-mono-tabular">
                    {selectedCue.start.toFixed(1)}s – {selectedCue.end.toFixed(1)}s
                  </span>
                </div>
                <p className="font-km text-zinc-100 truncate">
                  {selectedCue.kmText || selectedCue.zhText}
                </p>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-zinc-400">Store Clone &amp; Speak in Voice Vault:</span>
              <select
                aria-label="Target Voice Vault category"
                value={cloneVaultTarget}
                onChange={(e) => setCloneVaultTarget(e.target.value as VoxVoiceCategoryId)}
                className="bg-[#0e1420] border border-[#243047] rounded px-2 py-1 text-[10.5px] text-cyan-300 focus:outline-none focus:border-cyan-400 cursor-pointer"
              >
                {VOX_VOICE_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id} className="bg-[#0e131d]">
                    {cat.enLabel} · {cat.khLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-1.5">
              <button
                type="button"
                disabled={!selectedCue || isDubbingSingle || isDubbingAll}
                onClick={async () => {
                  if (!selectedCue) return;
                  setIsDubbingSingle(true);
                  try {
                    await onCloneDubSingleCue(selectedCue, targetChar?.id, cloneVaultTarget);
                  } finally {
                    setIsDubbingSingle(false);
                  }
                }}
                className="w-full py-2 px-3 rounded-md bg-[#122633] hover:bg-[#173345] disabled:opacity-45 border border-cyan-500/50 text-cyan-200 text-[11.5px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {isDubbingSingle ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                <span>
                  {isDubbingSingle && dubAllStatus && dubAllStatus !== 'បង្កើតសំឡេងខ្មែរគ្រប់ឃ្លា'
                    ? dubAllStatus
                    : selectedCue
                      ? `Clone & Speak · Line #${selectedCueIndex + 1}`
                      : 'ជ្រើសឃ្លាក្នុង Subtitle ជាមុន'}
                </span>
              </button>

              {checkedCueIds.length > 0 && (
                <button
                  type="button"
                  disabled={isDubbingAll}
                  onClick={() => void onCloneDubCheckedCues(targetChar?.id)}
                  className="w-full py-2 px-3 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-45 border border-emerald-400/60 text-emerald-200 text-[11.5px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>Clone ចូលឃ្លា ✓ ដែលបានជ្រើស ({checkedCueIds.length})</span>
                </button>
              )}

              {targetChar && ownCueCount > 0 && (
                <button
                  type="button"
                  disabled={isDubbingAll}
                  onClick={() => void onCloneDubCharacterLines(targetChar.id)}
                  className="w-full py-2 px-3 rounded-md bg-[#131b2b] hover:bg-[#1a263c] disabled:opacity-45 border border-[#283652] text-zinc-100 text-[11.5px] font-km font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {testingCharId === targetChar.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-300" />
                  ) : (
                    <Mic className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  <span>Clone តែឃ្លារបស់ «{targetChar.name}» ({ownCueCount})</span>
                </button>
              )}

              {isDubbingAll ? (
                <button
                  type="button"
                  onClick={onStopDubbing}
                  className="w-full py-2 px-4 rounded-md bg-rose-500/25 hover:bg-rose-500/35 border border-rose-500/60 text-rose-200 text-xs font-km font-bold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>បញ្ឈប់ · {dubAllStatus}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={cues.length === 0}
                  onClick={() => void onCloneDubAllSubtitles()}
                  className="w-full py-2 px-4 rounded-md bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-slate-950 text-xs font-km font-bold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {`បង្កើតសំឡេងតាមតួអង្គនីមួយៗ (${cues.length} Subtitles)`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
