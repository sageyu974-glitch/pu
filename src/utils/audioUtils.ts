import {
  resolveCueVoiceEffect,
  type Character,
  type SubtitleCue,
  type VocalFingerprint,
  type VoiceGender,
} from '../types/studio';

export function formatTimeShort(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimecodeWithMs(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function parseSrtTimeToSeconds(str: string): number {
  const match = str.trim().replace(',', '.').match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function parseFlexibleTimeToSeconds(val: string | number | null | undefined): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const str = String(val ?? '').trim().replace(',', '.');
  if (!str) return null;
  if (/^\d+(\.\d+)?$/.test(str)) return Number(str);
  const parts = str.split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export interface ParsedSrtLine {
  idx: number;
  start: number;
  end: number;
  text: string;
}

export function parseSRTCues(srtText: string): ParsedSrtLine[] {
  const blocks = srtText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim().split(/\n{2,}/);
  const parsed: ParsedSrtLine[] = [];
  blocks.forEach((block, idx) => {
    const lines = block.split('\n');
    const tIdx = lines.findIndex((l) => l.includes('-->'));
    if (tIdx === -1) return;
    const [sStr, eStr] = lines[tIdx].split('-->');
    const start = parseSrtTimeToSeconds(sStr);
    const end = parseSrtTimeToSeconds(eStr);
    const text = lines.slice(tIdx + 1).join(' ').trim();
    if (!text) return;
    parsed.push({ idx, start, end: Math.max(end, start + 0.5), text });
  });
  return parsed;
}

export function toSrtTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSrtFromCues(cueList: SubtitleCue[]): string {
  return (
    cueList
      .map(
        (c, i) =>
          `${i + 1}\n${toSrtTimestamp(c.start)} --> ${toSrtTimestamp(c.end)}\n${c.kmText || c.zhText}`
      )
      .join('\n\n') + '\n'
  );
}

export function wrapPcmAsWav(
  pcmBytes: Uint8Array,
  sampleRate = 16000,
  channels = 1,
  bitsPerSample = 16
): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + pcmBytes.length);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes.length, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * (bitsPerSample / 8), true);
  view.setUint16(32, channels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, pcmBytes.length, true);
  new Uint8Array(buffer, 44).set(pcmBytes);
  return buffer;
}

