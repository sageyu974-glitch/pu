import React, { useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  EyeOff,
  Loader2,
  Maximize2,
  Minimize2,
  PanelTop,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  SkipForward,
  Square,
  Trash2,
  Upload,
  Users,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  getCharacterCode,
  getKhmerVoiceRoleLabel,
  getVoiceEffectMeta,
  resolveCueVoiceEffect,
  VOICE_EFFECT_OPTIONS,
  type AgeGroup,
  type BatchFileItem,
  type Character,
  type SubtitleCue,
  type VoiceEffectId,
  type VoiceGender,
  type VoxVaultClip,
  type VoxVoiceCategoryId,
} from '../types/studio';
import { formatTimeShort } from '../utils/audioUtils';

interface SubtitleDubTableProps {
  cues: SubtitleCue[];
  characters: Character[];
  vaultClips: VoxVaultClip[];
  selectedCueId: string | null;
  activeTimelineCueId?: string | null;
  checkedCueIds: string[];
  activeTestCueId: string | null;
  activeVoiceCharId: string | null;
  applySelectedCharToAll: boolean;
  showChineseSub: boolean;
  isTableExpanded: boolean;
  targetLang: string;
  model: string;
  rangeStart: string;
  rangeEnd: string;
  batchFiles: BatchFileItem[];
  isBatchRunning: boolean;
  progressVisible: boolean;
  progressLabel: string;
  progressPercent: number;
  elapsedSeconds: number;
  batchError: string | null;
  voiceError: string | null;
  playbackRate?: number;
  keepNormalVoiceSpeed?: boolean;
  isTopHeaderHidden?: boolean;
  onToggleTopHeaderHidden?: () => void;
  onSetImportedVoiceToSubtitles: (selectionKey: string) => void;
  onQuickImportVoiceToSubtitles: (file: File, gender: VoiceGender) => void;
  onJumpToMinute: (timeInput: string) => void;
  onChangePlaybackRate?: (rate: number) => void;
  onToggleKeepNormalVoiceSpeed?: (val: boolean) => void;
  onWalkToNextSubtitle?: () => void;
  onToggleChineseSub: (val: boolean) => void;
  onToggleExpandTable: () => void;
  onTargetLangChange: (lang: string) => void;
  onModelChange: (model: string) => void;
  onRangeStartChange: (val: string) => void;
  onRangeEndChange: (val: string) => void;
  onAddFilesAndRun: (files: FileList) => void;
  onRunBatch: () => void;
  onRemoveBatchFile: (id: string) => void;
  onSelectCue: (cue: SubtitleCue) => void;
  onToggleCheckCue: (cueId: string) => void;
  onToggleCheckAll: () => void;
  onAssignCharacter: (cueId: string, characterId: string) => void;
  onSwitchCueRole?: (cueId: string, gender: VoiceGender, ageGroup: AgeGroup) => void;
  onUpdateCueText: (cueId: string, kmText: string) => void;
  onSpeakCue: (cue: SubtitleCue) => void;
  isSpeakingChecked: boolean;
  onSpeakCheckedCues: () => void;
  onAssignCharacterToChecked: (characterId: string) => void;
  onUpdateCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId | 'inherit') => void;
  onPreviewCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId) => void;
  onRegenerateCue: (cue: SubtitleCue) => void;
  onAddLine: () => void;
  onOpenEditInspector: () => void;
  onDeleteSelectedOrChecked: () => void;
  onRetryDubAll: () => void;
  onDismissVoiceError: () => void;
  onDismissBatchError: () => void;
  activeVaultCategory: VoxVoiceCategoryId;
  focusEditCueId: string | null;
  focusEditTrigger: number;
  openVoiceChangerTrigger?: number;
}

