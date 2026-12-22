import React, { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  FileAudio,
  FileText,
  Loader2,
  Pause,
  Play,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type { BatchFileItem, SubtitleCue } from '../types/studio';
import { downloadTextFile, formatTimeShort } from '../utils/audioUtils';

interface BatchPanelProps {
  batchFiles: BatchFileItem[];
  targetLang: string;
  model: string;
  zhKmPrecision: boolean;
  glossaryHint: string;
  rangeStart: string;
  rangeEnd: string;
  isBatchRunning: boolean;
  progressVisible: boolean;
  progressLabel: string;
  progressPercent: number;
  elapsedSeconds: number;
  errorBanner: string | null;
  onTargetLangChange: (lang: string) => void;
  onModelChange: (model: string) => void;
  onZhKmPrecisionChange: (val: boolean) => void;
  onGlossaryHintChange: (val: string) => void;
  onRangeStartChange: (val: string) => void;
  onRangeEndChange: (val: string) => void;
  onAddFiles: (files: FileList) => void;
  onRemoveFile: (id: string) => void;
  onLoadScript: (cues: SubtitleCue[]) => void;
  onRunBatch: () => void;
  onCancelBatch?: () => void;
  onOpenVocalRemover?: () => void;
}

export const BatchPanel: React.FC<BatchPanelProps> = ({
  batchFiles,
  targetLang,
  model,
  zhKmPrecision,
  glossaryHint,
  rangeStart,
  rangeEnd,
  isBatchRunning,
  progressVisible,
  progressLabel,
  progressPercent,
  elapsedSeconds,
  errorBanner,
  onTargetLangChange,
  onModelChange,
  onZhKmPrecisionChange,
  onGlossaryHintChange,
  onRangeStartChange,
  onRangeEndChange,
  onAddFiles,
  onRemoveFile,
  onLoadScript,
  onRunBatch,
  onCancelBatch,
  onOpenVocalRemover,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const fallbackUrlsRef = useRef<Map<string, string>>(new Map());
  const [isDragging, setIsDragging] = useState(false);

  // Built-in Audio Deck (ប្លង់សំឡេង) playback state for Batch MP3 / cleaned vocals
  const [activeAudioId, setActiveAudioId] = useState<string | null>(null);
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);

  const getPlayableAudioUrl = (bf: BatchFileItem): string | null => {
    if (bf.audioUrl) return bf.audioUrl;
    if (bf.type !== 'mp3' || !bf.file) return null;
    const cached = fallbackUrlsRef.current.get(bf.id);
    if (cached) return cached;
    const created = URL.createObjectURL(bf.file);
    fallbackUrlsRef.current.set(bf.id, created);
    return created;
  };

  // Stop audio cleanly if the active file was removed from batchFiles
  useEffect(() => {
    if (activeAudioId && !batchFiles.some((f) => f.id === activeAudioId)) {
      const el = audioPlayerRef.current;
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      setActiveAudioId(null);
      setIsAudioPlaying(false);
      setAudioCurrentTime(0);
      setAudioDuration(0);
    }
    // Revoke any fallback blob URLs for removed items
    const validIds = new Set(batchFiles.map((f) => f.id));
    for (const [id, url] of fallbackUrlsRef.current.entries()) {
      if (!validIds.has(id)) {
        URL.revokeObjectURL(url);
        fallbackUrlsRef.current.delete(id);
      }
    }
  }, [batchFiles, activeAudioId]);

  useEffect(() => {
    return () => {
      const el = audioPlayerRef.current;
      if (el) {
        el.pause();
      }
      for (const url of fallbackUrlsRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      fallbackUrlsRef.current.clear();
    };
  }, []);

  const handleTogglePlayBatchAudio = (bf: BatchFileItem) => {
    const el = audioPlayerRef.current;
    const src = getPlayableAudioUrl(bf);
    if (!el || !src) return;

    if (activeAudioId === bf.id) {
      if (isAudioPlaying) {
        el.pause();
        setIsAudioPlaying(false);
      } else {
        el.play()
          .then(() => setIsAudioPlaying(true))
          .catch(() => setIsAudioPlaying(false));
      }
      return;
    }

    el.pause();
    el.src = src;
    el.currentTime = 0;
    setActiveAudioId(bf.id);
    setAudioCurrentTime(0);
    setAudioDuration(bf.duration || 0);
    el.play()
      .then(() => setIsAudioPlaying(true))
      .catch(() => setIsAudioPlaying(false));
  };

  const handleSeekBatchAudio = (
    bf: BatchFileItem,
    e: React.MouseEvent<HTMLDivElement>
  ) => {
    const el = audioPlayerRef.current;
    const src = getPlayableAudioUrl(bf);
    if (!el || !src) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));

    if (activeAudioId !== bf.id) {
      el.pause();
      el.src = src;
      setActiveAudioId(bf.id);
      const targetDur = bf.duration || 0;
      setAudioDuration(targetDur);
      const targetSec = targetDur > 0 ? ratio * targetDur : 0;
      el.onloadedmetadata = () => {
        const realDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : targetDur;
        setAudioDuration(realDur);
        if (realDur > 0) {
          el.currentTime = ratio * realDur;
          setAudioCurrentTime(el.currentTime);
        }
        el.onloadedmetadata = null;
      };
      if (targetSec > 0) setAudioCurrentTime(targetSec);
      el.play()
        .then(() => setIsAudioPlaying(true))
        .catch(() => setIsAudioPlaying(false));
      return;
    }

    const total = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : bf.duration || 0;
    if (total > 0) {
      el.currentTime = ratio * total;
      setAudioCurrentTime(el.currentTime);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Hidden shared audio player for Batch inline Audio Deck */}
      <audio
        ref={audioPlayerRef}
        preload="metadata"
        onTimeUpdate={(e) => {
          setAudioCurrentTime(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            setAudioDuration(e.currentTarget.duration);
          }
        }}
        onEnded={() => {
          setIsAudioPlaying(false);
          setAudioCurrentTime(0);
        }}
        onPause={() => setIsAudioPlaying(false)}
        onPlay={() => setIsAudioPlaying(true)}
        className="hidden"
      />

      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold tracking-tight text-zinc-100">
            Multi-Language Batch Translation
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">
            Parallel Chinese MP3 / SRT to Khmer translation with automatic speaker detection.
          </p>
        </div>
        {onOpenVocalRemover && (
          <button
            type="button"
            onClick={onOpenVocalRemover}
            title="បើកប្រព័ន្ធ Vocal Remover សំអាតភ្លេង"
            className="shrink-0 px-2 py-1 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/35 text-violet-200 text-[10px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
          >
            <AudioLines className="w-3 h-3 text-violet-300" />
            <span>Vocal Remover</span>
          </button>
        )}
      </div>

      {errorBanner && (
        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 leading-relaxed">
          {errorBanner}
        </div>
      )}

      {/* Dropzone */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files?.length) onAddFiles(e.dataTransfer.files);
        }}
        className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
          isDragging
            ? 'border-cyan-400 bg-cyan-500/10'
            : 'border-[#2c3140] hover:border-cyan-400/70 bg-[#151822]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".srt,.mp3,.wav,.m4a,.ogg,audio/*"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              onAddFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <Upload className="w-4 h-4 mx-auto text-cyan-400 mb-1.5" />
        <p className="text-xs font-semibold text-zinc-100">Select Batch SRT or MP3 Files</p>
        <p className="text-[10px] text-zinc-400 mt-0.5">
          Auto-splits long MP3 into fast 16kHz parallel segments
        </p>
      </div>

      {/* Language & Model */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[10px] text-zinc-400 mb-1">Target Language</label>
          <select
            value={targetLang}
            onChange={(e) => onTargetLangChange(e.target.value)}
            className="w-full bg-[#151822] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-cyan-400"
          >
            <option value="Khmer">KH ភាសាខ្មែរ</option>
            <option value="English">EN English</option>
            <option value="Thai">TH ភាសាថៃ</option>
          </select>
        </div>

        <div>
          <label className="block text-[10px] text-zinc-400 mb-1">AI Speed Engine</label>
          <select
            value={model === 'gemini-3.1-flash-lite' ? 'gemini-3.5-flash-lite' : model}
            onChange={(e) => onModelChange(e.target.value)}
            className="w-full bg-[#151822] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-cyan-400"
          >
            <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Smart + Fast)</option>
            <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite (Ultra Fast)</option>
          </select>
        </div>
      </div>

      {/* Chinese-to-Khmer Precision Context Mode */}
      <div className="p-2.5 rounded-xl bg-[#151822] border border-[#262b38] space-y-2">
        <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
          <span className="text-[11px] font-semibold text-cyan-300 font-km">
            ប្រព័ន្ធបកប្រែចិន→ខ្មែរត្រឹមត្រូវ (Context + 成语)
          </span>
          <input
            type="checkbox"
            checked={zhKmPrecision}
            onChange={(e) => onZhKmPrecisionChange(e.target.checked)}
            className="accent-cyan-400 cursor-pointer"
          />
        </label>
        <input
          type="text"
          value={glossaryHint}
          onChange={(e) => onGlossaryHintChange(e.target.value)}
          placeholder="ឈ្មោះតួអង្គ ឬពាក្យគន្លឹះ (ឧ. 林枫=លីន ហ្វុង, 师父=លោកគ្រូ)"
          className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-1.5 text-[10.5px] text-zinc-100 font-km focus:outline-none focus:border-cyan-400"
        />
      </div>

      {/* Time Range Selector */}
      <div className="p-2.5 rounded-xl bg-[#151822] border border-[#262b38] space-y-1.5">
        <div className="flex items-center justify-between text-[10px] text-zinc-400">
          <span className="font-semibold text-zinc-300 font-km">កំណត់នាទីបកប្រែ MP3</span>
          <span className="font-km">ទុកទទេ = ទាំងអស់</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            value={rangeStart}
            onChange={(e) => onRangeStartChange(e.target.value)}
            placeholder="ចាប់ពី (ឧ. 00:00)"
            className="bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 font-mono-tabular focus:outline-none focus:border-cyan-400"
          />
          <input
            type="text"
            value={rangeEnd}
            onChange={(e) => onRangeEndChange(e.target.value)}
            placeholder="ដល់ (ឧ. 02:30)"
            className="bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 font-mono-tabular focus:outline-none focus:border-cyan-400"
          />
        </div>
      </div>

      {/* Translate Action Button + Instant Cancel */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={isBatchRunning || batchFiles.length === 0}
          onClick={onRunBatch}
          className="flex-1 py-2.5 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-slate-950 text-xs font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
        >
          {isBatchRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>
            {isBatchRunning
              ? 'Translating Parallel...'
              : `Translate All to ${targetLang} (${batchFiles.length})`}
          </span>
        </button>
        {isBatchRunning && onCancelBatch && (
          <button
            type="button"
            onClick={onCancelBatch}
            title="បញ្ឈប់ការបកប្រែ"
            className="px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/40 text-rose-200 text-xs font-semibold font-km cursor-pointer whitespace-nowrap transition-colors"
          >
            បញ្ឈប់
          </button>
        )}
      </div>

      {/* Live Running Translation Timer */}
      {progressVisible && (
        <div className="p-3 rounded-xl bg-[#131926] border border-cyan-500/30 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-cyan-300 font-medium font-km truncate">{progressLabel}</span>
            <span className="font-mono-tabular text-amber-300 font-semibold shrink-0">
              {formatTimeShort(elapsedSeconds)}
            </span>
          </div>
          <div className="w-full h-1.5 bg-[#202636] rounded-full overflow-hidden">
            <div
              className="h-full bg-cyan-400 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(6, progressPercent))}%` }}
            />
          </div>
        </div>
      )}

      {/* Batch Queue with Built-in Audio Deck (ប្លង់សំឡេង) */}
      <div className="space-y-2">
        {batchFiles.map((bf) => {
          const isVocalClean = bf.sourceBadge === 'vocal_remover';
          const isCurrent = activeAudioId === bf.id;
          const totalDur = isCurrent && audioDuration > 0 ? audioDuration : bf.duration || 0;
          const playedTime = isCurrent ? audioCurrentTime : 0;
          const progressPct = totalDur > 0 ? Math.min(100, (playedTime / totalDur) * 100) : 0;

          return (
            <div
              key={bf.id}
              className={`p-2.5 rounded-xl border text-[11px] space-y-2 transition-colors ${
                isVocalClean
                  ? 'bg-[#171628] border-violet-500/35'
                  : 'bg-[#151822] border-[#262b38]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {bf.type === 'mp3' ? (
                    <FileAudio
                      className={`w-4 h-4 shrink-0 ${
                        isVocalClean ? 'text-violet-400' : 'text-cyan-400'
                      }`}
                    />
                  ) : (
                    <FileText className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <p className="font-semibold text-zinc-100 truncate">{bf.name}</p>
                      {isVocalClean && (
                        <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-[9px] font-semibold text-violet-200 whitespace-nowrap">
                          <Sparkles className="w-2.5 h-2.5" />
                          Vocal Remover
                        </span>
                      )}
                    </div>
                    <p
                      className={`text-[10px] font-km mt-0.5 truncate ${
                        bf.isError
                          ? 'text-rose-400'
                          : bf.done
                          ? 'text-emerald-400'
                          : isVocalClean
                          ? 'text-violet-300'
                          : 'text-cyan-300'
                      }`}
                    >
                      {bf.status}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {bf.generatedCues.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onLoadScript(bf.generatedCues)}
                      className="px-2 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Script
                    </button>
                  )}
                  {bf.resultSrt && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          bf.name.replace(/\.(srt|mp3|wav|m4a|ogg)$/i, '_kh.srt'),
                          bf.resultSrt
                        )
                      }
                      className="px-2 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      .SRT
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${bf.name}`}
                    onClick={() => onRemoveFile(bf.id)}
                    className="p-1 text-zinc-400 hover:text-rose-400 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Inline Audio Player Deck (ប្លង់សំឡេង) for listening before translation */}
              {bf.type === 'mp3' && (
                <div
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border ${
                    isCurrent && isAudioPlaying
                      ? isVocalClean
                        ? 'bg-violet-500/15 border-violet-400/50'
                        : 'bg-cyan-500/10 border-cyan-400/40'
                      : 'bg-[#0d1018] border-[#222838]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleTogglePlayBatchAudio(bf)}
                    title={isCurrent && isAudioPlaying ? 'ផ្អាកសំឡេង' : 'ចាក់ស្ដាប់សំឡេង'}
                    className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      isCurrent && isAudioPlaying
                        ? isVocalClean
                          ? 'bg-violet-500 text-white'
                          : 'bg-cyan-400 text-slate-950'
                        : isVocalClean
                        ? 'bg-violet-500/25 hover:bg-violet-500/40 text-violet-200'
                        : 'bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-200'
                    }`}
                  >
                    {isCurrent && isAudioPlaying ? (
                      <Pause className="w-3 h-3 fill-current" />
                    ) : (
                      <Play className="w-3 h-3 fill-current ml-0.5" />
                    )}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center justify-between text-[9.5px] text-zinc-400">
                      <span className="flex items-center gap-1 font-km text-zinc-300">
                        <Volume2
                          className={`w-2.5 h-2.5 ${
                            isVocalClean ? 'text-violet-400' : 'text-cyan-400'
                          }`}
                        />
                        {isVocalClean ? 'ប្លង់ស្ដាប់សំឡេងមនុស្សសុទ្ធ' : 'ប្លង់ស្ដាប់សំឡេង'}
                      </span>
                      <span className="font-mono-tabular text-zinc-300">
                        {formatTimeShort(playedTime)} / {formatTimeShort(totalDur)}
                      </span>
                    </div>

                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label={`Seek ${bf.name}`}
                      aria-valuemin={0}
                      aria-valuemax={Math.round(totalDur)}
                      aria-valuenow={Math.round(playedTime)}
                      onClick={(e) => handleSeekBatchAudio(bf, e)}
                      className="w-full h-1.5 rounded-full bg-[#1e2436] cursor-pointer overflow-hidden relative group"
                    >
                      <div
                        className={`h-full rounded-full transition-all duration-100 ${
                          isVocalClean
                            ? 'bg-gradient-to-r from-violet-400 to-fuchsia-400'
                            : 'bg-cyan-400'
                        }`}
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

