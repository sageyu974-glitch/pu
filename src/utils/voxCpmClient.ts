export interface VoxMirrorParamSpec {
  parameter_name?: string;
  parameter_has_default?: boolean;
  parameter_default?: unknown;
  type?: { description?: string; type?: string };
}

function clampByDescription(spec: VoxMirrorParamSpec, desired: number): number {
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

export interface VoxMirrorDescriptor {
  baseUrl: string;
  queueSize: number;
  tier: number;
  isZeroGpu?: boolean;
  cloneEndpoint: string | null;
  cloneParams: VoxMirrorParamSpec[];
}

export interface VoxMirrorPlan {
  preferServer: boolean;
  serverZeroGpuQuotaExhausted?: boolean;
  mirrors: VoxMirrorDescriptor[];
}

interface GradioFileData {
  path: string;
  url: string;
  orig_name: string;
  mime_type: string;
  is_stream: boolean;
  meta: { _type: string };
}

const DEFAULT_GENERATE_9_PARAMS: VoxMirrorParamSpec[] = [
  { parameter_name: 'text_input', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'control_instruction', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'reference_wav_path_input', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'use_prompt_text', parameter_has_default: true, parameter_default: true },
  { parameter_name: 'prompt_text_input', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'cfg_value_input', parameter_has_default: true, parameter_default: 2 },
  { parameter_name: 'do_normalize', parameter_has_default: true, parameter_default: true },
  { parameter_name: 'denoise', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'seed', parameter_has_default: false, parameter_default: null },
];

const MEANLEAF_KHMER_PARAMS: VoxMirrorParamSpec[] = [
  { parameter_name: 'text', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'style', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'reference_audio', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'use_random_voice', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'prompt', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'cfg_value', parameter_has_default: true, parameter_default: 2 },
  { parameter_name: 'normalize', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'denoise', parameter_has_default: true, parameter_default: false },
];

const BUKUCCC_PARAMS: VoxMirrorParamSpec[] = [
  { parameter_name: 'text', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'control_instruction', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'ref_wav', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'use_prompt_text', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'prompt_text_value', parameter_has_default: false, parameter_default: null },
  { parameter_name: 'cfg_value', parameter_has_default: true, parameter_default: 2 },
  { parameter_name: 'do_normalize', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'denoise', parameter_has_default: true, parameter_default: false },
  { parameter_name: 'dit_steps', parameter_has_default: true, parameter_default: 8 },
];

const DEFAULT_GENERATE_8_PARAMS = DEFAULT_GENERATE_9_PARAMS.slice(0, 8);

const BUILTIN_FALLBACK_MIRRORS: VoxMirrorDescriptor[] = [
  {
    baseUrl: 'https://oneclick-org-voxcpm2-b.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  {
    baseUrl: 'https://oneclick-org-voxcpm2-a.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  {
    baseUrl: 'https://yunaisbusy-voxcpm2-9.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  {
    baseUrl: 'https://yunaisbusy-voxcpm2-8.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  {
    baseUrl: 'https://awints001-voxcpm2-a.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  {
    baseUrl: 'https://awints001-voxcpm2-b.hf.space',
    queueSize: 0,
    tier: 1,
    isZeroGpu: true,
    cloneEndpoint: 'generate',
    cloneParams: DEFAULT_GENERATE_9_PARAMS,
  },
  // Verified non-ZeroGPU CPU backups (NO ZeroGPU quota limit — ~45-55s per line)
  {
    baseUrl: 'https://bukuccc-voxcpm2-demo.hf.space',
    queueSize: 0,
    tier: 3,
    isZeroGpu: false,
    cloneEndpoint: 'generate',
    cloneParams: BUKUCCC_PARAMS,
  },
  {
    baseUrl: 'https://meanleap-tts-khmer-voxcpm2.hf.space',
    queueSize: 0,
    tier: 3,
    isZeroGpu: false,
    cloneEndpoint: 'generate',
    cloneParams: MEANLEAF_KHMER_PARAMS,
  },
];

const BLOCKED_BROWSER_MIRRORS = new Set<string>([
  'https://karikatura13-my-voxcpm2-voice.hf.space',
  'https://jacki1e-voxcpm-demo.hf.space',
  'https://edisonblack-voxcpm-demo.hf.space',
  'https://hiii2121-voxcpm2-simple.hf.space',
  'https://inmean-voxcpm2-demo.hf.space',
]);

let cachedPlan: { data: VoxMirrorPlan; fetchedAt: number } | null = null;
const browserUploadCache = new Map<string, { fileData: GradioFileData; cachedAt: number }>();
const browserMirrorCooldownUntil = new Map<string, number>();
const browserMirrorLatencyMs = new Map<string, number>();
const browserMirrorLastPickedAt = new Map<string, number>();
const browserMirrorInFlight = new Map<string, number>();
const browserSynthCache = new Map<string, { audioBase64: string; mimeType: string; cachedAt: number }>();
let browserZeroGpuQuotaUntil = 0;

// High-speed 4-lane parallel worker pool spread across DISTINCT mirrors (no double-queuing!)
const MAX_BROWSER_VOX_CONCURRENCY = 4;
let activeBrowserVoxSlots = 0;
const browserWaitQueue: Array<() => void> = [];

async function withBrowserVoxSlot<T>(task: () => Promise<T>, shouldAbort?: () => boolean): Promise<T> {
  if (shouldAbort?.()) {
    throw new Error('បានបញ្ឈប់ការបង្កើតសំឡេង។');
  }
  if (activeBrowserVoxSlots >= MAX_BROWSER_VOX_CONCURRENCY) {
    await new Promise<void>((resolve) => browserWaitQueue.push(resolve));
  }
  if (shouldAbort?.()) {
    const next = browserWaitQueue.shift();
    if (next) next();
    throw new Error('បានបញ្ឈប់ការបង្កើតសំឡេង។');
  }
  activeBrowserVoxSlots += 1;
  try {
    return await task();
  } finally {
    activeBrowserVoxSlots = Math.max(0, activeBrowserVoxSlots - 1);
    const next = browserWaitQueue.shift();
    if (next) next();
  }
}

function recordMirrorLatency(baseUrl: string, ms: number) {
  const clamped = Math.max(400, Math.min(90_000, ms));
  const prev = browserMirrorLatencyMs.get(baseUrl);
  browserMirrorLatencyMs.set(baseUrl, prev === undefined ? clamped : Math.round(prev * 0.55 + clamped * 0.45));
}

function getMirrorIsZeroGpu(mirror: VoxMirrorDescriptor): boolean {
  if (typeof mirror.isZeroGpu === 'boolean') return mirror.isZeroGpu;
  return mirror.tier < 3;
}

export async function fetchVoxCpmMirrorPlan(forceRefresh = false): Promise<VoxMirrorPlan> {
  const now = Date.now();
  if (!forceRefresh && cachedPlan && now - cachedPlan.fetchedAt < 4 * 60_000) {
    return cachedPlan.data;
  }
  try {
    const res = await fetch('/api/voxcpm2/mirrors', {
      method: 'GET',
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json = (await res.json()) as VoxMirrorPlan;
      if (Array.isArray(json.mirrors) && json.mirrors.length > 0) {
        cachedPlan = { data: json, fetchedAt: now };
        return json;
      }
    }
  } catch {
    // Use built-in fast mirrors cleanly
  }
  const fallbackPlan: VoxMirrorPlan = {
    preferServer: false,
    mirrors: BUILTIN_FALLBACK_MIRRORS,
  };
  cachedPlan = { data: fallbackPlan, fetchedAt: now };
  return fallbackPlan;
}

function base64ToWavBlob(b64: string): Blob {
  const clean = b64.replace(/^data:audio\/[^;]+;base64,/i, '').trim();
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function buildMirrorPayload(
  mirror: VoxMirrorDescriptor,
  args: {
    text: string;
    cleanControl: string;
    refFileData: GradioFileData;
    usePrompt: boolean;
    resolvedPromptText: string;
    safeCfg: number;
    doNormalize: boolean;
    denoise: boolean;
  }
): unknown[] {
  return mirror.cloneParams.map((p) => {
    const name = (p.parameter_name || '').toLowerCase();
    if (name === 'text' || name === 'text_input' || name === 'target_text') return args.text;
    if (name === 'control' || name === 'control_instruction' || name === 'style') {
      return args.cleanControl;
    }
    if (name === 'mode') return 'Zero-shot';
    if (name === 'use_random_voice') return false;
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
    if (name === 'use_prompt_text') return args.usePrompt;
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
      return clampByDescription(p, args.safeCfg);
    }
    if (name === 'do_normalize' || name === 'normalize') return args.doNormalize;
    if (name === 'denoise' || name === 'denoiser') return args.denoise;
    if (
      name === 'inference_timesteps' ||
      name === 'inference_timesteps_input' ||
      name === 'timesteps' ||
      name === 'dit_steps' ||
      name === 'steps'
    ) {
      // Use 5 steps on CPU backups for much faster synthesis, 8 on GPU; always clamp to mirror schema
      const desired = getMirrorIsZeroGpu(mirror) ? 8 : 5;
      return Math.round(clampByDescription(p, desired));
    }
    if (name === 'retry_badcase') return false;
    if (name === 'retry_badcase_max_times') return 1;
    if (name === 'min_len') return 2;
    if (name === 'max_len' || name === 'max_steps') return 512;
    if (name === 'seed') {
      return typeof p.parameter_default === 'number' ? p.parameter_default : -1;
    }
    if (name === 'locked') return false;
    return p.parameter_has_default ? (p.parameter_default ?? null) : '';
  });
}

function parseSseError(payloadStr: string): { message: string; isQuota: boolean; isNotFound: boolean } {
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
  return {
    message,
    isQuota: /quota|runs limit|exceeded/i.test(message),
    isNotFound: /not found|no such file|FileNotFound|invalid path/i.test(message),
  };
}

async function uploadRefToMirrorBrowser(
  baseUrl: string,
  refCacheKey: string,
  refWavBase64: string,
  forceReupload: boolean,
  signal?: AbortSignal
): Promise<GradioFileData> {
  const key = `${baseUrl}::${refCacheKey}`;
  const hit = browserUploadCache.get(key);
  if (!forceReupload && hit && Date.now() - hit.cachedAt < 20 * 60_000) {
    return hit.fileData;
  }

  const form = new FormData();
  form.append('files', base64ToWavBlob(refWavBase64), 'clone_ref.wav');
  const reqSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
    : AbortSignal.timeout(6000);
  const res = await fetch(`${baseUrl}/gradio_api/upload`, {
    method: 'POST',
    body: form,
    signal: reqSignal,
  });
  if (!res.ok) {
    throw new Error(`Upload HTTP ${res.status}`);
  }
  const paths = (await res.json()) as unknown;
  if (!Array.isArray(paths) || typeof paths[0] !== 'string') {
    throw new Error('Upload did not return valid path');
  }
  const p = paths[0];
  const fileData: GradioFileData = {
    path: p,
    url: `${baseUrl}/gradio_api/file=${p}`,
    orig_name: 'clone_ref.wav',
    mime_type: 'audio/wav',
    is_stream: false,
    meta: { _type: 'gradio.FileData' },
  };
  if (browserUploadCache.size > 60) {
    const oldest = browserUploadCache.keys().next().value;
    if (oldest) browserUploadCache.delete(oldest);
  }
  browserUploadCache.set(key, { fileData, cachedAt: Date.now() });
  return fileData;
}

async function callMirrorGradioBrowser(
  baseUrl: string,
  endpoint: string,
  payload: unknown[],
  streamTimeoutMs: number,
  maxQueueWaitMs: number,
  onStage?: (stageLabel: string) => void,
  shouldAbort?: () => boolean,
  externalSignal?: AbortSignal
): Promise<unknown[]> {
  if (shouldAbort?.() || externalSignal?.aborted) {
    throw new Error('បានបញ្ឈប់ការបង្កើតសំឡេង។');
  }

  const initSignal = externalSignal
    ? AbortSignal.any([externalSignal, AbortSignal.timeout(6000)])
    : AbortSignal.timeout(6000);
  const initRes = await fetch(`${baseUrl}/gradio_api/call/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: payload }),
    signal: initSignal,
  });
  if (!initRes.ok) {
    throw new Error(`VoxCPM2 API HTTP ${initRes.status}`);
  }
  const initJson = (await initRes.json()) as { event_id?: string };
  if (!initJson?.event_id) {
    throw new Error('Missing event_id');
  }

  onStage?.('VoxCPM2 Turbo កំពុងបង្កើត...');
  const abortCtrl = new AbortController();
  const onExternalAbort = () => abortCtrl.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const pollTimer = setInterval(() => {
    if (shouldAbort?.()) abortCtrl.abort();
  }, 200);
  const timeoutTimer = setTimeout(() => abortCtrl.abort(), streamTimeoutMs);

  let queueTimedOut = false;
  let sawGenerating = false;
  const startedAt = Date.now();

  try {
    const sseRes = await fetch(`${baseUrl}/gradio_api/call/${endpoint}/${initJson.event_id}`, {
      signal: abortCtrl.signal,
    });
    if (!sseRes.ok || !sseRes.body) {
      throw new Error(`VoxCPM2 stream HTTP ${sseRes.status}`);
    }
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let ev = '';
    let beats = 0;

    try {
      while (true) {
        if (shouldAbort?.() || externalSignal?.aborted) {
          abortCtrl.abort();
          throw new Error('បានបញ្ឈប់ការបង្កើតសំឡេង។');
        }
        const { done, value } = await reader.read();
        if (value) {
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              ev = line.slice(6).trim();
              if (ev === 'heartbeat') {
                beats += 1;
                if (!sawGenerating && Date.now() - startedAt > maxQueueWaitMs) {
                  queueTimedOut = true;
                  abortCtrl.abort();
                  throw new Error('Stuck in queue');
                }
                onStage?.(
                  beats <= 1 ? 'កំពុងរង់ចាំ GPU (VoxCPM2)...' : 'VoxCPM2 កំពុងបង្កើតសំឡេង...'
                );
              } else if (ev === 'generating') {
                sawGenerating = true;
                onStage?.('VoxCPM2 កំពុងបង្កើតសំឡេង...');
              }
            } else if (line.startsWith('data:')) {
              const dataStr = line.slice(5).trim();
              if (ev === 'error') {
                const parsed = parseSseError(dataStr);
                throw new Error(`VoxCPM2 model error: ${parsed.message}`);
              }
              if (ev === 'complete') {
                const parsed = JSON.parse(dataStr) as unknown;
                await reader.cancel().catch(() => {});
                return Array.isArray(parsed) ? parsed : [];
              }
            }
          }
        }
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
    throw new Error('VoxCPM2 stream ended without completion data.');
  } catch (err) {
    if (shouldAbort?.()) throw new Error('បានបញ្ឈប់ការបង្កើតសំឡេង។');
    if (queueTimedOut) throw new Error('Stuck in queue');
    throw err;
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    clearInterval(pollTimer);
    clearTimeout(timeoutTimer);
  }
}

export async function synthesizeVoxCpm2BrowserDirect(params: {
  refCacheKey: string;
  referenceWavBase64: string;
  text: string;
  controlInstruction: string;
  usePromptText: boolean;
  promptText: string;
  cfgValue: number;
  doNormalize: boolean;
  denoise: boolean;
  onStage?: (stageLabel: string) => void;
  shouldAbort?: () => boolean;
}): Promise<
  | { ok: true; audioBase64: string; mimeType: string }
  | {
      ok: false;
      error: string;
      allQuotaExhausted: boolean;
      aborted: boolean;
      triedMirrors: string[];
    }
> {
  const usePrompt = Boolean(params.usePromptText && params.promptText.trim().length >= 3);
  const safeCfg = Math.max(
    1.0,
    Math.min(3.0, Number(params.cfgValue) || (usePrompt ? 2.2 : 2.0))
  );
  const cleanControl = usePrompt ? '' : params.controlInstruction;
  const trimmedText = params.text.trim();

  // Instant 0ms client cache hit for repeated identical text/voice
  const synthCacheKey = `${params.refCacheKey}|${trimmedText}|${cleanControl}|${usePrompt ? params.promptText.trim() : ''}|${safeCfg.toFixed(2)}|${params.denoise ? 1 : 0}`;
  const cached = browserSynthCache.get(synthCacheKey);
  if (cached && Date.now() - cached.cachedAt < 25 * 60_000) {
    return {
      ok: true,
      audioBase64: cached.audioBase64,
      mimeType: cached.mimeType,
    };
  }

  try {
    return await withBrowserVoxSlot(async () => {
      const plan = await fetchVoxCpmMirrorPlan(false);
      const now = Date.now();
      const quotaExhaustedLocally = browserZeroGpuQuotaUntil > now;

      let ranked = plan.mirrors
        .filter((m) => {
          if (!m.cloneEndpoint) return false;
          if (BLOCKED_BROWSER_MIRRORS.has(m.baseUrl)) return false;
          if (m.cloneEndpoint === 'ultimate_cloning' && !usePrompt) return false;
          return (browserMirrorCooldownUntil.get(m.baseUrl) ?? 0) <= now;
        })
        .sort((a, b) => {
          const aZero = getMirrorIsZeroGpu(a) ? 1 : 0;
          const bZero = getMirrorIsZeroGpu(b) ? 1 : 0;
          if (quotaExhaustedLocally && aZero !== bZero) return aZero - bZero;
          // Always pick idle mirrors first so parallel lines never stack on the same server!
          const aBusy = browserMirrorInFlight.get(a.baseUrl) ?? 0;
          const bBusy = browserMirrorInFlight.get(b.baseUrl) ?? 0;
          if (aBusy !== bBusy) return aBusy - bBusy;
          if (a.tier !== b.tier) return a.tier - b.tier;
          const aLat = browserMirrorLatencyMs.get(a.baseUrl) ?? (aZero ? 7000 : 38000);
          const bLat = browserMirrorLatencyMs.get(b.baseUrl) ?? (bZero ? 7000 : 38000);
          if (Math.abs(aLat - bLat) > 1500) return aLat - bLat;
          // Spread concurrent lines across distinct mirrors (round-robin LRU)
          const aPicked = browserMirrorLastPickedAt.get(a.baseUrl) ?? 0;
          const bPicked = browserMirrorLastPickedAt.get(b.baseUrl) ?? 0;
          if (aPicked !== bPicked) return aPicked - bPicked;
          return a.queueSize - b.queueSize;
        });

      // Ensure verified CPU backups are always appended if not already in server plan
      const seenUrls = new Set(ranked.map((m) => m.baseUrl));
      for (const fb of BUILTIN_FALLBACK_MIRRORS) {
        if (!getMirrorIsZeroGpu(fb) && !seenUrls.has(fb.baseUrl)) {
          ranked.push(fb);
        }
      }

      if (quotaExhaustedLocally) {
        const cpuOnly = ranked.filter((m) => !getMirrorIsZeroGpu(m));
        if (cpuOnly.length > 0) ranked = cpuOnly;
      }

      if (ranked.length === 0) {
        ranked = plan.mirrors.filter(
          (m) =>
            m.cloneEndpoint &&
            !BLOCKED_BROWSER_MIRRORS.has(m.baseUrl) &&
            !(m.cloneEndpoint === 'ultimate_cloning' && !usePrompt)
        );
      }

      if (ranked.length === 0) {
        return {
          ok: false,
          error: 'No VoxCPM2 mirrors available.',
          allQuotaExhausted: false,
          aborted: false,
          triedMirrors: [],
        };
      }

      let lastError = 'VoxCPM2 request failed.';
      let sawNonQuotaFailure = false;
      let sawQuotaFailure = false;
      let quotaHits = 0;
      let zeroAttempts = 0;
      let cpuAttempts = 0;
      const maxZeroAttempts = quotaExhaustedLocally ? 0 : 4;
      // Try 1 CPU backup in browser (LRU spreads across bukuccc & meanleap),
      // leaving the other CPU backup fresh for instant server handoff if needed.
      const maxCpuAttempts = 1;
      const triedMirrors: string[] = [];

      // Single-mirror sequential failover: jumps straight to CPU backup after 2 ZeroGPU quota hits!
      for (let idx = 0; idx < ranked.length; idx++) {
        if (params.shouldAbort?.()) {
          return {
            ok: false,
            error: 'បានបញ្ឈប់ការបង្កើតសំឡេង។',
            allQuotaExhausted: false,
            aborted: true,
            triedMirrors,
          };
        }
        const mirror = ranked[idx];
        const isZero = getMirrorIsZeroGpu(mirror);
        if (isZero) {
          if (quotaHits >= 2 || zeroAttempts >= maxZeroAttempts) continue;
          zeroAttempts += 1;
        } else {
          if (cpuAttempts >= maxCpuAttempts) continue;
          cpuAttempts += 1;
        }

        triedMirrors.push(mirror.baseUrl);
        browserMirrorLastPickedAt.set(mirror.baseUrl, Date.now());
        browserMirrorInFlight.set(mirror.baseUrl, (browserMirrorInFlight.get(mirror.baseUrl) ?? 0) + 1);
        const ep = mirror.cloneEndpoint || 'generate';
        const t0 = Date.now();
        params.onStage?.(
          isZero
            ? zeroAttempts === 1
              ? 'VoxCPM2 GPU កំពុងបង្កើតសំឡេង...'
              : `កំពុងប្ដូរម៉ាស៊ីន VoxCPM2 GPU (${zeroAttempts}/${maxZeroAttempts})...`
            : 'VoxCPM2 CPU កំពុងបង្កើតសំឡេង (~35s–55s)...'
        );

        try {
          for (let reupTry = 0; reupTry < 2; reupTry++) {
            try {
              const refFileData = await uploadRefToMirrorBrowser(
                mirror.baseUrl,
                params.refCacheKey,
                params.referenceWavBase64,
                reupTry > 0
              );
              const payload = buildMirrorPayload(mirror, {
                text: trimmedText,
                cleanControl,
                refFileData,
                usePrompt,
                resolvedPromptText: params.promptText.trim(),
                safeCfg,
                doNormalize: params.doNormalize,
                denoise: params.denoise,
              });
              // CPU mirrors (bukuccc/meanleap) emit only heartbeat events until complete (~35-85s)
              const output = await callMirrorGradioBrowser(
                mirror.baseUrl,
                ep,
                payload,
                isZero ? 32_000 : 115_000,
                isZero ? 12_000 : 100_000,
                params.onStage,
                params.shouldAbort
              );
              const firstItem = output[0] as
                | string
                | { url?: string; path?: string; mime_type?: string }
                | undefined;
              const remoteUrl =
                typeof firstItem === 'string'
                  ? firstItem.startsWith('http')
                    ? firstItem
                    : `${mirror.baseUrl}/gradio_api/file=${firstItem}`
                  : firstItem?.url ||
                    (firstItem?.path ? `${mirror.baseUrl}/gradio_api/file=${firstItem.path}` : '');

              if (!remoteUrl) {
                throw new Error('VoxCPM2 returned no audio URL.');
              }
              params.onStage?.('កំពុងទាញយកសំឡេង VoxCPM2...');
              const audioRes = await fetch(remoteUrl, { signal: AbortSignal.timeout(22_000) });
              if (!audioRes.ok) {
                throw new Error(`Audio download HTTP ${audioRes.status}`);
              }
              const arrBuf = await audioRes.arrayBuffer();
              if (arrBuf.byteLength < 128) {
                throw new Error('Empty audio returned.');
              }
              const rawMime =
                audioRes.headers.get('content-type') ||
                (typeof firstItem === 'object' && firstItem ? firstItem.mime_type : undefined) ||
                'audio/wav';
              const mimeType = /octet-stream/i.test(rawMime) && /\.wav(\?|$)/i.test(remoteUrl)
                ? 'audio/wav'
                : rawMime;
              const audioBase64 = arrayBufferToBase64(arrBuf);
              recordMirrorLatency(mirror.baseUrl, Date.now() - t0);
              if (browserSynthCache.size > 120) {
                const oldest = browserSynthCache.keys().next().value;
                if (oldest) browserSynthCache.delete(oldest);
              }
              browserSynthCache.set(synthCacheKey, {
                audioBase64,
                mimeType,
                cachedAt: Date.now(),
              });
              return {
                ok: true,
                audioBase64,
                mimeType,
              };
            } catch (err) {
              if (params.shouldAbort?.()) {
                return {
                  ok: false,
                  error: 'បានបញ្ឈប់ការបង្កើតសំឡេង។',
                  allQuotaExhausted: false,
                  aborted: true,
                  triedMirrors,
                };
              }
              const msg = err instanceof Error ? err.message : String(err || '');
              lastError = msg;
              if (reupTry === 0 && /not found|no such file|FileNotFound|invalid path/i.test(msg)) {
                continue;
              }
              if (/model error: null/i.test(msg)) {
                sawNonQuotaFailure = true;
                browserMirrorCooldownUntil.set(mirror.baseUrl, Date.now() + 15 * 60_000);
              } else if (/quota|runs limit|exceeded/i.test(msg)) {
                sawQuotaFailure = true;
                if (isZero) {
                  quotaHits += 1;
                  if (quotaHits >= 2) {
                    browserZeroGpuQuotaUntil = Date.now() + 90_000;
                  }
                }
                browserMirrorCooldownUntil.set(mirror.baseUrl, Date.now() + 90_000);
              } else {
                sawNonQuotaFailure = true;
                browserMirrorCooldownUntil.set(mirror.baseUrl, Date.now() + 60_000);
              }
              break;
            }
          }
        } finally {
          browserMirrorInFlight.set(
            mirror.baseUrl,
            Math.max(0, (browserMirrorInFlight.get(mirror.baseUrl) ?? 1) - 1)
          );
        }
      }

      const friendlyError = /model error: null/i.test(lastError)
        ? 'ម៉ាស៊ីន VoxCPM2 ឆ្លើយតបមិនពេញលេញបណ្ដោះអាសន្ន — សូមចុចសាកល្បងម្ដងទៀត។'
        : /terminated|other side closed|failed to fetch|ended without completion|timeout|aborted/i.test(
              lastError
            )
          ? 'ការភ្ជាប់ទៅម៉ាស៊ីន VoxCPM2 ត្រូវបានកាត់ផ្ដាច់បណ្ដោះអាសន្ន — សូមចុចសាកល្បងម្ដងទៀត។'
          : lastError;

      return {
        ok: false,
        error: friendlyError,
        allQuotaExhausted: sawQuotaFailure && !sawNonQuotaFailure,
        aborted: false,
        triedMirrors,
      };
    }, params.shouldAbort);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'បានបញ្ឈប់ការបង្កើតសំឡេង។',
      allQuotaExhausted: false,
      aborted: Boolean(params.shouldAbort?.()),
      triedMirrors: [],
    };
  }
}
