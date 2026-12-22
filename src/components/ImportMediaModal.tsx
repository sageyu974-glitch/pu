import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Film,
  FolderOpen,
  GripHorizontal,
  GripVertical,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Plus,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ImportedMediaItem } from '../types/studio';
import { formatTimeShort } from '../utils/audioUtils';

export type VideoVocalMode = 'keep_vocal' | 'remove_vocal';

interface ImportMediaModalProps {
  open: boolean;
  videoVocalMode: VideoVocalMode;
  hasStageVideo: boolean;
  stageTitle: string;
  hasExtractedBgm: boolean;
  isExtractingBgm: boolean;
  extractPercent: number;
  extractLabel: string;
  extractError: string | null;
  origVolume: number;
  importedMediaItems: ImportedMediaItem[];
  activeVideoMediaId: string | null;
  onChangeVideoVocalMode: (mode: VideoVocalMode) => void;
  onChangeOrigVolume: (vol: number) => void;
  onImportFiles: (files: FileList) => void;
  onPlaceMediaOnTrack: (mediaId: string) => void;
  onRemoveMediaItem: (mediaId: string) => void;
  onCancelExtractBgm: () => void;
  onClose: () => void;
}

interface FloatingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_WIDTH = 460;
const DEFAULT_HEIGHT = 480;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 280;

