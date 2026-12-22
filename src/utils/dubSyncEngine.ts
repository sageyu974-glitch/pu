import { resolveCueVoiceEffect, type Character, type SubtitleCue } from '../types/studio';
import { computeCueSyncRate, trimAudioBufferSilence } from './audioUtils';
import { applyVoiceChangerToBuffer } from './voiceEffects';

interface ActiveNodeHandle {
  cueId: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  endTimelineSec: number;
  onCancelWait?: () => void;
}

/**
 * Sample-accurate Web Audio API dubbing scheduler.
 * Keeps Khmer voices smooth with zero mid-word cutoffs and optional normal-speed voice lock
 * even when video/subtitle walk speed increases. Also applies non-destructive Voice Changer effects.
 */
export class DubSyncEngine {
  private ctx: AudioContext | null = null;
  private rawBufferCache = new Map<string, AudioBuffer>();
  private bufferCache = new Map<string, AudioBuffer>();
  private pendingLoads = new Map<string, Promise<AudioBuffer | null>>();
  private characters: Character[] = [];
  private activeHandle: ActiveNodeHandle | null = null;
  private lastCompletedCueId: string | null = null;
  private completedCueIds = new Set<string>();
  private lastTimelineSec: number | null = null;
  private recordDest: MediaStreamAudioDestinationNode | null = null;

  public setCharacters(characters: Character[]): void {
    this.characters = characters;
  }

  private getCacheKey(cue: SubtitleCue, characters?: Character[]): string {
    const eff = resolveCueVoiceEffect(cue, characters || this.characters);
    return `${cue.id}::${cue.audioUrl || ''}::${eff}`;
  }

  private getRawKey(cue: SubtitleCue): string {
    return `${cue.id}::${cue.audioUrl || ''}`;
  }

  public ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public getRecordingStream(): MediaStream {
    const ctx = this.ensureContext();
    if (!this.recordDest || this.recordDest.context !== ctx) {
      this.recordDest = ctx.createMediaStreamDestination();
      if (this.activeHandle) {
        try {
          this.activeHandle.gain.connect(this.recordDest);
        } catch {
          // ignore
        }
      }
    }
    return this.recordDest.stream;
  }

  public stopRecordingTap(): void {
    if (this.recordDest && this.activeHandle) {
      try {
        this.activeHandle.gain.disconnect(this.recordDest);
      } catch {
        // ignore
      }
    }
    this.recordDest = null;
  }

  public setCachedBuffer(cueId: string, buffer: AudioBuffer): void {
    for (const k of this.rawBufferCache.keys()) {
      if (k.startsWith(`${cueId}::`)) this.rawBufferCache.delete(k);
    }
    for (const k of this.bufferCache.keys()) {
      if (k.startsWith(`${cueId}::`)) this.bufferCache.delete(k);
    }
    this.rawBufferCache.set(`${cueId}::__direct__`, buffer);
    this.bufferCache.set(`${cueId}::__direct__::none`, buffer);
  }

  public clearBuffer(cueId: string): void {
    for (const k of this.rawBufferCache.keys()) {
      if (k.startsWith(`${cueId}::`)) this.rawBufferCache.delete(k);
    }
    for (const k of this.bufferCache.keys()) {
      if (k.startsWith(`${cueId}::`)) this.bufferCache.delete(k);
    }
    this.completedCueIds.delete(cueId);
    if (this.activeHandle?.cueId === cueId) {
      this.stopActive();
    }
  }

  public clearCompletedForCue(cueId: string): void {
    this.completedCueIds.delete(cueId);
    if (this.lastCompletedCueId === cueId) {
      this.lastCompletedCueId = null;
    }
    if (this.activeHandle?.cueId === cueId) {
      this.stopActive();
    }
  }