export function audioBufferToWavArrayBuffer(audioBuffer: AudioBuffer): ArrayBuffer {
  const sampleRate = audioBuffer.sampleRate;
  const floatData = audioBuffer.getChannelData(0);
  const pcmBytes = new Uint8Array(floatData.length * 2);
  const view = new DataView(pcmBytes.buffer);
  for (let i = 0; i < floatData.length; i++) {
    const s = Math.max(-1, Math.min(1, floatData[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return wrapPcmAsWav(pcmBytes, sampleRate, 1, 16);
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function encodeAudioSliceToWavBase64(
  decodedBuffer: AudioBuffer,
  startSec: number,
  endSec: number,
  targetRate = 16000
): Promise<string> {
  const dur = Math.max(0.5, endSec - startSec);
  const offline = new OfflineAudioContext(1, Math.ceil(dur * targetRate), targetRate);
  const src = offline.createBufferSource();
  src.buffer = decodedBuffer;
  src.connect(offline.destination);
  src.start(0, startSec, dur);

  const rendered = await offline.startRendering();
  const wavBuf = audioBufferToWavArrayBuffer(rendered);
  return arrayBufferToBase64(wavBuf);
}

export async function encodeAudioBufferTo16kWavBase64(
  audioBuffer: AudioBuffer,
  maxSec = 6
): Promise<string> {
  const dur = Math.max(0.5, Math.min(maxSec, audioBuffer.duration));
  return encodeAudioSliceToWavBase64(audioBuffer, 0, dur, 16000);
}

/**
 * Exports a clean mono 24kHz reference WAV slice (up to 10s) for high-fidelity voice cloning
 * that preserves the original speaker's natural timbre and resonance.
 */
export async function encodeAudioBufferToCleanWavBase64(
  audioBuffer: AudioBuffer,
  maxSec = 10,
  targetRate = 24000
): Promise<string> {
  const dur = Math.max(0.5, Math.min(maxSec, audioBuffer.duration));
  return encodeAudioSliceToWavBase64(audioBuffer, 0, dur, targetRate);
}

export async function prepareOptimalReferenceClip(
  audioCtx: BaseAudioContext,
  buffer: AudioBuffer,
  maxSec = 8
): Promise<{ wavBase64: string; fingerprint: VocalFingerprint; buffer: AudioBuffer }> {
  const trimmed = trimAudioBufferSilence(audioCtx, buffer, 0.003);
  const normalized = normalizeVoiceBufferClarity(audioCtx, trimmed, 0.165);
  const fingerprint = extractVocalFingerprint(normalized);
  const wavBase64 = await encodeAudioBufferToCleanWavBase64(normalized, maxSec, 24000);
  return { wavBase64, fingerprint, buffer: normalized };
}

/**
 * Cleans subtitle text and keeps up to 420 characters in one continuous fluent generation
 * so Khmer sentences never hesitate or change prosody mid-line.
 */
export function prepareSubtitleTextForSpeech(rawText: string): string[] {
  const normalized = rawText
    .replace(/\r\n/g, ' ')
    .replace(/[\u200c\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  const maxLen = 420;
  if (normalized.length <= maxLen) return [normalized];

  const clauses = normalized
    .split(/(?<=[។៕!?;,\n])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const pushPart = (part: string) => {
    if (part.length <= maxLen) {
      chunks.push(part);
      return;
    }
    let rest = part;
    while (rest.length > maxLen) {
      const slice = rest.slice(0, maxLen);
      let breakAt = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('\u200b'));
      if (breakAt < Math.floor(maxLen * 0.4)) {
        breakAt = maxLen;
      }
      const head = rest.slice(0, breakAt).trim();
      if (head) chunks.push(head);
      rest = rest.slice(breakAt).trim();
    }
    if (rest) chunks.push(rest);
  };

  for (const clause of clauses) {
    if (!current) {
      if (clause.length <= maxLen) {
        current = clause;
      } else {
        pushPart(clause);
      }
    } else if (current.length + 1 + clause.length <= maxLen) {
      current = `${current} ${clause}`;
    } else {
      chunks.push(current);
      if (clause.length <= maxLen) {
        current = clause;
      } else {
        current = '';
        pushPart(clause);
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [normalized];
}

/**
 * Concatenates multiple decoded speech AudioBuffers with smooth inter-clause pauses
 * so split subtitle segments play seamlessly as one continuous clear line.
 */
export function concatAudioBuffers(
  audioCtx: BaseAudioContext,
  buffers: AudioBuffer[],
  gapSec = 0.055
): { buffer: AudioBuffer; blobUrl: string; duration: number } {
  const valid = buffers.filter((b) => b && b.length > 0);
  if (valid.length === 0) {
    const empty = audioCtx.createBuffer(1, 1, 24000);
    const wavBuf = audioBufferToWavArrayBuffer(empty);
    return {
      buffer: empty,
      blobUrl: URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' })),
      duration: 0,
    };
  }
  if (valid.length === 1) {
    const wavBuf = audioBufferToWavArrayBuffer(valid[0]);
    return {
      buffer: valid[0],
      blobUrl: URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' })),
      duration: Number(valid[0].duration.toFixed(3)),
    };
  }

  const sr = valid[0].sampleRate;
  const gapSamples = Math.max(0, Math.round(sr * gapSec));
  const totalLen =
    valid.reduce((sum, b) => sum + b.length, 0) + gapSamples * Math.max(0, valid.length - 1);
  const merged = audioCtx.createBuffer(1, Math.max(1, totalLen), sr);
  const out = merged.getChannelData(0);

  let offset = 0;
  for (let i = 0; i < valid.length; i++) {
    const srcData = valid[i].getChannelData(0);
    out.set(srcData, offset);
    offset += srcData.length + (i < valid.length - 1 ? gapSamples : 0);
  }

  const wavBuf = audioBufferToWavArrayBuffer(merged);
  return {
    buffer: merged,
    blobUrl: URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' })),
    duration: Number(merged.duration.toFixed(3)),
  };
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.split(',')[1] || '');
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function guessAudioMimeType(file: File): string {
  const name = file.name.toLowerCase();
  if (name.endsWith('.mp3')) return 'audio/mpeg';
  if (name.endsWith('.wav')) return 'audio/wav';
  if (name.endsWith('.ogg')) return 'audio/ogg';
  if (name.endsWith('.m4a')) return 'audio/mp4';
  return file.type || 'audio/mpeg';
}

export function base64AudioToArrayBuffer(b64: string, mimeType = ''): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  const hasRiff =
    bytes.length >= 4 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46;
  const hasId3 =
    bytes.length >= 3 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x33;
  const hasMp3Sync =
    bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  const hasOgg =
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53;
  const hasFlac =
    bytes.length >= 4 &&
    bytes[0] === 0x66 &&
    bytes[1] === 0x4c &&
    bytes[2] === 0x61 &&
    bytes[3] === 0x43;

  const lowerMime = mimeType.toLowerCase();
  const isEncodedContainer =
    hasRiff ||
    hasId3 ||
    hasMp3Sync ||
    hasOgg ||
    hasFlac ||
    /mpeg|mp3|ogg|flac|mp4|aac|webm/.test(lowerMime);

  if (!isEncodedContainer) {
    return wrapPcmAsWav(bytes, 24000, 1, 16);
  }
  return bytes.buffer;
}

export function base64AudioToBlobUrl(b64: string, mimeType = 'audio/wav'): string {
  const buf = base64AudioToArrayBuffer(b64);
  return URL.createObjectURL(new Blob([buf], { type: mimeType || 'audio/wav' }));
}

/**
 * Strips leading and trailing silence from an AudioBuffer so that Khmer speech
 * begins at exact sample 0 (0ms latency) and ends cleanly without dead air.
 */
export function trimAudioBufferSilence(
  audioCtx: BaseAudioContext,
  buffer: AudioBuffer,
  threshold = 0.0025
): AudioBuffer {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const total = data.length;

  let startSample = 0;
  while (startSample < total && Math.abs(data[startSample]) < threshold) {
    startSample++;
  }
  const preRollSamples = Math.floor(sr * 0.035);
  const postTailSamples = Math.floor(sr * 0.125);

  let endSample = total - 1;
  while (endSample > startSample && Math.abs(data[endSample]) < threshold) {
    endSample--;
  }

  // If the buffer already begins within its pre-roll margin and ends within its tail margin,
  // return it untouched so repeated decode/trim passes never shift speech timing earlier.
  if (startSample <= Math.floor(sr * 0.045) && endSample >= total - 1 - Math.floor(sr * 0.145)) {
    return buffer;
  }

  // Keep a clean 35ms pre-roll so soft initial Khmer consonants never clip while removing dead hesitation
  startSample = Math.max(0, startSample - preRollSamples);
  // Keep a 125ms tail so trailing Khmer consonants and breath decay completely without cutting words
  endSample = Math.min(total - 1, endSample + postTailSamples);

  const trimmedLen = Math.min(total - startSample, Math.max(Math.floor(sr * 0.06), endSample - startSample + 1));
  if (startSample >= total || trimmedLen <= 0) return buffer;

  const trimmed = audioCtx.createBuffer(1, trimmedLen, sr);
  const out = trimmed.getChannelData(0);
  out.set(data.subarray(startSample, startSample + trimmedLen));

  // Smooth 5ms fade-in and 18ms fade-out to avoid clicks while finishing every syllable cleanly
  const fadeInSamples = Math.min(Math.floor(sr * 0.005), trimmedLen);
  for (let i = 0; i < fadeInSamples; i++) {
    out[i] *= i / fadeInSamples;
  }
  const fadeOutSamples = Math.min(Math.floor(sr * 0.018), trimmedLen);
  for (let i = 0; i < fadeOutSamples; i++) {
    out[trimmedLen - 1 - i] *= i / fadeOutSamples;
  }

  return trimmed;
}

/**
 * Pitch-preserving WSOLA time-scaling so over-long Khmer speech fits smoothly
 * inside its subtitle slot without shifting vocal timbre/pitch or dropping words.
 */
export function timeScaleAudioBufferWsola(
  audioCtx: BaseAudioContext,
  inputBuffer: AudioBuffer,
  speedRatio: number
): AudioBuffer {
  const clampedRatio = Math.max(0.7, Math.min(1.5, speedRatio));
  if (Math.abs(clampedRatio - 1) < 0.015) return inputBuffer;

  const sr = inputBuffer.sampleRate;
  const input = inputBuffer.getChannelData(0);
  const inLen = input.length;
  if (inLen < Math.floor(sr * 0.12)) return inputBuffer;

  const winSize = Math.max(256, Math.round(sr * 0.032));
  const synHop = Math.max(64, Math.round(sr * 0.012));
  const searchRadius = Math.max(32, Math.round(sr * 0.006));
  const targetLen = Math.max(winSize + 1, Math.round(inLen / clampedRatio));

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winSize));
  }

  const outBuf = new Float32Array(targetLen + winSize);
  const normBuf = new Float32Array(targetLen + winSize);

  // Copy opening window verbatim so first syllable onset stays crisp
  const firstLen = Math.min(winSize, inLen);
  for (let i = 0; i < firstLen; i++) {
    outBuf[i] += input[i] * hann[i];
    normBuf[i] += hann[i];
  }

  let synPos = synHop;
  let prevAnaEnd = synHop;
  const overlapCheckLen = Math.min(winSize - synHop, Math.max(64, Math.floor(winSize * 0.5)));

  while (synPos < targetLen) {
    const nominalAna = Math.round(synPos * clampedRatio);
    if (nominalAna >= inLen - 1) break;

    const minOffset = Math.max(0, nominalAna - searchRadius);
    const maxOffset = Math.min(inLen - winSize, nominalAna + searchRadius);

    let bestOffset = Math.min(Math.max(0, nominalAna), Math.max(0, inLen - winSize));
    if (maxOffset > minOffset && prevAnaEnd < inLen) {
      let bestScore = -Infinity;
      for (let cand = minOffset; cand <= maxOffset; cand += 2) {
        let corr = 0;
        let normA = 0;
        let normB = 0;
        for (let k = 0; k < overlapCheckLen; k += 2) {
          const outVal = normBuf[synPos + k] > 1e-4 ? outBuf[synPos + k] / normBuf[synPos + k] : 0;
          const inVal = input[cand + k] || 0;
          corr += outVal * inVal;
          normA += outVal * outVal;
          normB += inVal * inVal;
        }
        const denom = Math.sqrt(normA * normB) + 1e-8;
        const score = corr / denom;
        if (score > bestScore) {
          bestScore = score;
          bestOffset = cand;
        }
      }
    }

    const copyLen = Math.min(winSize, inLen - bestOffset);
    for (let i = 0; i < copyLen; i++) {
      outBuf[synPos + i] += input[bestOffset + i] * hann[i];
      normBuf[synPos + i] += hann[i];
    }

    prevAnaEnd = bestOffset + synHop;
    synPos += synHop;
  }

  const result = audioCtx.createBuffer(1, targetLen, sr);
  const out = result.getChannelData(0);
  for (let i = 0; i < targetLen; i++) {
    const w = normBuf[i];
    out[i] = w > 1e-4 ? Math.max(-0.98, Math.min(0.98, outBuf[i] / w)) : 0;
  }

  // Gentle 4ms fade-in/out to prevent clicks while retaining full words
  const fade = Math.min(Math.floor(sr * 0.004), Math.floor(targetLen / 4));
  for (let i = 0; i < fade; i++) {
    out[i] *= i / fade;
    out[targetLen - 1 - i] *= i / fade;
  }

  return result;
}

/**
 * Fits synthesized voice audio accurately to its subtitle [start, end] window
 * using pitch-preserving WSOLA time-scaling (never cutting off words):
 * - Too long: smoothly speeds up (max 1.42x) so voice does not overflow the line.
 * - Too short: gently stretches (min 0.78x) so voice fills the spoken window naturally.
 */
export function fitAudioBufferToSubtitleSlot(
  audioCtx: BaseAudioContext,
  buffer: AudioBuffer,
  slotDurationSec: number
): { buffer: AudioBuffer; blobUrl: string; duration: number } {
  const safeSlot = Math.max(0.35, slotDurationSec);
  let finalBuf = buffer;
  if (buffer.duration > safeSlot + 0.04) {
    const targetDur = Math.max(0.32, safeSlot - 0.015);
    const ratio = Math.min(1.42, Math.max(1.0, buffer.duration / targetDur));
    finalBuf = timeScaleAudioBufferWsola(audioCtx, buffer, ratio);
  } else if (
    safeSlot >= 1.15 &&
    buffer.duration >= 0.45 &&
    buffer.duration < safeSlot - 0.16 &&
    buffer.duration >= safeSlot * 0.62
  ) {
    // Only stretch moderately short lines so 1-word exclamations never sound robotic
    const targetDur = Math.max(buffer.duration, safeSlot - 0.04);
    const ratio = Math.max(0.78, Math.min(1.0, buffer.duration / targetDur));
    finalBuf = timeScaleAudioBufferWsola(audioCtx, buffer, ratio);
  }
  const wavBuf = audioBufferToWavArrayBuffer(finalBuf);
  const blobUrl = URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' }));
  return {
    buffer: finalBuf,
    blobUrl,
    duration: Number(finalBuf.duration.toFixed(3)),
  };
}

export async function decodeAndTrimTtsAudio(
  audioCtx: BaseAudioContext,
  b64: string,
  mimeType = ''
): Promise<{ buffer: AudioBuffer; blobUrl: string; duration: number }> {
  const rawBuf = base64AudioToArrayBuffer(b64, mimeType);
  const decoded = await audioCtx.decodeAudioData(rawBuf.slice(0));
  const trimmed = trimAudioBufferSilence(audioCtx, decoded);
  const wavBuf = audioBufferToWavArrayBuffer(trimmed);
  const blobUrl = URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' }));
  return {
    buffer: trimmed,
    blobUrl,
    duration: Number(trimmed.duration.toFixed(3)),
  };
}

/**
 * Estimates median fundamental pitch (F0 in Hz) across voiced frames using
 * normalized autocorrelation (70 Hz – 420 Hz human speech range).
 */
export function estimatePitchHz(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const minLag = Math.max(1, Math.floor(sr / 420));
  const maxLag = Math.min(Math.floor(sr / 70), Math.floor(data.length / 2));
  const winLen = Math.min(Math.floor(sr * 0.04), data.length - maxLag - 1);
  if (winLen <= minLag || maxLag <= minLag) return 0;

  const hop = Math.max(winLen, Math.floor(sr * 0.06));
  const pitches: number[] = [];

  for (let start = 0; start + winLen + maxLag < data.length && pitches.length < 36; start += hop) {
    let rmsSum = 0;
    for (let i = 0; i < winLen; i++) {
      const v = data[start + i];
      rmsSum += v * v;
    }
    const rms = Math.sqrt(rmsSum / winLen);
    if (rms < 0.015) continue;

    let bestLag = -1;
    let bestCorr = 0.45; // minimum periodicity threshold for voiced speech
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let i = 0; i < winLen; i += 2) {
        const a = data[start + i];
        const b = data[start + i + lag];
        num += a * b;
        denA += a * a;
        denB += b * b;
      }
      const denom = Math.sqrt(denA * denB) || 1;
      const corr = num / denom;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    if (bestLag > 0) {
      pitches.push(sr / bestLag);
    }
  }

  if (pitches.length === 0) return 0;
  pitches.sort((a, b) => a - b);
  return Math.round(pitches[Math.floor(pitches.length / 2)]);
}

const VOCAL_FORMANT_BANDS = [115, 190, 300, 460, 700, 1050, 1550, 2250, 3200, 4600] as const;

/**
 * Computes a relative 10-band voiced-speech spectral envelope (in dB) using Goertzel DFT bins
 * over Hann-windowed 20ms active speech frames. Captures exact vocal timbre (chest/throat/formant color)
 * independent of overall volume or silence gaps.
 */
export function extractVocalSpectralEnvelope(buffer: AudioBuffer): number[] {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const maxSamples = Math.min(data.length, sr * 10);
  const frameLen = Math.max(128, Math.floor(sr * 0.02));
  const totalFrames = Math.floor(maxSamples / frameLen);
  if (totalFrames <= 0) return VOCAL_FORMANT_BANDS.map(() => 0);

  const stride = Math.max(1, Math.floor(totalFrames / 64));
  const bandEnergy = new Float64Array(VOCAL_FORMANT_BANDS.length);
  const coeffs = VOCAL_FORMANT_BANDS.map((freq) => {
    const omega = (2 * Math.PI * freq) / sr;
    return 2 * Math.cos(omega);
  });

  let usedFrames = 0;
  for (let f = 0; f < totalFrames; f += stride) {
    const base = f * frameLen;
    let sq = 0;
    for (let i = 0; i < frameLen; i++) {
      const s = data[base + i];
      sq += s * s;
    }
    const rms = Math.sqrt(sq / frameLen);
    if (rms < 0.014) continue;

    usedFrames++;
    for (let b = 0; b < VOCAL_FORMANT_BANDS.length; b++) {
      const coeff = coeffs[b];
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < frameLen; i++) {
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameLen - 1)));
        const x = data[base + i] * w;
        s0 = x + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      bandEnergy[b] += Math.max(0, power) / (frameLen * frameLen);
    }
  }

  if (usedFrames === 0) return VOCAL_FORMANT_BANDS.map(() => 0);

  const rawDb = Array.from(bandEnergy, (e) => 10 * Math.log10(e / usedFrames + 1e-12));
  // Normalize against core vocal mid-range (bands 2..7: 300Hz–2250Hz)
  const midSlice = rawDb.slice(2, 8);
  const midMean = midSlice.reduce((a, b) => a + b, 0) / midSlice.length;
  return rawDb.map((v) => Number(Math.max(-18, Math.min(12, v - midMean)).toFixed(2)));
}

/**
 * Extracts acoustic F0 pitch + 5-band vocal timbre spectral balance + 10-band voiced spectral
 * envelope + cadence from a user's reference audio so Khmer TTS output accurately matches their vocal timbre.
 */
export function extractVocalFingerprint(buffer: AudioBuffer): VocalFingerprint {
  const f0Hz = estimatePitchHz(buffer);
  const spectralEnvelopeDb = extractVocalSpectralEnvelope(buffer);
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const maxSamples = Math.min(data.length, sr * 12);

  // 4 nested 1-pole crossover filters (~240 Hz, ~650 Hz, ~1600 Hz, ~3400 Hz) -> 5 vocal bands
  const a1 = 1 - Math.exp((-2 * Math.PI * 240) / sr);
  const a2 = 1 - Math.exp((-2 * Math.PI * 650) / sr);
  const a3 = 1 - Math.exp((-2 * Math.PI * 1600) / sr);
  const a4 = 1 - Math.exp((-2 * Math.PI * 3400) / sr);

  let f1 = 0;
  let f2 = 0;
  let f3 = 0;
  let f4 = 0;
  let b1Sq = 0;
  let b2Sq = 0;
  let b3Sq = 0;
  let b4Sq = 0;
  let b5Sq = 0;

  // Also estimate voiced speech density / cadence
  let voicedCount = 0;
  const stepWin = Math.max(1, Math.floor(sr * 0.02));
  let winSq = 0;

  for (let i = 0; i < maxSamples; i++) {
    const x = data[i];
    f1 += a1 * (x - f1);
    f2 += a2 * (x - f2);
    f3 += a3 * (x - f3);
    f4 += a4 * (x - f4);

    const b1 = f1; // sub/low warmth (<240Hz)
    const b2 = f2 - f1; // chest resonance (240-650Hz)
    const b3 = f3 - f2; // core mid body (650-1600Hz)
    const b4 = f4 - f3; // vocal clarity / formant (1600-3400Hz)
    const b5 = x - f4; // breath / air (>3400Hz)

    b1Sq += b1 * b1;
    b2Sq += b2 * b2;
    b3Sq += b3 * b3;
    b4Sq += b4 * b4;
    b5Sq += b5 * b5;

    winSq += x * x;
    if ((i + 1) % stepWin === 0) {
      if (Math.sqrt(winSq / stepWin) > 0.015) voicedCount++;
      winSq = 0;
    }
  }

  const totalFrames = Math.max(1, Math.floor(maxSamples / stepWin));
  const voicedRatio = voicedCount / totalFrames;
  const speechRate = Number(Math.max(0.9, Math.min(1.12, 0.94 + voicedRatio * 0.18)).toFixed(2));

  const n = Math.max(1, maxSamples);
  const r1 = Math.sqrt(b1Sq / n) + 1e-6;
  const r2 = Math.sqrt(b2Sq / n) + 1e-6;
  const r3 = Math.sqrt(b3Sq / n) + 1e-6;
  const r4 = Math.sqrt(b4Sq / n) + 1e-6;
  const r5 = Math.sqrt(b5Sq / n) + 1e-6;

  const clampDb = (v: number, min = -5, max = 5.5) =>
    Number(Math.max(min, Math.min(max, v)).toFixed(1));

  const warmthDb = clampDb(20 * Math.log10(r1 / r3) * 0.45);
  const chestDb = clampDb(20 * Math.log10(r2 / r3) * 0.45);
  const clarityDb = clampDb(20 * Math.log10(r4 / r3) * 0.45);
  const presenceDb = clampDb(20 * Math.log10(r4 / r3) * 0.35 + 1.0);
  const airDb = clampDb(20 * Math.log10(r5 / r3) * 0.38);

  return {
    f0Hz,
    warmthDb,
    presenceDb,
    chestDb,
    clarityDb,
    airDb,
    speechRate,
    spectralEnvelopeDb,
  };
}

/**
 * Time-preserving WSOLA pitch shifter:
 * 1) Resamples mono PCM by 2^(semitones/12) for clean harmonic pitch shift.
 * 2) Time-stretches back to the exact original length using Waveform Similarity Overlap-Add (WSOLA)
 *    so speaking cadence stays 1.0x without chipmunk speed-up or slow-motion slurring.
 */
export function pitchShiftAudioBufferTimePreserving(
  baseCtx: BaseAudioContext,
  inputBuffer: AudioBuffer,
  semitones: number
): AudioBuffer {
  if (Math.abs(semitones) < 0.15) return inputBuffer;

  const input = inputBuffer.getChannelData(0);
  const len = input.length;
  const sr = inputBuffer.sampleRate;
  if (len < Math.floor(sr * 0.08)) return inputBuffer;

  const pitchRatio = Math.pow(2, semitones / 12);
  const resLen = Math.max(Math.floor(sr * 0.05), Math.round(len / pitchRatio));
  const resampled = new Float32Array(resLen);

  // Linear interpolation resample
  for (let i = 0; i < resLen; i++) {
    const pos = i * pitchRatio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[Math.min(idx, len - 1)];
    const s1 = input[Math.min(idx + 1, len - 1)];
    resampled[i] = s0 + (s1 - s0) * frac;
  }

  const winLen = Math.max(128, Math.floor(sr * 0.032));
  const ovLen = Math.max(48, Math.floor(sr * 0.012));
  const stepOut = Math.max(32, winLen - ovLen);
  const stretchRatio = len / resLen;
  const stepIn = stepOut / stretchRatio;
  const searchMax = Math.max(16, Math.floor(sr * 0.008));

  const outBuf = baseCtx.createBuffer(1, len, sr);
  const out = outBuf.getChannelData(0);

  const firstCopy = Math.min(winLen, len, resLen);
  out.set(resampled.subarray(0, firstCopy), 0);

  let outPos = stepOut;
  let inCursor = stepIn;

  while (outPos + ovLen < len) {
    const targetIn = Math.round(inCursor);
    const minCand = Math.max(0, targetIn - searchMax);
    const maxCand = Math.min(resLen - winLen, targetIn + searchMax);

    let bestIn = Math.max(0, Math.min(resLen - winLen, targetIn));
    if (maxCand >= minCand) {
      let bestCorr = -Infinity;
      for (let cand = minCand; cand <= maxCand; cand += 2) {
        let dot = 0;
        let energyA = 0;
        let energyB = 0;
        for (let k = 0; k < ovLen; k += 2) {
          const a = out[outPos + k];
          const b = resampled[cand + k];
          dot += a * b;
          energyA += a * a;
          energyB += b * b;
        }
        const denom = Math.sqrt(energyA * energyB) + 1e-8;
        const score = dot / denom;
        if (score > bestCorr) {
          bestCorr = score;
          bestIn = cand;
        }
      }
    }

    // Raised-cosine crossfade in overlap region
    for (let k = 0; k < ovLen && outPos + k < len; k++) {
      const fadeIn = 0.5 * (1 - Math.cos((Math.PI * k) / ovLen));
      const fadeOut = 1 - fadeIn;
      const sampleIn = bestIn + k < resLen ? resampled[bestIn + k] : 0;
      out[outPos + k] = out[outPos + k] * fadeOut + sampleIn * fadeIn;
    }

    // Copy non-overlapping body
    const bodyEnd = Math.min(stepOut, len - (outPos + ovLen));
    for (let k = 0; k < bodyEnd; k++) {
      const srcIdx = bestIn + ovLen + k;
      out[outPos + ovLen + k] = srcIdx < resLen ? resampled[srcIdx] : 0;
    }

    outPos += stepOut;
    inCursor += stepIn;
  }

  return outBuf;
}

export function buildAcousticTimbreDescription(
  gender: VoiceGender,
  fp: VocalFingerprint | null | undefined
): string {
  if (!fp) {
    return `Clear, natural ${gender} vocal timbre with crisp Khmer consonant articulation`;
  }
  const f0 = fp.f0Hz || (gender === 'female' ? 210 : 125);
  const pitchDesc =
    gender === 'female'
      ? f0 >= 235
        ? 'bright light soprano register'
        : f0 <= 185
          ? 'warm low alto chest register'
          : 'balanced natural mid-alto register'
      : f0 >= 155
        ? 'light youthful tenor register'
        : f0 <= 112
          ? 'deep resonant baritone bass register'
          : 'warm grounded mid-baritone register';
  const warmDesc =
    (fp.warmthDb ?? 0) >= 1.2
      ? 'rich chest warmth'
      : (fp.warmthDb ?? 0) <= -1.2
        ? 'focused crisp tone'
        : 'balanced natural body';
  const clarityDesc =
    (fp.clarityDb ?? 0) >= 0.8
      ? 'crisp forward consonant clarity'
      : 'smooth steady vocal articulation';
  return `Reference ${gender} timbre (${pitchDesc}, ~${f0}Hz, ${warmDesc}, ${clarityDesc})`;
}

/**
 * Transparent RMS loudness normalization + soft ceiling limiter so Voice Vault clips
 * and synthesized subtitles maintain crisp vocal clarity without clipping or volume drops.
 */
export function normalizeVoiceBufferClarity(
  baseCtx: BaseAudioContext,
  buffer: AudioBuffer,
  targetRms = 0.165
): AudioBuffer {
  const input = buffer.getChannelData(0);
  const len = input.length;
  if (len === 0) return buffer;

  let activeSq = 0;
  let activeCount = 0;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const abs = Math.abs(input[i]);
    if (abs > peak) peak = abs;
    if (abs > 0.004) {
      activeSq += input[i] * input[i];
      activeCount++;
    }
  }

  if (activeCount < 32 || peak < 1e-4) return buffer;
  const activeRms = Math.sqrt(activeSq / activeCount);
  if (activeRms < 1e-4) return buffer;

  // Gentle gain bounded cleanly to avoid lifting background noise excessively
  const gain = Math.max(0.65, Math.min(2.6, targetRms / activeRms));
  if (Math.abs(gain - 1) < 0.04 && peak <= 0.95) return buffer;

  const outBuf = baseCtx.createBuffer(1, len, buffer.sampleRate);
  const out = outBuf.getChannelData(0);
  const ceiling = 0.93;
  for (let i = 0; i < len; i++) {
    let s = input[i] * gain;
    if (Math.abs(s) > ceiling) {
      const sign = s >= 0 ? 1 : -1;
      const excess = Math.abs(s) - ceiling;
      s = sign * (ceiling + Math.tanh(excess * 3.5) * 0.05);
    }
    out[i] = s;
  }
  return outBuf;
}

/**
 * Applies RVC-style time-preserving vocal pitch shifting (semitones), Voice Cover / Cloning F0 matching
 * against a reference fingerprint, and 10-band spectral formant transfer + speech clarity without altering speed.
 * Honors user-configured pitchSemitones and ageGroup when provided.
 */
export async function applyRvcVocalShaping(
  baseCtx: BaseAudioContext,
  inputBuffer: AudioBuffer,
  pitchSemitones = 0,
  ageGroup: 'child' | 'youth' | 'adult' | 'elder' = 'adult',
  vocalFingerprint?: VocalFingerprint | null,
  cloningMode = false,
  clarityOnly = false
): Promise<{ buffer: AudioBuffer; blobUrl: string; duration: number }> {
  let autoCoverSemitones = 0;
  if (cloningMode && vocalFingerprint && vocalFingerprint.f0Hz >= 65) {
    const srcF0 = estimatePitchHz(inputBuffer);
    if (srcF0 >= 65) {
      const ratioSemis = 12 * Math.log2(vocalFingerprint.f0Hz / srcF0);
      // Only center F0 when drift exceeds 0.85 semitones so natural prosody stays smooth
      if (Math.abs(ratioSemis) >= 0.85) {
        autoCoverSemitones = Math.max(-3.5, Math.min(3.5, ratioSemis * 0.8));
      }
    }
  }

  const effectiveUserPitch = clarityOnly ? 0 : pitchSemitones;
  const safePitch = Math.max(-6, Math.min(6, effectiveUserPitch + autoCoverSemitones));
  const hasCoverEq = Boolean(cloningMode && vocalFingerprint);
  const hasSpectralEnv = Boolean(
    hasCoverEq &&
      vocalFingerprint?.spectralEnvelopeDb &&
      vocalFingerprint.spectralEnvelopeDb.length === VOCAL_FORMANT_BANDS.length
  );
  const needsReshape =
    clarityOnly ||
    Math.abs(safePitch) >= 0.2 ||
    ageGroup === 'child' ||
    ageGroup === 'elder' ||
    hasCoverEq;

  if (!needsReshape) {
    const wavBuf = audioBufferToWavArrayBuffer(inputBuffer);
    return {
      buffer: inputBuffer,
      blobUrl: URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' })),
      duration: Number(inputBuffer.duration.toFixed(3)),
    };
  }

  // Time-preserving pitch shift keeps speech duration & Khmer pronunciation cadence natural at 1.0x
  const pitchShifted =
    Math.abs(safePitch) >= 0.2
      ? pitchShiftAudioBufferTimePreserving(baseCtx, inputBuffer, safePitch)
      : inputBuffer;

  const sr = pitchShifted.sampleRate;
  const outLen = Math.max(Math.floor(sr * 0.1), pitchShifted.length);
  const offline = new OfflineAudioContext(1, outLen, sr);

  const src = offline.createBufferSource();
  src.buffer = pitchShifted;
  src.playbackRate.value = 1.0;

  // 0. Clean 75 Hz sub-rumble highpass to maximize vocal clarity without thinning warmth
  const subHp = offline.createBiquadFilter();
  subHp.type = 'highpass';
  subHp.frequency.value = clarityOnly || hasCoverEq ? 75 : 55;
  subHp.Q.value = 0.707;

  let tailNode: AudioNode = subHp;
  src.connect(subHp);

  if (hasSpectralEnv && vocalFingerprint?.spectralEnvelopeDb) {
    // 10-band voiced spectral formant transfer directly from synthesized output to target Vault timbre
    const srcEnv = extractVocalSpectralEnvelope(pitchShifted);
    const targetEnv = vocalFingerprint.spectralEnvelopeDb;
    const rawDelta = targetEnv.map((t, k) =>
      Math.max(-6.5, Math.min(6.5, (t - (srcEnv[k] ?? 0)) * 0.85))
    );
    const smoothedDelta = rawDelta.map((d, k) => {
      const left = k > 0 ? rawDelta[k - 1] : d;
      const right = k < rawDelta.length - 1 ? rawDelta[k + 1] : d;
      return Math.max(-6.0, Math.min(6.0, left * 0.2 + d * 0.6 + right * 0.2));
    });

    for (let k = 0; k < VOCAL_FORMANT_BANDS.length; k++) {
      if (Math.abs(smoothedDelta[k]) < 0.15) continue;
      const bandEq = offline.createBiquadFilter();
      bandEq.type = 'peaking';
      bandEq.frequency.value = VOCAL_FORMANT_BANDS[k];
      bandEq.Q.value = 1.65;
      bandEq.gain.value = smoothedDelta[k];
      tailNode.connect(bandEq);
      tailNode = bandEq;
    }

    // Subtle consonant crispness at 2850Hz for clear Khmer articulation
    const crispEq = offline.createBiquadFilter();
    crispEq.type = 'peaking';
    crispEq.frequency.value = 2850;
    crispEq.Q.value = 1.0;
    crispEq.gain.value = 0.8;
    tailNode.connect(crispEq);
    tailNode = crispEq;
  } else {
    // 1. Sub/Warmth Lowshelf (~240 Hz)
    const lowEq = offline.createBiquadFilter();
    lowEq.type = 'lowshelf';
    lowEq.frequency.value = 240;
    const ageWarmth = clarityOnly
      ? 0
      : ageGroup === 'elder'
        ? 2.2
        : ageGroup === 'child'
          ? -1.6
          : 0;
    lowEq.gain.value = Math.max(
      -5,
      Math.min(5.5, ageWarmth + (hasCoverEq && vocalFingerprint ? vocalFingerprint.warmthDb * 0.9 : 0))
    );

    // 2. Chest Resonance Peaking (~550 Hz)
    const chestEq = offline.createBiquadFilter();
    chestEq.type = 'peaking';
    chestEq.frequency.value = 550;
    chestEq.Q.value = 1.1;
    chestEq.gain.value = Math.max(
      -4.5,
      Math.min(
        5,
        hasCoverEq && vocalFingerprint?.chestDb !== undefined ? vocalFingerprint.chestDb * 0.9 : 0
      )
    );

    // 3. Vocal Formant / Clarity Peaking (~1850 Hz)
    const clarityEq = offline.createBiquadFilter();
    clarityEq.type = 'peaking';
    clarityEq.frequency.value = 1850;
    clarityEq.Q.value = 1.15;
    clarityEq.gain.value = Math.max(
      -4.5,
      Math.min(
        5.5,
        hasCoverEq && vocalFingerprint?.clarityDb !== undefined
          ? vocalFingerprint.clarityDb * 0.9
          : !clarityOnly && ageGroup === 'child'
            ? 1.5
            : 0
      )
    );

    // 3b. Consonant Crispness / Speech Clarity (~2850 Hz) — neutral when preserving original timbre
    const speechCrispEq = offline.createBiquadFilter();
    speechCrispEq.type = 'peaking';
    speechCrispEq.frequency.value = 2850;
    speechCrispEq.Q.value = 0.95;
    speechCrispEq.gain.value = clarityOnly ? 0 : hasCoverEq ? 0.6 : 0.3;

    // 4. Presence & Air Highshelf (~3200 Hz)
    const highEq = offline.createBiquadFilter();
    highEq.type = 'highshelf';
    highEq.frequency.value = 3200;
    const ageBright = clarityOnly
      ? 0
      : ageGroup === 'child'
        ? 2.2
        : ageGroup === 'elder'
          ? -1.0
          : 0.5;
    const coverHigh =
      hasCoverEq && vocalFingerprint
        ? vocalFingerprint.airDb !== undefined
          ? (vocalFingerprint.presenceDb + vocalFingerprint.airDb) * 0.48
          : vocalFingerprint.presenceDb * 0.82
        : 0;
    highEq.gain.value = Math.max(-5, Math.min(5.5, ageBright + coverHigh));

    tailNode.connect(lowEq);
    lowEq.connect(chestEq);
    chestEq.connect(clarityEq);
    clarityEq.connect(speechCrispEq);
    speechCrispEq.connect(highEq);
    tailNode = highEq;
  }

  // Gentle dynamic compressor to keep cloned timbre rich and prevent clipping
  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -15;
  comp.knee.value = 11;
  comp.ratio.value = 2.0;
  comp.attack.value = 0.005;
  comp.release.value = 0.12;

  tailNode.connect(comp);
  comp.connect(offline.destination);
  src.start(0);

  const rendered = await offline.startRendering();
  const trimmed = trimAudioBufferSilence(baseCtx, rendered);
  const finalBuf =
    clarityOnly || hasCoverEq ? normalizeVoiceBufferClarity(baseCtx, trimmed, 0.165) : trimmed;
  const wavBuf = audioBufferToWavArrayBuffer(finalBuf);
  const blobUrl = URL.createObjectURL(new Blob([wavBuf], { type: 'audio/wav' }));
  return {
    buffer: finalBuf,
    blobUrl,
    duration: Number(finalBuf.duration.toFixed(3)),
  };
}

/**
 * Decodes a user-recorded or uploaded audio Blob/File, trims silence,
 * extracts its acoustic VocalFingerprint, and exports a compact 16kHz WAV slice.
 * When `preserveTimbre` is true, original vocal texture is preserved 100% with clarity enhancement only.
 */
export async function processCustomVoiceBlob(
  audioCtx: BaseAudioContext,
  blob: Blob,
  pitchSemitones = 0,
  ageGroup: 'child' | 'youth' | 'adult' | 'elder' = 'adult',
  preserveTimbre = false
): Promise<{
  buffer: AudioBuffer;
  blobUrl: string;
  duration: number;
  analysisWavBase64: string;
  fingerprint: VocalFingerprint;
}> {
  if (!blob || blob.size === 0) {
    throw new Error('ឯកសារសំឡេងទទេ ឬមិនត្រឹមត្រូវ។');
  }
  const arrBuf = await blob.arrayBuffer();
  const decoded = await audioCtx.decodeAudioData(arrBuf.slice(0));
  const trimmed = trimAudioBufferSilence(audioCtx, decoded);
  const fingerprint = extractVocalFingerprint(trimmed);
  const shaped = await applyRvcVocalShaping(
    audioCtx,
    trimmed,
    preserveTimbre ? 0 : pitchSemitones,
    preserveTimbre ? 'adult' : ageGroup,
    null,
    false,
    preserveTimbre
  );
  // Compact 16kHz mono slice (max 12s) so /api/analyze-voice never hits payload limits on long WAV files
  const analysisEnd = Math.min(trimmed.duration, 12);
  const analysisWavBase64 = await encodeAudioSliceToWavBase64(trimmed, 0, analysisEnd);
  return {
    ...shaped,
    analysisWavBase64,
    fingerprint,
  };
}

/**
 * Computes cue-level playback rate.
 * Plays at 1.0x when audio fits the foreign timing slot, or when keepNormalVoiceSpeed locks 1.0x.
 * When Fit+Tail (exactSyncLock) is enabled without hard 1.0x lock, applies gentle max 1.18x alignment
 * so Khmer voice walks in step with foreign dialogue without cutting words or sounding rushed.
 */
export function computeCueSyncRate(
  cue: Pick<SubtitleCue, 'start' | 'end' | 'audioDuration'>,
  exactSyncLock: boolean,
  keepNormalVoiceSpeed = true
): number {
  if (!exactSyncLock || !cue.audioDuration || cue.audioDuration <= 0) {
    return 1.0;
  }
  const slotDur = Math.max(0.25, cue.end - cue.start);
  // Pre-fitted clips already sit within ~4% of slotDur and play at exact 1.0x.
  // For older/unfitted clips that overflow their slot, gently align so they stay synced.
  if (cue.audioDuration <= slotDur + 0.06) return 1.0;
  if (keepNormalVoiceSpeed && cue.audioDuration <= slotDur + 0.14) return 1.0;
  const maxRate = keepNormalVoiceSpeed ? 1.26 : 1.38;
  const ratio = cue.audioDuration / slotDur;
  return Number(Math.min(maxRate, Math.max(1.0, ratio)).toFixed(3));
}

/**
 * Guarantees strictly chronological, zero-overlap subtitle timing windows (`next.start >= prev.end + 0.06`).
 */
export function enforceNonOverlappingCueWindows(cues: SubtitleCue[]): SubtitleCue[] {
  if (cues.length <= 1) return cues;
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const out: SubtitleCue[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = { ...sorted[i] };
    if (i > 0) {
      const prev = out[i - 1];
      const minStart = Number((prev.end + 0.06).toFixed(2));
      if (curr.start < minStart) {
        const origDur = Math.max(0.45, curr.end - curr.start);
        curr.start = minStart;
        curr.end = Number((curr.start + origDur).toFixed(2));
      }
    }
    if (curr.end <= curr.start + 0.3) {
      curr.end = Number((curr.start + 0.45).toFixed(2));
    }
    out.push(curr);
  }
  return out;
}

/**
 * Scans the original foreign AudioBuffer RMS energy envelope (20ms frames) and snaps
 * each cue's start/end to the exact foreign voice onset & offset, ensuring zero overlap
 * between characters.
 */
export function snapCuesToSpeechEnvelope(
  rawCues: SubtitleCue[],
  sourceAudio: AudioBuffer
): SubtitleCue[] {
  if (rawCues.length === 0) return rawCues;

  const sorted = [...rawCues].sort((a, b) => a.start - b.start);
  const sr = sourceAudio.sampleRate;
  const channel = sourceAudio.getChannelData(0);
  const frameLen = Math.max(1, Math.floor(sr * 0.02)); // 20ms frame
  const totalFrames = Math.floor(channel.length / frameLen);
  const frameSec = frameLen / sr;

  if (totalFrames === 0) return sorted;

  // Compute RMS energy per 20ms frame
  const rms = new Float32Array(totalFrames);
  let maxRms = 0;
  for (let f = 0; f < totalFrames; f++) {
    let sum = 0;
    const base = f * frameLen;
    for (let i = 0; i < frameLen; i++) {
      const v = channel[base + i];
      sum += v * v;
    }
    const val = Math.sqrt(sum / frameLen);
    rms[f] = val;
    if (val > maxRms) maxRms = val;
  }

  // Adaptive speech threshold (above background noise floor)
  const sortedRms = Array.from(rms).sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.15)] || 0;
  const speechThresh = Math.max(0.008, noiseFloor * 2.2, maxRms * 0.06);

  const snapped = sorted.map((cue) => ({ ...cue }));

  for (let i = 0; i < snapped.length; i++) {
    const cue = snapped[i];
    const prevEnd = i > 0 ? snapped[i - 1].end + 0.02 : 0;
    const nextStart = i < snapped.length - 1 ? snapped[i + 1].start : sourceAudio.duration;

    // Estimate local pre-speech floor around cue.start so music/ambience doesn't pull speech early
    const localMinF = Math.max(0, Math.floor(Math.max(prevEnd, cue.start - 0.5) / frameSec));
    const localMaxF = Math.min(totalFrames - 1, Math.floor(Math.min(cue.end, cue.start + 0.35) / frameSec));
    let localFloor = speechThresh;
    for (let f = localMinF; f <= localMaxF; f++) {
      if (rms[f] < localFloor) localFloor = rms[f];
    }
    const onsetThresh = Math.max(speechThresh, localFloor * 1.9, maxRms * 0.055);
    const fCueStart = Math.max(0, Math.min(totalFrames - 1, Math.floor(cue.start / frameSec)));

    if (rms[fCueStart] < onsetThresh) {
      // Cue starts in silence/breath before the actor actually speaks -> snap FORWARD onto real voice onset
      const fwdMaxF = Math.min(totalFrames - 1, Math.floor(Math.min(cue.end - 0.15, cue.start + 0.55) / frameSec));
      for (let f = fCueStart; f <= fwdMaxF; f++) {
        if (rms[f] >= onsetThresh && (f + 1 >= totalFrames || rms[f + 1] >= onsetThresh * 0.72)) {
          cue.start = Number(Math.max(prevEnd, f * frameSec).toFixed(2));
          break;
        }
      }
    } else {
      // Only snap slightly earlier (max -0.10s) if there is a clear quiet-to-loud rising speech edge
      const backMinF = Math.max(0, Math.floor(Math.max(prevEnd, cue.start - 0.10) / frameSec));
      for (let f = fCueStart; f > backMinF; f--) {
        if (rms[f - 1] < onsetThresh * 0.65 && rms[f] >= onsetThresh) {
          cue.start = Number(Math.max(prevEnd, f * frameSec).toFixed(2));
          break;
        }
      }
    }

    // 2. Snap End within [-0.25s, +0.35s] of AI end (never overlapping next speaker)
    const endSearchMin = Math.max(cue.start + 0.25, cue.end - 0.25);
    const endSearchMax = Math.min(nextStart - 0.02, cue.end + 0.35);
    const fEndMin = Math.max(0, Math.floor(endSearchMin / frameSec));
    const fEndMax = Math.min(totalFrames - 1, Math.floor(endSearchMax / frameSec));

    for (let f = fEndMax; f >= fEndMin; f--) {
      if (rms[f] >= onsetThresh) {
        cue.end = Number(Math.min(nextStart - 0.02, (f + 1) * frameSec).toFixed(2));
        break;
      }
    }

    // Guarantee strict non-overlapping ordering
    if (cue.start < prevEnd) cue.start = Number(prevEnd.toFixed(2));
    if (cue.end <= cue.start + 0.25) cue.end = Number((cue.start + 0.35).toFixed(2));
    if (i < snapped.length - 1 && cue.end > snapped[i + 1].start - 0.02) {
      cue.end = Number(Math.max(cue.start + 0.25, snapped[i + 1].start - 0.02).toFixed(2));
    }
  }

  return snapped;
}

