export type VoiceGender = 'male' | 'female';

export type AgeGroup = 'child' | 'youth' | 'adult' | 'elder';

export type DubStatus = 'pending' | 'generating' | 'ready' | 'error';

export type LeftTab = 'media' | 'voices' | 'subtitles' | 'batch';

export type VoiceEngineMode = 'voxcpm2';

export type StageAspectRatio = '16:9' | '9:16' | '1:1' | 'fill';

export type VoxVoiceCategoryId =
  | 'male'
  | 'female'
  | 'child'
  | 'elder_male'
  | 'elder_female';

export interface VoxVoiceCategoryMeta {
  id: VoxVoiceCategoryId;
  enLabel: string;
  khLabel: string;
  defaultGender: VoiceGender;
  defaultAgeGroup: AgeGroup;
  accentColor: string;
}

export const VOX_VOICE_CATEGORIES: VoxVoiceCategoryMeta[] = [
  {
    id: 'male',
    enLabel: 'Male',
    khLabel: 'សំឡេងប្រុស',
    defaultGender: 'male',
    defaultAgeGroup: 'adult',
    accentColor: '#38bdf8',
  },
  {
    id: 'female',
    enLabel: 'Female',
    khLabel: 'សំឡេងស្រី',
    defaultGender: 'female',
    defaultAgeGroup: 'adult',
    accentColor: '#ec4899',
  },
  {
    id: 'child',
    enLabel: 'Child',
    khLabel: 'សំឡេងក្មេង',
    defaultGender: 'male',
    defaultAgeGroup: 'child',
    accentColor: '#22d3ee',
  },
  {
    id: 'elder_male',
    enLabel: 'Elderly Male',
    khLabel: 'ចាស់ប្រុស',
    defaultGender: 'male',
    defaultAgeGroup: 'elder',
    accentColor: '#a78bfa',
  },
  {
    id: 'elder_female',
    enLabel: 'Elderly Female',
    khLabel: 'ចាស់ស្រី',
    defaultGender: 'female',
    defaultAgeGroup: 'elder',
    accentColor: '#fb7185',
  },
];

export interface VoxVaultClip {
  id: string;
  categoryId: VoxVoiceCategoryId;
  title: string;
  durationSec: number;
  createdAt: number;
  audioUrl: string | null;
  mimeType?: string;
}

export function getVaultCategoryForCharacter(
  char: Pick<Character, 'gender' | 'ageGroup'> | null | undefined
): VoxVoiceCategoryId {
  if (!char) return 'male';
  if (char.ageGroup === 'child') return 'child';
  if (char.ageGroup === 'elder') {
    return char.gender === 'female' ? 'elder_female' : 'elder_male';
  }
  return char.gender === 'female' ? 'female' : 'male';
}

export function getKhmerVoiceRoleLabel(gender: VoiceGender, ageGroup: AgeGroup = 'adult'): string {
  if (ageGroup === 'child') {
    return gender === 'female' ? 'សំឡេងកូនក្មេង (ស្រី)' : 'សំឡេងកូនក្មេង (ប្រុស)';
  }
  if (ageGroup === 'elder') {
    return gender === 'female' ? 'សំឡេងចាស់ (ស្រី)' : 'សំឡេងចាស់ (ប្រុស)';
  }
  return gender === 'female' ? 'ស្រី' : 'ប្រុស';
}

export function doesCharacterMatchVoiceRole(
  char: Pick<Character, 'gender' | 'ageGroup'>,
  targetGender: VoiceGender,
  targetAgeGroup: AgeGroup = 'adult'
): boolean {
  if (char.gender !== targetGender) return false;
  if (targetAgeGroup === 'child') return char.ageGroup === 'child';
  if (targetAgeGroup === 'elder') return char.ageGroup === 'elder';
  return char.ageGroup === 'adult' || char.ageGroup === 'youth';
}

