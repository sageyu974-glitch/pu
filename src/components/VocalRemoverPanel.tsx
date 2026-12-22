import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  AudioLines,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  Music,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { formatTimeShort } from '../utils/audioUtils';

export type VocalStrengthMode = 'soft' | 'balanced' | 'strong';

export interface VocalRemoverResult {
  jobId: string;
  sourceName: string;
  strength: VocalStrengthMode;
  durationSec: number;
  vocalsUrl: string;
  bgmUrl: string;
  originalUrl: string;
  vocalsPeaks: number[];
  bgmPeaks: number[];
  vocalsSizeBytes: number;
  bgmSizeBytes: number;
  sentToBatchName: string;
}

interface VocalRemoverPanelProps {
  result: VocalRemoverResult | null;
  strength: VocalStrengthMode;
  isProcessing: boolean;
  progressPercent: number;
  progressLabel: string;
  uploadMBps: number | null;
  errorMessage: string | null;
  batchCount: number;
  isBatchRunning: boolean;
  hasStageVideo: boolean;
  stageVideoTitle: string;
  loadVideoToStage: boolean;
  onLoadVideoToStageChange: (val: boolean) => void;
  onStrengthChange: (strength: VocalStrengthMode) => void;
  onProcessFile: (file: File, strengthOverride?: VocalStrengthMode) => void;
  onProcessStageVideo: () => void;
  onReprocessLastFile: () => void;
  hasLastSourceFile: boolean;
  onCancel: () => void;
  onOpenBatchTab: () => void;
  onRunBatchTranslate: () => void;
}

