import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Play, Plus, Sparkles, Square, Trash2, Upload, Volume2, X } from 'lucide-react';
import {
  AGE_GROUPS,
  AGE_GROUP_LABELS,
  KHMER_CHARACTER_TEMPLATES,
  STORY_EMOTIONS,
  type AgeGroup,
  type Character,
  type CharacterTemplate,
  type SubtitleCue,
} from '../types/studio';

interface RvcVoicePanelProps {
  characters: Character[];
  cues: SubtitleCue[];
  checkedCueIds?: string[];
  selectedType: 'cue' | 'character' | null;
  selectedId: string | null;
  activeVoiceCharId: string | null;
  voiceError: string | null;
  isDubbingAll: boolean;
  dubAllStatus: string;
  testingCharId: string | null;
  onDismissVoiceError: () => void;
  onSelectCharacter: (charId: string) => void;
  onAddCharacter: (template?: CharacterTemplate) => void;
  onDeleteCharacter: (charId: string) => void;
  onTestCharacterVoice: (char: Character) => void;
  onPlayCharacterSample: (char: Character) => void;
  onAttachCharacterSample: (charId: string, blob: Blob, label: string) => Promise<void>;
  onUpdateCharacter?: (charId: string, patch: Partial<Character>) => void;
  onDubAllLines: (onlyCharId?: string) => void;
}