export interface SpeechAudioSlice {
  start: number;
  end: number;
}

/**
 * Splits `[startSec, endSec]` into compact (~18s-26s) speech-aware slices by
 * scanning 25ms RMS energy, skipping dead silence gaps (>2.2s), and placing
 * cut points exclusively at quiet speech pauses so Mandarin sentences stay intact.
 */
export function splitAudioRangeBySpeechGaps(
  sourceAudio: AudioBuffer,
  startSec: number,
  endSec: number,
  options?: {
    targetChunkSec?: number;
    minChunkSec?: number;
    maxChunkSec?: number;
  }
): SpeechAudioSlice[] {
  const safeStart = Math.max(0, startSec);
  const safeEnd = Math.min(sourceAudio.duration, Math.max(safeStart, endSec));
  const totalDur = safeEnd - safeStart;
  if (totalDur <= 0.25) return [];

  const targetSec = options?.targetChunkSec ?? 22;
  const minSec = options?.minChunkSec ?? 12;
  const maxSec = options?.maxChunkSec ?? 27;

  if (totalDur <= maxSec) {
    return [{ start: Number(safeStart.toFixed(2)), end: Number(safeEnd.toFixed(2)) }];
  }

  const sr = sourceAudio.sampleRate;
  const channel = sourceAudio.getChannelData(0);
  const frameSec = 0.025; // 25ms frame
  const frameLen = Math.max(1, Math.floor(sr * frameSec));
  const fStart = Math.max(0, Math.floor(safeStart / frameSec));
  const fEnd = Math.min(Math.floor(channel.length / frameLen), Math.ceil(safeEnd / frameSec));
  const count = fEnd - fStart;

  if (count <= 0) {
    return [{ start: Number(safeStart.toFixed(2)), end: Number(safeEnd.toFixed(2)) }];
  }

  const rms = new Float32Array(count);
  let maxRms = 0;
  for (let i = 0; i < count; i++) {
    const base = (fStart + i) * frameLen;
    let sum = 0;
    for (let j = 0; j < frameLen; j++) {
      const v = channel[base + j];
      sum += v * v;
    }
    const val = Math.sqrt(sum / frameLen);
    rms[i] = val;
    if (val > maxRms) maxRms = val;
  }

  if (maxRms < 0.0035) {
    return [];
  }

  const sortedRms = Float32Array.from(rms).sort();
  const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.15)] || 0;
  const speechThresh = Math.max(0.005, noiseFloor * 1.9, maxRms * 0.042);

  // Merge active speech islands separated by < 2.2s pauses so long pure-silence gaps are skipped
  const padFrames = Math.ceil(0.35 / frameSec);
  const maxGapBridge = Math.ceil(2.2 / frameSec);
  const activeRegions: Array<{ fFrom: number; fTo: number }> = [];

  let i = 0;
  while (i < count) {
    if (rms[i] < speechThresh) {
      i++;
      continue;
    }
    let regionEnd = i;
    let silentRun = 0;
    let scan = i + 1;
    while (scan < count) {
      if (rms[scan] >= speechThresh) {
        regionEnd = scan;
        silentRun = 0;
      } else {
        silentRun++;
        if (silentRun > maxGapBridge) break;
      }
      scan++;
    }
    const paddedFrom = Math.max(0, i - padFrames);
    const paddedTo = Math.min(count, regionEnd + 1 + padFrames);
    const last = activeRegions[activeRegions.length - 1];
    if (last && paddedFrom <= last.fTo + Math.ceil(0.4 / frameSec)) {
      last.fTo = Math.max(last.fTo, paddedTo);
    } else {
      activeRegions.push({ fFrom: paddedFrom, fTo: paddedTo });
    }
    i = scan;
  }

  if (activeRegions.length === 0) {
    return [];
  }

  const slices: SpeechAudioSlice[] = [];
  const minFrames = Math.max(1, Math.round(minSec / frameSec));
  const targetFrames = Math.max(minFrames + 1, Math.round(targetSec / frameSec));
  const maxFrames = Math.max(targetFrames + 1, Math.round(maxSec / frameSec));
  const smoothWin = 4; // +/- 4 frames (~225ms pause valley window)

  for (const reg of activeRegions) {
    let cursor = reg.fFrom;
    while (cursor < reg.fTo) {
      const remaining = reg.fTo - cursor;
      if (remaining <= maxFrames) {
        const s = Math.max(safeStart, (fStart + cursor) * frameSec);
        const e = Math.min(safeEnd, (fStart + reg.fTo) * frameSec);
        if (e - s >= 0.45) {
          slices.push({ start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) });
        }
        break;
      }

      const searchFrom = cursor + minFrames;
      const searchTo = Math.min(reg.fTo - 1, cursor + maxFrames);
      const idealFrame = cursor + targetFrames;

      let bestCut = Math.min(searchTo, idealFrame);
      let bestScore = Infinity;

      for (let f = searchFrom; f <= searchTo; f++) {
        let winEnergy = 0;
        let winCount = 0;
        const wLo = Math.max(0, f - smoothWin);
        const wHi = Math.min(count - 1, f + smoothWin);
        for (let w = wLo; w <= wHi; w++) {
          winEnergy += rms[w];
          winCount++;
        }
        const avgRms = winEnergy / Math.max(1, winCount);
        const distPenalty = Math.abs(f - idealFrame) * 0.00008;
        const score = avgRms + distPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestCut = f;
        }
      }

      // Advance cursor slightly behind cut (0.15s overlap cushion eliminated by non-overlap lock)
      const s = Math.max(safeStart, (fStart + cursor) * frameSec);
      const e = Math.min(safeEnd, (fStart + bestCut) * frameSec);
      if (e - s >= 0.45) {
        slices.push({ start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) });
      }
      cursor = Math.max(cursor + 1, bestCut);
    }
  }

  return slices;
}