type ActiveTrackKey = 'vocals' | 'bgm' | 'original';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const VocalRemoverPanel: React.FC<VocalRemoverPanelProps> = ({
  result,
  strength,
  isProcessing,
  progressPercent,
  progressLabel,
  uploadMBps,
  errorMessage,
  batchCount,
  isBatchRunning,
  hasStageVideo,
  stageVideoTitle,
  loadVideoToStage,
  onLoadVideoToStageChange,
  onStrengthChange,
  onProcessFile,
  onProcessStageVideo,
  onReprocessLastFile,
  hasLastSourceFile,
  onCancel,
  onOpenBatchTab,
  onRunBatchTranslate,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [activeTrack, setActiveTrack] = useState<ActiveTrackKey>('vocals');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Reset player cleanly when a new separation result arrives
  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.currentTime = 0;
    }
    setIsPlaying(false);
    setCurrentTime(0);
    setActiveTrack('vocals');
    setDuration(result?.durationSec || 0);
  }, [result?.jobId, result?.durationSec]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const getTrackUrl = (track: ActiveTrackKey): string => {
    if (!result) return '';
    if (track === 'vocals') return result.vocalsUrl;
    if (track === 'bgm') return result.bgmUrl;
    return result.originalUrl;
  };

  const handleTogglePlayTrack = (track: ActiveTrackKey) => {
    if (!result) return;
    const el = audioRef.current;
    if (!el) return;

    const targetUrl = getTrackUrl(track);
    if (!targetUrl) return;

    if (activeTrack === track && el.src.endsWith(targetUrl)) {
      if (el.paused) {
        void el.play().catch(() => {});
      } else {
        el.pause();
      }
      return;
    }

    const resumeAt = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    setActiveTrack(track);
    el.src = targetUrl;
    el.load();
    const startAfterLoad = () => {
      if (resumeAt > 0 && Number.isFinite(el.duration) && resumeAt < el.duration - 0.3) {
        try {
          el.currentTime = resumeAt;
        } catch {
          // ignore seek error before metadata ready
        }
      }
      void el.play().catch(() => {});
    };
    el.addEventListener('loadedmetadata', startAfterLoad, { once: true });
  };

  const handleSeekRatio = (track: ActiveTrackKey, ratio: number) => {
    if (!result) return;
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    const targetDur = duration || result.durationSec || 0;
    const targetSec = clamped * targetDur;

    if (activeTrack !== track || !el.src.endsWith(getTrackUrl(track))) {
      setActiveTrack(track);
      el.src = getTrackUrl(track);
      el.load();
      el.addEventListener(
        'loadedmetadata',
        () => {
          el.currentTime = Math.min(targetSec, el.duration || targetSec);
          setCurrentTime(el.currentTime);
          void el.play().catch(() => {});
        },
        { once: true }
      );
      return;
    }

    if (Number.isFinite(el.duration) && el.duration > 0) {
      el.currentTime = clamped * el.duration;
      setCurrentTime(el.currentTime);
    }
  };

  const effectiveDur = duration || result?.durationSec || 1;
  const playRatio = Math.max(0, Math.min(1, currentTime / effectiveDur));

  const renderWaveformDeck = (
    track: 'vocals' | 'bgm',
    title: string,
    subtitle: string,
    peaks: number[],
    accentClass: 'cyan' | 'violet',
    sizeBytes: number,
    downloadUrl: string
  ) => {
    const isThisActive = activeTrack === track;
    const isThisPlaying = isThisActive && isPlaying;
    const bars = peaks.length > 0 ? peaks : Array.from({ length: 48 }, () => 0.3);

    return (
      <div
        className={`p-3 rounded-xl border transition-colors space-y-2.5 ${
          isThisActive
            ? accentClass === 'cyan'
              ? 'bg-[#111c2b] border-cyan-400/60 shadow-[0_0_20px_rgba(34,211,238,0.12)]'
              : 'bg-[#1a1628] border-violet-400/60 shadow-[0_0_20px_rgba(167,139,250,0.12)]'
            : 'bg-[#151822] border-[#262b38]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => handleTogglePlayTrack(track)}
              aria-label={isThisPlaying ? `Pause ${title}` : `Play ${title}`}
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-transform active:scale-95 ${
                accentClass === 'cyan'
                  ? 'bg-cyan-400 hover:bg-cyan-300 text-slate-950'
                  : 'bg-violet-400 hover:bg-violet-300 text-slate-950'
              }`}
            >
              {isThisPlaying ? (
                <Pause className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
              )}
            </button>
            <div className="min-w-0">
              <p className="text-xs font-bold text-zinc-100 font-km truncate flex items-center gap-1.5">
                {track === 'vocals' ? (
                  <AudioLines className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                ) : (
                  <Music className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                )}
                <span className="truncate">{title}</span>
              </p>
              <p className="text-[10px] text-zinc-400 font-km truncate">
                {subtitle}
                {sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] font-mono-tabular text-zinc-300">
              {formatTimeShort(isThisActive ? currentTime : 0)} / {formatTimeShort(effectiveDur)}
            </span>
            <a
              href={`${downloadUrl}?download=1`}
              download
              title={`ទាញយក ${title}`}
              className="p-1.5 rounded-lg bg-[#202534] hover:bg-[#2a3145] border border-[#32394f] text-zinc-300 hover:text-white transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        {/* Clickable Waveform Scrubber */}
        <div
          role="slider"
          tabIndex={0}
          aria-label={`Seek ${title}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((isThisActive ? playRatio : 0) * 100)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0) {
              handleSeekRatio(track, (e.clientX - rect.left) / rect.width);
            }
          }}
          className="h-11 px-1.5 py-1 rounded-lg bg-[#0c1018] border border-[#1e2636] flex items-center gap-[2px] cursor-pointer select-none overflow-hidden"
        >
          {bars.map((peak, idx) => {
            const barRatio = idx / bars.length;
            const passed = isThisActive && barRatio <= playRatio;
            const heightPct = Math.max(14, Math.round(peak * 100));
            return (
              <div
                key={idx}
                className={`flex-1 rounded-full transition-colors ${
                  passed
                    ? accentClass === 'cyan'
                      ? 'bg-cyan-400'
                      : 'bg-violet-400'
                    : accentClass === 'cyan'
                      ? 'bg-cyan-500/30 hover:bg-cyan-400/50'
                      : 'bg-violet-500/30 hover:bg-violet-400/50'
                }`}
                style={{ height: `${heightPct}%` }}
              />
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3.5">
      {/* Hidden shared HTML5 audio element for smooth range-seek playback */}
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
            setDuration(e.currentTarget.duration);
          }
        }}
      />

      <div>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold tracking-tight text-zinc-100 flex items-center gap-1.5">
            <AudioLines className="w-4 h-4 text-violet-400" />
            <span>Vocal Remover</span>
            <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-400/35 text-[9.5px] font-semibold text-violet-200">
              AI MDX-Net Pro
            </span>
          </h2>
        </div>
        <p className="text-[11px] text-zinc-400 mt-0.5 font-km leading-relaxed">
          ប្រព័ន្ធ AI MDX-Net (Kim Vocal 2) កាត់ផ្ដាច់ភ្លេង និងឧបករណ៍តន្ត្រីដាច់ស្អាត ១០០% ទុកតែសាច់សំឡេងមនុស្សនិយាយសុទ្ធច្បាស់ៗ ហើយបញ្ជូនទៅ Batch ដោយស្វ័យប្រវត្តិ។
        </p>
      </div>

      {errorMessage && (
        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 font-km leading-relaxed">
          {errorMessage}
        </div>
      )}

      {/* Video / Audio Dropzone (Auto-runs Vocal Remover on selection!) */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => !isProcessing && fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !isProcessing) {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isProcessing) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!isProcessing && e.dataTransfer.files?.[0]) {
            onProcessFile(e.dataTransfer.files[0]);
          }
        }}
        className={`border-2 border-dashed rounded-xl p-4 text-center transition-colors ${
          isProcessing
            ? 'border-violet-500/40 bg-violet-500/5 opacity-75 cursor-not-allowed'
            : isDragging
              ? 'border-violet-400 bg-violet-500/15 cursor-pointer'
              : 'border-[#2f3548] hover:border-violet-400/80 bg-[#151822] cursor-pointer'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*,audio/*,.mp4,.mov,.mkv,.webm,.mp3,.wav,.m4a,.ogg"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              onProcessFile(f);
              e.target.value = '';
            }
          }}
        />
        <Upload className="w-5 h-5 mx-auto text-violet-400 mb-1.5" />
        <p className="text-xs font-bold text-zinc-100 font-km">
          បញ្ចូលវីដេអូ ឬសំឡេង (អូតូសំអាតភ្លេងភ្លាមៗ)
        </p>
        <p className="text-[10px] text-zinc-400 mt-0.5 font-km">
          គាំទ្រ MP4, MOV, MKV, WEBM, MP3, WAV · ដល់ 2GB
        </p>
      </div>

      {/* Quick-use Stage Video Button + Load to Stage Toggle */}
      <div className="p-2.5 rounded-xl bg-[#151822] border border-[#262b38] space-y-2">
        <label className="flex items-center justify-between gap-2 cursor-pointer select-none">
          <span className="text-[10.5px] text-zinc-300 font-km">
            ផ្ទុកវីដេអូចូល Stage ដំណាលគ្នា (ស្រួលបញ្ចូលសំឡេងខ្មែរ)
          </span>
          <input
            type="checkbox"
            checked={loadVideoToStage}
            disabled={isProcessing}
            onChange={(e) => onLoadVideoToStageChange(e.target.checked)}
            className="accent-violet-400 cursor-pointer"
          />
        </label>

        {hasStageVideo && (
          <button
            type="button"
            disabled={isProcessing}
            onClick={onProcessStageVideo}
            className="w-full py-2 px-3 rounded-lg bg-[#1d2233] hover:bg-[#262d42] border border-violet-500/35 text-violet-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 font-km"
          >
            <Film className="w-3.5 h-3.5 text-violet-400 shrink-0" />
            <span className="truncate">
              អូតូសំអាតភ្លេងពីវីដេអូលើ Stage ({stageVideoTitle || 'Current Video'})
            </span>
          </button>
        )}
      </div>

      {/* Separation Strength Selector */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] text-zinc-400">
          <span className="font-semibold text-zinc-300 font-km">កម្រិតសំអាតសំឡេងភ្លេង</span>
          {hasLastSourceFile && !isProcessing && (
            <button
              type="button"
              onClick={onReprocessLastFile}
              className="text-violet-300 hover:text-violet-200 flex items-center gap-1 cursor-pointer font-km"
            >
              <RefreshCw className="w-3 h-3" />
              សំអាតម្ដងទៀត
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: 'strong', label: 'AI Studio Pro' },
              { id: 'balanced', label: 'AI Fast (2x)' },
              { id: 'soft', label: 'Turbo រហ័ស' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={isProcessing}
              onClick={() => onStrengthChange(opt.id)}
              className={`py-1.5 px-2 rounded-lg border text-[10.5px] font-semibold font-km cursor-pointer transition-colors disabled:opacity-50 ${
                strength === opt.id
                  ? 'bg-violet-500/20 border-violet-400/70 text-violet-200'
                  : 'bg-[#151822] border-[#272c3c] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="text-[10px] text-zinc-400 font-km leading-relaxed">
          {strength === 'strong'
            ? 'Kim Vocal 2 (MDX-Net): កាត់ផ្ដាច់ភ្លេងស្អាតកម្រិត Studio ដូច x-minus.pro/ai ទុកសំឡេងមនុស្សសុទ្ធច្បាស់ៗ។'
            : strength === 'balanced'
              ? 'MDX-Net Fast: កាត់ផ្ដាច់ភ្លេងដោយ AI ដូចគ្នា តែដើរលឿនជាង ២ដង សមសម្រាប់វីដេអូវែង។'
              : 'Turbo Instant: កាត់ភ្លេងរហ័សបំផុតភ្លាមៗ សម្រាប់វីដេអូដែលត្រូវការល្បឿនលឿនខ្លាំង។'}
        </p>
      </div>

      {/* Live Processing Progress */}
      {isProcessing && (
        <div className="p-3 rounded-xl bg-[#161529] border border-violet-500/40 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-violet-200 font-km flex items-center gap-1.5 min-w-0">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-400 shrink-0" />
              <span className="truncate">{progressLabel}</span>
            </span>
            <span className="font-mono-tabular text-violet-300 font-bold shrink-0">
              {progressPercent}%
            </span>
          </div>
          <div className="w-full h-1.5 bg-[#23203d] rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-violet-400 via-cyan-400 to-emerald-400 transition-all duration-200"
              style={{ width: `${Math.min(100, Math.max(5, progressPercent))}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-zinc-400">
            <span className="font-mono-tabular">
              {uploadMBps ? `${uploadMBps} MB/s` : 'AI MDX-Net Vocal Engine'}
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="text-rose-300 hover:text-rose-200 flex items-center gap-0.5 cursor-pointer font-km"
            >
              <X className="w-3 h-3" />
              បោះបង់
            </button>
          </div>
        </div>
      )}

      {/* Audio Deck (ប្លង់សំឡេង — Play & Compare Cleaned Vocals vs Music) */}
      {result && !isProcessing && (
        <div className="space-y-2.5 pt-1">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2 text-[11px] text-emerald-300 font-km">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold">
                សំអាតភ្លេងរួចរាល់ និងបានបញ្ជូនទៅ Batch ({batchCount}) ស្វ័យប្រវត្តិ!
              </p>
              <p className="text-[10px] text-emerald-200/80 truncate mt-0.5">
                {result.sentToBatchName}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between text-[10.5px] text-zinc-400 px-0.5">
            <span className="font-semibold text-zinc-200 font-km">
              ប្លង់សំឡេង — ចុច Play ស្ដាប់ផ្ទៀងផ្ទាត់
            </span>
            <button
              type="button"
              onClick={() => handleTogglePlayTrack('original')}
              className={`px-2 py-0.5 rounded-md border text-[10px] font-km flex items-center gap-1 cursor-pointer transition-colors ${
                activeTrack === 'original' && isPlaying
                  ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                  : 'bg-[#1a1e2b] border-[#2d3347] text-zinc-300 hover:text-white'
              }`}
            >
              <Volume2 className="w-3 h-3" />
              <span>
                {activeTrack === 'original' && isPlaying ? 'ផ្អាកសំឡេងដើម' : 'ស្ដាប់សំឡេងដើម'}
              </span>
            </button>
          </div>

          {/* Vocals Only Track Deck */}
          {renderWaveformDeck(
            'vocals',
            'ប្លង់ស្តាប់សំឡេងមនុស្សសុទ្ធ (Vocals Only)',
            'កាត់ផ្ដាច់ភ្លេង 100% — រក្សាសំឡេងនិយាយច្បាស់ៗគ្មានឧបករណ៍',
            result.vocalsPeaks,
            'cyan',
            result.vocalsSizeBytes,
            result.vocalsUrl
          )}

          {/* Music / BGM Only Track Deck */}
          {renderWaveformDeck(
            'bgm',
            'ភ្លេងសុទ្ធ (Music / BGM Only)',
            'សំឡេងភ្លេងដែលត្រូវបានដកចេញ',
            result.bgmPeaks,
            'violet',
            result.bgmSizeBytes,
            result.bgmUrl
          )}

          {/* Unified Next Step -> Batch Translation */}
          <div className="space-y-2 pt-1">
            <button
              type="button"
              onClick={onOpenBatchTab}
              className="w-full py-2.5 px-3.5 rounded-xl bg-gradient-to-r from-cyan-400 to-teal-400 hover:from-cyan-300 hover:to-teal-300 text-slate-950 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer shadow-[0_0_18px_rgba(34,211,238,0.22)] font-km"
            >
              <span>បើកផ្ទាំង Batch ({batchCount}) ដើម្បីស្ដាប់ និងបកប្រែ</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={isBatchRunning || batchCount === 0}
              onClick={() => {
                onOpenBatchTab();
                onRunBatchTranslate();
              }}
              className="w-full py-2 px-3 rounded-xl bg-[#1b2234] hover:bg-[#232d44] disabled:opacity-50 border border-cyan-500/35 text-cyan-200 text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer font-km"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>Translate All to Khmer ({batchCount}) ភ្លាមៗ</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