export function doesVaultCategoryMatchVoiceRole(
  categoryId: VoxVoiceCategoryId,
  targetGender: VoiceGender,
  targetAgeGroup: AgeGroup = 'adult'
): boolean {
  if (targetAgeGroup === 'child') return categoryId === 'child';
  if (targetAgeGroup === 'elder') {
    return categoryId === (targetGender === 'female' ? 'elder_female' : 'elder_male');
  }
  return categoryId === (targetGender === 'female' ? 'female' : 'male');
}

export interface VoicePreset {
  id: string;
  label: string;
}

export interface AgeGroupOption {
  id: AgeGroup;
  khLabel: string;
  enLabel: string;
  defaultPitch: number;
}

export const AGE_GROUPS: AgeGroupOption[] = [
  { id: 'child', khLabel: 'ក្មេង', enLabel: 'Child', defaultPitch: 0 },
  { id: 'youth', khLabel: 'យុវវ័យ', enLabel: 'Youth', defaultPitch: 0 },
  { id: 'adult', khLabel: 'មនុស្សពេញវ័យ', enLabel: 'Adult', defaultPitch: 0 },
  { id: 'elder', khLabel: 'មនុស្សចាស់', enLabel: 'Elder', defaultPitch: 0 },
];

export const AGE_GROUP_LABELS: Record<AgeGroup, string> = {
  child: 'ក្មេង',
  youth: 'យុវវ័យ',
  adult: 'មនុស្សពេញវ័យ',
  elder: 'មនុស្សចាស់',
};

export interface EmotionOption {
  value: string;
  khLabel: string;
}

export const STORY_EMOTIONS: EmotionOption[] = [
  { value: 'melodious, expressive storytelling tone', khLabel: 'មនោសញ្ចេតនាពីរោះ' },
  { value: 'warm, gentle and affectionate', khLabel: 'ទន់ភ្លន់ កក់ក្តៅ' },
  { value: 'dramatic, urgent and powerful', khLabel: 'ខ្លាំងក្លា រំភើប' },
  { value: 'sad, tender and heartfelt', khLabel: 'សោកសៅ អាណិត' },
  { value: 'calm, deep and mysterious', khLabel: 'ធ្ងន់ធ្ងរ អាថ៌កំបាំង' },
  { value: 'bright, joyful and lively', khLabel: 'រីករាយ ស្រស់ស្រាយ' },
];

export interface VocalFingerprint {
  f0Hz: number;
  warmthDb: number;
  presenceDb: number;
  chestDb?: number;
  clarityDb?: number;
  airDb?: number;
  speechRate?: number;
  spectralEnvelopeDb?: number[];
}

export type VoiceEffectId =
  | 'none'
  | 'phone'
  | 'radio'
  | 'haunted_room'
  | 'megaphone'
  | 'cave'
  | 'robot'
  | 'monster'
  | 'whisper'
  | 'underwater';

export interface VoiceEffectOption {
  id: VoiceEffectId;
  khLabel: string;
  enLabel: string;
  shortLabel: string;
  description: string;
}