export const RvcVoicePanel: React.FC<RvcVoicePanelProps> = ({
  characters,
  cues,
  checkedCueIds = [],
  selectedType,
  selectedId,
  activeVoiceCharId,
  voiceError,
  isDubbingAll,
  dubAllStatus,
  testingCharId,
  onDismissVoiceError,
  onSelectCharacter,
  onAddCharacter,
  onDeleteCharacter,
  onTestCharacterVoice,
  onPlayCharacterSample,
  onAttachCharacterSample,
  onUpdateCharacter,
  onDubAllLines,
}) => {
  const [ageFilter, setAgeFilter] = useState<'all' | AgeGroup>('all');
  const [recordingCharId, setRecordingCharId] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetCharIdRef = useRef<string | null>(null);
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

  const handleToggleMicRecord = async (charId: string) => {
    setMicError(null);
    if (recordingCharId) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setRecordingCharId(null);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setMicError('Browser មិនគាំទ្រការថតសំឡេង Microphone ទេ។');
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
          await onAttachCharacterSample(charId, blob, 'ថតសំឡេងផ្ទាល់ (Mic)');
        }
      };

      recorder.start();
      setRecordingCharId(charId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone access denied';
      setMicError(`មិនអាចបើក Microphone បានទេ: ${msg}`);
    }
  };

  const selectedChar =
    (selectedType === 'character'
      ? characters.find((c) => c.id === selectedId) || null
      : null) ||
    characters.find((c) => c.id === activeVoiceCharId) ||
    characters.find((c) => Boolean(c.customSampleUrl)) ||
    null;

  const filteredCharacters =
    ageFilter === 'all'
      ? characters
      : characters.filter((c) => c.ageGroup === ageFilter);

  const getEmotionKhLabel = (val: string) =>
    STORY_EMOTIONS.find((e) => e.value === val)?.khLabel || 'មនោសញ្ចេតនាពីរោះ';

  return (
    <div className="space-y-3.5">
      <input
        ref={uploadInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.ogg"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          const targetId = uploadTargetCharIdRef.current;
          if (file && targetId) {
            await onAttachCharacterSample(targetId, file, file.name);
          }
          e.target.value = '';
        }}
      />

      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-bold text-zinc-100">VoxCPM2 Own Voice</h2>
          <p className="text-[10px] text-zinc-400 font-km">
            រៀបចំតួអង្គ ថត/បញ្ចូលសំឡេងផ្ទាល់ខ្លួន ហើយនិយាយចូល Subtitles ដោយផ្ទាល់
          </p>
        </div>
        <button
          type="button"
          onClick={() => onAddCharacter()}
          className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-[11px] font-semibold cursor-pointer whitespace-nowrap flex items-center gap-1"
        >
          <Plus className="w-3 h-3" />
          <span className="font-km">តួអង្គថ្មី</span>
        </button>
      </div>

      {/* Age-group filter */}
      <div className="flex items-center gap-1 p-1 bg-[#0e1118] rounded-lg border border-[#222736] overflow-x-auto">
        <button
          type="button"
          onClick={() => setAgeFilter('all')}
          className={`px-2 py-1 rounded-md text-[10px] font-km font-medium transition-colors cursor-pointer whitespace-nowrap ${
            ageFilter === 'all'
              ? 'bg-[#1f2536] text-cyan-300'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          ទាំងអស់ ({characters.length})
        </button>
        {AGE_GROUPS.map((ag) => {
          const count = characters.filter((c) => c.ageGroup === ag.id).length;
          return (
            <button
              key={ag.id}
              type="button"
              onClick={() => setAgeFilter(ag.id)}
              className={`px-2 py-1 rounded-md text-[10px] font-km font-medium transition-colors cursor-pointer whitespace-nowrap ${
                ageFilter === ag.id
                  ? 'bg-[#1f2536] text-cyan-300'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {ag.khLabel} ({count})
            </button>
          );
        })}
      </div>

      {/* Quick-add Khmer Age Templates */}
      <div className="space-y-1.5">
        <p className="text-[10px] text-zinc-400 font-km">
          បន្ថែមតួអង្គរហ័សតាមវ័យ (ក្មេង / យុវវ័យ / ចាស់)៖
        </p>
        <div className="flex flex-wrap gap-1.5">
          {KHMER_CHARACTER_TEMPLATES.map((tpl) => (
            <button
              key={tpl.key}
              type="button"
              onClick={() => onAddCharacter(tpl)}
              className="px-2 py-1 rounded-md bg-[#171b27] hover:bg-[#202638] border border-[#282e40] text-[10px] font-km text-zinc-200 hover:text-cyan-300 transition-colors cursor-pointer whitespace-nowrap"
            >
              {tpl.label}
            </button>
          ))}
        </div>
      </div>

      {(voiceError || micError) && (
        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200 font-km flex items-start justify-between gap-2">
          <span className="leading-relaxed">{micError || voiceError}</span>
          <button
            type="button"
            onClick={() => {
              setMicError(null);
              onDismissVoiceError();
            }}
            aria-label="Close error"
            className="text-rose-300 hover:text-white shrink-0 cursor-pointer p-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Character Roster */}
      <div className="space-y-2">
        {filteredCharacters.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#151822] border border-[#262b38] text-center text-[11px] text-zinc-500 font-km">
            មិនទាន់មានតួអង្គក្នុងវ័យនេះទេ។ ចុចប៊ូតុងខាងលើដើម្បីបន្ថែម។
          </div>
        ) : (
          filteredCharacters.map((char) => {
            const isSel =
              (selectedType === 'character' && selectedId === char.id) ||
              activeVoiceCharId === char.id;
            const isTesting = testingCharId === char.id;
            const pitchText =
              char.pitchShift > 0 ? `+${char.pitchShift}` : `${char.pitchShift}`;
            const charCueCount = cues.filter(
              (c) => c.characterId === char.id && (c.kmText || '').trim().length > 0
            ).length;

            return (
              <div
                key={char.id}
                onClick={() => onSelectCharacter(char.id)}
                className={`p-3 rounded-xl border transition-colors cursor-pointer space-y-1.5 ${
                  isSel
                    ? 'bg-[#1b2030] border-cyan-400/70'
                    : 'bg-[#151822] border-[#262b38] hover:border-[#363d52]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: char.color }}
                    />
                    <span className="text-xs font-bold text-white font-km truncate">
                      {char.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`text-[10px] font-medium font-km ${
                        char.gender === 'female' ? 'text-pink-300' : 'text-blue-300'
                      }`}
                    >
                      {AGE_GROUP_LABELS[char.ageGroup]} ·{' '}
                      {char.gender === 'female' ? '♀ ស្រី' : '♂ ប្រុស'}
                    </span>
                    {characters.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteCharacter(char.id);
                        }}
                        title="លុបតួអង្គនេះ"
                        aria-label={`Delete ${char.name}`}
                        className="p-0.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                  <span className="font-km truncate text-zinc-300">
                    {getEmotionKhLabel(char.emotion)} · Pitch {pitchText} st
                  </span>
                  <span
                    className={`font-medium shrink-0 font-km ${
                      char.customSampleUrl ? 'text-emerald-300' : 'text-amber-300'
                    }`}
                  >
                    {char.customSampleUrl ? 'សំឡេងម្ចាស់ដើម ✓' : 'មិនទាន់បញ្ចូល'}
                    {charCueCount > 0 ? ` · ${charCueCount} ឃ្លា` : ''}
                  </span>
                </div>

                {char.customSampleUrl && (
                  <div className="flex items-center justify-between gap-2 text-[10px] text-emerald-300 font-km">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Mic className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        ក្លូនសំឡេង: {char.customSampleName || 'Reference'}
                        {char.cloningMode && char.vocalFingerprint?.f0Hz
                          ? ` (${char.vocalFingerprint.f0Hz} Hz)`
                          : ''}
                      </span>
                    </div>
                    {charCueCount > 0 && (
                      <button
                        type="button"
                        disabled={isDubbingAll}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCharacter(char.id);
                          onDubAllLines(char.id);
                        }}
                        className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[9px] font-bold cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        បង្កើតតែឃ្លាតួនេះ ({charCueCount})
                      </button>
                    )}
                  </div>
                )}

                <div className="px-2 py-1 rounded-md bg-[#111521] border border-[#22293b] text-[10px] font-km text-zinc-400">
                  Voice Changer ត្រូវដាក់ផ្ទាល់លើរបារ <span className="text-violet-300 font-semibold">Voice Changer</span> ខាងលើតារាង Subtitle (១ ឃ្លា = ១ Effect) ដើម្បីកុំឲ្យឆ្លងទៅឃ្លាផ្សេង។
                </div>

                <div className="flex items-center justify-between gap-1.5 pt-1 flex-wrap">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectCharacter(char.id);
                        void handleToggleMicRecord(char.id);
                      }}
                      title="ថតសំឡេងខ្លួនឯងតាម Microphone"
                      className={`px-2 py-1 rounded-lg text-[10px] font-km cursor-pointer whitespace-nowrap flex items-center gap-1 transition-colors ${
                        recordingCharId === char.id
                          ? 'bg-rose-500 text-white font-semibold'
                          : 'bg-[#1d2231] hover:bg-rose-500/20 text-zinc-300'
                      }`}
                    >
                      {recordingCharId === char.id ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          <span>ឈប់ថត</span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-2.5 h-2.5 text-rose-400" />
                          <span>ថត</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectCharacter(char.id);
                        uploadTargetCharIdRef.current = char.id;
                        uploadInputRef.current?.click();
                      }}
                      className="px-2 py-1 rounded-lg bg-[#1d2231] hover:bg-[#272e42] text-zinc-300 text-[10px] font-km cursor-pointer whitespace-nowrap flex items-center gap-1"
                    >
                      <Upload className="w-2.5 h-2.5 text-cyan-300" />
                      <span>បញ្ចូលសំឡេង</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 ml-auto">
                    {char.customSampleUrl && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayCharacterSample(char);
                        }}
                        title="ស្តាប់សំឡេងគំរូផ្ទាល់ខ្លួន"
                        className="shrink-0 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[10px] font-km font-semibold cursor-pointer whitespace-nowrap flex items-center gap-1"
                      >
                        <Volume2 className="w-2.5 h-2.5" />
                        <span>ស្តាប់គំរូ</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTestCharacterVoice(char);
                      }}
                      title={
                        checkedCueIds.length > 0
                          ? `និយាយតាមឃ្លា ✓ ដែលបានជ្រើស (${checkedCueIds.length})`
                          : 'និយាយភាសាខ្មែររាល់អត្ថបទរបស់តួអង្គនេះ'
                      }
                      className={`shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-semibold cursor-pointer whitespace-nowrap flex items-center gap-1 transition-colors ${
                        isTesting
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : 'bg-[#202536] hover:bg-cyan-500/20 text-cyan-300'
                      }`}
                    >
                      {isTesting ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          <span className="font-km">កំពុងនិយាយ...</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-2.5 h-2.5 fill-current" />
                          <span>
                            {checkedCueIds.length > 0
                              ? `Test ✓ (${checkedCueIds.length})`
                              : 'Test AI'}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Batch Generate Expressive Khmer RVC Voices */}
      <button
        type="button"
        disabled={isDubbingAll || cues.length === 0}
        onClick={() => onDubAllLines()}
        className="w-full py-2.5 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-slate-950 font-bold text-xs cursor-pointer flex items-center justify-center gap-2 transition-colors font-km"
      >
        {isDubbingAll ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <Sparkles className="w-3.5 h-3.5" />
        )}
        <span>
          {isDubbingAll
            ? dubAllStatus
            : checkedCueIds.length > 0
              ? `បង្កើត & និយាយឃ្លា ✓ (${checkedCueIds.length})`
              : `បង្កើតសំឡេងតាមតួអង្គនីមួយៗ (${cues.length} ឃ្លា)`}
        </span>
      </button>
    </div>
  );
};