  public async ensureRawBufferForCue(cue: SubtitleCue): Promise<AudioBuffer | null> {
    if (!cue.audioUrl) return null;
    const ctx = this.ensureContext();
    const rawKey = this.getRawKey(cue);
    const cachedRaw = this.rawBufferCache.get(rawKey);
    if (cachedRaw) return cachedRaw;
    try {
      const resp = await fetch(cue.audioUrl);
      const arrBuf = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrBuf);
      const trimmed = trimAudioBufferSilence(ctx, decoded);
      this.rawBufferCache.set(rawKey, trimmed);
      return trimmed;
    } catch {
      return null;
    }
  }

  public async ensureBufferForCue(
    cue: SubtitleCue,
    characters?: Character[]
  ): Promise<AudioBuffer | null> {
    if (!cue.audioUrl) return null;
    const chars = characters || this.characters;
    const effectId = resolveCueVoiceEffect(cue, chars);
    const key = this.getCacheKey(cue, chars);
    const cached = this.bufferCache.get(key);
    if (cached) return cached;

    const inflight = this.pendingLoads.get(key);
    if (inflight) return inflight;

    const task = (async (): Promise<AudioBuffer | null> => {
      try {
        const ctx = this.ensureContext();
        const rawBuf = await this.ensureRawBufferForCue(cue);
        if (!rawBuf) return null;

        const finalBuf =
          effectId !== 'none'
            ? await applyVoiceChangerToBuffer(ctx, rawBuf, effectId)
            : rawBuf;

        this.bufferCache.set(key, finalBuf);
        return finalBuf;
      } catch {
        return null;
      } finally {
        this.pendingLoads.delete(key);
      }
    })();

    this.pendingLoads.set(key, task);
    return task;
  }

  public stopActive(): void {
    this.lastCompletedCueId = null;
    this.completedCueIds.clear();
    this.lastTimelineSec = null;
    if (!this.activeHandle) return;
    const { source, gain, onCancelWait } = this.activeHandle;
    this.activeHandle = null;
    try {
      const ctx = this.ctx;
      if (ctx) {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, now + 0.015);
        source.stop(now + 0.02);
      } else {
        source.stop();
      }
    } catch {
      // Ignore already stopped source
    }
    if (onCancelWait) onCancelWait();
  }

  public getActiveCueId(): string | null {
    return this.activeHandle?.cueId && this.activeHandle.cueId !== '__oneshot__'
      ? this.activeHandle.cueId
      : null;
  }

  /**
   * Synchronizes dub audio playback to the master timeline clock `timelineSec`.
   * Strictly non-overlapping: lets each cue finish every word smoothly,
   * never skips or cuts off the next cue's beginning, and respects foreign timing.
   */
  public syncToTimeline({
    timelineSec,
    cues,
    characters,
    globalRate,
    exactSyncLock,
    syncOffsetMs,
    keepNormalVoiceSpeed = true,
  }: {
    timelineSec: number;
    cues: SubtitleCue[];
    characters?: Character[];
    globalRate: number;
    exactSyncLock: boolean;
    syncOffsetMs: number;
    keepNormalVoiceSpeed?: boolean;
  }): void {
    if (characters) this.characters = characters;
    const chars = characters || this.characters;
    const offsetSec = syncOffsetMs / 1000;
    const sorted = [...cues]
      .filter((c) => Boolean(c.audioUrl))
      .sort((a, b) => a.start - b.start);

    // If user scrubbed backwards, clear completed state for cues ahead of new playhead
    if (this.lastTimelineSec !== null && timelineSec < this.lastTimelineSec - 0.15) {
      for (const c of sorted) {
        if (Math.max(0, c.start + offsetSec) >= timelineSec - 0.1) {
          this.completedCueIds.delete(c.id);
        }
      }
      this.lastCompletedCueId = null;
    }

    let targetCue: SubtitleCue | null = null;
    let targetCueStart = 0;

    const prevTimelineSec = this.lastTimelineSec;
    this.lastTimelineSec = timelineSec;

    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      if (this.completedCueIds.has(c.id)) continue;

      const s = Math.max(0, c.start + offsetSec);
      const rawEnd = Math.max(s + 0.15, c.end + offsetSec);
      const cachedBuf = this.bufferCache.get(this.getCacheKey(c, chars));
      const dur = cachedBuf?.duration ?? c.audioDuration ?? rawEnd - s;
      const cueRate = computeCueSyncRate(
        { ...c, audioDuration: dur },
        exactSyncLock,
        keepNormalVoiceSpeed
      );
      const voiceRate = keepNormalVoiceSpeed ? cueRate : cueRate * globalRate;
      const naturalEnd = s + dur / Math.max(0.5, voiceRate);
      const effectiveEnd = Math.max(rawEnd, naturalEnd);

      // Allow triggering a cue even if previous cue pushed slightly past its start, as long as playhead is within its active/tail window
      if (timelineSec >= s && timelineSec <= effectiveEnd + 0.35) {
        targetCue = c;
        targetCueStart = s;
        break;
      }
    }

    if (!targetCue) {
      this.lastCompletedCueId = null;
      return;
    }

    // Already speaking smoothly on this cue
    if (this.activeHandle && this.activeHandle.cueId === targetCue.id) {
      return;
    }

    // If we already finished this cue cleanly, don't re-trigger it
    if (this.lastCompletedCueId === targetCue.id || this.completedCueIds.has(targetCue.id)) {
      return;
    }

    // Never cut off an active speaking cue mid-word: let it finish smoothly before starting the next subtitle
    if (this.activeHandle && this.activeHandle.cueId !== '__oneshot__') {
      return;
    }

    const buffer = this.bufferCache.get(this.getCacheKey(targetCue, chars));
    if (!buffer) {
      void this.ensureBufferForCue(targetCue, chars);
      return;
    }

    const ctx = this.ensureContext();
    const cueRate = computeCueSyncRate(
      { ...targetCue, audioDuration: buffer.duration },
      exactSyncLock,
      keepNormalVoiceSpeed
    );
    const effectiveRate = keepNormalVoiceSpeed ? cueRate : cueRate * globalRate;

    const elapsedTimeline = Math.max(0, timelineSec - targetCueStart);
    const justEnteredCue =
      prevTimelineSec === null ||
      prevTimelineSec < targetCueStart + 0.12 ||
      elapsedTimeline <= 0.85 ||
      !this.completedCueIds.has(targetCue.id);
    const bufferOffset = justEnteredCue ? 0 : elapsedTimeline * effectiveRate;

    if (bufferOffset >= buffer.duration - 0.03) {
      this.lastCompletedCueId = targetCue.id;
      this.completedCueIds.add(targetCue.id);
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = effectiveRate;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(1, now);

    source.connect(gain);
    gain.connect(ctx.destination);
    if (this.recordDest && this.recordDest.context === ctx) {
      gain.connect(this.recordDest);
    }

    const cueIdForEnd = targetCue.id;
    source.onended = () => {
      if (this.activeHandle?.source === source) {
        this.activeHandle = null;
        this.lastCompletedCueId = cueIdForEnd;
        this.completedCueIds.add(cueIdForEnd);
      }
    };

    source.start(now, bufferOffset);

    this.activeHandle = {
      cueId: targetCue.id,
      source,
      gain,
      endTimelineSec: targetCueStart + (buffer.duration - bufferOffset) / effectiveRate,
    };

    // Lookahead pre-decode next 2 cues so sequential transitions start cleanly with zero hesitation
    const activeIdx = sorted.findIndex((c) => c.id === targetCue!.id);
    if (activeIdx >= 0) {
      for (let k = 1; k <= 2; k++) {
        const upcoming = sorted[activeIdx + k];
        if (upcoming?.audioUrl && !this.bufferCache.has(this.getCacheKey(upcoming, chars))) {
          void this.ensureBufferForCue(upcoming, chars);
        }
      }
    }
  }

  public prewarmCues(
    cues: SubtitleCue[],
    fromTimeSec = 0,
    syncOffsetMs = 0,
    characters?: Character[]
  ): void {
    const chars = characters || this.characters;
    const offsetSec = syncOffsetMs / 1000;
    const upcoming = [...cues]
      .filter((c) => Boolean(c.audioUrl) && Math.max(0, c.end + offsetSec) >= fromTimeSec - 0.5)
      .sort((a, b) => a.start - b.start)
      .slice(0, 8);
    for (const c of upcoming) {
      if (!this.bufferCache.has(this.getCacheKey(c, chars))) {
        void this.ensureBufferForCue(c, chars);
      }
    }
  }

  public async ensureResumedContext(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    return ctx;
  }

  public async playOneShotBuffer(buffer: AudioBuffer, rate = 1.0): Promise<void> {
    this.stopActive();
    const ctx = await this.ensureResumedContext();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    source.connect(gain);
    gain.connect(ctx.destination);
    if (this.recordDest && this.recordDest.context === ctx) {
      gain.connect(this.recordDest);
    }
    source.onended = () => {
      if (this.activeHandle?.source === source) {
        this.activeHandle = null;
      }
    };
    this.activeHandle = {
      cueId: '__oneshot__',
      source,
      gain,
      endTimelineSec: Number.MAX_SAFE_INTEGER,
    };
    source.start(ctx.currentTime, 0);
  }

  public async playBufferAndWait(buffer: AudioBuffer, rate = 1.0): Promise<void> {
    this.stopActive();
    const ctx = await this.ensureResumedContext();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      if (this.recordDest && this.recordDest.context === ctx) {
        gain.connect(this.recordDest);
      }
      source.onended = () => {
        if (this.activeHandle?.source === source) {
          this.activeHandle = null;
        }
        finish();
      };
      this.activeHandle = {
        cueId: '__oneshot__',
        source,
        gain,
        endTimelineSec: Number.MAX_SAFE_INTEGER,
        onCancelWait: finish,
      };
      source.start(ctx.currentTime, 0);
    });
  }
}
