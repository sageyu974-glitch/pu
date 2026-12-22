import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Globe,
  Loader2,
  Mic,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  Character,
  SubtitleCue,
  TimelineTrackHeights,
  TimelineVideoClip,
} from '../types/studio';
import { formatTimeShort } from '../utils/audioUtils';
import type { VoxCpmLayoutPlacement } from './VoxCpmPanel';
import { ResizeHandle } from './ResizeHandle';

const DEFAULT_TRACK_HEIGHTS: TimelineTrackHeights = {
  video: 44,
  sound: 38,
  subtitle: 38,
  audio: 44,
};

interface TimelinePanelProps {
  cues: SubtitleCue[];
  characters: Character[];
  totalDuration: number;
  currentTime: number;
  pxPerSec: number;
  selectedType: 'cue' | 'character' | null;
  selectedId: string | null;
  checkedCount: number;
  isDubbingAll: boolean;
  exactSyncLock: boolean;
  autoDuck: boolean;
  hasSourceAudioBuffer: boolean;
  hasLoadedMedia?: boolean;
  stageTitle: string;
  voxLayout?: VoxCpmLayoutPlacement;
  panelHeight?: number;
  toolsWidth?: number;
  trackHeights?: TimelineTrackHeights;
  videoClip?: TimelineVideoClip | null;
  importedMediaCount?: number;
  onDragToolsWidth?: (deltaPx: number) => void;
  onResetToolsWidth?: () => void;
  onDragTrackHeight?: (track: keyof TimelineTrackHeights, deltaPx: number) => void;
  onResetTrackHeight?: (track: keyof TimelineTrackHeights) => void;
  onDropMediaToVideoTrack?: (mediaId: string, dropTimeSec: number) => void;
  onDropFilesToVideoTrack?: (files: FileList, dropTimeSec: number) => void;
  onUpdateVideoClipTiming?: (
    timelineStart: number,
    inPoint: number,
    clipDuration: number
  ) => void;
  onRemoveVideoClip?: () => void;
  onZoomChange: (px: number) => void;
  onScrub: (sec: number) => void;
  onSelectCue: (cue: SubtitleCue) => void;
  onUpdateCueTiming: (cueId: string, newStart: number, newEnd: number) => void;
  onOpenSubtitleVoiceAttach: (cueId?: string) => void;
  onGenerateVoiceAll: () => void;
  onStopGenerateVoice: () => void;
  onBatchDubChecked: () => void;
  onSnapSync: () => void;
  onFitAllAudioExact?: () => void;
  onSplitAtPlayhead: () => void;
  onToggleSyncLock: (val: boolean) => void;
  onToggleAutoDuck: (val: boolean) => void;
  onSelectCloneChar: (charId: string) => void;
  onOpenTool: (tool: 'voices' | 'import' | 'inspector' | 'batch' | 'voxcpm') => void;
  videoVocalMode?: 'keep_vocal' | 'remove_vocal';
  isExtractingBgm?: boolean;
  onToggleVideoVocalMode?: () => void;
}

type DragState =
  | {
      kind: 'cue';
      cueId: string;
      mode: 'move' | 'resize-start' | 'resize-end';
      originX: number;
      origStart: number;
      origEnd: number;
      curStart: number;
      curEnd: number;
      moved: boolean;
    }
  | {
      kind: 'video';
      mode: 'move' | 'resize-start' | 'resize-end';
      originX: number;
      origTimelineStart: number;
      origInPoint: number;
      origClipDuration: number;
      sourceDuration: number;
      curTimelineStart: number;
      curInPoint: number;
      curClipDuration: number;
      moved: boolean;
    };

