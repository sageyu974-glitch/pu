import express from 'express';
import path from 'path';
import crypto from 'crypto';
import os from 'os';
import fs from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import { registerTurboVideoExportRoutes } from './server/turboVideoExport.ts';
import { registerVocalRemoverRoutes } from './server/vocalRemover.ts';

const execFileAsync = promisify(execFile);

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Shared Gemini clients for Interactions API (text/multimodal + v1beta speech/audio)
let sharedAiClient: GoogleGenAI | null = null;
let sharedAudioAiClient: GoogleGenAI | null = null;
let sharedAiKey = '';

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  if (!sharedAiClient || sharedAiKey !== apiKey) {
    sharedAiKey = apiKey;
    sharedAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    sharedAudioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedAiClient;
}

function getAudioAiClient() {
  getAiClient();
  return sharedAudioAiClient!;
}

const VALID_TEXT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const;

// Track transient cooldowns vs daily quota exhaustion so exhausted models are skipped cleanly
const modelCooldownUntil = new Map<string, number>();
const dailyExhaustedUntil = new Map<string, number>();

function isModelUnavailable(model: string): boolean {
  const now = Date.now();
  return (dailyExhaustedUntil.get(model) ?? 0) > now || (modelCooldownUntil.get(model) ?? 0) > now;
}

function markModelUnavailable(model: string, err: unknown) {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (isDailyQuotaExhausted(raw) || /\b404\b|not found|no longer available/i.test(raw)) {
    const retrySec = parseRetryDelaySeconds(raw);
    const holdMs = Math.min(12 * 3600 * 1000, Math.max(15 * 60 * 1000, (retrySec ?? 3600) * 1000));
    dailyExhaustedUntil.set(model, Date.now() + holdMs);
  } else if (isRateLimit429(err)) {
    const retrySec = parseRetryDelaySeconds(raw);
    const holdMs = Math.min(25 * 1000, Math.max(6 * 1000, (retrySec ?? 10) * 1000));
    modelCooldownUntil.set(model, Date.now() + holdMs);
  } else if (isTransientGeminiError(err)) {
    modelCooldownUntil.set(model, Date.now() + 2500);
  }
}

function prioritizeAvailableModels(models: string[]): string[] {
  const now = Date.now();
  const nonDaily = models.filter((m) => (dailyExhaustedUntil.get(m) ?? 0) <= now);
  const available = nonDaily.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const cooled = nonDaily.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now);
  return [...available, ...cooled];
}

function normalizeModelName(requested?: string): (typeof VALID_TEXT_MODELS)[number] {
  if (requested === 'gemini-3.1-flash-lite' || requested === 'gemini-3.5-flash-lite') {
    return 'gemini-3.5-flash-lite';
  }
  if (requested && VALID_TEXT_MODELS.includes(requested as (typeof VALID_TEXT_MODELS)[number])) {
    return requested as (typeof VALID_TEXT_MODELS)[number];
  }
  return 'gemini-4-hydrogen';
}

function resolveModelList(requested?: string): string[] {
  const primary = normalizeModelName(requested);
  const ordered = [primary, ...VALID_TEXT_MODELS.filter((m) => m !== primary)];
  const prioritized = prioritizeAvailableModels(ordered);
  return prioritized.length > 0 ? prioritized : ordered;
}

function getInteractionThinkingLevel(model: string): 'minimal' | 'low' {
  if (model.includes('flash-lite')) {
    return 'minimal';
  }
  return 'low';
}

function isRateLimit429(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg);
}

function parseRetryDelaySeconds(raw: string): number | undefined {
  const retryDelayMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch) {
    return Math.max(1, Math.ceil(Number(retryDelayMatch[1])));
  }
  const retryInMatch = raw.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (retryInMatch) {
    return Math.max(1, Math.ceil(Number(retryInMatch[1])));
  }
  return undefined;
}