function formatTableTime(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

export const SubtitleDubTable: React.FC<SubtitleDubTableProps> = ({
  cues,
  characters,
  vaultClips,
  selectedCueId,
  activeTimelineCueId = null,
  checkedCueIds,
  activeTestCueId,
  showChineseSub,
  isTableExpanded,
  targetLang,
  model,
  rangeStart,
  rangeEnd,
  batchFiles,
  isBatchRunning,
  progressVisible,
  progressLabel,
  progressPercent,
  elapsedSeconds,
  batchError,
  voiceError,
  playbackRate = 1,
  keepNormalVoiceSpeed = true,
  isTopHeaderHidden = false,
  onToggleTopHeaderHidden,
  onSetImportedVoiceToSubtitles,
  onQuickImportVoiceToSubtitles,
  onJumpToMinute,
  onChangePlaybackRate,
  onToggleKeepNormalVoiceSpeed,
  onWalkToNextSubtitle,
  onToggleChineseSub,
  onToggleExpandTable,
  onTargetLangChange,
  onModelChange,
  onRangeStartChange,
  onRangeEndChange,
  onAddFilesAndRun,
  onRunBatch,
  onRemoveBatchFile,
  onSelectCue,
  onToggleCheckCue,
  onToggleCheckAll,
  onAssignCharacter,
  onSwitchCueRole,
  onUpdateCueText,
  onSpeakCue,
  isSpeakingChecked,
  onSpeakCheckedCues,
  onAssignCharacterToChecked,
  onUpdateCueVoiceEffect,
  onPreviewCueVoiceEffect,
  onRegenerateCue,
  onAddLine,
  onOpenEditInspector,
  onDeleteSelectedOrChecked,
  onRetryDubAll,
  onDismissVoiceError,
  onDismissBatchError,
  focusEditCueId,
  focusEditTrigger,
  openVoiceChangerTrigger = 0,
}) => {
  const filePickerRef = useRef<HTMLInputElement>(null);
  const quickVoiceImportRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  const [showToolsPanel, setShowToolsPanel] = useState(false);
  const [showVoiceChangerBar, setShowVoiceChangerBar] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('khmerdub_show_voice_changer_bar_v1');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [showVoiceProfileCol, setShowVoiceProfileCol] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('khmerdub_show_voice_profile_col_v1');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [minuteJumpInput, setMinuteJumpInput] = useState('');
  const [setGender, setSetGender] = useState<VoiceGender>('male');
  const [selectedImportedVoiceKey, setSelectedImportedVoiceKey] = useState<string>('');
  const [editingCueId, setEditingCueId] = useState<string | null>(null);
  const [draftKmText, setDraftKmText] = useState('');
  const [draftFxByCue, setDraftFxByCue] = useState<Record<string, VoiceEffectId>>({});
  const cuesRef = useRef(cues);
  cuesRef.current = cues;

  useEffect(() => {
    try {
      localStorage.setItem('khmerdub_show_voice_changer_bar_v1', String(showVoiceChangerBar));
    } catch {
      // Ignore storage errors
    }
  }, [showVoiceChangerBar]);

  useEffect(() => {
    if (openVoiceChangerTrigger > 0) {
      setShowVoiceChangerBar(true);
    }
  }, [openVoiceChangerTrigger]);

  useEffect(() => {
    try {
      localStorage.setItem('khmerdub_show_voice_profile_col_v1', String(showVoiceProfileCol));
    } catch {
      // Ignore storage errors
    }
  }, [showVoiceProfileCol]);

  const importedVoiceOptions = React.useMemo(() => {
    const items: Array<{ key: string; label: string; gender: VoiceGender }> = [];
    const clipIdsSeen = new Set<string>();
    for (const clip of vaultClips) {
      clipIdsSeen.add(clip.id);
      const gender: VoiceGender =
        clip.categoryId === 'female' || clip.categoryId === 'elder_female' ? 'female' : 'male';
      items.push({
        key: `vault:${clip.id}`,
        label: clip.title,
        gender,
      });
    }
    for (const ch of characters) {
      const hasImportedVoice = Boolean(ch.customSampleUrl || ch.cloningMode);
      if (!hasImportedVoice) continue;
      if (ch.vaultClipId && clipIdsSeen.has(ch.vaultClipId)) continue;
      items.push({
        key: `char:${ch.id}`,
        label: ch.customSampleName ? `${ch.name} (${ch.customSampleName})` : ch.name,
        gender: ch.gender,
      });
    }
    return items;
  }, [vaultClips, characters]);

  const genderVoicePool = React.useMemo(
    () => importedVoiceOptions.filter((v) => v.gender === setGender),
    [importedVoiceOptions, setGender]
  );

  useEffect(() => {
    if (genderVoicePool.length === 0) {
      if (selectedImportedVoiceKey !== '') setSelectedImportedVoiceKey('');
      return;
    }
    if (!genderVoicePool.some((v) => v.key === selectedImportedVoiceKey)) {
      setSelectedImportedVoiceKey(genderVoicePool[0].key);
    }
  }, [genderVoicePool, selectedImportedVoiceKey]);

  useEffect(() => {
    const liveRowId = activeTestCueId || activeTimelineCueId;
    if (!liveRowId) return;
    const el = rowRefs.current.get(liveRowId);
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeTestCueId, activeTimelineCueId]);

  useEffect(() => {
    if (!focusEditCueId || focusEditTrigger === 0) return;
    const targetCue = cuesRef.current.find((c) => c.id === focusEditCueId);
    if (!targetCue) return;
    const initialDraft =
      targetCue.kmText === 'បញ្ចូលអត្ថបទភាសាខ្មែរ...' ? '' : targetCue.kmText || '';
    setEditingCueId(targetCue.id);
    setDraftKmText(initialDraft);
  }, [focusEditCueId, focusEditTrigger]);

  const allChecked = cues.length > 0 && checkedCueIds.length === cues.length;
  const selectedIndex = cues.findIndex((c) => c.id === selectedCueId);
  const selectedCue = selectedIndex >= 0 ? cues[selectedIndex] : cues[0] || null;
  const selectedDisplayIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const selectedDur = selectedCue ? Math.max(0, selectedCue.end - selectedCue.start) : 0;

  const commitInlineEdit = (cueId: string) => {
    const trimmed = draftKmText.trim();
    const existingCue = cues.find((c) => c.id === cueId);
    if (trimmed && (trimmed !== existingCue?.kmText || !existingCue?.audioUrl)) {
      onUpdateCueText(cueId, trimmed);
    }
    setEditingCueId(null);
  };

  return (
    <section className="flex-1 min-w-0 bg-[#0d1119] flex flex-col min-h-0">

      <input
        ref={filePickerRef}
        type="file"
        multiple
        accept=".srt,.mp3,.wav,.m4a,.ogg,audio/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onAddFilesAndRun(e.target.files);
            e.target.value = '';
          }
        }}
      />

      <input
        ref={quickVoiceImportRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onQuickImportVoiceToSubtitles(file, setGender);
            e.target.value = '';
          }
        }}
      />

      {/* Row 1: Single Slim Non-Wrapping Essential Bar (Never covers subtitle text) */}
      <div className="h-10 px-2.5 bg-[#0f141e] border-b border-[#1c2433] flex items-center justify-between gap-2 flex-nowrap overflow-x-auto shrink-0">
        <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
          <button
            type="button"
            onClick={onToggleCheckAll}
            className="h-7 px-2 rounded-md bg-[#141b29] hover:bg-[#1c2538] border border-[#232d42] text-zinc-200 text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <CheckSquare className={`w-3.5 h-3.5 ${allChecked ? 'text-cyan-400' : 'text-zinc-400'}`} />
            <span>{checkedCueIds.length > 0 ? `(${checkedCueIds.length})` : 'Select'}</span>
          </button>

          {checkedCueIds.length > 0 && (
            <>
              <button
                type="button"
                onClick={onSpeakCheckedCues}
                title="និយាយសំឡេងតាមតួអង្គនីមួយៗសម្រាប់តែឃ្លាដែលបាន ✓ ជ្រើសប៉ុណ្ណោះ"
                className={`h-7 px-2 rounded-md border text-[11px] font-km font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  isSpeakingChecked
                    ? 'bg-rose-500/20 border-rose-400/70 text-rose-200'
                    : 'bg-cyan-500 hover:bg-cyan-400 border-cyan-400 text-slate-950'
                }`}
              >
                {isSpeakingChecked ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    <span>ឈប់</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3 fill-current" />
                    <span>និយាយ ✓</span>
                  </>
                )}
              </button>

              <select
                aria-label="Assign character voice to checked lines"
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    onAssignCharacterToChecked(e.target.value);
                  }
                }}
                title="ដាក់តួអង្គ និងនិយាយសំឡេងសម្រាប់តែឃ្លា ✓ ដែលបានជ្រើស"
                className="h-7 bg-[#11222e] border border-emerald-500/50 hover:border-emerald-400 rounded-md px-1.5 text-[10.5px] font-km text-emerald-300 focus:outline-none cursor-pointer max-w-[130px]"
              >
                <option value="">ដាក់តួ ✓ ({checkedCueIds.length})</option>
                {characters.map((ch, cIdx) => (
                  <option key={ch.id} value={ch.id} className="bg-[#0e131d] text-zinc-100">
                    [{getCharacterCode(ch, cIdx)}] {ch.name}
                  </option>
                ))}
              </select>

            </>
          )}

          {/* Toggle Prominent Single-Line Voice Changer Bar */}
          {onUpdateCueVoiceEffect && (() => {
            const currentCueFx = selectedCue ? resolveCueVoiceEffect(selectedCue, characters) : 'none';
            const isFxApplied = currentCueFx !== 'none';
            return (
              <button
                type="button"
                onClick={() => setShowVoiceChangerBar((v) => !v)}
                title="បើក / បិទរបារ Voice Changer (សម្រាប់តែ ១ ឃ្លាដែលបានជ្រើស)"
                className={`h-7 px-2 rounded-md border text-[10.5px] font-km font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                  isFxApplied
                    ? 'bg-violet-500/25 border-violet-400/75 text-violet-100'
                    : showVoiceChangerBar
                      ? 'bg-[#211838] border-violet-400/60 text-violet-200'
                      : 'bg-[#141724] hover:bg-[#211838] border-[#2e264a] text-violet-300'
                }`}
              >
                <Wand2 className="w-3 h-3 text-violet-300 shrink-0" />
                <span>
                  {isFxApplied
                    ? `Voice Changer: ${getVoiceEffectMeta(currentCueFx).shortLabel}`
                    : 'Voice Changer'}
                </span>
              </button>
            );
          })()}

          {/* User-Imported Voices Only — Direct into Subtitle */}
          <div className="h-7 flex items-center gap-1 bg-[#101827] border border-cyan-500/35 rounded-md px-1 shrink-0">
            <button
              type="button"
              onClick={() => setSetGender('male')}
              className={`px-1.5 py-0.5 rounded text-[10.5px] font-km font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                setGender === 'male'
                  ? 'bg-sky-500 text-slate-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              ♂ ប្រុស
            </button>
            <button
              type="button"
              onClick={() => setSetGender('female')}
              className={`px-1.5 py-0.5 rounded text-[10.5px] font-km font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                setGender === 'female'
                  ? 'bg-pink-500 text-slate-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              ♀ ស្រី
            </button>
            <select
              aria-label="Select imported user voice"
              value={selectedImportedVoiceKey}
              onChange={(e) => setSelectedImportedVoiceKey(e.target.value)}
              className="bg-[#0b1019] border border-[#232f45] rounded px-1 py-0.5 text-[10.5px] font-km text-zinc-100 focus:outline-none cursor-pointer max-w-[140px]"
            >
              {genderVoicePool.length === 0 ? (
                <option value="" className="bg-[#0e131d] text-zinc-400">
                  មិនទាន់មានសំឡេង...
                </option>
              ) : (
                genderVoicePool.map((vp, idx) => (
                  <option key={vp.key} value={vp.key} className="bg-[#0e131d]">
                    [{setGender === 'female' ? 'F' : 'M'}
                    {idx + 1}] {vp.label}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              onClick={() => {
                if (selectedImportedVoiceKey) {
                  onSetImportedVoiceToSubtitles(selectedImportedVoiceKey);
                } else {
                  quickVoiceImportRef.current?.click();
                }
              }}
              title="ដាក់សំឡេងដែលបានបញ្ចូលចូល Subtitle ដោយផ្ទាល់"
              className="px-2 py-0.5 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-[10.5px] font-bold cursor-pointer whitespace-nowrap"
            >
              Set
            </button>
            <button
              type="button"
              onClick={() => quickVoiceImportRef.current?.click()}
              title={`បញ្ចូលឯកសារសំឡេង${setGender === 'female' ? 'ស្រី' : 'ប្រុស'}ថ្មីចូល Subtitle`}
              className="px-1.5 py-0.5 rounded bg-[#182235] hover:bg-emerald-500/20 border border-[#28354d] text-emerald-300 text-[10.5px] font-km font-semibold cursor-pointer whitespace-nowrap"
            >
              + សំឡេង
            </button>
          </div>

          {/* Fast Minute Jump + Smart Walk Speed into Subtitle */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (minuteJumpInput.trim()) {
                onJumpToMinute(minuteJumpInput.trim());
              }
            }}
            className="h-7 flex items-center bg-[#141b29] border border-[#232d42] rounded-md overflow-hidden shrink-0"
          >
            <input
              type="text"
              value={minuteJumpInput}
              onChange={(e) => setMinuteJumpInput(e.target.value)}
              placeholder="នាទី 1:30 / 2"
              aria-label="Jump to minute in subtitle"
              className="w-[74px] bg-transparent px-1.5 text-[11px] font-mono-tabular text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
            />
            <button
              type="submit"
              title="រំកិលទៅនាទីនេះក្នុង Subtitle"
              className="h-full px-1.5 bg-[#1b263b] hover:bg-cyan-500/20 text-cyan-300 text-[10.5px] font-semibold cursor-pointer border-l border-[#232d42]"
            >
              Go
            </button>
          </form>

          {onChangePlaybackRate && (
            <select
              aria-label="Subtitle Walk Speed"
              value={playbackRate}
              onChange={(e) => onChangePlaybackRate(Number(e.target.value) || 1)}
              title="ល្បឿនដើរចូល Subtitle"
              className="h-7 bg-[#141b29] border border-[#232d42] rounded-md px-1 text-[10.5px] font-mono-tabular text-zinc-200 cursor-pointer shrink-0"
            >
              <option value={0.75}>0.75x</option>
              <option value={1}>1x</option>
              <option value={1.25}>1.25x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
              <option value={3}>3x</option>
            </select>
          )}

          {onToggleKeepNormalVoiceSpeed && (
            <button
              type="button"
              onClick={() => onToggleKeepNormalVoiceSpeed(!keepNormalVoiceSpeed)}
              title="រក្សាសំឡេងនិយាយនៅល្បឿនធម្មតា 1.0x"
              className={`h-7 px-1.5 rounded-md border text-[10.5px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                keepNormalVoiceSpeed
                  ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                  : 'bg-[#141b29] border-[#232d42] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Normal
            </button>
          )}

          {onWalkToNextSubtitle && cues.length > 0 && (
            <button
              type="button"
              onClick={onWalkToNextSubtitle}
              title="រំកិលទៅឃ្លា Subtitle បន្ទាប់"
              className="h-7 px-1.5 rounded-md bg-[#141b29] hover:bg-cyan-500/20 border border-[#232d42] text-cyan-300 text-[10.5px] font-semibold flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <SkipForward className="w-3 h-3" />
              <span>Next</span>
            </button>
          )}

          <button
            type="button"
            onClick={onAddLine}
            title="Add Line"
            className="h-7 w-7 rounded-md bg-[#141b29] hover:bg-[#1c2538] border border-[#232d42] text-cyan-400 flex items-center justify-center cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!selectedCue}
            onClick={onOpenEditInspector}
            title="Edit Selected Line"
            className="h-7 w-7 rounded-md bg-[#141b29] hover:bg-[#1c2538] disabled:opacity-35 border border-[#232d42] text-amber-300 flex items-center justify-center cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            <Pencil className="w-3 h-3" />
          </button>

          <button
            type="button"
            disabled={cues.length === 0 || (!selectedCue && checkedCueIds.length === 0)}
            onClick={onDeleteSelectedOrChecked}
            title="Delete Selected Line"
            className="h-7 w-7 rounded-md bg-[#26131a] hover:bg-[#351822] disabled:opacity-35 border border-rose-500/50 text-rose-300 flex items-center justify-center cursor-pointer disabled:cursor-not-allowed shrink-0"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
          <button
            type="button"
            onClick={() => filePickerRef.current?.click()}
            title="Add MP3 / WAV / SRT files to transcribe"
            className="h-7 px-2 rounded-md bg-[#141b29] hover:bg-[#1c2638] border border-[#253047] text-zinc-200 text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3 h-3 text-cyan-400" />
            <span>MP3/SRT</span>
          </button>

          <button
            type="button"
            disabled={isBatchRunning}
            onClick={() => {
              if (batchFiles.length > 0) {
                onRunBatch();
              } else {
                filePickerRef.current?.click();
              }
            }}
            className="h-7 px-2.5 rounded-md bg-[#0b2733] hover:bg-[#0f3647] border border-cyan-400/70 text-cyan-200 text-[10.5px] font-bold tracking-wide flex items-center gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isBatchRunning && <Loader2 className="w-3 h-3 animate-spin text-cyan-300" />}
            <span>{isBatchRunning ? 'TRANSCRIBING...' : 'TRANSCRIBE'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowVoiceProfileCol((v) => !v)}
            title={
              showVoiceProfileCol
                ? 'បិទប្លង់តួប្រុស/តួស្រី (Hide Voice Profile Column)'
                : 'បើកប្លង់តួប្រុស/តួស្រី (Show Voice Profile Column)'
            }
            className={`h-7 px-2 rounded-md border text-[10.5px] font-km font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
              !showVoiceProfileCol
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-[#141b29] hover:bg-[#1c2538] border-[#232d42] text-zinc-300'
            }`}
          >
            {showVoiceProfileCol ? (
              <EyeOff className="w-3 h-3 text-amber-300" />
            ) : (
              <Users className="w-3 h-3 text-cyan-400" />
            )}
            <span>{showVoiceProfileCol ? 'បិទប្លង់តួ' : 'បើកប្លង់តួ'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowToolsPanel((v) => !v)}
            title="បង្ហាញ / លាក់ផ្ទាំងឧបករណ៍បន្ថែម (STT, ភាសា, ប្រព័ន្ធសំឡេង, កំណត់នាទី)"
            className={`h-7 px-2 rounded-md border text-[10.5px] font-km font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
              showToolsPanel
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-[#141b29] hover:bg-[#1c2538] border-[#232d42] text-zinc-300'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3 text-cyan-400" />
            <span>ឧបករណ៍</span>
            {showToolsPanel ? (
              <ChevronUp className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )}
          </button>

          <button
            type="button"
            onClick={onToggleExpandTable}
            title={
              isTableExpanded
                ? 'បង្រួមតារាងវិញ (Show Video Stage)'
                : 'ពង្រីកតារាងអក្សរពេញអេក្រង់ (Full Table View)'
            }
            className={`h-7 px-2 rounded-md border text-[10.5px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
              isTableExpanded
                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                : 'bg-[#141b29] hover:bg-[#1c2538] border-[#232d42] text-zinc-300'
            }`}
          >
            {isTableExpanded ? (
              <Minimize2 className="w-3 h-3" />
            ) : (
              <Maximize2 className="w-3 h-3 text-cyan-300" />
            )}
            <span>{isTableExpanded ? 'Video' : 'Full'}</span>
          </button>

          {onToggleTopHeaderHidden && (
            <button
              type="button"
              onClick={onToggleTopHeaderHidden}
              title={
                isTopHeaderHidden
                  ? 'បង្ហាញផ្ទាំងខាងលើ (Show Top Studio Bar)'
                  : 'លាក់ផ្ទាំងខាងលើ (Hide Top Studio Bar)'
              }
              className={`h-7 px-2 rounded-md border text-[10.5px] font-km flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                !isTopHeaderHidden
                  ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                  : 'bg-[#141b29] hover:bg-[#1c2538] border-[#232d42] text-zinc-300'
              }`}
            >
              <PanelTop className="w-3 h-3 text-cyan-400" />
              <span>{isTopHeaderHidden ? 'របារលើ' : 'លាក់លើ'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Always-Accessible Manual Single-Line Voice Changer Strip (strictly 1 selected cue, zero crossover) */}
      {onUpdateCueVoiceEffect && showVoiceChangerBar && (() => {
        const currentCueFx = selectedCue ? resolveCueVoiceEffect(selectedCue, characters) : 'none';
        const draftFx = selectedCue ? (draftFxByCue[selectedCue.id] ?? currentCueFx) : 'none';
        const isFxApplied = currentCueFx !== 'none';
        const isPendingChange = selectedCue ? draftFx !== currentCueFx : false;
        return (
          <div className="px-2.5 py-1.5 bg-[#120f1f] border-b border-violet-500/30 flex items-center justify-between gap-2 flex-wrap shrink-0">
            <div className="flex items-center gap-2 min-w-0 flex-wrap flex-1">
              <div className="flex items-center gap-1.5 shrink-0">
                <Wand2 className="w-3.5 h-3.5 text-violet-300" />
                <span className="text-[11px] font-bold text-violet-200 whitespace-nowrap">
                  Voice Changer
                </span>
                {selectedCue ? (
                  <span
                    title={selectedCue.kmText || ''}
                    className="px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/45 text-[10px] font-km text-violet-100 whitespace-nowrap max-w-[180px] truncate"
                  >
                    ឃ្លា #{selectedDisplayIndex + 1}
                    {selectedCue.kmText ? `: ${selectedCue.kmText}` : ''}
                  </span>
                ) : (
                  <span className="text-[10px] font-km text-zinc-400 whitespace-nowrap">
                    សូមជ្រើសឃ្លា Subtitle ១ ដើម្បីដាក់សំឡេងប្លែក
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 flex-wrap">
                {VOICE_EFFECT_OPTIONS.map((eff) => {
                  const isDraftSelected = selectedCue ? draftFx === eff.id : eff.id === 'none';
                  const isCurrentlyActive = selectedCue && currentCueFx === eff.id && eff.id !== 'none';
                  return (
                    <button
                      key={eff.id}
                      type="button"
                      disabled={!selectedCue}
                      onClick={() => {
                        if (!selectedCue) return;
                        setDraftFxByCue((prev) => ({ ...prev, [selectedCue.id]: eff.id }));
                      }}
                      title={`${eff.khLabel} (${eff.enLabel}) — ${eff.description}`}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-km border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors ${
                        isDraftSelected && eff.id !== 'none'
                          ? 'bg-violet-500 border-violet-300 text-white font-semibold'
                          : isCurrentlyActive
                            ? 'bg-violet-500/25 border-violet-400/70 text-violet-100 font-semibold'
                            : isDraftSelected && eff.id === 'none'
                              ? 'bg-[#1c2335] border-zinc-400/50 text-zinc-100 font-semibold'
                              : 'bg-[#0b0e18] hover:bg-violet-500/20 border-[#282d46] text-zinc-300'
                      }`}
                    >
                      {eff.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onPreviewCueVoiceEffect && (
                <button
                  type="button"
                  disabled={!selectedCue || !selectedCue.audioUrl}
                  onClick={() => {
                    if (selectedCue) onPreviewCueVoiceEffect(selectedCue.id, draftFx);
                  }}
                  title={
                    selectedCue?.audioUrl
                      ? `សាកស្តាប់ "${getVoiceEffectMeta(draftFx).khLabel}" លើឃ្លា #${selectedDisplayIndex + 1}`
                      : 'សូមបង្កើតសំឡេងសម្រាប់ឃ្លានេះជាមុនសិន'
                  }
                  className="h-6 px-2 rounded bg-[#142238] hover:bg-cyan-500/25 disabled:opacity-40 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-km font-semibold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <Volume2 className="w-3 h-3" />
                  <span>សាកស្តាប់</span>
                </button>
              )}
              <button
                type="button"
                disabled={!selectedCue}
                onClick={() => {
                  if (selectedCue) onUpdateCueVoiceEffect(selectedCue.id, draftFx);
                }}
                title={
                  selectedCue
                    ? `ចុចដាក់ "${getVoiceEffectMeta(draftFx).khLabel}" លើតែឃ្លា #${selectedDisplayIndex + 1} មួយគត់`
                    : 'ជ្រើសឃ្លា Subtitle ជាមុនសិន'
                }
                className={`h-6 px-2.5 rounded text-[10.5px] font-km font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap transition-colors ${
                  isPendingChange
                    ? 'bg-violet-500 hover:bg-violet-400 text-white'
                    : isFxApplied
                      ? 'bg-violet-500/30 hover:bg-violet-500/45 border border-violet-400/60 text-violet-100'
                      : 'bg-[#232940] hover:bg-violet-500/35 border border-[#323a5a] text-zinc-200'
                }`}
              >
                {isPendingChange ? 'ដាក់ (រក្សាទុក)' : 'ដាក់'}
              </button>
              {selectedCue && isFxApplied && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftFxByCue((prev) => ({ ...prev, [selectedCue.id]: 'none' }));
                    onUpdateCueVoiceEffect(selectedCue.id, 'none');
                  }}
                  title={`ដក Voice Changer ចេញពីឃ្លា #${selectedDisplayIndex + 1}`}
                  className="h-6 px-1.5 rounded bg-[#2a1520] hover:bg-rose-500/30 border border-rose-500/45 text-rose-200 text-[10px] font-km cursor-pointer whitespace-nowrap flex items-center gap-0.5"
                >
                  <X className="w-3 h-3" />
                  <span>ដកចេញ</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowVoiceChangerBar(false)}
                title="លាក់របារ Voice Changer"
                aria-label="Hide Voice Changer bar"
                className="p-1 rounded hover:bg-[#231d36] text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Collapsible Hidden Tools Panel (Opens inline cleanly only when clicked, never covers subtitle text) */}
      {showToolsPanel && (
        <div className="px-3 py-1.5 bg-[#0b1019] border-b border-[#1c2433] flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <label className="flex items-center gap-1 bg-[#141b29] border border-[#232d42] rounded-md px-2 py-1 text-[11px]">
              <span className="text-cyan-400 font-semibold shrink-0">STT:</span>
              <select
                value={model === 'gemini-3.1-flash-lite' ? 'gemini-3.5-flash-lite' : model}
                onChange={(e) => onModelChange(e.target.value)}
                className="bg-transparent text-zinc-100 focus:outline-none cursor-pointer text-[11px] max-w-[145px]"
              >
                <option value="gemini-4-hydrogen" className="bg-[#0f141e]">
                  Gemini 4 Hydrogen (Smart + Fast)
                </option>
                <option value="gemini-3.5-flash-lite" className="bg-[#0f141e]">
                  Gemini 3.5 Flash Lite (Ultra Fast)
                </option>
              </select>
            </label>

            <label className="flex items-center gap-1 bg-[#141b29] border border-[#232d42] rounded-md px-2 py-1 text-[11px]">
              <span className="text-zinc-400">Dub:</span>
              <select
                value={targetLang}
                onChange={(e) => onTargetLangChange(e.target.value)}
                className="bg-transparent text-zinc-100 font-km focus:outline-none cursor-pointer text-[11px]"
              >
                <option value="Khmer" className="bg-[#0f141e]">
                  Khmer · ភាសាខ្មែរ
                </option>
                <option value="English" className="bg-[#0f141e]">
                  English
                </option>
                <option value="Thai" className="bg-[#0f141e]">
                  Thai · ភាសាថៃ
                </option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-zinc-300 cursor-pointer whitespace-nowrap select-none">
              <input
                type="checkbox"
                checked={showChineseSub}
                onChange={(e) => onToggleChineseSub(e.target.checked)}
                className="accent-cyan-400"
              />
              <span>Keep Chinese</span>
            </label>

            <div className="flex items-center gap-1 bg-[#141b29] border border-[#232d42] rounded-md px-2 py-0.5 text-[11px]">
              <Clock className="w-3 h-3 text-cyan-400 shrink-0" />
              <input
                type="text"
                value={rangeStart}
                onChange={(e) => onRangeStartChange(e.target.value)}
                placeholder="ពី 00:00"
                aria-label="MP3 translate start time"
                className="w-[62px] bg-transparent font-mono-tabular text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <span className="text-zinc-500">–</span>
              <input
                type="text"
                value={rangeEnd}
                onChange={(e) => onRangeEndChange(e.target.value)}
                placeholder="ដល់ End"
                aria-label="MP3 translate end time"
                className="w-[62px] bg-transparent font-mono-tabular text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
          </div>

          <span className="text-[11px] text-zinc-400 font-mono-tabular whitespace-nowrap">
            {selectedCue
              ? `Line ${selectedDisplayIndex + 1} · ${selectedDur.toFixed(2)}s`
              : `${cues.length} lines`}
          </span>
        </div>
      )}

      {/* Live Batch Progress / Queued Files Strip */}
      {(progressVisible || batchFiles.length > 0) && (
        <div className="px-3 py-1 bg-[#0b1019] border-b border-[#1b2332] flex items-center justify-between gap-3 flex-wrap text-[11px] shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap">
            {batchFiles.map((bf) => (
              <div
                key={bf.id}
                className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#141c2b] border border-[#243047] max-w-[240px]"
              >
                <span className="truncate text-zinc-200 font-medium">{bf.name}</span>
                <span
                  className={`text-[10px] font-km truncate ${
                    bf.isError ? 'text-rose-400' : bf.done ? 'text-emerald-400' : 'text-cyan-300'
                  }`}
                >
                  {bf.status}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveBatchFile(bf.id)}
                  aria-label={`Remove ${bf.name}`}
                  className="text-zinc-500 hover:text-rose-400 cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>

          {progressVisible && (
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-cyan-300 font-km text-[10px]">{progressLabel}</span>
              <div className="w-24 h-1.5 bg-[#1b2232] rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(8, progressPercent))}%` }}
                />
              </div>
              <span className="font-mono-tabular text-amber-300 text-[10px]">
                {formatTimeShort(elapsedSeconds)}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Inline Error Alert Banner (Dismissible + Actionable) */}
      {(batchError || voiceError) && (
        <div className="mx-3 mt-1.5 p-2 rounded-lg bg-rose-500/10 border border-rose-500/35 text-[11px] text-rose-200 flex items-center justify-between gap-2 flex-wrap shrink-0">
          <span className="font-km leading-snug">{voiceError || batchError}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {voiceError && cues.length > 0 && (
              <button
                type="button"
                onClick={onRetryDubAll}
                className="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 text-[10px] font-km cursor-pointer flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                <span>សាកល្បងម្ដងទៀត</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (voiceError) onDismissVoiceError();
                if (batchError) onDismissBatchError();
              }}
              aria-label="Dismiss error"
              className="p-0.5 text-rose-300 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Row 3: Full-Width Crisp Grid Subtitle & Character Voice Table */}
      <div className="flex-1 overflow-auto min-h-0">
        {cues.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center text-zinc-500 text-xs space-y-2">
            <p className="font-km text-sm text-zinc-300">មិនទាន់មានឃ្លាសន្ទនានៅឡើយទេ</p>
            <p className="text-[11px]">
              Click <strong className="text-cyan-300">MP3/SRT</strong> or{' '}
              <strong className="text-cyan-300">TRANSCRIBE</strong> above, or click{' '}
              <strong className="text-zinc-200">+ Add Line</strong>.
            </p>
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-[#0b0f17] border-b border-[#1f293c] text-[10.5px] font-semibold tracking-wider text-zinc-400 uppercase">
              <tr>
                <th className="w-8 px-1.5 py-2 text-center border-r border-[#182030]">
                  <input
                    type="checkbox"
                    aria-label="Select all lines"
                    checked={allChecked}
                    onChange={onToggleCheckAll}
                    className="accent-cyan-400 cursor-pointer"
                  />
                </th>
                <th className="w-[56px] px-1.5 py-2 border-r border-[#182030]">Start</th>
                <th className="w-[56px] px-1.5 py-2 border-r border-[#182030]">End</th>
                <th className="px-2.5 py-2 border-r border-[#182030]">Dub Text</th>
                {showVoiceProfileCol && (
                  <th className="w-[164px] px-1.5 py-2 border-r border-[#182030]">
                    <div className="flex items-center justify-between gap-1">
                      <span>Voice Profile</span>
                      <button
                        type="button"
                        onClick={() => setShowVoiceProfileCol(false)}
                        title="បិទប្លង់តួប្រុស/តួស្រី (Hide Voice Profile)"
                        aria-label="Hide Voice Profile column"
                        className="p-0.5 rounded hover:bg-[#1d273b] text-zinc-400 hover:text-amber-300 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </th>
                )}
                <th className="w-[96px] px-1.5 py-2 text-center border-r border-[#182030]">Audio</th>
                <th className="w-[128px] px-1.5 py-2 text-center font-km">តួនាទីសំឡេង</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#171f2e] text-[12px]">
              {cues.map((cue) => {
                const charIdx = characters.findIndex((c) => c.id === cue.characterId);
                const char = charIdx >= 0 ? characters[charIdx] : characters[0];
                const charCode = getCharacterCode(char, Math.max(0, charIdx));
                const isSelected = cue.id === selectedCueId;
                const isChecked = checkedCueIds.includes(cue.id);
                const isPlayingCue = activeTestCueId === cue.id || activeTimelineCueId === cue.id;
                const isEditingInline = editingCueId === cue.id;

                const statusDotClass =
                  cue.dubStatus === 'generating'
                    ? 'bg-cyan-400'
                    : cue.dubStatus === 'error'
                      ? 'bg-rose-500'
                      : cue.audioUrl
                        ? 'bg-emerald-400'
                        : 'bg-zinc-600';

                const roleGender = cue.detectedGender || char?.gender || 'male';
                const roleAge = cue.detectedAgeGroup || char?.ageGroup || 'adult';
                const roleLabel =
                  cue.detectedRoleLabel || getKhmerVoiceRoleLabel(roleGender, roleAge);
                const isChildRole = roleAge === 'child' || roleLabel.includes('កូនក្មេង');
                const isElderRole = roleAge === 'elder' || roleLabel.includes('ចាស់');
                const isFemaleRole = roleGender === 'female';
                const hasImportedRoleVoice = Boolean(
                  char && (char.customSampleUrl || char.vaultClipId || char.cloningMode)
                );
                const roleBadgeStyle = isChildRole
                  ? 'bg-cyan-500/15 border-cyan-400/50 text-cyan-200'
                  : isElderRole
                    ? isFemaleRole
                      ? 'bg-violet-500/15 border-violet-400/50 text-violet-200'
                      : 'bg-amber-500/15 border-amber-400/50 text-amber-200'
                    : isFemaleRole
                      ? 'bg-pink-500/15 border-pink-400/50 text-pink-200'
                      : 'bg-sky-500/15 border-sky-400/50 text-sky-200';

                return (
                  <tr
                    key={cue.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(cue.id, el);
                      else rowRefs.current.delete(cue.id);
                    }}
                    onClick={() => onSelectCue(cue)}
                    className={`cursor-pointer transition-colors ${
                      isPlayingCue
                        ? 'bg-[#122b36]'
                        : isChecked
                          ? 'bg-[#101c2d]'
                          : isSelected
                            ? 'bg-[#152033]'
                            : 'hover:bg-[#111826]'
                    }`}
                  >
                    <td
                      className={`px-1.5 py-1.5 text-center border-r border-[#182030] ${
                        isChecked ? 'border-l-2 border-l-cyan-400' : ''
                      }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleCheckCue(cue.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => {}}
                        className="accent-cyan-400 cursor-pointer"
                      />
                    </td>

                    <td className="px-1.5 py-1.5 font-mono-tabular text-[10.5px] text-zinc-300 whitespace-nowrap border-r border-[#182030]">
                      {formatTableTime(cue.start)}
                    </td>

                    <td className="px-1.5 py-1.5 font-mono-tabular text-[10.5px] text-zinc-400 whitespace-nowrap border-r border-[#182030]">
                      {formatTableTime(cue.end)}
                    </td>

                    <td
                      className="px-2.5 py-1.5 border-r border-[#182030] min-w-0 group"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingCueId(cue.id);
                        setDraftKmText(
                          cue.kmText === 'បញ្ចូលអត្ថបទភាសាខ្មែរ...' ? '' : cue.kmText
                        );
                      }}
                    >
                      {isEditingInline ? (
                        <input
                          autoFocus
                          type="text"
                          value={draftKmText}
                          onChange={(e) => setDraftKmText(e.target.value)}
                          onBlur={() => commitInlineEdit(cue.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitInlineEdit(cue.id);
                            if (e.key === 'Escape') setEditingCueId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          placeholder="វាយអត្ថបទខ្មែរ រួចចុច Enter ដើម្បីបង្កើតសំឡេង..."
                          className="w-full bg-[#090d14] border border-cyan-400 rounded px-2 py-0.5 text-[12px] font-km text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                        />
                      ) : (
                        <div className="flex items-start justify-between gap-1.5 min-w-0">
                          <div className="space-y-0.5 min-w-0 flex-1">
                            <p className="font-km text-[12px] font-medium text-zinc-100 leading-snug break-words">
                              {cue.kmText || (
                                <span className="text-amber-400/80 italic">
                                  Enter script text to generate voice...
                                </span>
                              )}
                            </p>
                            {showChineseSub && cue.zhText && (
                              <p className="text-[10.5px] text-zinc-500 leading-snug break-words">
                                {cue.zhText}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectCue(cue);
                              setEditingCueId(cue.id);
                              setDraftKmText(
                                cue.kmText === 'បញ្ចូលអត្ថបទភាសាខ្មែរ...' ? '' : cue.kmText
                              );
                            }}
                            title="វាយអត្ថបទខ្មែរ ហើយបង្កើតសំឡេងក្នុង Subtitle"
                            aria-label="Edit subtitle script text"
                            className="p-1 rounded opacity-55 group-hover:opacity-100 hover:bg-[#1a2438] text-zinc-400 hover:text-cyan-300 cursor-pointer shrink-0 transition-opacity"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </td>

                    {showVoiceProfileCol && (
                      <td className="px-1.5 py-1.5 border-r border-[#182030]" onClick={(e) => e.stopPropagation()}>
                        <div className="space-y-1">
                          <div className="flex items-center gap-1 min-w-0">
                            <span
                              title={char.customSampleName ? `${char.name} (${char.customSampleName})` : char.name}
                              className={`text-[9.5px] font-mono-tabular font-bold px-1 py-0.5 rounded shrink-0 ${
                                char.vaultClipId
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : char.gender === 'female'
                                    ? 'bg-pink-500/20 text-pink-300'
                                    : 'bg-sky-500/20 text-sky-300'
                              }`}
                            >
                              {charCode}
                            </span>
                            <select
                              aria-label="Character voice for line"
                              value={cue.characterId}
                              onChange={(e) => onAssignCharacter(cue.id, e.target.value)}
                              className="flex-1 min-w-0 bg-[#111826] border border-[#232f45] hover:border-cyan-500/60 rounded px-1 py-1 text-[10.5px] font-km text-zinc-100 focus:outline-none focus:border-cyan-400 cursor-pointer truncate"
                            >
                              {characters.map((ch, cIdx) => (
                                <option key={ch.id} value={ch.id} className="bg-[#0e131d]">
                                  [{getCharacterCode(ch, cIdx)}] {ch.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => onSpeakCue(cue)}
                              title={`ចុចនិយាយសំឡេងតួអង្គ ${char.name}`}
                              className={`px-1.5 py-1 rounded border text-[10px] font-semibold shrink-0 cursor-pointer transition-colors ${
                                isPlayingCue
                                  ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                                  : 'bg-[#141d2e] hover:bg-cyan-500/20 border-[#28354d] text-cyan-300'
                              }`}
                            >
                              {isPlayingCue ? (
                                <Square className="w-2.5 h-2.5 fill-current" />
                              ) : (
                                <Volume2 className="w-3 h-3" />
                              )}
                            </button>
                          </div>

                          {onUpdateCueVoiceEffect && (() => {
                            const resolvedEff = resolveCueVoiceEffect(cue, characters);
                            const draftEff = draftFxByCue[cue.id] ?? resolvedEff;
                            const isEffectActive = resolvedEff !== 'none';
                            const isPending = draftEff !== resolvedEff;
                            return (
                              <div className="flex items-center gap-1 min-w-0">
                                <span
                                  className={`text-[9px] font-km px-1 py-0.5 rounded shrink-0 ${
                                    isEffectActive
                                      ? 'bg-violet-500/25 text-violet-200 font-semibold'
                                      : 'bg-[#121826] text-zinc-500'
                                  }`}
                                  title="Voice Changer សម្រាប់តែឃ្លានេះ ១ គត់ (មិនឆ្លងទៅឃ្លាផ្សេង)"
                                >
                                  FX
                                </span>
                                <select
                                  aria-label="Voice Changer effect for this single line"
                                  value={draftEff}
                                  onChange={(e) => {
                                    const nextFx = e.target.value as VoiceEffectId;
                                    setDraftFxByCue((prev) => ({ ...prev, [cue.id]: nextFx }));
                                  }}
                                  className={`flex-1 min-w-0 rounded px-1 py-0.5 text-[10px] font-km border focus:outline-none cursor-pointer truncate ${
                                    isEffectActive
                                      ? 'bg-violet-500/15 border-violet-400/55 text-violet-200 font-semibold'
                                      : 'bg-[#0e131e] border-[#1f293c] text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {VOICE_EFFECT_OPTIONS.map((eff) => (
                                    <option key={eff.id} value={eff.id} className="bg-[#0e131d] text-zinc-100">
                                      {eff.khLabel}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  onClick={() => onUpdateCueVoiceEffect(cue.id, draftEff)}
                                  title="ចុចប៊ូតុងនេះដើម្បីដាក់ Effect លើតែឃ្លានេះ ១ គត់"
                                  className={`px-1 py-0.5 rounded text-[9.5px] font-km font-semibold shrink-0 cursor-pointer transition-colors ${
                                    isPending
                                      ? 'bg-violet-500 hover:bg-violet-400 text-white'
                                      : isEffectActive
                                        ? 'bg-violet-500/20 hover:bg-violet-500/35 text-violet-200'
                                        : 'bg-[#1a2033] hover:bg-violet-500/30 text-zinc-300'
                                  }`}
                                >
                                  ដាក់
                                </button>
                              </div>
                            );
                          })()}
                        </div>
                      </td>
                    )}

                    <td className="px-1.5 py-1.5 border-r border-[#182030]" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-center gap-1">
                        <span
                          title={
                            cue.dubStatus === 'error'
                              ? 'Needs retry'
                              : cue.audioUrl
                                ? `${char.name} ready (${(cue.audioDuration ?? 0).toFixed(1)}s / ${Math.max(0.1, cue.end - cue.start).toFixed(1)}s)`
                                : 'Pending'
                          }
                          className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`}
                        />
                        <button
                          type="button"
                          title={isPlayingCue ? 'Stop speaking' : `Speak line (${char.name})`}
                          onClick={() => onSpeakCue(cue)}
                          className="p-1 rounded hover:bg-cyan-500/15 text-zinc-200 hover:text-cyan-300 cursor-pointer"
                        >
                          {isPlayingCue ? (
                            <Square className="w-3 h-3 fill-current text-cyan-300" />
                          ) : (
                            <Play className="w-3 h-3 fill-current" />
                          )}
                        </button>
                        <button
                          type="button"
                          title="Regenerate smooth individual character voice"
                          onClick={() => onRegenerateCue(cue)}
                          className="p-1 rounded hover:bg-emerald-500/15 text-zinc-400 hover:text-emerald-300 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                        {typeof cue.audioDuration === 'number' && cue.audioDuration > 0 && (
                          <span
                            title={`រយៈពេលសំឡេងនិយាយ ${cue.audioDuration.toFixed(1)}s / ចន្លោះ Subtitle ${(cue.end - cue.start).toFixed(1)}s`}
                            className="text-[9.5px] font-mono-tabular text-zinc-400 shrink-0"
                          >
                            {cue.audioDuration.toFixed(1)}s
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-1.5 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                      {(() => {
                        const normalizedRoleKey = `${roleGender}:${isChildRole ? 'child' : isElderRole ? 'elder' : 'adult'}`;
                        const activeCueFx = resolveCueVoiceEffect(cue, characters);
                        return (
                          <div className="inline-flex flex-col items-center gap-0.5 max-w-full">
                            <div
                              title={
                                hasImportedRoleVoice
                                  ? `ចុចដើម្បីដូរតួនាទី (${roleLabel}) • ភ្ជាប់សំឡេង "${char.name}" រួចរាល់`
                                  : `ចុចដើម្បីដូរតួនាទី (${roleLabel}) • សូមបញ្ចូលសំឡេង "${roleGender === 'female' ? 'ស្រី' : 'ប្រុស'}" ដើម្បីឲ្យត្រូវភេទ`
                              }
                              className={`relative inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md border text-[10.5px] font-km font-semibold max-w-full cursor-pointer transition-colors hover:brightness-110 ${roleBadgeStyle}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 pointer-events-none ${
                                  hasImportedRoleVoice && char?.gender === roleGender
                                    ? 'bg-emerald-400'
                                    : 'bg-amber-400'
                                }`}
                              />
                              {onSwitchCueRole ? (
                                <select
                                  aria-label={`Change role for subtitle line`}
                                  value={normalizedRoleKey}
                                  onChange={(e) => {
                                    const [nextG, nextA] = e.target.value.split(':') as [
                                      VoiceGender,
                                      AgeGroup,
                                    ];
                                    onSwitchCueRole(cue.id, nextG, nextA);
                                  }}
                                  className="bg-transparent text-current font-km font-semibold text-[10.5px] focus:outline-none cursor-pointer pr-0.5 max-w-[94px]"
                                >
                                  <option value="male:adult" className="bg-[#0e131d] text-sky-200">
                                    ប្រុស
                                  </option>
                                  <option value="female:adult" className="bg-[#0e131d] text-pink-200">
                                    ស្រី
                                  </option>
                                  <option value="male:child" className="bg-[#0e131d] text-cyan-200">
                                    ក្មេងប្រុស
                                  </option>
                                  <option value="female:child" className="bg-[#0e131d] text-cyan-200">
                                    ក្មេងស្រី
                                  </option>
                                  <option value="male:elder" className="bg-[#0e131d] text-amber-200">
                                    ចាស់ប្រុស
                                  </option>
                                  <option value="female:elder" className="bg-[#0e131d] text-violet-200">
                                    ចាស់ស្រី
                                  </option>
                                </select>
                              ) : (
                                <span className="truncate pr-1">{roleLabel}</span>
                              )}
                            </div>
                            {activeCueFx !== 'none' && (
                              <span
                                title={`Effect សម្រាប់តែឃ្លានេះ: ${getVoiceEffectMeta(activeCueFx).khLabel}`}
                                className="px-1 py-px rounded bg-violet-500/20 border border-violet-400/45 text-[9px] font-km text-violet-200 truncate max-w-full"
                              >
                                {getVoiceEffectMeta(activeCueFx).shortLabel}
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Table Footer Status Legend */}
      <div className="h-7 px-3 bg-[#0b0f17] border-t border-[#1c2433] flex items-center justify-between text-[10px] text-zinc-400 shrink-0">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>Ready</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
            <span>Needs a retry</span>
          </span>
          <span className="hidden sm:inline text-zinc-500 font-km">
            ចុចរូបសំឡេងខាងតួអង្គដើម្បីនិយាយ • ចុច 2 ដងលើអក្សរខ្មែរដើម្បីកែសម្រួល
          </span>
        </div>
        <span className="font-mono-tabular text-zinc-500">
          {cues.filter((c) => Boolean(c.audioUrl)).length} / {cues.length} dubbed
        </span>
      </div>
    </section>
  );
};