export const VOICE_EFFECT_OPTIONS: VoiceEffectOption[] = [
  {
    id: 'none',
    khLabel: 'ធម្មតា (គ្មាន Effect)',
    enLabel: 'Normal',
    shortLabel: 'ធម្មតា',
    description: 'សំឡេងធម្មតា ច្បាស់ល្អ គ្មានបន្ថែម Effect',
  },
  {
    id: 'phone',
    khLabel: 'សំឡេងទូរសព្ទ',
    enLabel: 'Phone Call',
    shortLabel: 'ទូរសព្ទ',
    description: 'សំឡេងនិយាយចេញពីក្នុងទូរសព្ទ (Phone Bandpass)',
  },
  {
    id: 'radio',
    khLabel: 'សំឡេងវិទ្យុ / Walkie',
    enLabel: 'Radio',
    shortLabel: 'វិទ្យុ',
    description: 'សំឡេងនិយាយតាមវិទ្យុ ឬអាយកូម Walkie-Talkie',
  },
  {
    id: 'haunted_room',
    khLabel: 'សំឡេងក្នុងបន្ទប់លង',
    enLabel: 'Haunted Room',
    shortLabel: 'បន្ទប់លង',
    description: 'សំឡេងរំពងបែបខ្មោចលងក្នុងបន្ទប់ងងឹត (Spooky Echo)',
  },
  {
    id: 'megaphone',
    khLabel: 'សំឡេងមេក្រូហ្វូនធំ',
    enLabel: 'Megaphone',
    shortLabel: 'មេក្រូធំ',
    description: 'សំឡេងប្រកាសតាមឧបករណ៍បំពងសំឡេង',
  },
  {
    id: 'cave',
    khLabel: 'សំឡេងក្នុងរូងភ្នំ / សាលធំ',
    enLabel: 'Cave Echo',
    shortLabel: 'រូងភ្នំ',
    description: 'សំឡេងរំពងវែងបែបក្នុងរូងភ្នំ ឬព្រះរាជវាំងធំ',
  },
  {
    id: 'robot',
    khLabel: 'សំឡេងមនុស្សយន្ត',
    enLabel: 'Robot',
    shortLabel: 'មនុស្សយន្ត',
    description: 'សំឡេងមនុស្សយន្ត AI / Sci-Fi',
  },
  {
    id: 'monster',
    khLabel: 'សំឡេងបិសាច / យក្ស',
    enLabel: 'Monster',
    shortLabel: 'បិសាច',
    description: 'សំឡេងគ្រលរធ្ងន់ធំបែបបិសាច ឬយក្ស',
  },
  {
    id: 'whisper',
    khLabel: 'សំឡេងខ្សឹប / គិតក្នុងចិត្ត',
    enLabel: 'Whisper',
    shortLabel: 'ខ្សឹប',
    description: 'សំឡេងខ្សឹបជិតត្រចៀក ឬសំឡេងនិយាយក្នុងចិត្ត',
  },
  {
    id: 'underwater',
    khLabel: 'សំឡេងក្នុងទឹក',
    enLabel: 'Underwater',
    shortLabel: 'ក្នុងទឹក',
    description: 'សំឡេងខ្ទរមូលបែបនៅក្រោមទឹក',
  },
];

export function getVoiceEffectMeta(id?: VoiceEffectId | 'inherit' | null): VoiceEffectOption {
  if (!id || id === 'inherit') return VOICE_EFFECT_OPTIONS[0];
  return VOICE_EFFECT_OPTIONS.find((opt) => opt.id === id) || VOICE_EFFECT_OPTIONS[0];
}

export function resolveCueVoiceEffect(
  cue: Pick<SubtitleCue, 'characterId' | 'voiceEffect'>,
  _characters?: Array<Pick<Character, 'id' | 'voiceEffect'>>
): VoiceEffectId {
  // Strict 1:1 per-cue lock: never inherit from character or bleed into other subtitle lines
  if (cue.voiceEffect && cue.voiceEffect !== 'inherit') {
    return cue.voiceEffect;
  }
  return 'none';
}

export interface Character {
  id: string;
  charCode?: string;
  name: string;
  gender: VoiceGender;
  ageGroup: AgeGroup;
  color: string;
  voiceName: string;
  emotion: string;
  pitchShift: number; // Semitones (-8 to +8) for vocal pitch shaping
  stylePrompt: string;
  voiceEffect?: VoiceEffectId;
  customSampleUrl?: string | null;
  customSampleName?: string | null;
  customVoiceProfile?: string | null;
  cloningMode?: boolean;
  referenceTranscript?: string | null;
  vocalFingerprint?: VocalFingerprint | null;
  vaultClipId?: string | null;
  voxCfgValue?: number;
  voxDenoise?: boolean;
  voxNormalize?: boolean;
  voxUsePromptText?: boolean;
}

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  characterId: string;
  detectedGender?: VoiceGender;
  detectedAgeGroup?: AgeGroup;
  detectedRoleLabel?: string;
  zhText: string;
  kmText: string;
  emotion?: string;
  voiceEffect?: VoiceEffectId | 'inherit';
  voiceSource?: 'ai' | 'custom';
  sourceVaultClipId?: string | null;
  dubStatus: DubStatus;
  audioUrl: string | null;
  audioDuration?: number | null;
}