function formatTimelineClock(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  cues,
  characters,
  totalDuration,
  currentTime,
  pxPerSec,
  selectedType,
  selectedId,
  checkedCount,
  isDubbingAll,
  exactSyncLock,
  autoDuck,
  hasSourceAudioBuffer,
  hasLoadedMedia = false,
  stageTitle,
  voxLayout = 'hidden',
  panelHeight = 200,
  toolsWidth = 190,
  trackHeights = DEFAULT_TRACK_HEIGHTS,
  videoClip = null,
  importedMediaCount = 0,
  onDragToolsWidth,
  onResetToolsWidth,
  onDragTrackHeight,
  onResetTrackHeight,
  onDropMediaToVideoTrack,
  onDropFilesToVideoTrack,
  onUpdateVideoClipTiming,
  onRemoveVideoClip,
  onZoomChange,
  onScrub,
  onSelectCue,
  onUpdateCueTiming,
  onOpenSubtitleVoiceAttach,
  onGenerateVoiceAll,
  onStopGenerateVoice,
  onBatchDubChecked,
  onSnapSync,
  onFitAllAudioExact,
  onSplitAtPlayhead,
  onToggleSyncLock,
  onToggleAutoDuck,
  onSelectCloneChar,
  onOpenTool,
  videoVocalMode = 'keep_vocal',
  isExtractingBgm = false,
  onToggleVideoVocalMode,
}) => {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const [videoDropPreviewSec, setVideoDropPreviewSec] = useState<number | null>(null);
  const trackResizeRef = useRef<{
    track: keyof TimelineTrackHeights;
    lastY: number;
  } | null>(null);

  const widthPx = Math.max(960, totalDuration * pxPerSec + 140);
  const step = pxPerSec < 15 ? 15 : pxPerSec < 24 ? 5 : 2;
  const readyCount = cues.filter((c) => Boolean(c.audioUrl)).length;
  const pendingCount = cues.length - readyCount;
  const selectedCue =
    selectedType === 'cue' && selectedId ? cues.find((c) => c.id === selectedId) || null : null;

  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let s = 0; s <= totalDuration; s += step) {
      arr.push(s);
    }
    return arr;
  }, [totalDuration, step]);

  useEffect(() => {
    const handlePointerMove = (ev: PointerEvent) => {
      if (trackResizeRef.current && onDragTrackHeight) {
        const dy = ev.clientY - trackResizeRef.current.lastY;
        if (Math.abs(dy) >= 1) {
          trackResizeRef.current.lastY = ev.clientY;
          onDragTrackHeight(trackResizeRef.current.track, dy);
        }
        return;
      }

      const curr = dragRef.current;
      if (!curr) return;
      const dx = ev.clientX - curr.originX;
      const dt = dx / Math.max(8, pxPerSec);

      if (curr.kind === 'cue') {
        const minLen = 0.3;
        let nextStart = curr.origStart;
        let nextEnd = curr.origEnd;

        if (curr.mode === 'move') {
          const dur = Math.max(minLen, curr.origEnd - curr.origStart);
          nextStart = Math.max(0, Number((curr.origStart + dt).toFixed(2)));
          nextEnd = Number((nextStart + dur).toFixed(2));
        } else if (curr.mode === 'resize-start') {
          nextStart = Math.max(
            0,
            Math.min(curr.origEnd - minLen, Number((curr.origStart + dt).toFixed(2)))
          );
        } else if (curr.mode === 'resize-end') {
          nextEnd = Math.max(curr.origStart + minLen, Number((curr.origEnd + dt).toFixed(2)));
        }

        const updated: DragState = {
          ...curr,
          curStart: nextStart,
          curEnd: nextEnd,
          moved: curr.moved || Math.abs(dx) > 3,
        };
        dragRef.current = updated;
        setDragState(updated);
      } else {
        const minClipLen = 0.5;
        let nextTimelineStart = curr.origTimelineStart;
        let nextInPoint = curr.origInPoint;
        let nextClipDur = curr.origClipDuration;

        if (curr.mode === 'move') {
          const rawStart = Math.max(0, curr.origTimelineStart + dt);
          nextTimelineStart = rawStart < 0.2 ? 0 : Number(rawStart.toFixed(2));
        } else if (curr.mode === 'resize-start') {
          const minDelta = Math.max(-curr.origTimelineStart, -curr.origInPoint);
          const maxDelta = curr.origClipDuration - minClipLen;
          const clampedDt = Math.max(minDelta, Math.min(maxDelta, dt));
          nextTimelineStart = Number((curr.origTimelineStart + clampedDt).toFixed(2));
          nextInPoint = Number((curr.origInPoint + clampedDt).toFixed(2));
          nextClipDur = Number((curr.origClipDuration - clampedDt).toFixed(2));
        } else if (curr.mode === 'resize-end') {
          const maxDur = Math.max(minClipLen, curr.sourceDuration - curr.origInPoint);
          nextClipDur = Number(
            Math.max(minClipLen, Math.min(maxDur, curr.origClipDuration + dt)).toFixed(2)
          );
        }

        const updated: DragState = {
          ...curr,
          curTimelineStart: nextTimelineStart,
          curInPoint: nextInPoint,
          curClipDuration: nextClipDur,
          moved: curr.moved || Math.abs(dx) > 3,
        };
        dragRef.current = updated;
        setDragState(updated);
      }
    };

    const handlePointerUp = () => {
      if (trackResizeRef.current) {
        trackResizeRef.current = null;
        document.body.style.cursor = '';
      }

      const curr = dragRef.current;
      if (!curr) return;
      dragRef.current = null;
      setDragState(null);
      if (curr.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);
        if (curr.kind === 'cue') {
          onUpdateCueTiming(curr.cueId, curr.curStart, curr.curEnd);
        } else {
          onUpdateVideoClipTiming?.(
            curr.curTimelineStart,
            curr.curInPoint,
            curr.curClipDuration
          );
        }
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [pxPerSec, onUpdateCueTiming, onUpdateVideoClipTiming, onDragTrackHeight]);

  const startClipDrag = (
    e: React.PointerEvent,
    cue: SubtitleCue,
    mode: 'move' | 'resize-start' | 'resize-end'
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const initial: DragState = {
      kind: 'cue',
      cueId: cue.id,
      mode,
      originX: e.clientX,
      origStart: cue.start,
      origEnd: cue.end,
      curStart: cue.start,
      curEnd: cue.end,
      moved: false,
    };
    dragRef.current = initial;
    setDragState(initial);
  };

  const startVideoClipDrag = (
    e: React.PointerEvent,
    mode: 'move' | 'resize-start' | 'resize-end'
  ) => {
    if (!videoClip || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    const initial: DragState = {
      kind: 'video',
      mode,
      originX: e.clientX,
      origTimelineStart: videoClip.timelineStart,
      origInPoint: videoClip.inPoint,
      origClipDuration: videoClip.clipDuration,
      sourceDuration: videoClip.sourceDuration,
      curTimelineStart: videoClip.timelineStart,
      curInPoint: videoClip.inPoint,
      curClipDuration: videoClip.clipDuration,
      moved: false,
    };
    dragRef.current = initial;
    setDragState(initial);
  };

  const startTrackHeightResize = (
    e: React.PointerEvent,
    track: keyof TimelineTrackHeights
  ) => {
    if (!onDragTrackHeight || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    trackResizeRef.current = { track, lastY: e.clientY };
    document.body.style.cursor = 'row-resize';
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) return;
    if ((e.target as HTMLElement).closest('.timeline-clip')) return;
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    onScrub(Math.min(totalDuration, x / pxPerSec));
  };

  const computeDropTimeFromClientX = (clientX: number): number => {
    if (!canvasRef.current) return 0;
    const rect = canvasRef.current.getBoundingClientRect();
    const raw = Math.max(0, (clientX - rect.left) / Math.max(8, pxPerSec));
    return raw < 0.35 ? 0 : Number(raw.toFixed(2));
  };

  const canAcceptVideoDrop = (e: React.DragEvent): boolean => {
    const types = Array.from(e.dataTransfer.types || []);
    return (
      types.includes('application/x-khmerdub-media') ||
      types.includes('text/plain') ||
      types.includes('Files')
    );
  };

  const handleVideoTrackDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!canAcceptVideoDrop(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setVideoDropPreviewSec(computeDropTimeFromClientX(e.clientX));
  };

  const handleVideoTrackDrop = (e: React.DragEvent<HTMLDivElement>, forceZero = false) => {
    e.preventDefault();
    e.stopPropagation();
    const dropSec = forceZero ? 0 : computeDropTimeFromClientX(e.clientX);
    setVideoDropPreviewSec(null);

    const mediaId =
      e.dataTransfer.getData('application/x-khmerdub-media') ||
      e.dataTransfer.getData('text/plain');
    if (mediaId && onDropMediaToVideoTrack) {
      onDropMediaToVideoTrack(mediaId.trim(), dropSec);
      return;
    }
    if (e.dataTransfer.files?.length && onDropFilesToVideoTrack) {
      onDropFilesToVideoTrack(e.dataTransfer.files, dropSec);
    }
  };

  const effVideoStart =
    dragState?.kind === 'video' ? dragState.curTimelineStart : videoClip?.timelineStart ?? 0;
  const effVideoInPoint =
    dragState?.kind === 'video' ? dragState.curInPoint : videoClip?.inPoint ?? 0;
  const effVideoDuration =
    dragState?.kind === 'video' ? dragState.curClipDuration : videoClip?.clipDuration ?? 0;
  const isVideoClipModified =
    Boolean(videoClip) &&
    (videoClip!.timelineStart > 0.05 ||
      videoClip!.inPoint > 0.05 ||
      videoClip!.clipDuration < videoClip!.sourceDuration - 0.15);

  return (
    <section
      style={{ height: `${panelHeight}px` }}
      className="bg-[#0b0f17] flex shrink-0 select-none overflow-hidden min-h-[116px]"
    >
      {/* LEFT: TOOLS 2x2 GRID */}
      <aside
        style={{ width: `${toolsWidth}px` }}
        className="bg-[#0d111a] flex flex-col shrink-0 min-w-[130px] overflow-hidden"
      >
        <div className="h-9 px-3 border-b border-[#1c2433] flex items-center justify-between text-[11px] font-semibold tracking-wider text-zinc-300 uppercase shrink-0">
          <span>Tools</span>
        </div>

        <div className="flex-1 p-2 grid grid-cols-2 gap-1.5 overflow-y-auto min-h-0">
          <button
            type="button"
            onClick={() => onOpenTool('voxcpm')}
            title="Open VoxCPM2 Voice Clone Studio & choose workspace layout"
            className={`rounded-lg border flex flex-col items-center justify-center gap-1 text-[11px] cursor-pointer transition-colors p-1.5 ${
              voxLayout !== 'hidden'
                ? 'bg-[#102633] border-cyan-400/60 text-cyan-200'
                : 'bg-[#121825] hover:bg-[#182235] border-[#212b3f] hover:border-cyan-500/50 text-zinc-200'
            }`}
          >
            <Globe className="w-4 h-4 text-cyan-400" />
            <span className="truncate font-medium">VoxCPM2</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTool('import')}
            title="បើក Import Media (ទាញវីដេអូមកដាក់លើ Video Track ដោយខ្លួនឯង)"
            className="relative rounded-lg bg-[#121825] hover:bg-[#182235] border border-[#212b3f] hover:border-cyan-500/50 flex flex-col items-center justify-center gap-1 text-[11px] text-zinc-200 cursor-pointer transition-colors p-1.5"
          >
            {importedMediaCount > 0 && (
              <span className="absolute top-1 right-1 px-1.5 rounded-full bg-cyan-500 text-slate-950 text-[9px] font-bold leading-4 font-mono-tabular">
                {importedMediaCount}
              </span>
            )}
            <Upload className="w-4 h-4 text-cyan-400" />
            <span className="truncate font-medium">Import Media</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTool('inspector')}
            className="rounded-lg bg-[#121825] hover:bg-[#182235] border border-[#212b3f] hover:border-amber-500/50 flex flex-col items-center justify-center gap-1 text-[11px] text-zinc-200 cursor-pointer transition-colors p-1.5"
          >
            <SlidersHorizontal className="w-4 h-4 text-amber-300" />
            <span className="truncate font-medium">Line Editor</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTool('batch')}
            className="rounded-lg bg-[#121825] hover:bg-[#182235] border border-[#212b3f] hover:border-sky-500/50 flex flex-col items-center justify-center gap-1 text-[11px] text-zinc-200 cursor-pointer transition-colors p-1.5"
          >
            <Clock className="w-4 h-4 text-sky-400" />
            <span className="truncate font-medium">Batch / Range</span>
          </button>
        </div>
      </aside>

      {onDragToolsWidth ? (
        <ResizeHandle
          direction="horizontal"
          onDragDelta={onDragToolsWidth}
          onReset={onResetToolsWidth}
          title="ទាញឆ្វេង/ស្ដាំ កែទំហំ Tools Timeline"
        />
      ) : (
        <div className="w-px bg-[#1c2433] shrink-0" />
      )}

      {/* RIGHT: NLE TIMELINE TOOLBAR + 4 TRACKS */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Timeline Action Toolbar */}
        <div className="h-9 px-3 bg-[#0e131d] border-b border-[#1c2433] flex items-center justify-between gap-2 overflow-x-auto shrink-0">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-0.5 rounded bg-[#141c2b] border border-[#232f45] text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
              VoxCPM2 · Own Voice
            </span>

            <button
              type="button"
              onClick={() => onToggleSyncLock(!exactSyncLock)}
              title={
                exactSyncLock
                  ? 'Exact Fit 1:1: កំណត់សំឡេងត្រូវឃ្លានិយាយពិតប្រាកដ មិនឱ្យលើស មិនឱ្យខ្វះ'
                  : 'Natural: plays full natural voice duration at 1.0x'
              }
              className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                exactSyncLock
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
              }`}
            >
              {exactSyncLock ? 'Exact Fit 1:1' : 'Natural 1.0x'}
            </button>

            {isDubbingAll ? (
              <button
                type="button"
                onClick={onStopGenerateVoice}
                className="px-2.5 py-1 rounded bg-rose-500/20 border border-rose-500/60 text-rose-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>Stop Dubbing</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={cues.length === 0}
                onClick={onGenerateVoiceAll}
                className="px-2.5 py-1 rounded bg-[#141b29] hover:bg-cyan-500/20 disabled:opacity-40 border border-cyan-500/50 text-cyan-200 text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3 text-cyan-300" />
                <span>Generate Voice</span>
              </button>
            )}

            <span className="px-2 py-0.5 rounded bg-[#111724] border border-[#20293d] text-[10px] font-mono-tabular text-zinc-300 whitespace-nowrap">
              {readyCount}/{cues.length} ready
            </span>

            <button
              type="button"
              disabled={cues.length === 0 || isDubbingAll}
              onClick={onBatchDubChecked}
              title={
                checkedCount > 0
                  ? `Generate Khmer AI voice for ${checkedCount} checked lines`
                  : 'Generate Khmer AI voice for pending lines'
              }
              className="px-2.5 py-1 rounded bg-[#10262b] hover:bg-[#15353c] border border-cyan-500/40 text-cyan-200 text-[10px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              Batch Dub {checkedCount > 0 ? checkedCount : pendingCount > 0 ? pendingCount : ''}
            </button>

            <button
              type="button"
              disabled={!hasSourceAudioBuffer || cues.length === 0}
              onClick={onSnapSync}
              title="Snap all subtitle timestamps to exact original speech envelope"
              className="px-2.5 py-1 rounded bg-[#102b36] hover:bg-[#143947] disabled:opacity-40 border border-teal-400/50 text-teal-200 text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Wand2 className="w-3 h-3 text-teal-300" />
              <span>Snap Lines {cues.length}</span>
            </button>

            {onFitAllAudioExact && (
              <button
                type="button"
                disabled={readyCount === 0}
                onClick={onFitAllAudioExact}
                title="តម្រឹមប្រវែងសំឡេងទាំងអស់ឱ្យត្រូវឃ្លា 1:1 ភ្លាមៗ (មិនឱ្យលើស មិនឱ្យខ្វះ)"
                className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-400/50 text-emerald-200 text-[10px] font-semibold cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
              >
                តម្រឹម 1:1
              </button>
            )}

            <button
              type="button"
              onClick={() => onToggleAutoDuck(!autoDuck)}
              className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                autoDuck
                  ? 'bg-sky-500/15 border-sky-400/50 text-sky-300'
                  : 'bg-[#141b29] border-[#242e42] text-zinc-400'
              }`}
            >
              Auto Duck
            </button>

            <select
              aria-label="Assign voice for selected subtitle cue"
              disabled={!selectedCue}
              value={selectedCue ? selectedCue.characterId : ''}
              onChange={(e) => {
                if (selectedCue && e.target.value) {
                  onSelectCloneChar(e.target.value);
                }
              }}
              title={
                selectedCue
                  ? 'កំណត់តួអង្គសំឡេងសម្រាប់តែឃ្លាដែលបានជ្រើស (1:1)'
                  : 'ជ្រើសឃ្លា Subtitle ជាមុនសិន'
              }
              className="bg-[#121825] border border-[#243047] rounded px-2 py-1 text-[10px] font-km text-emerald-300 focus:outline-none focus:border-emerald-400 cursor-pointer disabled:opacity-45 max-w-[155px]"
            >
              {!selectedCue && <option value="">តាមតួអង្គនីមួយៗ (1:1)</option>}
              {characters.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  តួ៖ {ch.name}
                  {ch.customSampleUrl ? ' ✓' : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={cues.length === 0}
              onClick={onSplitAtPlayhead}
              title="Split the selected or current cue at the playhead"
              className="px-2 py-1 rounded bg-[#141b29] hover:bg-[#1e283b] border border-[#242e42] text-zinc-200 text-[10px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Scissors className="w-3 h-3 text-amber-300" />
              <span>Split</span>
            </button>

            <button
              type="button"
              onClick={() => onScrub(0)}
              title="Rewind playhead to 0:00"
              className="p-1 rounded hover:bg-[#1a2233] text-zinc-400 hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0 text-zinc-400">
            {dragState && dragState.kind === 'cue' && (
              <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-200 font-mono-tabular text-[10px] whitespace-nowrap">
                {formatTimelineClock(dragState.curStart)} → {formatTimelineClock(dragState.curEnd)} (
                {(dragState.curEnd - dragState.curStart).toFixed(2)}s)
              </span>
            )}
            {dragState && dragState.kind === 'video' && (
              <span className="px-2 py-0.5 rounded bg-blue-500/20 border border-blue-400/50 text-blue-200 font-mono-tabular text-[10px] whitespace-nowrap">
                Video: {formatTimelineClock(dragState.curTimelineStart)} →{' '}
                {formatTimelineClock(dragState.curTimelineStart + dragState.curClipDuration)} (
                {dragState.curClipDuration.toFixed(1)}s)
              </span>
            )}
            <ZoomOut className="w-3.5 h-3.5" />
            <input
              type="range"
              aria-label="Timeline Zoom"
              min={10}
              max={64}
              value={pxPerSec}
              onChange={(e) => onZoomChange(Number(e.target.value))}
              className="w-20"
            />
            <ZoomIn className="w-3.5 h-3.5" />
          </div>
        </div>

        {/* 4 Color-Coded NLE Tracks (Individually Resizable Up/Down) */}
        <div className="flex-1 overflow-auto relative flex">
          {/* Sticky Left Track Header Column */}
          <div className="w-36 bg-[#0d111a] border-r border-[#1c2433] sticky left-0 z-20 shrink-0">
            <div className="h-6 border-b border-[#1c2433] bg-[#0b0f17] px-2.5 flex items-center font-mono-tabular text-[11px] font-semibold text-cyan-300">
              {formatTimelineClock(currentTime)}
            </div>

            {/* Header 1: Video (Accepts drop to 0:00 + vertical resize handle) */}
            <div
              style={{ height: `${trackHeights.video}px` }}
              onDragOver={(e) => {
                if (canAcceptVideoDrop(e)) {
                  e.preventDefault();
                  setVideoDropPreviewSec(0);
                }
              }}
              onDragLeave={() => setVideoDropPreviewSec(null)}
              onDrop={(e) => handleVideoTrackDrop(e, true)}
              className={`relative border-b border-[#171e2c] px-2.5 flex items-center justify-between gap-1 text-[11px] text-zinc-200 transition-colors ${
                videoDropPreviewSec !== null ? 'bg-cyan-500/15' : ''
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-blue-400 shrink-0" />
                <span className="truncate font-medium">Video</span>
              </div>
              {videoClip && onRemoveVideoClip && (
                <button
                  type="button"
                  onClick={onRemoveVideoClip}
                  title="ដកវីដេអូចេញពី Video Track"
                  className="p-0.5 rounded text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'video')}
                  onDoubleClick={() => onResetTrackHeight?.('video')}
                  title="ទាញឡើង/ចុះ ពង្រីកពង្រួមកម្ពស់ Video Track"
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-blue-400/50 z-10"
                />
              )}
            </div>

            {/* Header 2: Sound */}
            <div
              style={{ height: `${trackHeights.sound}px` }}
              className="relative border-b border-[#171e2c] px-2 flex items-center justify-between gap-1 text-[11px] text-zinc-300"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    videoVocalMode === 'remove_vocal' ? 'bg-violet-400' : 'bg-cyan-400'
                  }`}
                />
                <span className="truncate font-medium">Sound</span>
              </div>
              {onToggleVideoVocalMode && (
                <button
                  type="button"
                  onClick={onToggleVideoVocalMode}
                  title={
                    videoVocalMode === 'remove_vocal'
                      ? 'Remove vocal ON (Music Only) — ចុចដើម្បីបើក Keep vocal វិញ'
                      : 'Keep vocal ON — ចុចដើម្បីបិទសំឡេងមនុស្ស ទុកតែភ្លេង (Remove vocal)'
                  }
                  className={`px-1.5 py-0.5 rounded text-[9px] font-semibold border cursor-pointer shrink-0 transition-colors ${
                    videoVocalMode === 'remove_vocal'
                      ? 'bg-violet-500/20 border-violet-400/60 text-violet-200'
                      : 'bg-[#141b29] border-[#253047] text-cyan-300 hover:border-cyan-400/60'
                  }`}
                >
                  {isExtractingBgm
                    ? '...'
                    : videoVocalMode === 'remove_vocal'
                      ? 'No Vocal'
                      : 'Keep'}
                </button>
              )}
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'sound')}
                  onDoubleClick={() => onResetTrackHeight?.('sound')}
                  title="ទាញឡើង/ចុះ ពង្រីកពង្រួមកម្ពស់ Sound Track"
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-cyan-400/50 z-10"
                />
              )}
            </div>

            {/* Header 3: Subtitle */}
            <div style={{ height: `${trackHeights.subtitle}px` }} className="relative border-b border-[#171e2c]">
              <button
                type="button"
                onClick={() => onOpenSubtitleVoiceAttach()}
                title="ចុចដើម្បីបញ្ចូលសំឡេងតួអង្គ ឬសំឡេងខ្លួនឯងចូល Subtitle"
                className="w-full h-full px-2.5 flex items-center justify-between gap-1 text-[11px] text-zinc-200 hover:bg-rose-500/10 cursor-pointer text-left transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                  <span className="truncate font-medium">Subtitle</span>
                </span>
                <Mic className="w-3 h-3 text-rose-400 shrink-0" />
              </button>
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'subtitle')}
                  onDoubleClick={() => onResetTrackHeight?.('subtitle')}
                  title="ទាញឡើង/ចុះ ពង្រីកពង្រួមកម្ពស់ Subtitle Track"
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-rose-400/50 z-10"
                />
              )}
            </div>

            {/* Header 4: Generated Audio */}
            <div
              style={{ height: `${trackHeights.audio}px` }}
              className="relative px-2.5 flex items-center gap-2 text-[11px] text-zinc-200"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="truncate font-medium">Generated Audio</span>
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'audio')}
                  onDoubleClick={() => onResetTrackHeight?.('audio')}
                  title="ទាញឡើង/ចុះ ពង្រីកពង្រួមកម្ពស់ Generated Audio Track"
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-emerald-400/50 z-10"
                />
              )}
            </div>
          </div>

          {/* Tracks Canvas */}
          <div
            ref={canvasRef}
            onClick={handleCanvasClick}
            className="relative flex-1 timeline-grid cursor-pointer"
            style={{ width: `${widthPx}px`, minWidth: `${widthPx}px` }}
          >
            {/* Time Ruler */}
            <div className="h-6 border-b border-[#1c2433] bg-[#0b0f17] relative text-[10px] font-mono-tabular text-zinc-500">
              {ticks.map((s) => (
                <div
                  key={s}
                  className="absolute top-0 bottom-0 border-l border-[#232c40] pl-1 flex items-center"
                  style={{ left: `${s * pxPerSec}px` }}
                >
                  {formatTimeShort(s)}
                </div>
              ))}
            </div>

            {/* Track 1: Video Filmstrip (Manual Drop Zone + Draggable/Resizable Clip) */}
            <div
              style={{ height: `${trackHeights.video}px` }}
              onDragOver={handleVideoTrackDragOver}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setVideoDropPreviewSec(null);
                }
              }}
              onDrop={(e) => handleVideoTrackDrop(e, false)}
              className={`border-b border-[#171e2c] relative flex items-center transition-colors ${
                videoDropPreviewSec !== null ? 'bg-cyan-500/12 ring-1 ring-inset ring-cyan-400/70' : ''
              }`}
            >
              {videoDropPreviewSec !== null && (
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 z-20 pointer-events-none"
                  style={{ left: `${videoDropPreviewSec * pxPerSec}px` }}
                >
                  <span className="absolute top-0.5 left-1 px-1.5 py-0.5 rounded bg-cyan-500 text-slate-950 font-mono-tabular text-[9px] font-bold whitespace-nowrap shadow">
                    Drop @ {formatTimeShort(videoDropPreviewSec)}
                  </span>
                </div>
              )}

              {videoClip ? (
                <div
                  onPointerDown={(e) => startVideoClipDrag(e, 'move')}
                  title="អូសផ្លាស់ទីឆ្វេង/ស្តាំ ឬអូសគែមសងខាងដើម្បីពង្រីក/បង្រួមប្រវែងវីដេអូ"
                  style={{
                    left: `${effVideoStart * pxPerSec}px`,
                    width: `${Math.max(54, effVideoDuration * pxPerSec)}px`,
                  }}
                  className={`timeline-clip group absolute top-1 bottom-1 rounded bg-[#142034] hover:bg-[#192944] border px-2.5 flex flex-col justify-between overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                    dragState?.kind === 'video'
                      ? 'border-cyan-300 ring-1 ring-cyan-400/60 z-10'
                      : 'border-blue-500/50'
                  }`}
                >
                  <div
                    onPointerDown={(e) => startVideoClipDrag(e, 'resize-start')}
                    title="អូសគែមឆ្វេងកាត់/ពង្រីកដើមវីដេអូ"
                    className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-cyan-300/50 rounded-l z-10"
                  />

                  <div className="flex items-center justify-between gap-2 pt-0.5 min-w-0">
                    <span className="text-[10px] font-medium text-blue-100 truncate pointer-events-none">
                      {videoClip.name} · {formatTimeShort(effVideoDuration)}
                      {effVideoInPoint > 0.05 ? ` (in ${formatTimeShort(effVideoInPoint)})` : ''}
                    </span>

                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                      {isVideoClipModified && onUpdateVideoClipTiming && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateVideoClipTiming(0, 0, videoClip.sourceDuration);
                          }}
                          title="កំណត់វីដេអូត្រឡប់ទៅដើម 00:00 និងប្រវែងពេញវិញ"
                          className="p-0.5 rounded bg-slate-900/80 text-cyan-300 hover:text-white cursor-pointer"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                        </button>
                      )}
                      {onRemoveVideoClip && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveVideoClip();
                          }}
                          title="ដកវីដេអូចេញពី Video Track"
                          className="p-0.5 rounded bg-slate-900/80 text-zinc-300 hover:text-rose-300 cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div
                    className="h-2 w-full opacity-45 pointer-events-none"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(90deg, rgba(147,197,253,0.45) 0 18px, rgba(15,23,42,0.9) 18px 22px)',
                    }}
                  />

                  <div
                    onPointerDown={(e) => startVideoClipDrag(e, 'resize-end')}
                    title="អូសគែមស្តាំពង្រីក/បង្រួមប្រវែងវីដេអូ"
                    className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-cyan-300/50 rounded-r z-10"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenTool('import');
                  }}
                  className="timeline-clip ml-2 px-3 py-1 rounded border border-dashed border-[#2c3a54] hover:border-cyan-400/70 bg-[#101724]/80 text-[10.5px] font-km text-zinc-400 hover:text-cyan-200 cursor-pointer transition-colors"
                >
                  {importedMediaCount > 0
                    ? `មាន ${importedMediaCount} វីដេអូក្នុង Import Media — ចាប់ទាញមកទម្លាក់លើតារាង Video ទីនេះ`
                    : 'ចាប់ទាញវីដេអូពី Import Media មកទម្លាក់លើតារាង Video ទីនេះ (ឬចុច Import Media)'}
                </button>
              )}

              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'video')}
                  onDoubleClick={() => onResetTrackHeight?.('video')}
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-blue-400/40 z-10"
                />
              )}
            </div>

            {/* Track 2: Sound (Original Audio / Music-Only BGM) */}
            <div
              style={{ height: `${trackHeights.sound}px` }}
              className="border-b border-[#171e2c] relative flex items-center"
            >
              {videoClip ? (
                <div
                  className={`absolute top-1 bottom-1 rounded px-2.5 flex items-center justify-between gap-2 overflow-hidden border ${
                    videoVocalMode === 'remove_vocal'
                      ? 'bg-[#1a132c] border-violet-500/40'
                      : 'bg-[#0e222e] border-cyan-500/30'
                  }`}
                  style={{
                    left: `${effVideoStart * pxPerSec}px`,
                    width: `${Math.max(54, effVideoDuration * pxPerSec)}px`,
                  }}
                >
                  <span
                    className={`text-[10px] truncate ${
                      videoVocalMode === 'remove_vocal' ? 'text-violet-200' : 'text-cyan-200'
                    }`}
                  >
                    {isExtractingBgm
                      ? 'Removing vocal — extracting music track...'
                      : videoVocalMode === 'remove_vocal'
                        ? 'Music Only (Remove vocal ON)'
                        : 'Original Audio (Keep vocal)'}
                  </span>
                  <div
                    className="flex-1 h-2.5 opacity-50"
                    style={{
                      backgroundImage:
                        videoVocalMode === 'remove_vocal'
                          ? 'repeating-linear-gradient(90deg, rgba(167,139,250,0.55) 0 2px, transparent 2px 5px)'
                          : 'repeating-linear-gradient(90deg, rgba(34,211,238,0.5) 0 2px, transparent 2px 5px)',
                    }}
                  />
                </div>
              ) : (
                (hasLoadedMedia || hasSourceAudioBuffer) &&
                totalDuration > 0 && (
                  <div
                    className={`h-6.5 rounded px-2.5 flex items-center justify-between gap-2 overflow-hidden border ${
                      videoVocalMode === 'remove_vocal'
                        ? 'bg-[#1a132c] border-violet-500/40'
                        : 'bg-[#0e222e] border-cyan-500/30'
                    }`}
                    style={{ width: `${Math.max(120, totalDuration * pxPerSec)}px` }}
                  >
                    <span
                      className={`text-[10px] truncate ${
                        videoVocalMode === 'remove_vocal' ? 'text-violet-200' : 'text-cyan-200'
                      }`}
                    >
                      {stageTitle
                        ? `${stageTitle} — Audio`
                        : videoVocalMode === 'remove_vocal'
                          ? 'Music Only (Remove vocal ON)'
                          : 'Original Audio (Keep vocal)'}
                    </span>
                  </div>
                )
              )}
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'sound')}
                  onDoubleClick={() => onResetTrackHeight?.('sound')}
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-cyan-400/40 z-10"
                />
              )}
            </div>

            {/* Track 3: Subtitle (Draggable & Resizable Magenta/Crimson Capsules) */}
            <div
              style={{ height: `${trackHeights.subtitle}px` }}
              className="border-b border-[#171e2c] relative"
            >
              {cues.map((cue) => {
                const effStart =
                  dragState?.kind === 'cue' && dragState.cueId === cue.id
                    ? dragState.curStart
                    : cue.start;
                const effEnd =
                  dragState?.kind === 'cue' && dragState.cueId === cue.id
                    ? dragState.curEnd
                    : cue.end;
                const left = effStart * pxPerSec;
                const width = Math.max(28, (effEnd - effStart) * pxPerSec);
                const isSel = selectedType === 'cue' && selectedId === cue.id;
                return (
                  <div
                    key={`sub_${cue.id}`}
                    onPointerDown={(e) => startClipDrag(e, cue, 'move')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) return;
                      onSelectCue(cue);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSelectCue(cue);
                      onOpenSubtitleVoiceAttach(cue.id);
                    }}
                    title="អូសផ្លាស់ប្តូរទីតាំង ឬអូសគែមសងខាងដើម្បីពង្រីកម៉ោង • ចុច 2 ដងដើម្បីបញ្ចូលសំឡេងតួអង្គ"
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className={`timeline-clip group absolute top-1 bottom-1 rounded bg-[#7c1d41] hover:bg-[#91234d] px-2 flex items-center text-[10px] font-km text-rose-50 truncate cursor-grab active:cursor-grabbing border ${
                      isSel ? 'border-white ring-1 ring-cyan-300 z-10' : 'border-rose-400/50'
                    }`}
                  >
                    <div
                      onPointerDown={(e) => startClipDrag(e, cue, 'resize-start')}
                      title="អូសគែមឆ្វេងកំណត់ Start"
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 rounded-l"
                    />
                    <span className="truncate pointer-events-none">{cue.kmText || cue.zhText}</span>
                    <div
                      onPointerDown={(e) => startClipDrag(e, cue, 'resize-end')}
                      title="អូសគែមស្តាំពង្រីក End កុំឲ្យសំឡេងដាច់"
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 rounded-r"
                    />
                  </div>
                );
              })}
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'subtitle')}
                  onDoubleClick={() => onResetTrackHeight?.('subtitle')}
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-rose-400/40 z-10"
                />
              )}
            </div>

            {/* Track 4: Generated Audio (Draggable & Resizable Emerald Voice Capsules) */}
            <div style={{ height: `${trackHeights.audio}px` }} className="relative">
              {cues.map((cue) => {
                const char = characters.find((c) => c.id === cue.characterId) || characters[0];
                const effStart =
                  dragState?.kind === 'cue' && dragState.cueId === cue.id
                    ? dragState.curStart
                    : cue.start;
                const effEnd =
                  dragState?.kind === 'cue' && dragState.cueId === cue.id
                    ? dragState.curEnd
                    : cue.end;
                const left = effStart * pxPerSec;
                const width = Math.max(28, (effEnd - effStart) * pxPerSec);
                const isSel = selectedType === 'cue' && selectedId === cue.id;
                const isReady = Boolean(cue.audioUrl);

                return (
                  <div
                    key={`aud_${cue.id}`}
                    onPointerDown={(e) => startClipDrag(e, cue, 'move')}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) return;
                      onSelectCue(cue);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSelectCue(cue);
                      onOpenSubtitleVoiceAttach(cue.id);
                    }}
                    title="អូសផ្លាស់ប្តូរទីតាំង ឬអូសគែមស្តាំពង្រីកម៉ោងកុំឲ្យសំឡេងដាច់"
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className={`timeline-clip group absolute top-1 bottom-1 rounded px-2 flex items-center gap-1.5 truncate cursor-grab active:cursor-grabbing border ${
                      isReady
                        ? 'bg-[#105c3f] hover:bg-[#14704d] border-emerald-400/70 text-emerald-50'
                        : cue.dubStatus === 'error'
                          ? 'bg-[#4c1724] border-rose-500/70 text-rose-200'
                          : 'bg-[#172133] border-[#2b3954] text-zinc-300'
                    } ${isSel ? 'ring-1 ring-white z-10' : ''}`}
                  >
                    <div
                      onPointerDown={(e) => startClipDrag(e, cue, 'resize-start')}
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 rounded-l"
                    />
                    <span className="text-[9px] shrink-0 pointer-events-none">{isReady ? 'ılı' : '○'}</span>
                    <span className="text-[10px] font-km truncate pointer-events-none">
                      {cue.kmText || char.name}
                    </span>
                    <div
                      onPointerDown={(e) => startClipDrag(e, cue, 'resize-end')}
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 rounded-r"
                    />
                  </div>
                );
              })}
              {onDragTrackHeight && (
                <div
                  onPointerDown={(e) => startTrackHeightResize(e, 'audio')}
                  onDoubleClick={() => onResetTrackHeight?.('audio')}
                  className="absolute left-0 right-0 -bottom-0.5 h-1.5 cursor-row-resize hover:bg-emerald-400/40 z-10"
                />
              )}
            </div>

            {/* Crimson Playhead Needle */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-rose-500 z-30 pointer-events-none"
              style={{ left: `${currentTime * pxPerSec}px` }}
            >
              <div className="w-2.5 h-2.5 -ml-[4px] bg-rose-500 rotate-45 -mt-1" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
