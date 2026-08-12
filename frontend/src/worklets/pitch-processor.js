// Runs in the audio rendering thread. Buffers incoming mic samples and, once
// a full analysis window is filled, estimates fundamental frequency via
// autocorrelation and posts the result back to the main thread.
//
// Autocorrelation (rather than FFT-based methods) is the standard choice for
// monophonic pitch tracking on a single voice: it's cheap enough to run
// every ~40ms in real time and doesn't need spectral peak-picking heuristics.

const BUFFER_SIZE = 2048; // ~46ms at 44.1kHz — short enough to feel live, long enough to resolve low notes
const MIN_HZ = 70; // below typical low male vocal range
const MAX_HZ = 1000; // above typical high vocal belt
const RMS_SILENCE_THRESHOLD = 0.01;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(BUFFER_SIZE);
    this._writeIndex = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      this._buffer[this._writeIndex++] = channel[i];
      if (this._writeIndex >= BUFFER_SIZE) {
        this._analyze();
        this._writeIndex = 0;
      }
    }
    return true;
  }

  _analyze() {
    const buf = this._buffer;
    const n = buf.length;

    let sumSquares = 0;
    for (let i = 0; i < n; i++) sumSquares += buf[i] * buf[i];
    const rms = Math.sqrt(sumSquares / n);
    if (rms < RMS_SILENCE_THRESHOLD) {
      this.port.postMessage({ hz: null, rms });
      return;
    }

    const minLag = Math.floor(sampleRate / MAX_HZ);
    const maxLag = Math.min(Math.floor(sampleRate / MIN_HZ), n - 1);

    let bestLag = -1;
    let bestCorr = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let corr = 0;
      for (let i = 0; i < n - lag; i++) {
        corr += buf[i] * buf[i + lag];
      }
      // Normalize by overlap length so longer lags aren't penalized for
      // summing fewer terms.
      corr /= n - lag;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    if (bestLag <= minLag) {
      this.port.postMessage({ hz: null, rms });
      return;
    }

    // Parabolic interpolation around the peak for sub-sample lag precision.
    const corrAt = (lag) => {
      let c = 0;
      for (let i = 0; i < n - lag; i++) c += buf[i] * buf[i + lag];
      return c / (n - lag);
    };
    const c0 = corrAt(bestLag - 1);
    const c1 = bestCorr;
    const c2 = corrAt(bestLag + 1);
    const denom = c0 - 2 * c1 + c2;
    const shift = denom !== 0 ? (0.5 * (c0 - c2)) / denom : 0;
    const refinedLag = bestLag + shift;

    const hz = sampleRate / refinedLag;
    if (hz < MIN_HZ || hz > MAX_HZ) {
      this.port.postMessage({ hz: null, rms });
      return;
    }

    // Normalized confidence: correlation at the peak relative to zero-lag
    // energy (perfect periodicity -> ~1).
    const zeroLagEnergy = corrAt(0);
    const confidence = zeroLagEnergy > 0 ? Math.min(1, bestCorr / zeroLagEnergy) : 0;

    this.port.postMessage({ hz, confidence, rms });
  }
}

registerProcessor("pitch-processor", PitchProcessor);
