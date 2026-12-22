import type { VoiceEffectId } from '../types/studio';
import { pitchShiftAudioBufferTimePreserving } from './audioUtils';

function makeSaturationCurve(driveAmount: number, samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(samples);
  const k = Math.max(0.1, driveAmount);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  return curve as Float32Array<ArrayBuffer>;
}

function createRoomImpulseBuffer(
  ctx: BaseAudioContext,
  durationSec: number,
  decayPower: number,
  lowpassHz: number,
  earlyPreDelaySec = 0.015,
  flutterMode = false
): AudioBuffer {
  const sr = ctx.sampleRate;
  const length = Math.max(128, Math.floor(sr * durationSec));
  const ir = ctx.createBuffer(1, length, sr);
  const data = ir.getChannelData(0);

  // Simple deterministic LCG so impulse stays consistent across renders
  let seed = 0x51a7f3;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  const preSamples = Math.floor(earlyPreDelaySec * sr);
  const alpha = Math.min(0.99, (2 * Math.PI * lowpassHz) / (sr + 2 * Math.PI * lowpassHz));
  let lpState = 0;

  for (let i = preSamples; i < length; i++) {
    const t = (i - preSamples) / Math.max(1, length - preSamples);
    const env = Math.pow(1 - t, decayPower);
    let raw = nextRand() * env;
    if (flutterMode) {
      // Subtle eerie dark modulation for haunted room
      raw *= 0.72 + 0.28 * Math.sin(2 * Math.PI * 3.8 * (i / sr));
    }
    lpState = lpState + alpha * (raw - lpState);
    data[i] = lpState;
  }

  return ir;
}

function normalizeRenderedEffectBuffer(
  baseCtx: BaseAudioContext,
  rendered: AudioBuffer,
  targetRms = 0.16,
  maxPeak = 0.88,
  trimTailThreshold = 0.0025
): AudioBuffer {
  const sr = rendered.sampleRate;
  const src = rendered.getChannelData(0);
  if (src.length === 0) return rendered;

  // Trim dead silence after echo/reverb decay at tail
  let endSample = src.length - 1;
  while (endSample > Math.floor(sr * 0.12) && Math.abs(src[endSample]) < trimTailThreshold) {
    endSample--;
  }
  const keepEnd = Math.min(src.length, endSample + Math.floor(sr * 0.08));

  let sumSq = 0;
  let peak = 0;
  let activeCount = 0;
  for (let i = 0; i < keepEnd; i++) {
    const a = Math.abs(src[i]);
    if (a > peak) peak = a;
    if (a > 0.008) {
      sumSq += src[i] * src[i];
      activeCount++;
    }
  }

  const rms = activeCount > 0 ? Math.sqrt(sumSq / activeCount) : 0;
  let gainMul = rms > 0.004 ? targetRms / rms : 1.0;
  gainMul = Math.max(0.45, Math.min(3.2, gainMul));
  if (peak * gainMul > maxPeak && peak > 0) {
    gainMul = maxPeak / peak;
  }

  const out = baseCtx.createBuffer(1, keepEnd, sr);
  const dst = out.getChannelData(0);
  for (let i = 0; i < keepEnd; i++) {
    const v = src[i] * gainMul;
    dst[i] = Math.max(-0.96, Math.min(0.96, v));
  }
  return out;
}

/**
 * Applies realistic, non-destructive Voice Changer DSP effects
 * (Phone Call, Radio / Walkie-Talkie, Haunted Room, Megaphone, Cave, Robot, Monster, Whisper, Underwater).
 */