export interface ProjectAsset {
  id: string;
  name: string;
  kind: 'video' | 'audio';
  url: string;
  duration: number;
}

export interface ImportedMediaItem {
  id: string;
  file: File;
  fileKey: string;
  name: string;
  url: string;
  duration: number;
  width: number;
  height: number;
  createdAt: number;
}

export interface TimelineVideoClip {
  id: string;
  mediaId: string;
  name: string;
  url: string;
  file: File;
  fileKey: string;
  sourceDuration: number;
  timelineStart: number;
  inPoint: number;
  clipDuration: number;
  width: number;
  height: number;
}

export interface TimelineTrackHeights {
  video: number;
  sound: number;
  subtitle: number;
  audio: number;
}

export interface BatchFileItem {
  id: string;
  file: File;
  name: string;
  type: 'mp3' | 'srt';
  duration: number;
  status: string;
  isError?: boolean;
  done: boolean;
  resultSrt: string;
  generatedCues: SubtitleCue[];
  audioUrl?: string;
  sourceBadge?: 'vocal_remover' | 'upload';
}

export const MALE_VOICES: VoicePreset[] = [];

export const FEMALE_VOICES: VoicePreset[] = [];

export function getCharacterCode(
  char: Pick<Character, 'charCode' | 'gender' | 'voiceName' | 'vaultClipId'>,
  fallbackIndex = 0
): string {
  if (char.charCode) return char.charCode;
  if (char.vaultClipId) return `V${(fallbackIndex % 9) + 1}`;
  return `${char.gender === 'female' ? 'F' : 'M'}${(fallbackIndex % 9) + 1}`;
}

export interface CharacterTemplate {
  key: string;
  charCode: string;
  label: string;
  name: string;
  gender: VoiceGender;
  ageGroup: AgeGroup;
  color: string;
  voiceName: string;
  pitchShift: number;
  emotion: string;
  stylePrompt: string;
}

export const KHMER_CHARACTER_TEMPLATES: CharacterTemplate[] = [
  {
    key: 'child_boy',
    charCode: 'M3',
    label: '+ តួក្មេងប្រុស',
    name: 'កុមារា អាហ្វុង',
    gender: 'male',
    ageGroup: 'child',
    color: '#38bdf8',
    voiceName: '',
    pitchShift: 0,
    emotion: 'bright, joyful and lively',
    stylePrompt: '',
  },
  {
    key: 'child_girl',
    charCode: 'F4',
    label: '+ តួក្មេងស្រី',
    name: 'កុមារី ម៉ាលី',
    gender: 'female',
    ageGroup: 'child',
    color: '#f472b6',
    voiceName: '',
    pitchShift: 0,
    emotion: 'bright, joyful and lively',
    stylePrompt: '',
  },
  {
    key: 'youth_male',
    charCode: 'M2',
    label: '+ យុវជនប្រុស',
    name: 'យុវជន វីរៈ',
    gender: 'male',
    ageGroup: 'youth',
    color: '#3b82f6',
    voiceName: '',
    pitchShift: 0,
    emotion: 'dramatic, urgent and powerful',
    stylePrompt: '',
  },
  {
    key: 'youth_female',
    charCode: 'F1',
    label: '+ យុវតីស្រី',
    name: 'យុវតី បុប្ផា',
    gender: 'female',
    ageGroup: 'youth',
    color: '#ec4899',
    voiceName: '',
    pitchShift: 0,
    emotion: 'warm, gentle and affectionate',
    stylePrompt: '',
  },
  {
    key: 'elder_male',
    charCode: 'M4',
    label: '+ តួចាស់ប្រុស',
    name: 'លោកតា ព្រឹទ្ធាចារ្យ',
    gender: 'male',
    ageGroup: 'elder',
    color: '#a78bfa',
    voiceName: '',
    pitchShift: 0,
    emotion: 'calm, deep and mysterious',
    stylePrompt: '',
  },
  {
    key: 'elder_female',
    charCode: 'F3',
    label: '+ តួចាស់ស្រី',
    name: 'លោកយាយ មេភូមិ',
    gender: 'female',
    ageGroup: 'elder',
    color: '#fb7185',
    voiceName: '',
    pitchShift: 0,
    emotion: 'warm, gentle and affectionate',
    stylePrompt: '',
  },
];

