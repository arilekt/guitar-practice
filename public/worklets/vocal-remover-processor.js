// Mid-Side (L - R) Vocal Phase Cancellation AudioWorkletProcessor
// Preserves low-end bass & kick drum below lowCutHz and optional air above highCutHz.

class VocalRemoverProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: "amount",
        defaultValue: 0,
        minValue: 0,
        maxValue: 1,
        automationRate: "k-rate",
      },
      {
        name: "lowCutHz",
        defaultValue: 200,
        minValue: 40,
        maxValue: 600,
        automationRate: "k-rate",
      },
      {
        name: "highCutHz",
        defaultValue: 6500,
        minValue: 2000,
        maxValue: 18000,
        automationRate: "k-rate",
      },
    ];
  }

  constructor() {
    super();
    this.lpL = 0;
    this.lpR = 0;
    this.hpLpL = 0;
    this.hpLpR = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0 || output.length === 0) {
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;

    const amount = parameters.amount[0];
    const lowCutHz = parameters.lowCutHz[0];
    const highCutHz = parameters.highCutHz[0];

    // Bypass fast path
    if (amount <= 0.001) {
      outL.set(inL);
      if (outR) outR.set(inR);
      return true;
    }

    // 1-pole smoothing coefficients for crossover bands
    const dt = 1 / sampleRate;
    const rcLow = 1 / (2 * Math.PI * lowCutHz);
    const alphaLow = dt / (rcLow + dt);

    const rcHigh = 1 / (2 * Math.PI * highCutHz);
    const alphaHigh = dt / (rcHigh + dt);

    let lpL = this.lpL;
    let lpR = this.lpR;
    let hpLpL = this.hpLpL;
    let hpLpR = this.hpLpR;

    const midKeep = 1 - amount;
    // Makeup gain on stereo side instruments so guitars/backing don't drop in volume
    const sideBoost = 1 + amount * 0.85;

    for (let i = 0; i < inL.length; i++) {
      const l = inL[i];
      const r = inR[i];

      // Low band (bass & kick drum preserved)
      lpL += alphaLow * (l - lpL);
      lpR += alphaLow * (r - lpR);

      // Low+Mid band up to highCutHz
      hpLpL += alphaHigh * (l - hpLpL);
      hpLpR += alphaHigh * (r - hpLpR);

      // Vocal band = (low..high)
      const bandL = hpLpL - lpL;
      const bandR = hpLpR - lpR;

      // High air band above highCutHz
      const airL = l - hpLpL;
      const airR = r - hpLpR;

      // Mid-Side decomposition on vocal band
      const mid = (bandL + bandR) * 0.5;
      const side = (bandL - bandR) * 0.5;

      const procBandL = mid * midKeep + side * sideBoost;
      const procBandR = mid * midKeep - side * sideBoost;

      const finalL = lpL + procBandL + airL;
      const finalR = lpR + procBandR + airR;

      outL[i] = finalL;
      if (outR) outR[i] = finalR;
    }

    this.lpL = lpL;
    this.lpR = lpR;
    this.hpLpL = hpLpL;
    this.hpLpR = hpLpR;

    return true;
  }
}

registerProcessor("vocal-remover-processor", VocalRemoverProcessor);