export async function applyVoiceChangerToBuffer(
  baseCtx: BaseAudioContext,
  inputBuffer: AudioBuffer,
  effectId: VoiceEffectId
): Promise<AudioBuffer> {
  if (!effectId || effectId === 'none') {
    return inputBuffer;
  }

  // Pre-step time-preserving pitch drop for Monster / Demon voice
  const sourceBuf =
    effectId === 'monster'
      ? pitchShiftAudioBufferTimePreserving(baseCtx, inputBuffer, -4.5)
      : inputBuffer;

  const sr = sourceBuf.sampleRate;
  const tailExtraSec =
    effectId === 'cave'
      ? 1.25
      : effectId === 'haunted_room'
        ? 0.95
        : effectId === 'whisper' || effectId === 'monster'
          ? 0.45
          : effectId === 'megaphone'
            ? 0.25
            : 0.08;

  const outLen = Math.max(
    Math.floor(sr * 0.2),
    sourceBuf.length + Math.ceil(tailExtraSec * sr)
  );
  const offline = new OfflineAudioContext(1, outLen, sr);

  const src = offline.createBufferSource();
  src.buffer = sourceBuf;

  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 10;
  comp.ratio.value = 3.2;
  comp.attack.value = 0.004;
  comp.release.value = 0.11;
  comp.connect(offline.destination);

  if (effectId === 'phone') {
    // Classic mobile / landline telephone voice (340Hz - 3.1kHz nasal bandpass + slight speaker grit)
    const hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 350;
    hp.Q.value = 0.95;

    const lp = offline.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3050;
    lp.Q.value = 1.05;

    const nasal = offline.createBiquadFilter();
    nasal.type = 'peaking';
    nasal.frequency.value = 1480;
    nasal.Q.value = 1.6;
    nasal.gain.value = 6.0;

    const shaper = offline.createWaveShaper();
    shaper.curve = makeSaturationCurve(14);
    shaper.oversample = '2x';

    comp.threshold.value = -20;
    comp.ratio.value = 5.0;

    src.connect(hp);
    hp.connect(lp);
    lp.connect(nasal);
    nasal.connect(shaper);
    shaper.connect(comp);
  } else if (effectId === 'radio') {
    // Crisp walkie-talkie / FM broadcast radio (460Hz - 2.6kHz + drive + speech-gated static hiss)
    const hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 470;
    hp.Q.value = 1.15;

    const lp = offline.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    lp.Q.value = 1.25;

    const midPeak = offline.createBiquadFilter();
    midPeak.type = 'peaking';
    midPeak.frequency.value = 1780;
    midPeak.Q.value = 1.8;
    midPeak.gain.value = 6.5;

    const drive = offline.createWaveShaper();
    drive.curve = makeSaturationCurve(28);
    drive.oversample = '2x';

    // Subtle speech-following radio static texture
    const staticBuf = offline.createBuffer(1, sourceBuf.length, sr);
    const sData = staticBuf.getChannelData(0);
    const inData = sourceBuf.getChannelData(0);
    let seed = 0x918273;
    for (let i = 0; i < sData.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.min(1, Math.abs(inData[i]) * 5.5);
      sData[i] = white * 0.022 * (0.25 + 0.75 * env);
    }
    const staticSrc = offline.createBufferSource();
    staticSrc.buffer = staticBuf;
    const staticBp = offline.createBiquadFilter();
    staticBp.type = 'bandpass';
    staticBp.frequency.value = 1950;
    staticBp.Q.value = 0.9;
    staticSrc.connect(staticBp);
    staticBp.connect(comp);
    staticSrc.start(0);

    comp.threshold.value = -22;
    comp.ratio.value = 6.5;

    src.connect(hp);
    hp.connect(lp);
    lp.connect(midPeak);
    midPeak.connect(drive);
    drive.connect(comp);
  } else if (effectId === 'haunted_room') {
    // Dark spooky haunted-room echo + hollow resonance + eerie slapback reflections
    const hollowEq = offline.createBiquadFilter();
    hollowEq.type = 'peaking';
    hollowEq.frequency.value = 390;
    hollowEq.Q.value = 1.1;
    hollowEq.gain.value = 3.5;

    const darkTone = offline.createBiquadFilter();
    darkTone.type = 'lowpass';
    darkTone.frequency.value = 4200;

    const dryGain = offline.createGain();
    dryGain.gain.value = 0.65;

    const convolver = offline.createConvolver();
    convolver.buffer = createRoomImpulseBuffer(offline, 1.35, 2.2, 1150, 0.022, true);
    const wetGain = offline.createGain();
    wetGain.gain.value = 0.85;

    // Eerie slapback echoes
    const echo1 = offline.createDelay(1.0);
    echo1.delayTime.value = 0.135;
    const echo1Gain = offline.createGain();
    echo1Gain.gain.value = 0.34;
    const echoLp = offline.createBiquadFilter();
    echoLp.type = 'lowpass';
    echoLp.frequency.value = 1400;

    src.connect(hollowEq);
    hollowEq.connect(darkTone);
    darkTone.connect(dryGain);
    dryGain.connect(comp);

    darkTone.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(comp);

    darkTone.connect(echo1);
    echo1.connect(echoLp);
    echoLp.connect(echo1Gain);
    echo1Gain.connect(comp);
  } else if (effectId === 'megaphone') {
    // Outdoor horn megaphone projection + crisp bite + short PA slapback
    const hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 560;
    hp.Q.value = 1.0;

    const hornBoost = offline.createBiquadFilter();
    hornBoost.type = 'peaking';
    hornBoost.frequency.value = 1350;
    hornBoost.Q.value = 1.4;
    hornBoost.gain.value = 7.5;

    const lp = offline.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3450;

    const shaper = offline.createWaveShaper();
    shaper.curve = makeSaturationCurve(36);
    shaper.oversample = '2x';

    const slap = offline.createDelay(0.5);
    slap.delayTime.value = 0.085;
    const slapGain = offline.createGain();
    slapGain.gain.value = 0.24;

    src.connect(hp);
    hp.connect(hornBoost);
    hornBoost.connect(lp);
    lp.connect(shaper);
    shaper.connect(comp);

    shaper.connect(slap);
    slap.connect(slapGain);
    slapGain.connect(comp);
  } else if (effectId === 'cave') {
    // Deep dramatic cave / palace hall echo
    const dryGain = offline.createGain();
    dryGain.gain.value = 0.64;

    const convolver = offline.createConvolver();
    convolver.buffer = createRoomImpulseBuffer(offline, 1.8, 1.9, 1850, 0.035, false);
    const wetGain = offline.createGain();
    wetGain.gain.value = 0.88;

    const tap1 = offline.createDelay(1.0);
    tap1.delayTime.value = 0.19;
    const tap1Gain = offline.createGain();
    tap1Gain.gain.value = 0.36;

    const tap2 = offline.createDelay(1.0);
    tap2.delayTime.value = 0.39;
    const tap2Gain = offline.createGain();
    tap2Gain.gain.value = 0.2;

    src.connect(dryGain);
    dryGain.connect(comp);

    src.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(comp);

    src.connect(tap1);
    tap1.connect(tap1Gain);
    tap1Gain.connect(comp);

    src.connect(tap2);
    tap2.connect(tap2Gain);
    tap2Gain.connect(comp);
  } else if (effectId === 'robot') {
    // Metallic sci-fi robot ring modulation + short metallic comb delay
    const hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 180;

    const metalPeak = offline.createBiquadFilter();
    metalPeak.type = 'peaking';
    metalPeak.frequency.value = 1650;
    metalPeak.Q.value = 1.7;
    metalPeak.gain.value = 5.5;

    // Amplitude / Ring Modulation at 64 Hz
    const modGain = offline.createGain();
    modGain.gain.value = 0.65;
    const osc = offline.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 64;
    const oscDepth = offline.createGain();
    oscDepth.gain.value = 0.42;
    osc.connect(oscDepth);
    oscDepth.connect(modGain.gain);
    osc.start(0);

    // Metallic comb delay (10ms)
    const comb = offline.createDelay(0.1);
    comb.delayTime.value = 0.011;
    const combFb = offline.createGain();
    combFb.gain.value = 0.52;

    src.connect(hp);
    hp.connect(metalPeak);
    metalPeak.connect(modGain);
    modGain.connect(comp);

    modGain.connect(comb);
    comb.connect(combFb);
    combFb.connect(comb);
    comb.connect(comp);
  } else if (effectId === 'monster') {
    // Deep pitched demon / giant with sub boost + dark cavern tail
    const subBoost = offline.createBiquadFilter();
    subBoost.type = 'lowshelf';
    subBoost.frequency.value = 210;
    subBoost.gain.value = 6.5;

    const grit = offline.createWaveShaper();
    grit.curve = makeSaturationCurve(18);
    grit.oversample = '2x';

    const convolver = offline.createConvolver();
    convolver.buffer = createRoomImpulseBuffer(offline, 0.85, 2.3, 900, 0.015, true);
    const wet = offline.createGain();
    wet.gain.value = 0.48;

    const dry = offline.createGain();
    dry.gain.value = 0.82;

    src.connect(subBoost);
    subBoost.connect(grit);
    grit.connect(dry);
    dry.connect(comp);
    grit.connect(convolver);
    convolver.connect(wet);
    wet.connect(comp);
  } else if (effectId === 'whisper') {
    // Soft intimate inner-thought / whisper voice
    const hp = offline.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 250;

    const lowDip = offline.createBiquadFilter();
    lowDip.type = 'peaking';
    lowDip.frequency.value = 340;
    lowDip.Q.value = 0.9;
    lowDip.gain.value = -4.0;

    const airBoost = offline.createBiquadFilter();
    airBoost.type = 'highshelf';
    airBoost.frequency.value = 3400;
    airBoost.gain.value = 5.5;

    const halo = offline.createConvolver();
    halo.buffer = createRoomImpulseBuffer(offline, 0.65, 2.5, 3400, 0.01, false);
    const wet = offline.createGain();
    wet.gain.value = 0.42;

    const dry = offline.createGain();
    dry.gain.value = 0.78;

    src.connect(hp);
    hp.connect(lowDip);
    lowDip.connect(airBoost);
    airBoost.connect(dry);
    dry.connect(comp);
    airBoost.connect(halo);
    halo.connect(wet);
    wet.connect(comp);
  } else if (effectId === 'underwater') {
    // Muffled warm underwater / behind-wall sound
    const lp1 = offline.createBiquadFilter();
    lp1.type = 'lowpass';
    lp1.frequency.value = 480;
    lp1.Q.value = 1.4;

    const lp2 = offline.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 540;
    lp2.Q.value = 0.9;

    const warmBoost = offline.createBiquadFilter();
    warmBoost.type = 'peaking';
    warmBoost.frequency.value = 220;
    warmBoost.Q.value = 1.0;
    warmBoost.gain.value = 4.0;

    src.connect(lp1);
    lp1.connect(lp2);
    lp2.connect(warmBoost);
    warmBoost.connect(comp);
  } else {
    src.connect(comp);
  }

  src.start(0);
  const rendered = await offline.startRendering();
  const targetRms = effectId === 'whisper' ? 0.135 : 0.165;
  return normalizeRenderedEffectBuffer(baseCtx, rendered, targetRms);
}
