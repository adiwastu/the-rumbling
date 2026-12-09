/**
 * FFT support for the stretch view: radix-2 iterative FFT on power-of-two
 * lengths, optional Hann window, magnitude spectrum in dB or linear units.
 */

export interface SpectrumOptions {
  /** 'hann' (default) reduces spectral leakage for non-coherent sampling. */
  window?: 'hann' | 'none';
  /** Return 20*log10 magnitudes (default true) instead of linear magnitudes. */
  dB?: boolean;
  /** Force a specific FFT size (power of two); default: largest pow2 <= input length. */
  size?: number;
}

export interface Spectrum {
  /** Magnitudes for bins 0..size/2 (DC..Nyquist). */
  mags: Float64Array;
  /** Frequency per bin in Hz (rate / size). */
  binHz: number;
  /** FFT size (samples used). */
  size: number;
}

export function isPow2(n: number): boolean {
  return n >= 1 && (n & (n - 1)) === 0;
}

export function largestPow2LE(n: number): number {
  let p = 1;
  while (p * 2 <= n) p *= 2;
  return p;
}

/**
 * In-place iterative radix-2 complex FFT (Cooley-Tukey, decimation in time).
 * Input length must be a power of two.
 */
export function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (!isPow2(n)) throw new Error(`FFT size must be a power of two, got ${n}`);

  // Bit-reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j |= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  // Butterflies.
  for (let half = 2; half <= n; half <<= 1) {
    const ang = (-2 * Math.PI) / half;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);
    const halfLen = half >> 1;
    for (let i = 0; i < n; i += half) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < halfLen; k++) {
        const aRe = re[i + k];
        const aIm = im[i + k];
        const bRe = re[i + k + halfLen] * wRe - im[i + k + halfLen] * wIm;
        const bIm = re[i + k + halfLen] * wIm + im[i + k + halfLen] * wRe;
        re[i + k] = aRe + bRe;
        im[i + k] = aIm + bIm;
        re[i + k + halfLen] = aRe - bRe;
        im[i + k + halfLen] = aIm - bIm;
        const nRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nRe;
      }
    }
  }
}

/** Magnitude spectrum of a real signal, ready for plotting. */
export function computeSpectrum(samples: ArrayLike<number>, rate: number, opts: SpectrumOptions = {}): Spectrum {
  const size = opts.size !== undefined ? opts.size : largestPow2LE(samples.length);
  if (!isPow2(size)) throw new Error(`FFT size must be a power of two, got ${size}`);
  const windowMode = opts.window ?? 'hann';
  const asDb = opts.dB ?? true;

  const n = Math.min(size, samples.length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) {
    let x = samples[i];
    if (windowMode === 'hann') {
      x *= 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }
    re[i] = x;
  }

  fftInPlace(re, im);

  const bins = size >> 1;
  const mags = new Float64Array(bins + 1);
  for (let k = 0; k <= bins; k++) {
    // Normalize by N, double non-DC bins to account for the mirrored half.
    let m = Math.hypot(re[k], im[k]) / size;
    if (k !== 0 && k !== bins) m *= 2;
    mags[k] = asDb ? 20 * Math.log10(m + 1e-12) : m;
  }
  return { mags, binHz: rate / size, size };
}