function isDailyQuotaExhausted(raw: string): boolean {
  // Never match generic "free_tier" because Google RPM/TPM rate-limit 429s also include "FreeTier" in metric IDs
  return /PerDay|GenerateRequestsPerDay|RequestsPerDay|RequestsPerDayPerProject|per day limit exceeded/i.test(
    raw
  );
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (isRateLimit429(err)) return false;
  return /\b(503|500|502|504)\b|UNAVAILABLE|high demand|overloaded|temporarily|fetch failed|ECONNRESET|ETIMEDOUT|TIMED_OUT|aborted/i.test(
    msg
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`TIMED_OUT: ${label} exceeded ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withGeminiRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 2,
  perAttemptTimeoutMs = 26_000,
  label = 'Gemini request'
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(fn(), perAttemptTimeoutMs, label);
    } catch (err) {
      lastErr = err;
      const raw = err instanceof Error ? err.message : String(err || '');
      if (attempt < maxAttempts && isRateLimit429(err) && !isDailyQuotaExhausted(raw)) {
        const retrySec = parseRetryDelaySeconds(raw);
        if (retrySec !== undefined && retrySec <= 6) {
          await new Promise((r) => setTimeout(r, retrySec * 1000 + 200));
          continue;
        }
        throw err;
      }
      if (attempt < maxAttempts && isTransientGeminiError(err)) {
        const delayMs = 450 * attempt + Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function formatFriendlyError(err: unknown): {
  status: number;
  message: string;
  retryAfterSec?: number;
  isDailyQuota?: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown server error');

  // Extract nested JSON error if SDK threw raw JSON string
  let code = 500;
  let detail = raw;
  try {
    const start = raw.indexOf('{');
    if (start !== -1) {
      const parsed = JSON.parse(raw.slice(start)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed?.error) {
        code = Number(parsed.error.code || 500);
        detail = parsed.error.message || raw;
      }
    }
  } catch {
    // Keep original message
  }

  if (code === 503 || /503|UNAVAILABLE|high demand/i.test(raw)) {
    return {
      status: 503,
      retryAfterSec: 6,
      message:
        'ម៉ាស៊ីន AI កំពុងមមាញឹកខ្លាំងបណ្ដោះអាសន្ន (503 High Demand) — ប្រព័ន្ធនឹងព្យាយាមបន្ត ឬសូមសាកល្បងម្ដងទៀតក្នុងពេលបន្តិច។',
    };
  }
  if (code === 429 || /429|RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    const retryAfterSec = parseRetryDelaySeconds(raw);
    const isDailyQuota = isDailyQuotaExhausted(raw);
    const message = isDailyQuota
      ? 'អស់កូតាប្រើប្រាស់ប្រចាំថ្ងៃសម្រាប់ម៉ូដែលនេះ (429 Daily Quota) — សូមប្ដូរទៅម៉ូដែលផ្សេង ឬរង់ចាំកូតាដំណើរការឡើងវិញ។'
      : retryAfterSec
        ? `លើសល្បឿនស្នើសុំបណ្ដោះអាសន្ន (429 Rate Limit) — រង់ចាំប្រហែល ${retryAfterSec} វិនាទី ដើម្បីបន្តដោយស្វ័យប្រវត្តិ។`
        : 'លើសល្បឿនស្នើសុំបណ្ដោះអាសន្ន (429 Rate Limit) — សូមរង់ចាំបន្តិច រួចបន្តឡើងវិញ។';
    return {
      status: 429,
      message,
      retryAfterSec,
      isDailyQuota,
    };
  }
  if (code === 400 || code === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: code === 403 ? 403 : 400,
      message: `បញ្ហាការភ្ជាប់សេវាកម្ម AI ឬទម្រង់ទិន្នន័យ (${code}): ${detail}`,
    };
  }

  return { status: 502, message: detail };
}

function normalizeAgeGroup(raw: string | undefined): 'child' | 'youth' | 'adult' | 'elder' {
  const s = (raw || '').toLowerCase();
  if (s.includes('child') || s.includes('ក្មេង') || s.includes('kid')) return 'child';
  if (s.includes('elder') || s.includes('old') || s.includes('ចាស់') || s.includes('senior')) return 'elder';
  if (s.includes('youth') || s.includes('teen') || s.includes('young') || s.includes('យុវវ័យ')) return 'youth';
  return 'adult';
}

function buildKhmerRoleLabel(
  gender: 'male' | 'female',
  ageGroup: 'child' | 'youth' | 'adult' | 'elder'
): string {
  if (ageGroup === 'child') {
    return gender === 'female' ? 'សំឡេងកូនក្មេង (ស្រី)' : 'សំឡេងកូនក្មេង (ប្រុស)';
  }
  if (ageGroup === 'elder') {
    return gender === 'female' ? 'សំឡេងចាស់ (ស្រី)' : 'សំឡេងចាស់ (ប្រុស)';
  }
  return gender === 'female' ? 'ស្រី' : 'ប្រុស';
}

function safeParseJsonArray(raw: string | undefined): unknown[] {
  const cleaned = (raw || '[]')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    if (start !== -1 && end > start) {
      try {
        const sliced = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(sliced);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  }
}

function safeParseJsonObject(raw: string | undefined): Record<string, unknown> {
  const cleaned = (raw || '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface PrevTranslationContextCue {
  speakerName?: string;
  gender?: string;
  ageGroup?: string;
  zhText?: string;
  kmText?: string;
}

function buildZhKmContextBlock(
  prevContext?: PrevTranslationContextCue[],
  glossaryHint?: string
): string {
  const lines: string[] = [];
  if (typeof glossaryHint === 'string' && glossaryHint.trim()) {
    lines.push(`STORY GLOSSARY / FIXED CHARACTER NAMES:\n${glossaryHint.trim().slice(0, 600)}`);
  }
  if (Array.isArray(prevContext) && prevContext.length > 0) {
    const formatted = prevContext
      .slice(-5)
      .map((c, idx) => {
        const sp = `${c.speakerName || 'Speaker'} [${c.gender || 'male'}/${c.ageGroup || 'adult'}]`;
        const zh = String(c.zhText || '').trim();
        const km = String(c.kmText || '').trim();
        return `${idx + 1}. ${sp}: "${zh}" => "${km}"`;
      })
      .join('\n');
    lines.push(
      `PREVIOUS DIALOGUE CONTEXT (keep names, pronouns, and plot continuity 100% consistent):\n${formatted}`
    );
  }
  return lines.join('\n\n');
}

function buildZhKmAccuracyRules(targetLang: string, zhKmPrecision = true): string {
  if (targetLang !== 'Khmer') {
    return `Translate 100% of spoken Chinese/foreign dialogue faithfully into natural ${targetLang} storytelling prose (~3.3 syllables/sec).`;
  }
  if (!zhKmPrecision) {
    return `CHINESE-TO-KHMER ACCURACY RULES:
- Translate spoken Chinese into clear, natural spoken Khmer conveying 100% of meaning cleanly without literal calques.
- Match Khmer pronouns to speaker gender and ageGroup; output 100% pure Khmer script (zero Hanzi in translatedText).`;
  }
  return `CHINESE-TO-KHMER PRECISION RULES (ច្បាប់បកប្រែចិន→ខ្មែរត្រឹមត្រូវខ្ពស់):
1. IDIOMS, INTENT & POLARITY (成语 / 俗语 / 语气词):
   - Translate conversational intent of idioms (成语/俗语), rhetorical questions (难道…吗, 岂有此理, 何必呢), modal particles (啊, 吧, 呢, 嘛, 罢了), and conditionals (既然…就, 哪怕…也, 除非…否则) into fluent spoken Khmer — NEVER literal word-order calques.
   - Preserve exact polarity on negations/double-negatives (未尝不, 难道不, 差点没, 好不容易).
2. KHMER PRONOUNS & TITLES MATCHED TO SPEAKER ROLE:
   - Elder -> young/child: តា / យាយ / អ៊ំ / គ្រូ -> ចៅ / កូន / ឯង. Child/young -> elder: ខ្ញុំ / ចៅ / កូន -> លោកតា / លោកយាយ / លោកអ៊ំ / លោកគ្រូ / ព្រឹទ្ធាចារ្យ.
   - Peers/couples/friends: បង / អូន / ខ្ញុំ / ឯង / លោក / អ្នកនាង / មិត្ត.
   - Drama titles: 师父=លោកគ្រូ, 师兄/师姐=សិស្សច្បង, 师弟/师妹=សិស្សប្អូន, 陛下=ព្រះអង្គ, 姑娘=អ្នកនាង, 公子=អ្នកប្រុស, 前辈=ព្រឹទ្ធាចារ្យ, 宗主=ប្រមុខនិកាយ, 老板=ថៅកែ/ម្ចាស់ហាង.
3. NAMES & CONSISTENCY:
   - Transliterate person/place names cleanly (林枫->លីន ហ្វុង, 苏梅->ស៊ូ ម៉ី, 青云山->ភ្នំឈីងយុន) and keep identical spellings across lines.
4. PURE KHMER & SLOT TIMING (~3.35 syllables/sec):
   - Output 100% pure Khmer script in "translatedText" (ZERO Hanzi, ZERO pinyin, ZERO notes) sized cleanly to slot duration.`;
}

function sanitizeTranslatedText(rawText: string | undefined, targetLang: string): string {
  let txt = String(rawText || '').trim();
  if (!txt) return '';
  // Remove translator bracket notes like [Note: ...] or (TN: ...)
  txt = txt.replace(/\[(?:note|tn|translation)[^\]]*\]/gi, '').replace(/\((?:note|tn)[^)]*\)/gi, '');
  if (targetLang === 'Khmer') {
    // Strip stray CJK Hanzi/punctuation accidentally leaked into Khmer output
    txt = txt
      .replace(/[\u4e00-\u9fff\u3400-\u4dbf]+/g, ' ')
      .replace(/[「」『』【】《》]+/g, '')
      .replace(/[，、]/g, ', ')
      .replace(/。/g, '។')
      .replace(/！/g, '!')
      .replace(/？/g, '?');
  }
  return txt.replace(/\s{2,}/g, ' ').trim();
}

function isNonSpeechNoiseTag(zhText: string, kmText: string): boolean {
  const s = `${zhText} ${kmText}`.trim();
  if (!s) return true;
  if (/^[\[【(（]?\s*(?:音乐|背景音乐|掌声|笑声|音效|music|bgm|applause|laughter|sfx|silence|♪+)\s*[\]】)）]?$/i.test(zhText.trim())) {
    return true;
  }
  return false;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '60mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  app.get('/api/health', (_req, res) => {
    const now = Date.now();
    const availableModels = VALID_TEXT_MODELS.filter(
      (m) => (dailyExhaustedUntil.get(m) ?? 0) <= now
    );
    res.json({
      ok: true,
      hasKey: Boolean(process.env.GEMINI_API_KEY),
      availableModels,
    });
  });

  // Foreign prebuilt TTS catalog disabled — keep only user-imported voices
  app.get('/api/voices', (_req, res) => {
    res.json({ total: 0, khmerVoices: [], sample: [] });
  });

  // Translate a compact speech-aware audio slice (WAV/MP3 base64) from Chinese to Khmer storytelling
  app.post('/api/translate-audio', async (req, res) => {
    try {
      const {
        b64Data,
        mimeType,
        offsetSec = 0,
        targetLang = 'Khmer',
        model,
        prevContext,
        glossaryHint,
        zhKmPrecision = true,
      } = req.body ?? {};
      if (!b64Data || typeof b64Data !== 'string') {
        res.status(400).json({ error: 'Missing audio data (b64Data).' });
        return;
      }

      // Guard against pure-silence WAV slices so AI never hallucinates dialogue or wastes quota
      const effectiveMime = typeof mimeType === 'string' && mimeType ? mimeType : 'audio/wav';
      if (effectiveMime.toLowerCase().includes('wav')) {
        const rawBuf = Buffer.from(b64Data, 'base64');
        if (rawBuf.length > 44 && rawBuf.toString('ascii', 0, 4) === 'RIFF') {
          let peakAbs = 0;
          const step = Math.max(2, Math.floor((rawBuf.length - 44) / 8000) * 2);
          for (let i = 44; i + 1 < rawBuf.length; i += step) {
            const sample = Math.abs(rawBuf.readInt16LE(i));
            if (sample > peakAbs) peakAbs = sample;
            if (peakAbs > 110) break;
          }
          if (peakAbs <= 110) {
            res.json({ modelUsed: 'silence-skip', cues: [] });
            return;
          }
        }
      }

      const ai = getAiClient();
      const audioAi = getAudioAiClient();
      const candidates = resolveModelList(model);
      const contextBlock = buildZhKmContextBlock(
        Array.isArray(prevContext) ? (prevContext as PrevTranslationContextCue[]) : undefined,
        typeof glossaryHint === 'string' ? glossaryHint : undefined
      );
      const zhKmRules = buildZhKmAccuracyRules(targetLang, Boolean(zhKmPrecision));
      let lastError: Error | null = null;

      const audioPrompt = `Listen to every spoken sentence (Mandarin/Cantonese/foreign speech), transcribe verbatim into originalText, and translate accurately into fluent ${targetLang} storytelling prose.
${contextBlock ? `\n${contextBlock}\n` : ''}
${zhKmRules}

VOICE & TIMING LOCK:
- Detect real voice timbre: "gender" strictly "male"|"female"; "ageGroup" strictly "child"|"youth"|"adult"|"elder"; consistent Khmer "speakerName" (e.g. តួឯកប្រុស, តួឯកស្រី, លោកតា, កូនក្មេង, អ្នកនិទានរឿង).
- Set "start" and "end" in clip seconds (0.01s) strictly around audible spoken words (never include pre-speech silence/music intro). Split cleanly on pauses/speaker changes with zero overlap (next.start >= prev.end + 0.04). Return [] if no spoken dialogue.`;

      const cueArraySchema = {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            start: { type: 'number' },
            end: { type: 'number' },
            speakerName: { type: 'string' },
            gender: { type: 'string' },
            ageGroup: { type: 'string' },
            emotion: { type: 'string' },
            originalText: { type: 'string' },
            translatedText: { type: 'string' },
          },
          required: [
            'start',
            'end',
            'speakerName',
            'gender',
            'ageGroup',
            'emotion',
            'originalText',
            'translatedText',
          ],
        },
      };

      const buildAudioCues = (
        segments: Array<{
          start?: number;
          end?: number;
          speakerName?: string;
          gender?: string;
          ageGroup?: string;
          emotion?: string;
          originalText?: string;
          translatedText?: string;
        }>
      ) => {
        let prevEndAbs = 0;
        return segments
          .map((seg, segIdx) => {
            const s = Math.max(
              prevEndAbs > 0 ? prevEndAbs + 0.04 : 0,
              Math.max(0, Number(seg.start ?? 0)) + Number(offsetSec || 0)
            );
            let e = Math.max(
              s + 0.55,
              Number(seg.end ?? Number(seg.start ?? 0) + 2.2) + Number(offsetSec || 0)
            );
            if (e <= s + 0.3) e = s + 0.55;
            prevEndAbs = e;
            const gender: 'male' | 'female' = String(seg.gender || '').toLowerCase().includes('female')
              ? 'female'
              : 'male';
            const ageGroup = normalizeAgeGroup(seg.ageGroup);
            const roleLabel = buildKhmerRoleLabel(gender, ageGroup);
            const zhText = String(seg.originalText || '').trim();
            const kmText = sanitizeTranslatedText(seg.translatedText, targetLang);
            return {
              id: `cue_${Date.now()}_${Math.round(Number(offsetSec || 0))}_${segIdx}`,
              start: Number(s.toFixed(2)),
              end: Number(e.toFixed(2)),
              speakerName: String(seg.speakerName || roleLabel).trim(),
              gender,
              ageGroup,
              roleLabel,
              emotion: String(seg.emotion || 'melodious, expressive storytelling tone').trim(),
              zhText,
              kmText,
            };
          })
          .filter((c) => (c.kmText || c.zhText) && !isNonSpeechNoiseTag(c.zhText, c.kmText));
      };

      for (let idx = 0; idx < candidates.length; idx++) {
        const candidateModel = candidates[idx];
        try {
          const interaction = await withGeminiRetry(
            () =>
              ai.interactions.create({
                model: candidateModel,
                system_instruction: `Expert Chinese-to-${targetLang} acoustic speaker classifier, verbatim speech transcriber, and accurate ADR drama translator. Return valid JSON array matching schema.`,
                input: [
                  {
                    type: 'audio',
                    mime_type: effectiveMime,
                    data: b64Data,
                  },
                  {
                    type: 'text',
                    text: audioPrompt,
                  },
                ],
                generation_config: {
                  thinking_level: getInteractionThinkingLevel(candidateModel),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: cueArraySchema,
                },
                store: false,
              }),
            2,
            28_000,
            `translate-audio:${candidateModel}`
          );

          const segments = safeParseJsonArray(interaction.output_text) as Array<{
            start?: number;
            end?: number;
            speakerName?: string;
            gender?: string;
            ageGroup?: string;
            emotion?: string;
            originalText?: string;
            translatedText?: string;
          }>;

          const cues = buildAudioCues(segments);
          res.json({ modelUsed: candidateModel, cues });
          return;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          markModelUnavailable(candidateModel, err);
          if (!isRateLimit429(err) && !isTransientGeminiError(err)) {
            console.warn(`Audio translation (${candidateModel}) failed:`, lastError.message.slice(0, 160));
          }
        }
      }

      // 2-step fast fallback: transcribe with gemini-3.5-transcribe (v1beta audioAi) then translate via Interactions API
      if (!isModelUnavailable('gemini-3.5-transcribe')) {
        try {
          const transcribeInt = await withGeminiRetry(
            () =>
              audioAi.interactions.create({
                model: 'gemini-3.5-transcribe',
                input: [
                  {
                    type: 'audio',
                    mime_type: effectiveMime,
                    data: b64Data,
                  },
                  {
                    type: 'text',
                    text: 'Transcribe every spoken Chinese/foreign line verbatim with timestamps and speaker clues: [MM:SS.xx - MM:SS.xx] Speaker (male/female, child/youth/adult/elder): verbatim text.',
                  },
                ],
                store: false,
              }),
            2,
            22_000,
            'transcribe-fallback'
          );
          const transcriptText = (transcribeInt.output_text || '').trim();
          if (transcriptText) {
            for (const textModel of resolveModelList(model)) {
              try {
                const translateInt = await withGeminiRetry(
                  () =>
                    ai.interactions.create({
                      model: textModel,
                      system_instruction: `Convert this timestamped transcript into accurate ${targetLang} story dubbing cues.
${zhKmRules}
Infer start/end seconds, consistent Khmer speakerName, gender ("male"|"female"), ageGroup ("child"|"youth"|"adult"|"elder"), emotion, originalText, and fluent translatedText.`,
                      input: `${contextBlock ? `${contextBlock}\n\n` : ''}TRANSCRIPT TO TRANSLATE:\n${transcriptText}`,
                      generation_config: {
                        thinking_level: getInteractionThinkingLevel(textModel),
                      },
                      response_format: {
                        type: 'text',
                        mime_type: 'application/json',
                        schema: cueArraySchema,
                      },
                      store: false,
                    }),
                  2,
                  20_000,
                  `transcribe-translate:${textModel}`
                );
                const segs = safeParseJsonArray(translateInt.output_text) as Array<{
                  start?: number;
                  end?: number;
                  speakerName?: string;
                  gender?: string;
                  ageGroup?: string;
                  emotion?: string;
                  originalText?: string;
                  translatedText?: string;
                }>;
                const cues = buildAudioCues(segs);
                if (cues.length > 0) {
                  res.json({ modelUsed: `gemini-3.5-transcribe+${textModel}`, cues });
                  return;
                }
              } catch (innerErr) {
                lastError = innerErr instanceof Error ? innerErr : new Error(String(innerErr));
                markModelUnavailable(textModel, innerErr);
              }
            }
          }
        } catch (transErr) {
          lastError = transErr instanceof Error ? transErr : new Error(String(transErr));
          markModelUnavailable('gemini-3.5-transcribe', transErr);
        }
      }

      const friendly = formatFriendlyError(lastError);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    } catch (err) {
      const friendly = formatFriendlyError(err);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    }
  });

  // Translate SRT subtitle lines with Chinese-to-Khmer precision & automatic speaker detection
  app.post('/api/translate-srt', async (req, res) => {
    try {
      const {
        lines,
        targetLang = 'Khmer',
        model,
        prevContext,
        glossaryHint,
        zhKmPrecision = true,
      } = req.body ?? {};
      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'Missing subtitle lines array.' });
        return;
      }

      const ai = getAiClient();
      const candidates = resolveModelList(model);
      const contextBlock = buildZhKmContextBlock(
        Array.isArray(prevContext) ? (prevContext as PrevTranslationContextCue[]) : undefined,
        typeof glossaryHint === 'string' ? glossaryHint : undefined
      );
      const zhKmRules = buildZhKmAccuracyRules(targetLang, Boolean(zhKmPrecision));
      let lastError: Error | null = null;

      const srtSchema = {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            idx: { type: 'integer' },
            speakerName: { type: 'string' },
            gender: { type: 'string' },
            ageGroup: { type: 'string' },
            emotion: { type: 'string' },
            translatedText: { type: 'string' },
          },
          required: ['idx', 'speakerName', 'gender', 'ageGroup', 'emotion', 'translatedText'],
        },
      };

      for (let idx = 0; idx < candidates.length; idx++) {
        const candidateModel = candidates[idx];
        try {
          const interaction = await withGeminiRetry(
            () =>
              ai.interactions.create({
                model: candidateModel,
                system_instruction: `Expert Chinese-to-${targetLang} drama & storytelling subtitle translator.
${zhKmRules}
Each input item has "idx", "text", and "durationSec". Track speaker turns accurately across lines ("speakerName", "gender" "male"|"female", "ageGroup" "child"|"youth"|"adult"|"elder", "emotion") and output accurate, duration-balanced ${targetLang} prose.`,
                input: `${contextBlock ? `${contextBlock}\n\n` : ''}SUBTITLE LINES TO TRANSLATE:\n${JSON.stringify(lines)}`,
                generation_config: {
                  thinking_level: getInteractionThinkingLevel(candidateModel),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: srtSchema,
                },
                store: false,
              }),
            2,
            22_000,
            `translate-srt:${candidateModel}`
          );

          const rawItems = safeParseJsonArray(interaction.output_text) as Array<{
            idx?: number;
            speakerName?: string;
            gender?: string;
            ageGroup?: string;
            emotion?: string;
            translatedText?: string;
          }>;
          const items = rawItems.map((it) => {
            const gender: 'male' | 'female' = String(it.gender || '').toLowerCase().includes('female')
              ? 'female'
              : 'male';
            const ageGroup = normalizeAgeGroup(it.ageGroup);
            const roleLabel = buildKhmerRoleLabel(gender, ageGroup);
            return {
              ...it,
              translatedText: sanitizeTranslatedText(it.translatedText, targetLang),
              gender,
              ageGroup,
              roleLabel,
              speakerName: String(it.speakerName || roleLabel).trim(),
            };
          });
          res.json({ modelUsed: candidateModel, items });
          return;
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          markModelUnavailable(candidateModel, err);
          if (!isRateLimit429(err) && !isTransientGeminiError(err)) {
            console.warn(`SRT translation (${candidateModel}) failed:`, lastError.message.slice(0, 160));
          }
        }
      }

      const friendly = formatFriendlyError(lastError);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    } catch (err) {
      const friendly = formatFriendlyError(err);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    }
  });

  // Ultra-fast cross-slice continuity pass: unifies speakers, pronouns, idioms, and proper nouns after parallel chunk translation
  app.post('/api/polish-zh-km-continuity', async (req, res) => {
    try {
      const {
        cues,
        targetLang = 'Khmer',
        model,
        glossaryHint,
      } = req.body ?? {};
      if (!Array.isArray(cues) || cues.length === 0) {
        res.status(400).json({ error: 'Missing cues array.' });
        return;
      }

      const ai = getAiClient();
      const candidates = resolveModelList(model);
      const glossaryBlock =
        typeof glossaryHint === 'string' && glossaryHint.trim()
          ? `FIXED GLOSSARY / CHARACTER NAMES:\n${glossaryHint.trim().slice(0, 600)}\n\n`
          : '';
      let lastError: unknown = null;

      const polishSchema = {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            idx: { type: 'integer' },
            speakerName: { type: 'string' },
            gender: { type: 'string' },
            ageGroup: { type: 'string' },
            emotion: { type: 'string' },
            translatedText: { type: 'string' },
          },
          required: ['idx', 'speakerName', 'gender', 'ageGroup', 'emotion', 'translatedText'],
        },
      };

      for (const candidateModel of candidates) {
        try {
          const interaction = await withGeminiRetry(
            () =>
              ai.interactions.create({
                model: candidateModel,
                system_instruction: `You are a senior Chinese-to-${targetLang} dubbing script editor performing a fast whole-episode continuity pass over lines translated in parallel slices.
${buildZhKmAccuracyRules(targetLang, true)}
TASKS:
1. UNIFY SPEAKERS & VOICE ATTRIBUTES: Keep identical Khmer "speakerName", "gender" ("male"|"female"), and "ageGroup" ("child"|"youth"|"adult"|"elder") whenever the same character speaks across slice boundaries; fix swapped Q&A speaker turns.
2. FIX PRONOUNS, IDIOMS & NAMES: Unify transliterated proper names, fix any literal calques/mistranslated 成语, match Khmer pronouns (បង/អូន, តា/ចៅ, លោកគ្រូ/សិស្ស) to real relationships, and keep "translatedText" 100% pure ${targetLang} fitted to "durationSec".`,
                input: `${glossaryBlock}CONTINUOUS DIALOGUE SEQUENCE:\n${JSON.stringify(cues)}`,
                generation_config: {
                  thinking_level: getInteractionThinkingLevel(candidateModel),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: polishSchema,
                },
                store: false,
              }),
            2,
            22_000,
            `polish-continuity:${candidateModel}`
          );

          const rawItems = safeParseJsonArray(interaction.output_text) as Array<{
            idx?: number;
            speakerName?: string;
            gender?: string;
            ageGroup?: string;
            emotion?: string;
            translatedText?: string;
          }>;
          const items = rawItems.map((it) => {
            const gender: 'male' | 'female' = String(it.gender || '').toLowerCase().includes('female')
              ? 'female'
              : 'male';
            const ageGroup = normalizeAgeGroup(it.ageGroup);
            const roleLabel = buildKhmerRoleLabel(gender, ageGroup);
            return {
              idx: Number(it.idx ?? -1),
              speakerName: String(it.speakerName || roleLabel).trim(),
              gender,
              ageGroup,
              roleLabel,
              emotion: String(it.emotion || '').trim(),
              translatedText: sanitizeTranslatedText(it.translatedText, targetLang),
            };
          });
          res.json({ modelUsed: candidateModel, items });
          return;
        } catch (err) {
          lastError = err;
          markModelUnavailable(candidateModel, err);
        }
      }

      const friendly = formatFriendlyError(lastError);
      res.status(friendly.status).json({ error: friendly.message });
    } catch (err) {
      const friendly = formatFriendlyError(err);
      res.status(friendly.status).json({ error: friendly.message });
    }
  });

  // Refine Khmer subtitle text when generated audio exceeds or falls short of the foreign dialogue slot
  app.post('/api/fit-subtitle-text', async (req, res) => {
    try {
      const {
        zhText = '',
        currentKmText = '',
        targetDurationSec = 2.5,
        actualDurationSec = 2.5,
        targetLang = 'Khmer',
        model,
      } = req.body ?? {};
      const cleanKm = String(currentKmText || '').trim();
      const cleanZh = String(zhText || '').trim();
      if (!cleanKm && !cleanZh) {
        res.status(400).json({ error: 'Missing subtitle text to fit.' });
        return;
      }

      const targetSec = Math.max(0.6, Number(targetDurationSec) || 2.5);
      const actualSec = Math.max(0.35, Number(actualDurationSec) || targetSec);
      const mode = actualSec > targetSec ? 'tighten' : 'complete';
      const targetSyllables = Math.max(3, Math.round(targetSec * 3.35));
      const ratioPct = Math.round((targetSec / actualSec) * 100);

      const ai = getAiClient();
      const rawFitModels = model ? resolveModelList(model) : ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
      const prioritizedFit = prioritizeAvailableModels(rawFitModels);
      const candidates = prioritizedFit.length > 0 ? prioritizedFit : rawFitModels;
      let lastError: unknown = null;

      for (const candidateModel of candidates) {
        try {
          const interaction = await withGeminiRetry(
            () =>
              ai.interactions.create({
                model: candidateModel,
                system_instruction: `You are an expert ${targetLang} ADR dubbing script editor. Keep 100% of the speaker's true idea (មិនឱ្យលើស មិនឱ្យខ្វះ ត្រូវគំនិតក្នុងការនិយាយ) tuned strictly to the target duration and syllable budget. Return ONLY natural spoken ${targetLang} text in JSON.`,
                input: `${cleanZh ? `Foreign source text: "${cleanZh}"\n` : ''}Current ${targetLang} subtitle text: "${cleanKm}"
Foreign voice duration window: ${targetSec.toFixed(2)}s (target ~${targetSyllables} spoken syllables)
Actual spoken duration: ${actualSec.toFixed(2)}s (${mode === 'tighten' ? `too long — target ~${ratioPct}% of current spoken length` : `too brief — expand cleanly to convey 100% of source meaning`})
Goal: ${
                  mode === 'tighten'
                    ? `Tighten the ${targetLang} subtitle phrasing to approximately ${targetSyllables} spoken syllables so it finishes comfortably inside ${targetSec.toFixed(2)}s at natural 1.0x speed WITHOUT dropping any core meaning.`
                    : `Express 100% of the original idea naturally in ${targetLang} around ${targetSyllables} spoken syllables so it fills ${targetSec.toFixed(2)}s evenly without missing points or adding fluff.`
                }`,
                generation_config: {
                  thinking_level: getInteractionThinkingLevel(candidateModel),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: {
                    type: 'object',
                    properties: {
                      fittedText: { type: 'string' },
                    },
                    required: ['fittedText'],
                  },
                },
                store: false,
              }),
            2,
            14_000,
            `fit-subtitle:${candidateModel}`
          );
          const parsed = safeParseJsonObject(interaction.output_text);
          const fittedText = sanitizeTranslatedText(String(parsed.fittedText || cleanKm), targetLang) || cleanKm;
          res.json({ fittedText, modelUsed: candidateModel });
          return;
        } catch (err) {
          lastError = err;
          markModelUnavailable(candidateModel, err);
        }
      }

      const friendly = formatFriendlyError(lastError);
      res.status(friendly.status).json({ error: friendly.message });
    } catch (err) {
      const friendly = formatFriendlyError(err);
      res.status(friendly.status).json({ error: friendly.message });
    }
  });

  // Analyze user's recorded/uploaded voice sample to create an RVC vocal style profile
  app.post('/api/analyze-voice', async (req, res) => {
    try {
      const { b64Data, mimeType, characterName = '', ageGroup = 'adult', gender = 'male' } =
        req.body ?? {};
      if (!b64Data || typeof b64Data !== 'string') {
        res.status(400).json({ error: 'Missing voice sample audio data.' });
        return;
      }

      const ai = getAiClient();
      const rawAnalyzeModels = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'];
      const availableAnalyze = prioritizeAvailableModels(rawAnalyzeModels);
      const analyzeCandidates = availableAnalyze.length > 0 ? availableAnalyze : rawAnalyzeModels;
      let lastError: unknown = null;

      for (let idx = 0; idx < analyzeCandidates.length; idx++) {
        const candidateModel = analyzeCandidates[idx];
        try {
          const interaction = await withGeminiRetry(
            () =>
              ai.interactions.create({
                model: candidateModel,
                input: [
                  {
                    type: 'audio',
                    mime_type: typeof mimeType === 'string' && mimeType ? mimeType : 'audio/wav',
                    data: b64Data,
                  },
                  {
                    type: 'text',
                    text: `Listen closely to this reference voice audio clip for character "${characterName}" (target ageGroup: ${ageGroup}, gender: ${gender}).
1. Transcribe the exact spoken words in "referenceTranscript".
2. Describe the speaker's vocal tone briefly in English (natural cadence and timbre — 1 concise sentence) in "styleDescription".
3. Suggest a pitch fine-tune in semitones (-2 to +2, default 0 to preserve original timbre) in "suggestedPitchSemitones".
4. Write a short 1-sentence Khmer summary of the cloned voice quality in "khmerSummary".`,
                  },
                ],
                generation_config: {
                  thinking_level: getInteractionThinkingLevel(candidateModel),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: {
                    type: 'object',
                    properties: {
                      referenceTranscript: { type: 'string' },
                      styleDescription: { type: 'string' },
                      suggestedPitchSemitones: { type: 'number' },
                      khmerSummary: { type: 'string' },
                    },
                    required: [
                      'referenceTranscript',
                      'styleDescription',
                      'suggestedPitchSemitones',
                      'khmerSummary',
                    ],
                  },
                },
                store: false,
              }),
            2,
            18_000,
            `analyze-voice:${candidateModel}`
          );

          const parsed = safeParseJsonObject(interaction.output_text);
          res.json({
            modelUsed: candidateModel,
            referenceTranscript: String(parsed.referenceTranscript || ''),
            styleDescription: String(
              parsed.styleDescription || 'Natural balanced Khmer storytelling cadence'
            ),
            suggestedVoiceName: '',
            suggestedPitchSemitones: Number(parsed.suggestedPitchSemitones ?? 0),
            khmerSummary: String(
              parsed.khmerSummary || 'បានវិភាគលក្ខណៈសំឡេងផ្ទាល់ខ្លួនរួចរាល់។'
            ),
          });
          return;
        } catch (err) {
          lastError = err;
          markModelUnavailable(candidateModel, err);
          if (!isRateLimit429(err) && !isTransientGeminiError(err)) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`Analyze voice (${candidateModel}) failed:`, msg.slice(0, 160));
          }
        }
      }

      const friendly = formatFriendlyError(lastError);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    } catch (err) {
      const friendly = formatFriendlyError(err);
      res.status(friendly.status).json({
        error: friendly.message,
        retryAfterSec: friendly.retryAfterSec,
        isDailyQuota: friendly.isDailyQuota,
      });
    }
  });

  // Foreign prebuilt TTS voices are intentionally disconnected — only user-imported voices via VoxCPM2 are permitted
  app.post('/api/tts', (_req, res) => {
    res.status(410).json({
      error:
        'ប្រព័ន្ធសំឡេងជនបរទេសត្រូវបានកាត់ផ្ដាច់ — សូមបញ្ចូល ឬជ្រើសសំឡេងដែលអ្នកបានបញ្ចូលតាម VoxCPM2 វិញ។',
    });
  });

  // =========================================================================
  // NATIVE VOXCPM2 VOICE DESIGN & REFERENCE CLONING ENGINE (MULTI-MIRROR ZERO-GPU)
  // =========================================================================
  const VOXCPM2_PORTAL_URL = 'https://voxcpm2.org/';
  const VOXCPM2_SEED_MIRRORS = [
    // Tier 1: Fast dynamic-duration ZeroGPU 9-param clones
    'https://oneclick-org-voxcpm2-b.hf.space',
    'https://oneclick-org-voxcpm2-a.hf.space',
    'https://yunaisbusy-voxcpm2-9.hf.space',
    'https://yunaisbusy-voxcpm2-8.hf.space',
    'https://awints001-voxcpm2-a.hf.space',
    'https://awints001-voxcpm2-b.hf.space',
    // Tier 2: Fast ZeroGPU alternate-schema clones
    'https://kremon96-voxcpm2.hf.space',
    'https://yeyee2609-voxcpm2.hf.space',
    'https://kansasfan-voxcpm2-7.hf.space',
    'https://devops-bh-voxcpm2-7.hf.space',
    'https://sergoooy-voxcpm2-demo.hf.space',
    'https://api6x-voxcpm2-myanmar-clone-test.hf.space',
    'https://mihaipopa-1-voxcpm2-enhanced-edition-zerogpu.hf.space',
    'https://hellokittybronze1777-voxcpm2-zerogpu-backend.hf.space',
    'https://hmmma-thalika-voxcpm2-fixed.hf.space',
    // Tier 3: Verified Non-ZeroGPU CPU backups (NO ZeroGPU quota — ~45-55s per line)
    'https://bukuccc-voxcpm2-demo.hf.space',
    'https://meanleap-tts-khmer-voxcpm2.hf.space',
  ] as const;

  const mirrorTierScore = new Map<string, number>([
    ['https://oneclick-org-voxcpm2-b.hf.space', 1],
    ['https://oneclick-org-voxcpm2-a.hf.space', 1],
    ['https://yunaisbusy-voxcpm2-9.hf.space', 1],
    ['https://yunaisbusy-voxcpm2-8.hf.space', 1],
    ['https://awints001-voxcpm2-a.hf.space', 1],
    ['https://awints001-voxcpm2-b.hf.space', 1],
    ['https://kremon96-voxcpm2.hf.space', 2],
    ['https://yeyee2609-voxcpm2.hf.space', 2],
    ['https://kansasfan-voxcpm2-7.hf.space', 2],
    ['https://devops-bh-voxcpm2-7.hf.space', 2],
    ['https://sergoooy-voxcpm2-demo.hf.space', 2],
    ['https://api6x-voxcpm2-myanmar-clone-test.hf.space', 2],
    ['https://mihaipopa-1-voxcpm2-enhanced-edition-zerogpu.hf.space', 2],
    ['https://hellokittybronze1777-voxcpm2-zerogpu-backend.hf.space', 2],
    ['https://hmmma-thalika-voxcpm2-fixed.hf.space', 2],
    ['https://bukuccc-voxcpm2-demo.hf.space', 3],
    ['https://meanleap-tts-khmer-voxcpm2.hf.space', 3],
  ]);

  const KNOWN_NON_ZEROGPU_MIRRORS = new Set<string>([
    'https://bukuccc-voxcpm2-demo.hf.space',
    'https://meanleap-tts-khmer-voxcpm2.hf.space',
    'https://openbmb-voxcpm-demo.hf.space',
  ]);

  // Mirrors verified to return broken/null SSE errors or Python tracebacks
  const BLOCKED_BROKEN_MIRRORS = new Set<string>([
    'https://karikatura13-my-voxcpm2-voice.hf.space',
    'https://jacki1e-voxcpm-demo.hf.space',
    'https://edisonblack-voxcpm-demo.hf.space',
    'https://hiii2121-voxcpm2-simple.hf.space',
    'https://inmean-voxcpm2-demo.hf.space',
  ]);

  interface GradioParamSpec {
    parameter_name?: string;
    parameter_has_default?: boolean;
    parameter_default?: unknown;
    type?: { description?: string; type?: string };
  }

  function clampByGradioDescription(spec: GradioParamSpec, desired: number): number {
    const desc = spec.type?.description || '';
    const match = desc.match(/between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/i);
    if (match) {
      const minV = Number(match[1]);
      const maxV = Number(match[2]);
      if (Number.isFinite(minV) && Number.isFinite(maxV)) {
        return Math.max(minV, Math.min(maxV, desired));
      }
    }
    return desired;
  }

  interface VoxMirrorInfo {
    baseUrl: string;
    checkedAt: number;
    queueSize: number;
    isZeroGpu: boolean;
    cloneEndpoint: string | null;
    cloneParams: GradioParamSpec[];
    hasAsrEndpoint: boolean;
  }

  const voxMirrorInfoCache = new Map<string, VoxMirrorInfo>();
  const voxMirrorCooldownUntil = new Map<string, number>();
  const voxMirrorLatencyMs = new Map<string, number>();
  const voxMirrorInFlight = new Map<string, number>();
  const voxMirrorHardwareMap = new Map<string, string>();
  const voxSynthCache = new Map<string, { audioBase64: string; mimeType: string; cachedAt: number }>();
  let serverZeroGpuQuotaUntil = 0;
  let voxDynamicMirrors: string[] = [];
  let voxDynamicDiscoveryAt = 0;

  function hfAuthHeaders(): Record<string, string> {
    const token = (process.env.HF_TOKEN || '').trim();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  function markVoxMirrorCooldown(baseUrl: string, ms: number) {
    voxMirrorCooldownUntil.set(baseUrl, Date.now() + ms);
  }

  function isVoxMirrorOnCooldown(baseUrl: string): boolean {
    return (voxMirrorCooldownUntil.get(baseUrl) ?? 0) > Date.now();
  }

  function recordVoxMirrorLatency(baseUrl: string, ms: number) {
    const clamped = Math.max(500, Math.min(120_000, ms));
    const prev = voxMirrorLatencyMs.get(baseUrl);
    voxMirrorLatencyMs.set(baseUrl, prev === undefined ? clamped : Math.round(prev * 0.6 + clamped * 0.4));
  }

  function isMirrorZeroGpu(baseUrl: string): boolean {
    const hw = voxMirrorHardwareMap.get(baseUrl);
    if (hw) return /zero/i.test(hw);
    if (KNOWN_NON_ZEROGPU_MIRRORS.has(baseUrl)) return false;
    return true;
  }

  function pickCloneEndpoint(
    namedEndpoints: Record<string, { parameters?: GradioParamSpec[] }> | undefined
  ): { endpoint: string; params: GradioParamSpec[] } | null {
    if (!namedEndpoints || typeof namedEndpoints !== 'object') return null;
    const preferredOrder = [
      '/generate',
      '/generate_clone',
      '/ultimate_cloning',
      '/voice_clone',
      '/clone',
      '/tts',
    ];
    for (const ep of preferredOrder) {
      const spec = namedEndpoints[ep];
      const params = Array.isArray(spec?.parameters) ? spec.parameters : [];
      if (params.length === 0) continue;
      const hasText = params.some((p) => /text/i.test(p.parameter_name || ''));
      const hasRef = params.some((p) =>
        /ref_audio|reference_wav|reference_path|ref_wav|reference_audio|prompt_wav/i.test(
          p.parameter_name || ''
        )
      );
      if (hasText && hasRef) {
        return { endpoint: ep.replace(/^\/+/, ''), params };
      }
    }
    return null;
  }

  async function inspectVoxMirror(
    baseUrl: string,
    forceRefresh = false
  ): Promise<VoxMirrorInfo | null> {
    const now = Date.now();
    const cached = voxMirrorInfoCache.get(baseUrl);
    if (!forceRefresh && cached && now - cached.checkedAt < 4 * 60_000) {
      return cached;
    }
    try {
      const [qRes, iRes] = await Promise.all([
        fetch(`${baseUrl}/gradio_api/queue/status`, {
          headers: hfAuthHeaders(),
          signal: AbortSignal.timeout(3500),
        }).catch(() => null),
        fetch(`${baseUrl}/gradio_api/info`, {
          headers: hfAuthHeaders(),
          signal: AbortSignal.timeout(4500),
        }).catch(() => null),
      ]);
      if (!iRes || !iRes.ok) {
        return null;
      }
      const infoJson = (await iRes.json().catch(() => null)) as {
        named_endpoints?: Record<string, { parameters?: GradioParamSpec[] }>;
      } | null;
      const qJson =
        qRes && qRes.ok
          ? ((await qRes.json().catch(() => null)) as { queue_size?: number } | null)
          : null;
      const queueSize =
        typeof qJson?.queue_size === 'number' && Number.isFinite(qJson.queue_size)
          ? qJson.queue_size
          : 0;
      const named = infoJson?.named_endpoints;
      const picked = pickCloneEndpoint(named);
      if (!picked) {
        return null;
      }
      const record: VoxMirrorInfo = {
        baseUrl,
        checkedAt: now,
        queueSize,
        isZeroGpu: isMirrorZeroGpu(baseUrl),
        cloneEndpoint: picked.endpoint,
        cloneParams: picked.params,
        hasAsrEndpoint: Boolean(named && named['/_run_asr_if_needed']),
      };
      voxMirrorInfoCache.set(baseUrl, record);
      return record;
    } catch {
      return null;
    }
  }

  async function refreshDynamicVoxMirrors(): Promise<string[]> {
    const now = Date.now();
    if (now - voxDynamicDiscoveryAt < 10 * 60_000 && voxDynamicMirrors.length > 0) {
      return voxDynamicMirrors;
    }
    const found: string[] = [];
    try {
      const portalRes = await fetch(VOXCPM2_PORTAL_URL, {
        headers: { Accept: 'text/html' },
        signal: AbortSignal.timeout(3500),
      }).catch(() => null);
      if (portalRes?.ok) {
        const html = await portalRes.text();
        const iframeMatch = html.match(/<iframe[^>]+src=["'](https:\/\/[^"']+)["']/i);
        const portalSpace = iframeMatch?.[1]?.replace(/\/+$/, '');
        if (portalSpace && portalSpace.startsWith('https://')) {
          found.push(portalSpace);
        }
      }
    } catch {
      // ignore portal HTML discovery error
    }
    try {
      const hfRes = await fetch(
        'https://huggingface.co/api/spaces?search=voxcpm2&sort=trendingScore&direction=-1&limit=35&expand[]=runtime&expand[]=sdk',
        { signal: AbortSignal.timeout(4000) }
      ).catch(() => null);
      if (hfRes?.ok) {
        const list = (await hfRes.json().catch(() => [])) as Array<{
          id?: string;
          sdk?: string;
          runtime?: { stage?: string; hardware?: { current?: string } };
        }>;
        for (const item of list) {
          if (item?.sdk !== 'gradio' || !item.id) continue;
          if (item.runtime?.stage && item.runtime.stage !== 'RUNNING') continue;
          const slug = item.id
            .toLowerCase()
            .replace('/', '-')
            .replace(/[^a-z0-9-]/g, '-');
          const url = `https://${slug}.hf.space`;
          const hw = item.runtime?.hardware?.current;
          if (hw) voxMirrorHardwareMap.set(url, hw);
          found.push(url);
        }
      }
    } catch {
      // ignore HF search failure
    }
    voxDynamicMirrors = [...new Set(found)];
    voxDynamicDiscoveryAt = now;
    return voxDynamicMirrors;
  }

  async function getRankedVoxMirrors(forceRefresh = false): Promise<VoxMirrorInfo[]> {
    const extra = forceRefresh ? await refreshDynamicVoxMirrors() : voxDynamicMirrors;
    const allUrls = [...new Set<string>([...VOXCPM2_SEED_MIRRORS, ...extra])];

    const targetUrls = allUrls.filter((u) => !BLOCKED_BROKEN_MIRRORS.has(u)).slice(0, 26);
    const results = await Promise.all(
      targetUrls.map((url) => inspectVoxMirror(url, forceRefresh))
    );
    const healthy = results.filter(
      (r): r is VoxMirrorInfo => Boolean(r && r.cloneEndpoint && !BLOCKED_BROKEN_MIRRORS.has(r.baseUrl))
    );
    const quotaDead = serverZeroGpuQuotaUntil > Date.now();

    healthy.sort((a, b) => {
      const aCool = isVoxMirrorOnCooldown(a.baseUrl) ? 1 : 0;
      const bCool = isVoxMirrorOnCooldown(b.baseUrl) ? 1 : 0;
      if (aCool !== bCool) return aCool - bCool;

      // When server ZeroGPU quota is exhausted, promote non-ZeroGPU CPU/Khmer mirrors first
      if (quotaDead) {
        const aZero = a.isZeroGpu ? 1 : 0;
        const bZero = b.isZeroGpu ? 1 : 0;
        if (aZero !== bZero) return aZero - bZero;
      }

      const aBacklogged = a.queueSize > 12 ? 1 : 0;
      const bBacklogged = b.queueSize > 12 ? 1 : 0;
      if (aBacklogged !== bBacklogged) return aBacklogged - bBacklogged;

      const aBusy = voxMirrorInFlight.get(a.baseUrl) ?? 0;
      const bBusy = voxMirrorInFlight.get(b.baseUrl) ?? 0;
      if (aBusy !== bBusy) return aBusy - bBusy;

      const aTier = mirrorTierScore.get(a.baseUrl) ?? (a.isZeroGpu ? 2 : 3);
      const bTier = mirrorTierScore.get(b.baseUrl) ?? (b.isZeroGpu ? 2 : 3);
      if (aTier !== bTier) return aTier - bTier;

      const aLat = voxMirrorLatencyMs.get(a.baseUrl) ?? (a.isZeroGpu ? 8000 : 38000);
      const bLat = voxMirrorLatencyMs.get(b.baseUrl) ?? (b.isZeroGpu ? 8000 : 38000);
      if (Math.abs(aLat - bLat) > 1500) return aLat - bLat;

      return a.queueSize - b.queueSize;
    });

    return healthy;
  }

  function buildVoxCpmTtsPayload(
    mirror: VoxMirrorInfo,
    args: {
      text: string;
      cleanControl: string;
      refFileData: unknown;
      usePrompt: boolean;
      resolvedPromptText: string;
      safeCfg: number;
      doNormalize: boolean;
      denoise: boolean;
    }
  ): unknown[] {
    return mirror.cloneParams.map((p) => {
      const name = (p.parameter_name || '').toLowerCase();
      if (name === 'text' || name === 'text_input' || name === 'target_text') {
        return args.text;
      }
      if (name === 'control' || name === 'control_instruction' || name === 'style') {
        return args.cleanControl;
      }
      if (name === 'mode') {
        return 'Zero-shot';
      }
      if (name === 'use_random_voice') {
        return false;
      }
      if (
        name === 'reference_wav_path_input' ||
        name === 'ref_audio_path' ||
        name === 'reference_path' ||
        name === 'ref_audio' ||
        name === 'ref_wav' ||
        name === 'reference_audio' ||
        name === 'prompt_wav_path_input'
      ) {
        return args.refFileData;
      }
      if (name === 'use_prompt_text') {
        return args.usePrompt;
      }
      if (
        name === 'prompt_text_input' ||
        name === 'prompt_text' ||
        name === 'ref_text' ||
        name === 'reference_transcript' ||
        name === 'prompt_text_value' ||
        name === 'prompt'
      ) {
        return args.usePrompt ? args.resolvedPromptText : '';
      }
      if (name === 'cfg_value_input' || name === 'cfg_value' || name === 'cfg') {
        return clampByGradioDescription(p, args.safeCfg);
      }
      if (name === 'do_normalize' || name === 'normalize') {
        return args.doNormalize;
      }
      if (name === 'denoise' || name === 'denoiser') {
        return args.denoise;
      }
      if (
        name === 'inference_timesteps' ||
        name === 'inference_timesteps_input' ||
        name === 'timesteps' ||
        name === 'dit_steps' ||
        name === 'steps'
      ) {
        // Use 5 steps on CPU backups for much faster synthesis, 8 steps on GPU; always clamp to schema
        const desiredSteps = mirror.isZeroGpu ? 8 : 5;
        return Math.round(clampByGradioDescription(p, desiredSteps));
      }
      if (name === 'retry_badcase') {
        return false;
      }
      if (name === 'retry_badcase_max_times') {
        return 1;
      }
      if (name === 'min_len') {
        return 2;
      }
      if (name === 'max_len' || name === 'max_steps') {
        return 512;
      }
      if (name === 'seed') {
        if (typeof p.parameter_default === 'number') return p.parameter_default;
        return -1;
      }
      if (name === 'locked') {
        return false;
      }
      return p.parameter_has_default ? (p.parameter_default ?? null) : '';
    });
  }

  // Parallel 4-slot VoxCPM2 dispatcher spread across DISTINCT idle mirrors
  const MAX_SERVER_VOX_CONCURRENCY = 4;
  let activeServerVoxSlots = 0;
  const serverVoxWaitQueue: Array<() => void> = [];

  async function withVoxCpmGpuSlot<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new Error('VoxCPM2 job cancelled.');
    }
    if (activeServerVoxSlots >= MAX_SERVER_VOX_CONCURRENCY) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const i = serverVoxWaitQueue.indexOf(wake);
          if (i >= 0) serverVoxWaitQueue.splice(i, 1);
          reject(new Error('VoxCPM2 job cancelled.'));
        };
        const wake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        serverVoxWaitQueue.push(wake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (signal?.aborted) {
      throw new Error('VoxCPM2 job cancelled.');
    }
    activeServerVoxSlots += 1;
    try {
      return await task();
    } finally {
      activeServerVoxSlots = Math.max(0, activeServerVoxSlots - 1);
      const next = serverVoxWaitQueue.shift();
      if (next) next();
    }
  }

  function isVoxCpmRetryableError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err || '');
    return /backend is busy|queue|try again|quota|runs limit|exceeded|HTTP (429|500|502|503|504)|fetch failed|terminated|other side closed|ECONNRESET|ETIMEDOUT|UND_ERR|timeout|aborted|ended without completion|stream HTTP|model error: null|Stuck in queue/i.test(
      msg
    );
  }

  function parseGradioErrorPayload(payloadStr: string): {
    message: string;
    isQuota: boolean;
    isFileNotFound: boolean;
  } {
    let message = payloadStr || 'Generation failed';
    try {
      const parsed = JSON.parse(payloadStr) as { error?: string | null; title?: string } | null;
      if (parsed && typeof parsed === 'object') {
        const parts = [parsed.title, parsed.error].filter(
          (x): x is string => typeof x === 'string' && x.trim().length > 0
        );
        if (parts.length > 0) message = parts.join(': ');
        else if (parsed.error === null) message = 'null';
      } else if (parsed === null) {
        message = 'null';
      }
    } catch {
      // keep raw string
    }
    const isQuota = /quota|runs limit|exceeded/i.test(message);
    const isFileNotFound = /not found|no such file|FileNotFound|invalid path/i.test(message);
    return { message, isQuota, isFileNotFound };
  }

  async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('VoxCPM2 job cancelled.');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('VoxCPM2 job cancelled.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function transcribeWithGeminiFast(wavBuf: Buffer): Promise<string> {
    const audioAi = getAudioAiClient();
    const b64 = wavBuf.toString('base64');
    const models = prioritizeAvailableModels(['gemini-3.5-transcribe', 'gemini-3.5-flash-lite']);
    let lastErr: unknown = null;

    for (const model of models.length > 0 ? models : ['gemini-3.5-transcribe']) {
      try {
        const interaction = await withGeminiRetry(
          () =>
            audioAi.interactions.create({
              model,
              input: [
                { type: 'audio', mime_type: 'audio/wav', data: b64 },
                {
                  type: 'text',
                  text: 'Transcribe the exact spoken words in this reference voice clip cleanly in the original language. Return only the spoken words without timestamps or commentary. If there is no clear spoken speech, return an empty string.',
                },
              ],
              store: false,
            }),
          2,
          14_000,
          `transcribe-ref:${model}`
        );
        const text = (interaction.output_text || '').trim();
        if (text && !/^\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?$/.test(text)) {
          return text;
        }
      } catch (err) {
        lastErr = err;
        markModelUnavailable(model, err);
      }
    }
    if (lastErr) throw lastErr;
    return '';
  }

  interface CachedVoxRefUpload {
    baseUrl: string;
    fileData: {
      path: string;
      url: string;
      orig_name: string;
      mime_type: string;
      is_stream: boolean;
      meta: { _type: string };
    };
    promptText: string | null;
    cachedAt: number;
  }
  const voxRefUploadCache = new Map<string, CachedVoxRefUpload>();
  const voxRefWavBufferCache = new Map<string, { buf: Buffer; cachedAt: number }>();

  function resolveRefWavBuffer(referenceWavBase64?: string, refHash?: string): { buf: Buffer; refHash: string } | null {
    if (typeof referenceWavBase64 === 'string' && referenceWavBase64.trim().length >= 200) {
      const cleanB64 = referenceWavBase64.replace(/^data:audio\/[^;]+;base64,/i, '').trim();
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length < 200) return null;
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (voxRefWavBufferCache.size > 40) {
        const firstKey = voxRefWavBufferCache.keys().next().value;
        if (firstKey) voxRefWavBufferCache.delete(firstKey);
      }
      voxRefWavBufferCache.set(sha, { buf, cachedAt: Date.now() });
      return { buf, refHash: sha };
    }
    if (typeof refHash === 'string' && refHash.trim()) {
      const hit = voxRefWavBufferCache.get(refHash.trim());
      if (hit && Date.now() - hit.cachedAt < 30 * 60_000) {
        return { buf: hit.buf, refHash: refHash.trim() };
      }
    }
    return null;
  }

  async function uploadWavBufferToMirror(
    buf: Buffer,
    sha: string,
    baseUrl: string,
    filename = 'reference.wav',
    forceReupload = false
  ) {
    if (buf.length < 200) {
      throw new Error('Reference audio sample is too short or empty.');
    }

    const cacheKey = `${baseUrl}::${sha}`;
    const cached = voxRefUploadCache.get(cacheKey);
    if (!forceReupload && cached && Date.now() - cached.cachedAt < 20 * 60_000) {
      return {
        baseUrl: cached.baseUrl,
        fileData: cached.fileData,
        cachedPromptText: cached.promptText,
        cacheKey,
        refHash: sha,
      };
    }

    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(buf)], { type: 'audio/wav' }), filename);
    const upRes = await fetch(`${baseUrl}/gradio_api/upload`, {
      method: 'POST',
      headers: hfAuthHeaders(),
      body: form,
      signal: AbortSignal.timeout(12000),
    });
    if (!upRes.ok) {
      throw new Error(`VoxCPM2 upload HTTP ${upRes.status}`);
    }
    const paths = (await upRes.json()) as unknown;
    if (!Array.isArray(paths) || typeof paths[0] !== 'string') {
      throw new Error('VoxCPM2 upload did not return a valid file path.');
    }
    const uploadedPath = paths[0];
    const fileData = {
      path: uploadedPath,
      url: `${baseUrl}/gradio_api/file=${uploadedPath}`,
      orig_name: filename,
      mime_type: 'audio/wav',
      is_stream: false,
      meta: { _type: 'gradio.FileData' },
    };
    if (voxRefUploadCache.size > 60) {
      const oldest = voxRefUploadCache.keys().next().value;
      if (oldest) voxRefUploadCache.delete(oldest);
    }
    voxRefUploadCache.set(cacheKey, {
      baseUrl,
      fileData,
      promptText: cached?.promptText ?? null,
      cachedAt: Date.now(),
    });
    return {
      baseUrl,
      fileData,
      cachedPromptText: cached?.promptText ?? null,
      cacheKey,
      refHash: sha,
    };
  }

  async function callVoxCpm2GradioOnce(
    endpoint: string,
    data: unknown[],
    baseUrl: string,
    options?: {
      onStage?: (stageLabel: string) => void;
      signal?: AbortSignal;
      streamTimeoutMs?: number;
      maxQueueWaitMs?: number;
    }
  ): Promise<{ result: unknown[]; baseUrl: string }> {
    const cleanEndpoint = endpoint.replace(/^\/+/, '');
    const streamTimeoutMs = options?.streamTimeoutMs ?? 65_000;
    const maxQueueWaitMs = options?.maxQueueWaitMs ?? 24_000;

    if (options?.signal?.aborted) {
      throw new Error('VoxCPM2 job cancelled.');
    }

    const initSignal = options?.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)])
      : AbortSignal.timeout(12000);
    const initRes = await fetch(`${baseUrl}/gradio_api/call/${cleanEndpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hfAuthHeaders() },
      body: JSON.stringify({ data }),
      signal: initSignal,
    });
    if (!initRes.ok) {
      const errTxt = await initRes.text().catch(() => '');
      throw new Error(`VoxCPM2 API HTTP ${initRes.status}: ${errTxt.slice(0, 180)}`);
    }
    const initJson = (await initRes.json()) as { event_id?: string };
    if (!initJson?.event_id) {
      throw new Error('VoxCPM2 API did not return an event_id.');
    }

    options?.onStage?.('VoxCPM2 កំពុងដំណើរការ...');
    const queueWatchdog = new AbortController();
    const streamTimeout = AbortSignal.timeout(streamTimeoutMs);
    const streamSignal = options?.signal
      ? AbortSignal.any([options.signal, streamTimeout, queueWatchdog.signal])
      : AbortSignal.any([streamTimeout, queueWatchdog.signal]);

    const sseRes = await fetch(
      `${baseUrl}/gradio_api/call/${cleanEndpoint}/${initJson.event_id}`,
      { headers: hfAuthHeaders(), signal: streamSignal }
    );
    if (!sseRes.ok) {
      throw new Error(`VoxCPM2 stream HTTP ${sseRes.status}`);
    }

    const reader = sseRes.body?.getReader();
    if (!reader) {
      throw new Error('VoxCPM2 stream body unavailable.');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = '';
    let heartbeatCount = 0;
    let sawGenerating = false;
    const streamStartedAt = Date.now();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
              if (currentEvent === 'heartbeat') {
                heartbeatCount += 1;
                if (!sawGenerating && Date.now() - streamStartedAt > maxQueueWaitMs) {
                  queueWatchdog.abort();
                  throw new Error('VoxCPM2 Stuck in queue — switching mirror');
                }
                options?.onStage?.(
                  heartbeatCount <= 1
                    ? 'កំពុងរង់ចាំ GPU (VoxCPM2)...'
                    : 'VoxCPM2 កំពុងបង្កើតសំឡេង...'
                );
              } else if (currentEvent === 'generating') {
                sawGenerating = true;
                options?.onStage?.('VoxCPM2 កំពុងបង្កើតសំឡេង...');
              }
            } else if (line.startsWith('data:')) {
              const payloadStr = line.slice(5).trim();
              if (currentEvent === 'error') {
                const parsedErr = parseGradioErrorPayload(payloadStr);
                throw new Error(`VoxCPM2 model error: ${parsedErr.message}`);
              }
              if (currentEvent === 'complete') {
                const parsed = JSON.parse(payloadStr) as unknown;
                await reader.cancel().catch(() => {});
                return {
                  result: Array.isArray(parsed) ? parsed : [],
                  baseUrl,
                };
              }
            }
          }
        }
        if (done) break;
      }
    } catch (err) {
      if (queueWatchdog.signal.aborted && !options?.signal?.aborted) {
        throw new Error('VoxCPM2 Stuck in queue — switching mirror');
      }
      throw err;
    } finally {
      reader.releaseLock();
    }
    throw new Error('VoxCPM2 stream ended without completion data.');
  }

  async function executeVoxCpm2Asr(
    resolvedRef: { buf: Buffer; refHash: string },
    onStage?: (stageLabel: string) => void,
    signal?: AbortSignal
  ) {
    return withVoxCpmGpuSlot(async () => {
      onStage?.('កំពុងស្គាល់អត្ថបទពីសំឡេងគំរូ...');
      const mirrors = await getRankedVoxMirrors(false);
      const asrMirror = mirrors.find(
        (m) => m.hasAsrEndpoint && !isVoxMirrorOnCooldown(m.baseUrl) && m.queueSize <= 5
      );

      if (asrMirror) {
        try {
          const { fileData, cacheKey } = await uploadWavBufferToMirror(
            resolvedRef.buf,
            resolvedRef.refHash,
            asrMirror.baseUrl,
            'ref_asr.wav'
          );
          const { result } = await callVoxCpm2GradioOnce(
            '_run_asr_if_needed',
            [true, fileData],
            asrMirror.baseUrl,
            { onStage, signal, streamTimeoutMs: 25_000, maxQueueWaitMs: 12_000 }
          );
          const transcript = typeof result[0] === 'string' ? result[0].trim() : '';
          const cached = voxRefUploadCache.get(cacheKey);
          if (cached && transcript) {
            cached.promptText = transcript;
          }
          if (transcript) {
            return { promptText: transcript, refHash: resolvedRef.refHash };
          }
        } catch (err) {
          if (signal?.aborted) throw err;
        }
      }

      onStage?.('កំពុងស្គាល់អត្ថបទពីសំឡេងគំរូ (Fast ASR)...');
      const fallbackText = await transcribeWithGeminiFast(resolvedRef.buf);
      return { promptText: fallbackText, refHash: resolvedRef.refHash };
    }, signal);
  }

  async function executeVoxCpm2Tts(
    params: {
      text: string;
      controlInstruction?: string;
      usePromptText?: boolean;
      promptText?: string;
      cfgValue?: number;
      doNormalize?: boolean;
      denoise?: boolean;
      skipZeroGpu?: boolean;
      excludeMirrors?: string[];
    },
    resolvedRef: { buf: Buffer; refHash: string },
    onStage?: (stageLabel: string) => void,
    signal?: AbortSignal
  ) {
    const wantPrompt = Boolean(params.usePromptText);
    let resolvedPromptText = typeof params.promptText === 'string' ? params.promptText.trim() : '';
    if (wantPrompt && !resolvedPromptText) {
      for (const [k, v] of voxRefUploadCache.entries()) {
        if (k.endsWith(`::${resolvedRef.refHash}`) && v.promptText) {
          resolvedPromptText = v.promptText;
          break;
        }
      }
    }
    const usePrompt = Boolean(wantPrompt && resolvedPromptText.length >= 3);
    const safeCfg = Math.max(1.0, Math.min(3.0, Number(params.cfgValue) || (usePrompt ? 2.2 : 2.0)));
    const defaultClearControl =
      'Natural balanced medium speaking pace, clear pronunciation, steady timbre matching the reference speaker';
    const cleanControl = usePrompt
      ? ''
      : typeof params.controlInstruction === 'string' && params.controlInstruction.trim()
        ? params.controlInstruction.trim()
        : defaultClearControl;

    // 0ms Instant Cache Hit for identical (refHash, text, settings)
    const synthKey = crypto
      .createHash('sha1')
      .update(
        `${resolvedRef.refHash}|${params.text.trim()}|${cleanControl}|${usePrompt ? resolvedPromptText : ''}|${safeCfg.toFixed(2)}|${params.denoise ? 1 : 0}`
      )
      .digest('hex');
    const cachedAudio = voxSynthCache.get(synthKey);
    if (cachedAudio && Date.now() - cachedAudio.cachedAt < 30 * 60_000) {
      return {
        modelUsed: 'voxcpm2',
        portal: VOXCPM2_PORTAL_URL,
        refHash: resolvedRef.refHash,
        audioBase64: cachedAudio.audioBase64,
        mimeType: cachedAudio.mimeType,
        cached: true,
      };
    }

    return withVoxCpmGpuSlot(async () => {
      onStage?.('កំពុងរៀបចំសំឡេងលឿន VoxCPM2...');

      let mirrors = await getRankedVoxMirrors(false);
      if (mirrors.length === 0) {
        mirrors = await getRankedVoxMirrors(true);
      }
      if (mirrors.length === 0) {
        throw new Error(
          'មិនអាចភ្ជាប់ទៅម៉ាស៊ីន VoxCPM2 បានទេ — សូមពិនិត្យអ៊ីនធឺណិត ហើយសាកល្បងម្ដងទៀត។'
        );
      }

      const serverQuotaDead =
        Boolean(params.skipZeroGpu && !process.env.HF_TOKEN) ||
        (serverZeroGpuQuotaUntil > Date.now() && !process.env.HF_TOKEN);

      const excludedSet = new Set(
        Array.isArray(params.excludeMirrors)
          ? params.excludeMirrors.filter((u): u is string => typeof u === 'string' && u.length > 0)
          : []
      );

      // Exclude mirrors requiring prompt text when none is available (e.g. kremon96 ultimate_cloning)
      const schemaCompatible = mirrors.filter((m) => {
        if (m.cloneEndpoint === 'ultimate_cloning' && !usePrompt) return false;
        return true;
      });

      // Prefer non-excluded mirrors first, but keep all schemaCompatible as fallback if needed
      const nonExcluded = schemaCompatible.filter((m) => !excludedSet.has(m.baseUrl));
      const pool = nonExcluded.length > 0 ? nonExcluded : schemaCompatible;

      const orderedMirrors = serverQuotaDead
        ? [
            ...pool.filter((m) => !m.isZeroGpu),
            ...pool.filter((m) => m.isZeroGpu && !excludedSet.has(m.baseUrl)),
          ]
        : pool;

      // Guarantee verified CPU backups are placed cleanly even if serverQuotaDead is false
      const cpuBackups = orderedMirrors.filter((m) => !m.isZeroGpu);
      const zeroMirrors = orderedMirrors.filter((m) => m.isZeroGpu);
      const finalMirrors = serverQuotaDead ? [...cpuBackups, ...zeroMirrors] : [...zeroMirrors, ...cpuBackups];

      let lastErr: unknown = null;
      let callOut: { result: unknown[]; baseUrl: string } | null = null;
      let quotaHits = 0;
      let zeroAttempts = 0;
      let cpuAttempts = 0;
      const maxZeroAttempts = serverQuotaDead ? 0 : 4;
      const maxCpuAttempts = 2;

      // Single-mirror sequential failover: skips remaining ZeroGPU immediately after 2 quota hits
      // and ALWAYS reaches verified CPU backups (bukuccc, meanleap) with full generation timeout!
      for (let i = 0; i < finalMirrors.length; i++) {
        if (signal?.aborted) throw new Error('VoxCPM2 job cancelled.');
        const mirror = finalMirrors[i];
        if (mirror.isZeroGpu) {
          if (quotaHits >= 2 || zeroAttempts >= maxZeroAttempts) continue;
          zeroAttempts += 1;
        } else {
          if (cpuAttempts >= maxCpuAttempts) continue;
          cpuAttempts += 1;
        }

        const ep = mirror.cloneEndpoint || 'generate';
        const t0 = Date.now();
        voxMirrorInFlight.set(mirror.baseUrl, (voxMirrorInFlight.get(mirror.baseUrl) ?? 0) + 1);
        onStage?.(
          mirror.isZeroGpu
            ? zeroAttempts === 1
              ? 'VoxCPM2 GPU កំពុងបង្កើតសំឡេង...'
              : `កំពុងប្ដូរម៉ាស៊ីន VoxCPM2 GPU (${zeroAttempts}/${maxZeroAttempts})...`
            : cpuAttempts === 1
              ? 'VoxCPM2 CPU កំពុងបង្កើតសំឡេង (~35s–55s)...'
              : `VoxCPM2 CPU បម្រុង (${cpuAttempts}/${maxCpuAttempts}) កំពុងបង្កើត...`
        );

        try {
          for (let reupTry = 0; reupTry < 2; reupTry++) {
            try {
              const uploaded = await uploadWavBufferToMirror(
                resolvedRef.buf,
                resolvedRef.refHash,
                mirror.baseUrl,
                'clone_ref.wav',
                reupTry > 0
              );
              if (usePrompt && resolvedPromptText) {
                const cacheHit = voxRefUploadCache.get(uploaded.cacheKey);
                if (cacheHit) cacheHit.promptText = resolvedPromptText;
              }
              const payload = buildVoxCpmTtsPayload(mirror, {
                text: params.text.trim(),
                cleanControl,
                refFileData: uploaded.fileData,
                usePrompt,
                resolvedPromptText,
                safeCfg,
                doNormalize: Boolean(params.doNormalize),
                denoise: Boolean(params.denoise),
              });
              // CPU mirrors (bukuccc/meanleap) send only heartbeat events until complete (~35–85s)
              const out = await callVoxCpm2GradioOnce(ep, payload, mirror.baseUrl, {
                onStage,
                signal,
                streamTimeoutMs: mirror.isZeroGpu ? 32_000 : 125_000,
                maxQueueWaitMs: mirror.isZeroGpu ? 12_000 : 110_000,
              });
              recordVoxMirrorLatency(mirror.baseUrl, Date.now() - t0);
              callOut = out;
              break;
            } catch (err) {
              lastErr = err;
              if (signal?.aborted) throw err;
              const msg = err instanceof Error ? err.message : String(err || '');
              if (reupTry === 0 && /not found|no such file|FileNotFound|invalid path/i.test(msg)) {
                continue;
              }
              if (/model error: null/i.test(msg)) {
                markVoxMirrorCooldown(mirror.baseUrl, 15 * 60_000);
              } else if (/quota|runs limit|exceeded/i.test(msg)) {
                if (mirror.isZeroGpu && !process.env.HF_TOKEN) {
                  quotaHits += 1;
                  if (quotaHits >= 2) {
                    serverZeroGpuQuotaUntil = Date.now() + 90_000;
                  }
                }
                markVoxMirrorCooldown(mirror.baseUrl, 90_000);
              } else if (isVoxCpmRetryableError(err) || /HTTP 404|less than minimum/i.test(msg)) {
                markVoxMirrorCooldown(mirror.baseUrl, 60_000);
              }
              break;
            }
          }
        } finally {
          voxMirrorInFlight.set(
            mirror.baseUrl,
            Math.max(0, (voxMirrorInFlight.get(mirror.baseUrl) ?? 1) - 1)
          );
        }
        if (callOut) break;
      }

      if (!callOut) {
        const rawMsg = lastErr instanceof Error ? lastErr.message : 'VoxCPM2 request failed.';
        if (/quota|runs limit|exceeded/i.test(rawMsg)) {
          throw new Error(
            'VoxCPM2 GPU សាធារណៈអស់កូតាបណ្ដោះអាសន្ន — សូមរង់ចាំ ១ នាទី ហើយចុចសាកល្បងម្ដងទៀត។'
          );
        }
        if (/model error: null/i.test(rawMsg)) {
          throw new Error(
            'ម៉ាស៊ីន VoxCPM2 ឆ្លើយតបមិនពេញលេញបណ្ដោះអាសន្ន — សូមចុចសាកល្បងម្ដងទៀត។'
          );
        }
        if (/terminated|other side closed|ECONNRESET|fetch failed|UND_ERR|ended without completion|timeout|aborted/i.test(rawMsg)) {
          throw new Error(
            'ការភ្ជាប់ទៅម៉ាស៊ីន VoxCPM2 ត្រូវបានកាត់ផ្ដាច់បណ្ដោះអាសន្ន — សូមចុចសាកល្បងម្ដងទៀត។'
          );
        }
        throw lastErr instanceof Error ? lastErr : new Error(rawMsg);
      }

      const { result: output, baseUrl } = callOut;
      const firstItem = output[0] as
        | string
        | { url?: string; path?: string; mime_type?: string }
        | undefined;
      const audioRemoteUrl =
        typeof firstItem === 'string'
          ? firstItem.startsWith('http')
            ? firstItem
            : `${baseUrl}/gradio_api/file=${firstItem}`
          : firstItem?.url ||
            (firstItem?.path ? `${baseUrl}/gradio_api/file=${firstItem.path}` : '');

      if (!audioRemoteUrl) {
        throw new Error('VoxCPM2 returned no output audio file.');
      }

      onStage?.('កំពុងទាញយកសំឡេង VoxCPM2...');
      let audioFetch: Response | null = null;
      let lastDlErr: unknown = null;
      for (let dlTry = 0; dlTry < 2; dlTry++) {
        try {
          const r = await fetch(audioRemoteUrl, {
            headers: hfAuthHeaders(),
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(25_000)])
              : AbortSignal.timeout(25_000),
          });
          if (!r.ok) throw new Error(`Failed to fetch VoxCPM2 audio (${r.status}).`);
          audioFetch = r;
          break;
        } catch (err) {
          lastDlErr = err;
          if (signal?.aborted) throw err;
          if (dlTry === 0) await sleepAbortable(600, signal);
        }
      }
      if (!audioFetch) {
        throw lastDlErr instanceof Error
          ? lastDlErr
          : new Error('Failed to download VoxCPM2 audio.');
      }
      const arrBuf = await audioFetch.arrayBuffer();
      if (arrBuf.byteLength < 128) {
        throw new Error('VoxCPM2 returned an empty audio file.');
      }
      const audioBase64 = Buffer.from(arrBuf).toString('base64');
      const rawMime =
        audioFetch.headers.get('content-type') ||
        (typeof firstItem === 'object' && firstItem ? firstItem.mime_type : undefined) ||
        'audio/wav';
      const outMime =
        /octet-stream/i.test(rawMime) && /\.wav(\?|$)/i.test(audioRemoteUrl)
          ? 'audio/wav'
          : rawMime;

      if (voxSynthCache.size > 120) {
        const oldest = voxSynthCache.keys().next().value;
        if (oldest) voxSynthCache.delete(oldest);
      }
      voxSynthCache.set(synthKey, { audioBase64, mimeType: outMime, cachedAt: Date.now() });

      return {
        modelUsed: 'voxcpm2',
        portal: VOXCPM2_PORTAL_URL,
        refHash: resolvedRef.refHash,
        audioBase64,
        mimeType: outMime,
      };
    }, signal);
  }

  interface VoxCpmJobRecord {
    id: string;
    kind: 'tts' | 'asr';
    status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
    stageLabel: string;
    createdAt: number;
    refHash: string;
    abortController: AbortController;
    result?: unknown;
    error?: string;
  }
  const voxCpmJobs = new Map<string, VoxCpmJobRecord>();

  function pruneOldVoxCpmJobs() {
    const now = Date.now();
    for (const [id, job] of voxCpmJobs.entries()) {
      if (now - job.createdAt > 20 * 60_000) {
        voxCpmJobs.delete(id);
      }
    }
  }

  app.get('/api/voxcpm2/mirrors', async (_req, res) => {
    try {
      const ranked = await getRankedVoxMirrors(false);
      // Sort for browser direct mode ignoring server-IP ZeroGPU cooldowns so user gets their own fresh IP quota first
      const browserSorted = [...ranked].sort((a, b) => {
        const aBacklogged = a.queueSize > 12 ? 1 : 0;
        const bBacklogged = b.queueSize > 12 ? 1 : 0;
        if (aBacklogged !== bBacklogged) return aBacklogged - bBacklogged;
        const aTier = mirrorTierScore.get(a.baseUrl) ?? (a.isZeroGpu ? 2 : 3);
        const bTier = mirrorTierScore.get(b.baseUrl) ?? (b.isZeroGpu ? 2 : 3);
        if (aTier !== bTier) return aTier - bTier;
        const aLat = voxMirrorLatencyMs.get(a.baseUrl) ?? (a.isZeroGpu ? 8000 : 18000);
        const bLat = voxMirrorLatencyMs.get(b.baseUrl) ?? (b.isZeroGpu ? 8000 : 18000);
        if (Math.abs(aLat - bLat) > 1500) return aLat - bLat;
        return a.queueSize - b.queueSize;
      });
      res.json({
        preferServer: Boolean((process.env.HF_TOKEN || '').trim()),
        serverZeroGpuQuotaExhausted: serverZeroGpuQuotaUntil > Date.now() && !process.env.HF_TOKEN,
        mirrors: browserSorted.map((m) => ({
          baseUrl: m.baseUrl,
          queueSize: m.queueSize,
          tier: mirrorTierScore.get(m.baseUrl) ?? (m.isZeroGpu ? 2 : 3),
          isZeroGpu: m.isZeroGpu,
          cloneEndpoint: m.cloneEndpoint,
          cloneParams: m.cloneParams,
        })),
      });
    } catch {
      res.json({ preferServer: false, serverZeroGpuQuotaExhausted: false, mirrors: [] });
    }
  });

  app.post('/api/voxcpm2/jobs', (req, res) => {
    pruneOldVoxCpmJobs();
    const {
      kind = 'tts',
      referenceWavBase64 = '',
      refHash = '',
      text = '',
      controlInstruction = '',
      usePromptText = false,
      promptText = '',
      cfgValue = 2.0,
      doNormalize = false,
      denoise = false,
      skipZeroGpu = false,
      excludeMirrors = [],
    } = req.body ?? {};

    if (kind !== 'tts' && kind !== 'asr') {
      res.status(400).json({ error: 'Invalid VoxCPM2 job kind.' });
      return;
    }

    if (kind === 'tts' && (typeof text !== 'string' || !text.trim())) {
      res.status(400).json({ error: 'Missing subtitle text for VoxCPM2 synthesis.' });
      return;
    }

    const resolvedRef = resolveRefWavBuffer(referenceWavBase64, refHash);
    if (!resolvedRef) {
      if (refHash && !referenceWavBase64) {
        res.status(409).json({
          needsRefAudio: true,
          error: 'Reference audio cache expired on server — resending sample.',
        });
        return;
      }
      res.status(400).json({
        error:
          'ប្រព័ន្ធសំឡេងជនបរទេសត្រូវបានកាត់ផ្ដាច់ — សូមបញ្ចូល ឬជ្រើសសំឡេងដែលអ្នកបានបញ្ចូលជាមុនសិន។',
      });
      return;
    }

    const jobId = `vox_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const abortController = new AbortController();
    const job: VoxCpmJobRecord = {
      id: jobId,
      kind,
      status: 'queued',
      stageLabel: 'កំពុងចាប់ផ្ដើម VoxCPM2...',
      createdAt: Date.now(),
      refHash: resolvedRef.refHash,
      abortController,
    };
    voxCpmJobs.set(jobId, job);

    void (async () => {
      job.status = 'running';
      try {
        const result =
          kind === 'asr'
            ? await executeVoxCpm2Asr(
                resolvedRef,
                (stage) => {
                  if (job.status === 'running') job.stageLabel = stage;
                },
                abortController.signal
              )
            : await executeVoxCpm2Tts(
                {
                  text: String(text),
                  controlInstruction,
                  usePromptText,
                  promptText,
                  cfgValue,
                  doNormalize,
                  denoise,
                  skipZeroGpu: Boolean(skipZeroGpu),
                  excludeMirrors: Array.isArray(excludeMirrors) ? excludeMirrors : [],
                },
                resolvedRef,
                (stage) => {
                  if (job.status === 'running') job.stageLabel = stage;
                },
                abortController.signal
              );
        if (!abortController.signal.aborted) {
          job.result = result;
          job.status = 'done';
          job.stageLabel = 'រួចរាល់ 100%';
        }
      } catch (err) {
        if (!abortController.signal.aborted) {
          const msg = err instanceof Error ? err.message : 'VoxCPM2 request failed';
          console.warn(`VoxCPM2 ${kind} job error:`, msg);
          job.status = 'error';
          job.error = `VoxCPM2 (voxcpm2.org): ${msg}`;
        }
      }
    })();

    res.status(202).json({
      jobId,
      refHash: resolvedRef.refHash,
      status: job.status,
      stageLabel: job.stageLabel,
    });
  });

  app.get('/api/voxcpm2/jobs/:jobId', (req, res) => {
    const job = voxCpmJobs.get(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'VoxCPM2 job not found or expired.' });
      return;
    }
    const elapsedSec = Math.max(0, Math.round((Date.now() - job.createdAt) / 1000));
    res.json({
      jobId: job.id,
      kind: job.kind,
      status: job.status,
      stageLabel: job.stageLabel,
      elapsedSec,
      refHash: job.refHash,
      result: job.status === 'done' ? job.result : undefined,
      error: job.status === 'error' ? job.error : undefined,
    });
  });

  app.post('/api/voxcpm2/jobs/:jobId/cancel', (req, res) => {
    const job = voxCpmJobs.get(req.params.jobId);
    if (job && (job.status === 'queued' || job.status === 'running')) {
      job.status = 'cancelled';
      job.abortController.abort();
    }
    res.json({ ok: true });
  });

  app.post('/api/voxcpm2/asr', async (req, res) => {
    try {
      const { referenceWavBase64, refHash } = req.body ?? {};
      const resolvedRef = resolveRefWavBuffer(referenceWavBase64, refHash);
      if (!resolvedRef) {
        res.status(400).json({ error: 'Missing referenceWavBase64 for VoxCPM2 ASR.' });
        return;
      }
      const out = await executeVoxCpm2Asr(resolvedRef);
      res.json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'VoxCPM2 ASR failed';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/voxcpm2/tts', async (req, res) => {
    try {
      const {
        text,
        controlInstruction = '',
        referenceWavBase64 = '',
        refHash = '',
        usePromptText = false,
        promptText = '',
        cfgValue = 2.0,
        doNormalize = false,
        denoise = false,
      } = req.body ?? {};

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Missing subtitle text for VoxCPM2 synthesis.' });
        return;
      }

      const resolvedRef = resolveRefWavBuffer(referenceWavBase64, refHash);
      if (!resolvedRef) {
        res.status(400).json({
          error:
            'ប្រព័ន្ធសំឡេងជនបរទេសត្រូវបានកាត់ផ្ដាច់ — សូមបញ្ចូល ឬជ្រើសសំឡេងដែលអ្នកបានបញ្ចូលជាមុនសិន។',
        });
        return;
      }

      const out = await executeVoxCpm2Tts(
        {
          text,
          controlInstruction,
          usePromptText,
          promptText,
          cfgValue,
          doNormalize,
          denoise,
        },
        resolvedRef
      );
      res.json(out);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'VoxCPM2 synthesis error';
      console.warn('VoxCPM2 TTS error:', msg);
      res.status(502).json({
        error: `VoxCPM2 (voxcpm2.org): ${msg}`,
      });
    }
  });

  // Convert recorded WebM stream to standard H.264/AAC MP4 for 100% Windows/Mac compatibility
  app.post(
    '/api/convert-mp4',
    express.raw({ type: 'application/octet-stream', limit: '250mb' }),
    async (req, res) => {
      const rawBuf = req.body;
      if (!Buffer.isBuffer(rawBuf) || rawBuf.length < 256) {
        res.status(400).json({ error: 'Missing video binary payload.' });
        return;
      }

      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'khmerdub_mp4_'));
      const inPath = path.join(tempDir, 'input.webm');
      const outPath = path.join(tempDir, 'output.mp4');
      try {
        await fs.writeFile(inPath, rawBuf);
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            inPath,
            '-vf',
            'fps=30:start_time=0,format=yuv420p',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-profile:v',
            'high',
            '-level:v',
            '4.1',
            '-crf',
            '19',
            '-maxrate',
            '10M',
            '-bufsize',
            '20M',
            '-g',
            '30',
            '-keyint_min',
            '30',
            '-sc_threshold',
            '0',
            '-pix_fmt',
            'yuv420p',
            '-bf',
            '0',
            '-vsync',
            'cfr',
            '-video_track_timescale',
            '90000',
            '-c:a',
            'aac',
            '-profile:a',
            'aac_low',
            '-b:a',
            '192k',
            '-ar',
            '48000',
            '-ac',
            '2',
            '-metadata:s:v:0',
            'rotate=0',
            '-max_muxing_queue_size',
            '4096',
            '-f',
            'mp4',
            '-movflags',
            '+faststart',
            outPath,
          ],
          { timeout: 120000 }
        );
        const mp4Buf = await fs.readFile(outPath);
        if (mp4Buf.length < 1024 || mp4Buf.subarray(4, 8).toString('ascii') !== 'ftyp') {
          res.status(500).json({ error: 'Converted MP4 validation failed.' });
          return;
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', String(mp4Buf.length));
        res.setHeader('Content-Disposition', 'attachment; filename="khmer_dubbed_hd.mp4"');
        res.send(mp4Buf);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'MP4 conversion failed';
        res.status(500).json({ error: msg });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  );

  // Build downloadable Windows Desktop App (.zip containing standalone KhmerDub Studio Pro.exe with embedded multi-size icons)
  app.get('/api/desktop-package', async (req, res) => {
    const normalizeSafeOrigin = (candidate: unknown): string | null => {
      if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 240) {
        return null;
      }
      try {
        const parsed = new URL(candidate.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        if (!/^[a-zA-Z0-9.-]+$/.test(parsed.hostname)) return null;
        if (parsed.port && !/^\d{1,5}$/.test(parsed.port)) return null;
        return parsed.origin;
      } catch {
        return null;
      }
    };

    const reqFallbackOrigin = `${req.protocol === 'https' ? 'https' : 'http'}://${req.get('host') || `localhost:${PORT}`}`;
    const safeOrigin =
      normalizeSafeOrigin(req.query.origin) ||
      normalizeSafeOrigin(reqFallbackOrigin) ||
      `http://localhost:${PORT}`;

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'khmerdub_exe_'));
    try {
      const candidateIcoPaths = [
        path.resolve(__dirname, 'public', 'favicon.ico'),
        path.resolve(__dirname, 'dist', 'favicon.ico'),
      ];
      let icoSourcePath: string | null = null;
      for (const p of candidateIcoPaths) {
        try {
          await fs.access(p);
          icoSourcePath = p;
          break;
        } catch {
          // continue
        }
      }
      if (!icoSourcePath) {
        res.status(500).json({ error: 'Desktop app icon asset not found on server.' });
        return;
      }

      const builderScript = path.resolve(__dirname, 'scripts', 'build_windows_exe.py');
      const zipPath = path.join(tempDir, 'KhmerDub-Studio-Pro-App.zip');

      await execFileAsync(
        'python3',
        [builderScript, icoSourcePath, safeOrigin, zipPath],
        { timeout: 20000 }
      );

      const zipBuf = await fs.readFile(zipPath);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="KhmerDub-Studio-Pro-App.zip"'
      );
      res.send(zipBuf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build desktop app package';
      res.status(500).json({ error: msg });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // High-speed streaming multi-core FFmpeg export engine (supports large HD/2K/4K videos)
  registerTurboVideoExportRoutes(app);

  // High-speed STFT Vocal Remover (auto-removes background music, isolates clean human speech for Batch Translation)
  registerVocalRemoverRoutes(app);

  // Ensure API errors & unmatched /api/* paths ALWAYS return JSON (never HTML <!doctype>)
  app.all('/api/*', (req, res) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.path}` });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api/')) {
        const status =
          typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : 400;
        const msg =
          err instanceof Error ? err.message : 'Invalid request payload or server error.';
        res.status(status).json({ error: msg });
        return;
      }
      next(err);
    }
  );

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KhmerDub Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