export const DEFAULT_CHARACTERS: Character[] = [
  {
    id: 'char_custom_1',
    charCode: 'V1',
    name: 'សំឡេងខ្ញុំ (មិនទាន់បញ្ចូល)',
    gender: 'male',
    ageGroup: 'adult',
    color: '#38bdf8',
    voiceName: '',
    emotion: 'melodious, expressive storytelling tone',
    pitchShift: 0,
    stylePrompt: '',
    customSampleUrl: null,
    cloningMode: false,
  },
];

export const DEMO_CUES: SubtitleCue[] = [
  {
    id: 'cue_1',
    start: 0.5,
    end: 5.5,
    characterId: 'char_narrator',
    zhText: '月黑风高之夜，青云山巅剑气纵横。',
    kmText: 'នារាត្រីដ៏ងងឹតស្លុបដែលខ្យល់បក់បោកខ្លាំង កំពូលភ្នំឈីងយុនពោរពេញដោយកម្លាំងដាវដ៏អស្ចារ្យ។',
    emotion: 'melodious, expressive storytelling tone',
    voiceSource: 'ai',
    dubStatus: 'pending',
    audioUrl: null,
  },
  {
    id: 'cue_2',
    start: 6.2,
    end: 11.4,
    characterId: 'char_male_lead',
    zhText: '苏梅，快走！这里的阵法快要崩溃了！',
    kmText: 'ស៊ូ ម៉ី ឆាប់រត់ទៅ! យន្តអាគមនៅទីនេះជិតរលំបាក់បែកហើយ!',
    emotion: 'dramatic, urgent and powerful',
    voiceSource: 'ai',
    dubStatus: 'pending',
    audioUrl: null,
  },
  {
    id: 'cue_3',
    start: 12.0,
    end: 17.5,
    characterId: 'char_female_lead',
    zhText: '不，林枫！要走一起走，我绝不会丢下你一个人的！',
    kmText: 'ទេ លីន ហ្វុង! បើទៅគឺទៅជាមួយគ្នា ខ្ញុំមិនបោះបង់បងចោលតែម្នាក់ឯងជាដាច់ខាត!',
    emotion: 'sad, tender and heartfelt',
    voiceSource: 'ai',
    dubStatus: 'pending',
    audioUrl: null,
  },
  {
    id: 'cue_4',
    start: 18.2,
    end: 24.5,
    characterId: 'char_elder',
    zhText: '孩子，记住你们心中的信念，去迎接新的黎明吧！',
    kmText: 'កូនចៅអើយ ចូរចងចាំសេចក្តីជឿជាក់ក្នុងចិត្ត ហើយឈានទៅរកពន្លឺថ្ងៃថ្មីចុះ!',
    emotion: 'calm, deep and mysterious',
    voiceSource: 'ai',
    dubStatus: 'pending',
    audioUrl: null,
  },
];