export const ImportMediaModal: React.FC<ImportMediaModalProps> = ({
  open,
  videoVocalMode,
  hasStageVideo,
  stageTitle,
  hasExtractedBgm,
  isExtractingBgm,
  extractPercent,
  extractLabel,
  extractError,
  origVolume,
  importedMediaItems,
  activeVideoMediaId,
  onChangeVideoVocalMode,
  onChangeOrigVolume,
  onImportFiles,
  onPlaceMediaOnTrack,
  onRemoveMediaItem,
  onCancelExtractBgm,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [draggingMediaId, setDraggingMediaId] = useState<string | null>(null);
  const [isCompactMode, setIsCompactMode] = useState(false);

  const [box, setBox] = useState<FloatingBox>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 760;
    const w = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, vw - 32));
    const h = Math.min(DEFAULT_HEIGHT, Math.max(MIN_HEIGHT, vh - 260));
    return {
      x: Math.max(16, Math.round((vw - w) / 2)),
      y: Math.max(16, Math.round(Math.min(72, Math.max(16, (vh - h) * 0.25)))),
      width: w,
      height: h,
    };
  });

  const dragOpRef = useRef<{
    type: 'move' | 'resize-right' | 'resize-bottom' | 'resize-corner';
    startX: number;
    startY: number;
    origBox: FloatingBox;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const op = dragOpRef.current;
      if (!op) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const dx = e.clientX - op.startX;
      const dy = e.clientY - op.startY;
      const { origBox } = op;

      if (op.type === 'move') {
        const nextX = Math.max(8, Math.min(vw - origBox.width - 8, origBox.x + dx));
        const nextY = Math.max(8, Math.min(vh - 64, origBox.y + dy));
        setBox((prev) => ({ ...prev, x: nextX, y: nextY }));
      } else {
        const maxW = Math.max(MIN_WIDTH, vw - origBox.x - 12);
        const maxH = Math.max(MIN_HEIGHT, vh - origBox.y - 12);
        const nextW =
          op.type === 'resize-bottom'
            ? origBox.width
            : Math.max(MIN_WIDTH, Math.min(maxW, origBox.width + dx));
        const nextH =
          op.type === 'resize-right'
            ? origBox.height
            : Math.max(MIN_HEIGHT, Math.min(maxH, origBox.height + dy));
        setBox((prev) => ({ ...prev, width: nextW, height: nextH }));
      }
    };

    const onPointerUp = () => {
      dragOpRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  if (!open) return null;

  const startWindowOp = (
    e: React.PointerEvent,
    type: 'move' | 'resize-right' | 'resize-bottom' | 'resize-corner'
  ) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    dragOpRef.current = {
      type,
      startX: e.clientX,
      startY: e.clientY,
      origBox: { ...box },
    };
  };

  const toggleExpandCompact = () => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 760;
    if (!isCompactMode) {
      setIsCompactMode(true);
      setBox((prev) => ({
        ...prev,
        width: Math.min(680, vw - 32),
        height: Math.min(600, vh - 180),
      }));
    } else {
      setIsCompactMode(false);
      setBox((prev) => ({
        ...prev,
        width: Math.min(DEFAULT_WIDTH, vw - 32),
        height: Math.min(DEFAULT_HEIGHT, vh - 250),
      }));
    }
  };

  return (
    <div className="fixed inset-0 z-50 pointer-events-none">
      <div
        style={{
          left: `${box.x}px`,
          top: `${box.y}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
        }}
        className="pointer-events-auto fixed rounded-2xl bg-[#0e131e]/98 border border-cyan-500/35 shadow-[0_24px_60px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden text-zinc-100 backdrop-blur-md"
      >
        {/* Draggable Header Bar */}
        <div
          onPointerDown={(e) => startWindowOp(e, 'move')}
          title="ចាប់ទាញផ្លាស់ទីផ្ទាំង Import Media (ឡើង/ចុះ ឆ្វេង/ស្តាំ)"
          className="px-4 py-2.5 bg-[#0b1019] border-b border-[#1d2638] flex items-center justify-between gap-2 cursor-move select-none shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0">
              <FolderOpen className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs font-bold tracking-tight text-white">Import Media</h2>
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[9.5px] font-mono-tabular text-cyan-300">
                  {importedMediaItems.length}
                </span>
              </div>
              <p className="text-[10px] text-zinc-400 font-km truncate">
                អូសផ្ទាំងនេះចុះឡើងបាន • ចាប់ទាញវីដេអូទៅដាក់លើ Video Track ដោយខ្លួនឯង
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <GripHorizontal className="w-4 h-4 text-zinc-500 mr-1" />
            <button
              type="button"
              onClick={toggleExpandCompact}
              title={isCompactMode ? 'បង្រួមទំហំ' : 'ពង្រីកទំហំ'}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-[#192234] cursor-pointer"
            >
              {isCompactMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              aria-label="Close Import Media"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-[#192234] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3">
          {/* Media Picker Dropzone */}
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
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                setIsDraggingFiles(true);
              }
            }}
            onDragLeave={() => setIsDraggingFiles(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFiles(false);
              if (e.dataTransfer.files?.length) {
                onImportFiles(e.dataTransfer.files);
              }
            }}
            className={`border-2 border-dashed rounded-xl p-3.5 text-center cursor-pointer transition-colors ${
              isDraggingFiles
                ? 'border-cyan-400 bg-cyan-500/10'
                : 'border-[#2a344c] hover:border-cyan-400/70 bg-[#0b1019]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*,.srt,.mp3,.mp4,.mov,.webm,.mkv,.m4v,.wav,.m4a,.ogg"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  onImportFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <div className="flex items-center justify-center gap-2.5">
              <Upload className="w-4 h-4 text-cyan-400 shrink-0" />
              <div className="text-left">
                <p className="text-[11.5px] font-bold text-white font-km">
                  ចុចរើស ឬទម្លាក់វីដេអូ (MP4, MOV, MKV) ចូលប្រអប់ Import Media
                </p>
                <p className="text-[10px] text-zinc-400 font-km">
                  វីដេអូមិនដាក់ចូលតារាងអូតូទេ — រក្សាទុកទីនេះសម្រាប់អ្នកចាប់ទាញដាក់ខ្លួនឯង
                </p>
              </div>
            </div>
          </div>

          {/* Imported Media Bin (Draggable Cards -> Drop onto Timeline Video Track) */}
          <div className="p-3 rounded-xl bg-[#0b1019] border border-[#1f293e] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span className="text-[11px] font-bold text-white font-km">
                  បណ្ណាល័យវីដេអូ Import Media ({importedMediaItems.length})
                </span>
              </div>
              <span className="text-[10px] text-cyan-300/90 font-km">
                អូសដាក់លើ Video Track ខាងក្រោម
              </span>
            </div>

            {importedMediaItems.length === 0 ? (
              <div className="py-4 px-3 rounded-lg bg-[#0f1624] border border-dashed border-[#243047] text-center text-[11px] text-zinc-400 font-km">
                មិនទាន់មានវីដេអូទេ — សូមជ្រើសរើសវីដេអូខាងលើ រួចចាប់ទាញវាដាក់ចូលតារាង Video Track។
              </div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                {importedMediaItems.map((item) => {
                  const isPlacedOnTrack = activeVideoMediaId === item.id;
                  return (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => {
                        setDraggingMediaId(item.id);
                        e.dataTransfer.effectAllowed = 'copyMove';
                        e.dataTransfer.setData('application/x-khmerdub-media', item.id);
                        e.dataTransfer.setData('text/plain', item.id);
                      }}
                      onDragEnd={() => setDraggingMediaId(null)}
                      title="ចាប់ទាញវីដេអូនេះទៅទម្លាក់លើ Video Track ខាងក្រោម"
                      className={`group rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing transition-all ${
                        draggingMediaId === item.id
                          ? 'opacity-60 border-cyan-400 bg-cyan-500/15'
                          : isPlacedOnTrack
                            ? 'bg-[#122238] border-blue-400/60'
                            : 'bg-[#111725] hover:bg-[#172135] border-[#243047] hover:border-cyan-400/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <GripVertical className="w-3.5 h-3.5 text-zinc-500 group-hover:text-cyan-300 shrink-0" />
                        <div className="w-7 h-7 rounded-md bg-blue-500/15 border border-blue-400/35 flex items-center justify-center text-blue-300 shrink-0">
                          <Film className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] font-semibold text-zinc-100 truncate">
                              {item.name}
                            </span>
                            {isPlacedOnTrack && (
                              <span className="px-1.5 py-0.2 rounded bg-blue-500/20 border border-blue-400/40 text-[9px] text-blue-200 font-km shrink-0">
                                លើ Video Track
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[10px] font-mono-tabular text-zinc-400">
                            <span>{formatTimeShort(item.duration)}</span>
                            {item.width > 0 && item.height > 0 && (
                              <span>
                                {item.width}×{item.height}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlaceMediaOnTrack(item.id);
                          }}
                          title="ដាក់វីដេអូនេះចូលតារាង Video Track"
                          className="px-2 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-200 text-[10px] font-semibold font-km flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>ដាក់ចូល</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveMediaItem(item.id);
                          }}
                          title="លុបចេញពី Import Media"
                          className="p-1 rounded text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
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

          {/* Video Audio Mode Section: Remove vocal / Keep vocal */}
          <div className="p-3 rounded-xl bg-[#121826] border border-[#222d44] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Music className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span className="text-[11px] font-bold tracking-wide text-white uppercase">Sound Mode</span>
                <span className="text-[10.5px] text-zinc-400 font-km">
                  · កំណត់សំឡេងពេលដាក់ចូល
                </span>
              </div>
              {hasStageVideo && (
                <span className="text-[10px] text-cyan-300 bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 rounded max-w-[155px] truncate">
                  {stageTitle || 'Video Loaded'}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onChangeVideoVocalMode('keep_vocal')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  videoVocalMode === 'keep_vocal'
                    ? 'bg-cyan-500/15 border-cyan-400 text-white'
                    : 'bg-[#0c1018] border-[#212b40] text-zinc-300 hover:border-zinc-500'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <Volume2
                      className={`w-3.5 h-3.5 ${
                        videoVocalMode === 'keep_vocal' ? 'text-cyan-300' : 'text-zinc-400'
                      }`}
                    />
                    <span>Keep vocal</span>
                  </span>
                  <span
                    className={`w-2 h-2 rounded-full border ${
                      videoVocalMode === 'keep_vocal'
                        ? 'bg-cyan-400 border-cyan-200'
                        : 'border-zinc-600'
                    }`}
                  />
                </div>
                <p className="text-[10px] text-zinc-400 font-km mt-1">
                  រក្សាសំឡេងដើមទាំងអស់
                </p>
              </button>

              <button
                type="button"
                onClick={() => onChangeVideoVocalMode('remove_vocal')}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  videoVocalMode === 'remove_vocal'
                    ? 'bg-violet-500/20 border-violet-400 text-white'
                    : 'bg-[#0c1018] border-[#212b40] text-zinc-300 hover:border-zinc-500'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <Music
                      className={`w-3.5 h-3.5 ${
                        videoVocalMode === 'remove_vocal' ? 'text-violet-300' : 'text-zinc-400'
                      }`}
                    />
                    <span>Remove vocal</span>
                  </span>
                  <span
                    className={`w-2 h-2 rounded-full border ${
                      videoVocalMode === 'remove_vocal'
                        ? 'bg-violet-400 border-violet-200'
                        : 'border-zinc-600'
                    }`}
                  />
                </div>
                <p className="text-[10px] text-zinc-400 font-km mt-1">
                  បិទសំឡេងមនុស្ស ទុកតែភ្លេង
                </p>
              </button>
            </div>

            {isExtractingBgm && (
              <div className="p-2 rounded-lg bg-[#161529] border border-violet-500/40 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="text-violet-200 font-km flex items-center gap-1.5 min-w-0">
                    <Loader2 className="w-3 h-3 animate-spin text-violet-400 shrink-0" />
                    <span className="truncate">{extractLabel || 'កំពុងបិទសំឡេងមនុស្ស ទុកតែភ្លេង...'}</span>
                  </span>
                  <span className="font-mono-tabular text-violet-300 font-bold shrink-0">
                    {extractPercent}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#23203d] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-violet-400 to-cyan-400 transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(5, extractPercent))}%` }}
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={onCancelExtractBgm}
                    className="text-[10px] text-rose-300 hover:text-rose-200 font-km cursor-pointer"
                  >
                    បោះបង់ការបំបែកភ្លេង
                  </button>
                </div>
              </div>
            )}

            {!isExtractingBgm && extractError && (
              <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[10.5px] text-rose-300 font-km">
                {extractError}
              </div>
            )}

            {!isExtractingBgm && hasStageVideo && videoVocalMode === 'remove_vocal' && hasExtractedBgm && (
              <div className="px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-[10.5px] text-emerald-300 font-km">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>បានបិទសំឡេងមនុស្សរួចរាល់ — កំពុងចាក់តែភ្លេងសុទ្ធ។</span>
              </div>
            )}

            <div className="pt-1 border-t border-[#1e273a] flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => onChangeOrigVolume(origVolume > 0 ? 0 : 0.85)}
                title={origVolume > 0 ? 'Mute Video Audio' : 'Unmute Video Audio'}
                className="p-1.5 rounded-md bg-[#0c1018] border border-[#242f46] text-zinc-300 hover:text-white cursor-pointer shrink-0"
              >
                {origVolume > 0 ? (
                  <Volume2 className="w-3.5 h-3.5 text-cyan-300" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-zinc-500" />
                )}
              </button>
              <div className="flex-1 space-y-0.5">
                <div className="flex justify-between text-[10px]">
                  <span className="text-zinc-400 font-km">
                    {videoVocalMode === 'remove_vocal'
                      ? 'កម្រិតសំឡេងភ្លេង (BGM)'
                      : 'កម្រិតសំឡេងដើម (Video Audio)'}
                  </span>
                  <span className="font-mono-tabular text-cyan-300">
                    {Math.round(origVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Video Audio Volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={origVolume}
                  onChange={(e) => onChangeOrigVolume(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right / Bottom / Corner Resize Handles (ពង្រីកពង្រួមតូចធំ) */}
        <div
          onPointerDown={(e) => startWindowOp(e, 'resize-right')}
          title="អូសឆ្វេង/ស្តាំ ពង្រីកឬបង្រួមទទឹង"
          className="absolute top-10 right-0 bottom-3 w-1.5 cursor-ew-resize hover:bg-cyan-400/40 transition-colors"
        />
        <div
          onPointerDown={(e) => startWindowOp(e, 'resize-bottom')}
          title="អូសឡើង/ចុះ ពង្រីកឬបង្រួមកម្ពស់"
          className="absolute left-3 right-3 bottom-0 h-1.5 cursor-ns-resize hover:bg-cyan-400/40 transition-colors"
        />
        <div
          onPointerDown={(e) => startWindowOp(e, 'resize-corner')}
          title="អូសជ្រុង ពង្រីក/បង្រួមទំហំតូចធំ"
          className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-cyan-400/70 hover:text-cyan-300"
        >
          <svg viewBox="0 0 12 12" className="w-2.5 h-2.5">
            <path d="M11 3L3 11M11 7L7 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
};