/**
 * Checks whether an AudioBuffer window [startSec, endSec] contains meaningful vocal RMS energy.
 */
export function cueWindowHasVoiceEnergy(
  sourceAudio: AudioBuffer,
  startSec: number,
  endSec: number
): boolean {
  const sr = sourceAudio.sampleRate;
  const data = sourceAudio.getChannelData(0);
  const sIdx = Math.max(0, Math.floor(startSec * sr));
  const eIdx = Math.min(data.length, Math.ceil(endSec * sr));
  if (eIdx <= sIdx) return false;
  const step = Math.max(1, Math.floor((eIdx - sIdx) / 1600));
  let peak = 0;
  for (let i = sIdx; i < eIdx; i += step) {
    const v = Math.abs(data[i]);
    if (v > peak) peak = v;
    if (peak >= 0.0045) return true;
  }
  return false;
}

export function downloadTextFile(filename: string, text: string): void {
  const blob = new Blob(['\uFEFF' + text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * Renders all Khmer AI voices into one mixed WAV locked to each cue's exact [start, end]
 * window, applying silence-trimmed audio, syncOffsetMs, speed-fit, and clean end fade-out.
 */
export async function renderMixedDubWav(
  readyCues: SubtitleCue[],
  totalDuration: number,
  exactSyncLock = true,
  syncOffsetMs = 0,
  keepNormalVoiceSpeed = true,
  characters: Character[] = []
): Promise<Blob> {
  const sampleRate = 48000;
  const sorted = [...readyCues]
    .filter((c) => Boolean(c.audioUrl))
    .sort((a, b) => a.start - b.start);

  const hasVoiceEffects = sorted.some(
    (c) => resolveCueVoiceEffect(c, characters) !== 'none'
  );
  const voiceEffectMod = hasVoiceEffects ? await import('./voiceEffects') : null;

  const maxCueTail = sorted.reduce((acc, c) => {
    const dur = c.audioDuration && c.audioDuration > 0 ? c.audioDuration : Math.max(1, c.end - c.start);
    return Math.max(acc, c.start + dur + (hasVoiceEffects ? 1.5 : 0.25));
  }, totalDuration);
  const length = Math.max(sampleRate, Math.ceil(Math.max(totalDuration, maxCueTail) * sampleRate));
  const offline = new OfflineAudioContext(1, length, sampleRate);
  const offsetSec = syncOffsetMs / 1000;

  let prevNaturalEnd = 0;
  let prevGain: GainNode | null = null;

  for (let i = 0; i < sorted.length; i++) {
    const cue = sorted[i];
    if (!cue.audioUrl) continue;
    try {
      const resp = await fetch(cue.audioUrl);
      if (!resp.ok) continue;
      const arrBuf = await resp.arrayBuffer();
      const rawBuf = await offline.decodeAudioData(arrBuf);
      const trimmedBuf = trimAudioBufferSilence(offline, rawBuf);
      const effectId = resolveCueVoiceEffect(cue, characters);
      const finalBuf =
        effectId !== 'none' && voiceEffectMod
          ? await voiceEffectMod.applyVoiceChangerToBuffer(offline, trimmedBuf, effectId)
          : trimmedBuf;

      const rate = computeCueSyncRate(
        { ...cue, audioDuration: finalBuf.duration },
        exactSyncLock,
        keepNormalVoiceSpeed
      );

      const nominalStart = Math.max(0, cue.start + offsetSec);
      const startTime =
        prevNaturalEnd > nominalStart
          ? Math.min(prevNaturalEnd + 0.015, nominalStart + 0.25)
          : nominalStart;
      const naturalDur = finalBuf.duration / rate;

      // If previous cue tail still overlaps this cue's entry, gently fade out its tail instead of pushing all later lines out of sync
      if (prevGain && prevNaturalEnd > startTime) {
        const fadeOutAt = Math.max(0, startTime - 0.01);
        prevGain.gain.cancelScheduledValues(fadeOutAt);
        prevGain.gain.setValueAtTime(1, fadeOutAt);
        prevGain.gain.linearRampToValueAtTime(0, startTime + 0.025);
      }

      const src = offline.createBufferSource();
      src.buffer = finalBuf;
      src.playbackRate.value = rate;

      const gain = offline.createGain();
      gain.gain.setValueAtTime(1, startTime);
      if (naturalDur > 0.03) {
        gain.gain.setValueAtTime(1, startTime + Math.max(0, naturalDur - 0.015));
        gain.gain.linearRampToValueAtTime(0, startTime + naturalDur);
      }

      src.connect(gain);
      gain.connect(offline.destination);
      src.start(startTime, 0);
      prevNaturalEnd = startTime + naturalDur;
      prevGain = gain;
    } catch {
      // Skip unreadable/revoked cue audio cleanly without crashing full video export
    }
  }

  const rendered = await offline.startRendering();
  const wavBuffer = audioBufferToWavArrayBuffer(rendered);
  return new Blob([wavBuffer], { type: 'audio/wav' });
}
