import React, { useEffect, useRef, useState } from 'react';
import { Clock, Loader2, Mic, Play, Square, Trash2, Upload, Volume2, X } from 'lucide-react';
import {
  AGE_GROUPS,
  AGE_GROUP_LABELS,
  STORY_EMOTIONS,
  VOICE_EFFECT_OPTIONS,
  getVoiceEffectMeta,
  resolveCueVoiceEffect,
  type AgeGroup,
  type Character,
  type SubtitleCue,
  type VoiceEffectId,
  type VoiceGender,
} from '../types/studio';
import { computeCueSyncRate } from '../utils/audioUtils';

interface InspectorPanelProps {
  selectedType: 'cue' | 'character' | null;
  selectedCue: SubtitleCue | null;
  selectedCharacter: Character | null;
  characters: Character[];
  cues: SubtitleCue[];
  currentTime: number;
  exactSyncLock: boolean;
  isAnalyzingVoice: boolean;
  testingCharId: string | null;
  onUpdateCue: (id: string, patch: Partial<SubtitleCue>) => void;
  onUpdateCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId | 'inherit') => void;
  onPreviewCueVoiceEffect?: (cueId: string, voiceEffect: VoiceEffectId) => void;
  onDeleteCue: (id: string) => void;
  onSpeakCue: (cue: SubtitleCue) => void;
  onAttachCustomCueAudio: (cueId: string, blob: Blob) => Promise<void>;
  onUseCharacterSampleForCue: (cueId: string, charId: string) => Promise<void>;
  onUpdateCharacter: (id: string, patch: Partial<Character>) => void;
  onTestCharacterVoice: (char: Character) => void;
  onPlayCharacterSample: (char: Character) => void;
  onAttachCharacterSample: (charId: string, blob: Blob, label: string) => Promise<void>;
  onClearCharacterSample: (charId: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  selectedType,
  selectedCue,
  selectedCharacter,
  characters,
  cues,
  currentTime,
  exactSyncLock,
  isAnalyzingVoice,
  testingCharId,
  onUpdateCue,
  onUpdateCueVoiceEffect,
  onPreviewCueVoiceEffect,
  onDeleteCue,
  onSpeakCue,
  onAttachCustomCueAudio,
  onUseCharacterSampleForCue,
  onUpdateCharacter,
  onTestCharacterVoice,
  onPlayCharacterSample,
  onAttachCharacterSample,
  onClearCharacterSample,
}) => {
  const [recordingTarget, setRecordingTarget] = useState<'cue' | 'character' | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [draftCueEffect, setDraftCueEffect] = useState<VoiceEffectId>('none');
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const cueFileRef = useRef<HTMLInputElement>(null);
  const charFileRef = useRef<HTMLInputElement>(null);

  const selectedCueChar = selectedCue
    ? characters.find((c) => c.id === selectedCue.characterId) || null
    : null;
  const selectedCharCueCount = selectedCharacter
    ? cues.filter((c) => c.characterId === selectedCharacter.id && (c.kmText || '').trim().length > 0).length
    : 0;

  const slotDur = selectedCue ? Math.max(0.1, selectedCue.end - selectedCue.start) : 0;
  const syncRate = selectedCue ? computeCueSyncRate(selectedCue, exactSyncLock) : 1;

  useEffect(() => {
    setDraftCueEffect(selectedCue ? resolveCueVoiceEffect(selectedCue, characters) : 'none');
  }, [selectedCue?.id, selectedCue?.voiceEffect, characters]);

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setRecordingTarget(null);
  };

  const startRecording = async (target: 'cue' | 'character', entityId: string) => {
    setRecordError(null);
    if (recordingTarget) {
      stopRecording();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setRecordError('Browser មិនគាំទ្រការថតសំឡេង Microphone ទេ។');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size < 200) return;

        if (target === 'cue') {
          await onAttachCustomCueAudio(entityId, blob);
        } else {
          await onAttachCharacterSample(entityId, blob, 'ថតសំឡេងផ្ទាល់ (Mic)');
        }
      };

      recorder.start();
      setRecordingTarget(target);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone permission denied';
      setRecordError(`មិនអាចបើក Microphone បានទេ: ${msg}`);
    }
  };

  return (
    <aside className="w-[300px] lg:w-[335px] bg-[#13161e] border-l border-[#232734] flex flex-col shrink-0 min-h-0">
      <div className="h-9 px-4 border-b border-[#1e222d] flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-zinc-200">Inspector</span>
        <span className="text-[11px] text-cyan-300 font-medium font-km">
          {selectedType === 'cue' && selectedCue
            ? 'ឃ្លាសន្ទនា & សំឡេង'
            : selectedType === 'character' && selectedCharacter
              ? 'VoxCPM2 · សំឡេងតួអង្គ'
              : 'មិនទាន់ជ្រើស'}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {recordError && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 font-km">
            {recordError}
          </div>
        )}

        {selectedType === 'cue' && selectedCue ? (
          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                តួអង្គ &amp; វ័យ (Speaker &amp; Age)
              </label>
              <select
                value={selectedCue.characterId}
                onChange={(e) =>
                  onUpdateCue(selectedCue.id, {
                    characterId: e.target.value,
                    audioUrl: null,
                    audioDuration: null,
                    dubStatus: 'pending',
                    voiceSource: 'ai',
                  })
                }
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
              >
                {characters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {AGE_GROUP_LABELS[c.ageGroup]} ·{' '}
                    {c.gender === 'female' ? '♀ ស្រី' : '♂ ប្រុស'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                អារម្មណ៍សាច់រឿងសម្រាប់ឃ្លានេះ (Story Emotion)
              </label>
              <select
                value={selectedCue.emotion || ''}
                onChange={(e) =>
                  onUpdateCue(selectedCue.id, {
                    emotion: e.target.value,
                    audioUrl: null,
                    audioDuration: null,
                    dubStatus: 'pending',
                  })
                }
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="">ប្រើតាមតួអង្គលំនាំដើម</option>
                {STORY_EMOTIONS.map((em) => (
                  <option key={em.value} value={em.value}>
                    {em.khLabel}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-[11px] font-medium text-zinc-400 font-km">
                  Voice Changer (សម្រាប់តែឃ្លានេះ ១ គត់)
                </label>
                {(() => {
                  const eff = resolveCueVoiceEffect(selectedCue, characters);
                  return eff !== 'none' ? (
                    <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-violet-500/20 border border-violet-400/40 text-violet-200 font-km">
                      {getVoiceEffectMeta(eff).shortLabel}
                    </span>
                  ) : null;
                })()}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <select
                  aria-label="Voice Changer effect for selected cue"
                  value={draftCueEffect}
                  onChange={(e) => setDraftCueEffect(e.target.value as VoiceEffectId)}
                  className="flex-1 min-w-[140px] bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-violet-400"
                >
                  {VOICE_EFFECT_OPTIONS.map((eff) => (
                    <option key={eff.id} value={eff.id}>
                      {eff.khLabel} ({eff.enLabel})
                    </option>
                  ))}
                </select>
                {onPreviewCueVoiceEffect && (
                  <button
                    type="button"
                    disabled={!selectedCue.audioUrl}
                    onClick={() => onPreviewCueVoiceEffect(selectedCue.id, draftCueEffect)}
                    title={
                      selectedCue.audioUrl
                        ? 'សាកស្តាប់ Effect នេះលើឃ្លាដែលបានជ្រើស'
                        : 'សូមបង្កើតសំឡេងសម្រាប់ឃ្លានេះជាមុនសិន'
                    }
                    className="px-2.5 py-2 rounded-lg text-xs font-km font-semibold bg-[#182235] hover:bg-cyan-500/20 disabled:opacity-40 text-cyan-200 border border-[#28354d] cursor-pointer shrink-0 flex items-center gap-1"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>សាក</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (onUpdateCueVoiceEffect) {
                      onUpdateCueVoiceEffect(selectedCue.id, draftCueEffect);
                    } else {
                      onUpdateCue(selectedCue.id, { voiceEffect: draftCueEffect });
                    }
                  }}
                  className={`px-3 py-2 rounded-lg text-xs font-km font-semibold cursor-pointer shrink-0 transition-colors ${
                    draftCueEffect !== resolveCueVoiceEffect(selectedCue, characters)
                      ? 'bg-violet-500 hover:bg-violet-400 text-white'
                      : 'bg-[#1f2434] hover:bg-violet-500/30 text-violet-200'
                  }`}
                >
                  ដាក់
                </button>
                {resolveCueVoiceEffect(selectedCue, characters) !== 'none' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftCueEffect('none');
                      if (onUpdateCueVoiceEffect) {
                        onUpdateCueVoiceEffect(selectedCue.id, 'none');
                      } else {
                        onUpdateCue(selectedCue.id, { voiceEffect: 'none' });
                      }
                    }}
                    title="ដក Voice Changer ចេញពីឃ្លានេះ"
                    aria-label="Clear Voice Changer"
                    className="p-2 rounded-lg bg-[#24161e] hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <p className="text-[9.5px] text-zinc-500 mt-1 font-km">
                ចុចប៊ូតុង «ដាក់» ដើម្បីអនុវត្តលើតែឃ្លានេះ ១ គត់ — មិនឆ្លងទៅឃ្លាផ្សេងទេ
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] text-zinc-400">Start (sec)</label>
                  <button
                    type="button"
                    title="Set Start to current playhead"
                    onClick={() =>
                      onUpdateCue(selectedCue.id, {
                        start: Number(currentTime.toFixed(2)),
                        end: Math.max(
                          Number((currentTime + 0.4).toFixed(2)),
                          selectedCue.end
                        ),
                      })
                    }
                    className="text-[9px] text-cyan-400 hover:text-cyan-300 cursor-pointer flex items-center gap-0.5"
                  >
                    <Clock className="w-2.5 h-2.5" />
                    <span>Set Now</span>
                  </button>
                </div>
                <input
                  type="number"
                  step="0.05"
                  value={selectedCue.start}
                  onChange={(e) =>
                    onUpdateCue(selectedCue.id, {
                      start: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-1.5 text-xs font-mono-tabular text-zinc-100 focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] text-zinc-400">End (sec)</label>
                  <button
                    type="button"
                    title="Set End to current playhead"
                    onClick={() =>
                      onUpdateCue(selectedCue.id, {
                        end: Math.max(
                          Number((selectedCue.start + 0.3).toFixed(2)),
                          Number(currentTime.toFixed(2))
                        ),
                      })
                    }
                    className="text-[9px] text-cyan-400 hover:text-cyan-300 cursor-pointer flex items-center gap-0.5"
                  >
                    <Clock className="w-2.5 h-2.5" />
                    <span>Set Now</span>
                  </button>
                </div>
                <input
                  type="number"
                  step="0.05"
                  value={selectedCue.end}
                  onChange={(e) =>
                    onUpdateCue(selectedCue.id, {
                      end: Math.max(selectedCue.start + 0.25, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-1.5 text-xs font-mono-tabular text-zinc-100 focus:outline-none focus:border-cyan-400"
                />
              </div>
            </div>

            {/* Speech Time-Lock Telemetry */}
            <div className="p-2.5 rounded-lg bg-[#161b26] border border-[#252c3d] flex items-center justify-between text-[10px]">
              <div>
                <span className="text-zinc-400">Foreign Slot: </span>
                <span className="font-mono-tabular text-zinc-100 font-semibold">
                  {slotDur.toFixed(2)}s
                </span>
              </div>
              {selectedCue.audioDuration ? (
                <div>
                  <span className="text-zinc-400">
                    {selectedCue.voiceSource === 'custom' ? 'Own Voice: ' : 'VoxCPM2: '}
                  </span>
                  <span className="font-mono-tabular text-emerald-300 font-semibold">
                    {selectedCue.audioDuration.toFixed(2)}s
                  </span>
                  <span className="text-cyan-300 ml-1 font-mono-tabular">
                    ({syncRate.toFixed(2)}x)
                  </span>
                </div>
              ) : (
                <span className="text-zinc-500">Audio pending</span>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                Original Chinese Text
              </label>
              <textarea
                rows={2}
                value={selectedCue.zhText}
                onChange={(e) => onUpdateCue(selectedCue.id, { zhText: e.target.value })}
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg p-2.5 text-xs text-zinc-200 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-cyan-300 mb-1 font-km">
                អត្ថបទខ្មែរពីរោះតាមសាច់រឿង (Khmer Translation)
              </label>
              <textarea
                rows={3}
                value={selectedCue.kmText}
                onChange={(e) =>
                  onUpdateCue(selectedCue.id, {
                    kmText: e.target.value,
                    audioUrl: null,
                    audioDuration: null,
                    dubStatus: 'pending',
                  })
                }
                className="font-km w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg p-2.5 text-xs text-zinc-100 leading-relaxed focus:outline-none focus:border-cyan-400"
              />
            </div>

            {/* Record or Upload Own Voice directly onto this story line */}
            <div className="p-2.5 rounded-xl bg-[#151822] border border-[#262b38] space-y-2">
              <p className="text-[11px] font-semibold text-zinc-200 font-km">
                បញ្ចូលសំឡេងខ្លួនឯងចូលឃ្លានេះ (Own Voice Dub)
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => startRecording('cue', selectedCue.id)}
                  className={`py-1.5 px-2.5 rounded-lg text-[11px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    recordingTarget === 'cue'
                      ? 'bg-rose-500 text-white'
                      : 'bg-[#1f2434] hover:bg-rose-500/20 text-zinc-200'
                  }`}
                >
                  {recordingTarget === 'cue' ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>បញ្ឈប់ការថត</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3 h-3 text-rose-400" />
                      <span>ថតសំឡេងផ្ទាល់</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => cueFileRef.current?.click()}
                  className="py-1.5 px-2.5 rounded-lg bg-[#1f2434] hover:bg-cyan-500/20 text-cyan-300 text-[11px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  <span>បញ្ចូល MP3/WAV</span>
                </button>
                <input
                  ref={cueFileRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.ogg"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) await onAttachCustomCueAudio(selectedCue.id, file);
                    e.target.value = '';
                  }}
                />
              </div>

              {selectedCueChar?.customSampleUrl && (
                <button
                  type="button"
                  onClick={() => onUseCharacterSampleForCue(selectedCue.id, selectedCueChar.id)}
                  className="w-full py-1.5 px-2.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Play className="w-3 h-3 fill-current" />
                  <span>
                    ប្រើសំឡេងផ្ទាល់ខ្លួនរបស់ {selectedCueChar.name}
                  </span>
                </button>
              )}
            </div>

            <div className="pt-1 flex flex-col gap-2">
              <button
                type="button"
                onClick={() =>
                  onSpeakCue({
                    ...selectedCue,
                    audioUrl: null,
                    audioDuration: null,
                    voiceSource: 'ai',
                  })
                }
                className="w-full py-2 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors font-km"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>បង្កើត &amp; ចាក់សំឡេង (VoxCPM2)</span>
              </button>

              <button
                type="button"
                onClick={() => onDeleteCue(selectedCue.id)}
                className="w-full py-1.5 px-4 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-[11px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors font-km"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>លុបឃ្លានេះ</span>
              </button>
            </div>
          </div>
        ) : selectedType === 'character' && selectedCharacter ? (
          <div className="space-y-3.5">
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                ឈ្មោះតួអង្គជាភាសាខ្មែរ
              </label>
              <input
                type="text"
                value={selectedCharacter.name}
                onChange={(e) => onUpdateCharacter(selectedCharacter.id, { name: e.target.value })}
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                  វ័យតួអង្គ (Age)
                </label>
                <select
                  value={selectedCharacter.ageGroup}
                  onChange={(e) => {
                    const ageGroup = e.target.value as AgeGroup;
                    const preset = AGE_GROUPS.find((a) => a.id === ageGroup);
                    onUpdateCharacter(selectedCharacter.id, {
                      ageGroup,
                      pitchShift: preset ? preset.defaultPitch : selectedCharacter.pitchShift,
                    });
                  }}
                  className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
                >
                  {AGE_GROUPS.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.khLabel} ({ag.enLabel})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                  ភេទ (Gender)
                </label>
                <select
                  value={selectedCharacter.gender}
                  onChange={(e) => {
                    const gender = e.target.value as VoiceGender;
                    onUpdateCharacter(selectedCharacter.id, {
                      gender,
                      color: gender === 'female' ? '#ec4899' : '#3b82f6',
                      voiceName: '',
                    });
                  }}
                  className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
                >
                  <option value="male">♂ ប្រុស (Male)</option>
                  <option value="female">♀ ស្រី (Female)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                អារម្មណ៍សាច់រឿង (Storytelling Mood)
              </label>
              <select
                value={selectedCharacter.emotion}
                onChange={(e) =>
                  onUpdateCharacter(selectedCharacter.id, { emotion: e.target.value })
                }
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg px-2.5 py-2 text-xs font-km text-zinc-100 focus:outline-none focus:border-cyan-400"
              >
                {STORY_EMOTIONS.map((em) => (
                  <option key={em.value} value={em.value}>
                    {em.khLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="p-2 rounded-lg bg-[#161b26] border border-[#252c3d] text-[10px] text-zinc-400 font-km leading-relaxed">
              Voice Changer ត្រូវកំណត់ផ្ទាល់លើឃ្លា Subtitle នីមួយៗ (១ ឃ្លា = ១ Effect) ដើម្បីកុំឲ្យឆ្លងទៅឃ្លាផ្សេង។
            </div>

            {/* RVC Pitch Shifter */}
            <div className="p-2.5 rounded-lg bg-[#161b26] border border-[#252c3d] space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-300 font-km">កម្រិតសំឡេង RVC Pitch</span>
                <span className="font-mono-tabular text-cyan-300 font-semibold">
                  {selectedCharacter.pitchShift > 0
                    ? `+${selectedCharacter.pitchShift}`
                    : selectedCharacter.pitchShift}{' '}
                  st
                </span>
              </div>
              <input
                type="range"
                min={-8}
                max={8}
                step={0.5}
                value={selectedCharacter.pitchShift}
                onChange={(e) =>
                  onUpdateCharacter(selectedCharacter.id, {
                    pitchShift: Number(e.target.value),
                  })
                }
                className="w-full"
              />
              <div className="flex justify-between text-[9px] text-zinc-500 font-km">
                <span>ធ្ងន់/ចាស់ (-8)</span>
                <span>ធម្មតា (0)</span>
                <span>ខ្ពស់/ក្មេង (+8)</span>
              </div>
            </div>

            {/* Upload or Record User's Own Reference Audio for Voice Cover / Cloning */}
            <div className="p-3 rounded-xl bg-[#151822] border border-[#262b38] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-zinc-200 font-km">
                  សំឡេងគំរូ Voice Cover (Reference)
                </p>
                {isAnalyzingVoice && (
                  <span className="text-[10px] text-cyan-300 flex items-center gap-1 font-km">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    កំពុងវិភាគ...
                  </span>
                )}
              </div>
              <p className="text-[10px] text-zinc-400 font-km leading-relaxed">
                បញ្ចូល ឬថតសំឡេងគំរូ ដើម្បីឲ្យ AI Cover កម្រិតសំឡេង (Pitch) និងទឹកដមដូចសំឡេងគំរូ ពេលនិយាយខ្មែរ។
              </p>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isAnalyzingVoice}
                  onClick={() => startRecording('character', selectedCharacter.id)}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    recordingTarget === 'character'
                      ? 'bg-rose-500 text-white'
                      : 'bg-[#1f2434] hover:bg-rose-500/20 text-zinc-200'
                  }`}
                >
                  {recordingTarget === 'character' ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>បញ្ឈប់ការថត</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3 h-3 text-rose-400" />
                      <span>ថតសំឡេងខ្លួនឯង</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isAnalyzingVoice}
                  onClick={() => charFileRef.current?.click()}
                  className="py-1.5 px-2 rounded-lg bg-[#1f2434] hover:bg-cyan-500/20 text-cyan-300 text-[11px] font-km font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  <span>បញ្ចូលសំឡេង</span>
                </button>
                <input
                  ref={charFileRef}
                  type="file"
                  accept="audio/*,.mp3,.wav,.m4a,.ogg"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file) await onAttachCharacterSample(selectedCharacter.id, file, file.name);
                    e.target.value = '';
                  }}
                />
              </div>

              {selectedCharacter.customSampleUrl && (
                <div className="pt-2 space-y-2 border-t border-[#232838]">
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="text-emerald-300 font-km truncate">
                      ✓ {selectedCharacter.customSampleName || 'Reference Audio Ready'}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onPlayCharacterSample(selectedCharacter)}
                        className="text-cyan-300 hover:underline font-km cursor-pointer"
                      >
                        ស្តាប់គំរូ
                      </button>
                      <button
                        type="button"
                        onClick={() => onClearCharacterSample(selectedCharacter.id)}
                        className="text-rose-400 hover:underline font-km cursor-pointer"
                      >
                        លុប
                      </button>
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#111520] border border-[#22293b] cursor-pointer">
                    <div>
                      <p className="text-[11px] font-semibold text-zinc-200 font-km">
                        Voice Cover Mode (ក្លូនតាមសំឡេងគំរូ)
                      </p>
                      <p className="text-[9px] text-zinc-400 font-mono-tabular">
                        {selectedCharacter.vocalFingerprint?.f0Hz
                          ? `Ref F0: ${selectedCharacter.vocalFingerprint.f0Hz} Hz · EQ Match`
                          : 'Acoustic pitch & tone cover'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(selectedCharacter.cloningMode)}
                      onChange={(e) =>
                        onUpdateCharacter(selectedCharacter.id, {
                          cloningMode: e.target.checked,
                        })
                      }
                    />
                  </label>

                  {selectedCharacter.referenceTranscript && (
                    <p className="text-[10px] text-zinc-400 italic leading-snug">
                      “{selectedCharacter.referenceTranscript}”
                    </p>
                  )}
                  {selectedCharacter.customVoiceProfile && (
                    <p className="text-[10px] text-zinc-300 font-km leading-relaxed">
                      {selectedCharacter.customVoiceProfile}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1 font-km">
                រចនាបថនិយាយសាច់រឿង (Control Instruction)
              </label>
              <textarea
                rows={2}
                value={selectedCharacter.stylePrompt}
                onChange={(e) =>
                  onUpdateCharacter(selectedCharacter.id, { stylePrompt: e.target.value })
                }
                className="w-full bg-[#0e1017] border border-[#2a2f3d] rounded-lg p-2.5 text-xs text-zinc-100 focus:outline-none focus:border-cyan-400"
              />
            </div>

            <button
              type="button"
              onClick={() => onTestCharacterVoice(selectedCharacter)}
              className={`w-full py-2 px-4 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors font-km ${
                testingCharId === selectedCharacter.id
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  : 'bg-[#1c2130] hover:bg-cyan-500/20 text-cyan-300'
              }`}
            >
              {testingCharId === selectedCharacter.id ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>បញ្ឈប់ការនិយាយ</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>
                    Test AI — និយាយខ្មែរ ({selectedCharCueCount > 0 ? `${selectedCharCueCount} ឃ្លា` : 'សាច់រឿង'})
                  </span>
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="text-center py-12 text-zinc-500 leading-relaxed font-km">
            ជ្រើសរើស <strong className="text-zinc-300">ឃ្លាសន្ទនា</strong> ឬ{' '}
            <strong className="text-zinc-300">តួអង្គ</strong> ដើម្បីកែសម្រួលវ័យ អារម្មណ៍សាច់រឿង
            ឬថត/បញ្ចូលសំឡេងផ្ទាល់ខ្លួន។
          </div>
        )}
      </div>
    </aside>
  );
};
