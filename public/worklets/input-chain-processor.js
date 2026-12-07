// Live Guitar + Mic Input Chain Processor: Noise Gate + Input Gain + RMS/Peak Meter

class InputChainProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: "gateThresholdDb",
        defaultValue: -50,
        minValue: -80,
        maxValue: -10,
        automationRate: "k-rate",
      },
      {
        name: "gateEnabled",
        defaultValue: 1,
        minValue: 0,
        maxValue: 1,
        automationRate: "k-rate",
      },
      {
        name: "inputGain",
        defaultValue: 1,
        minValue: 0,
        maxValue: 4,
        automationRate: "k-rate",
      },
    ];
  }

  constructor() {
    super();
    this.envelope = 0;
    this.gateGain = 1;
    this.meterCounter = 0;
    this.peak = 0;
    this.sumSq = 0;
    this.sampleCount = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || input.length === 0 || output.length === 0) {
      return true;
    }

    const inCh = input[0];
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;

    const thresholdDb = parameters.gateThresholdDb[0];
    const thresholdLin = Math.pow(10, thresholdDb / 20);
    const gateEnabled = parameters.gateEnabled[0] >= 0.5;
    const gain = parameters.inputGain[0];

    const attackCoeff = Math.exp(-1 / (0.005 * sampleRate));
    const releaseCoeff = Math.exp(-1 / (0.08 * sampleRate));
    const gateSmooth = Math.exp(-1 / (0.015 * sampleRate));

    for (let i = 0; i < inCh.length; i++) {
      const s = inCh[i] * gain;
      const abs = Math.abs(s);

      if (abs > this.envelope) {
        this.envelope = attackCoeff * this.envelope + (1 - attackCoeff) * abs;
      } else {
        this.envelope = releaseCoeff * this.envelope + (1 - releaseCoeff) * abs;
      }

      const targetGate = !gateEnabled || this.envelope >= thresholdLin ? 1.0 : 0.0;
      this.gateGain = gateSmooth * this.gateGain + (1 - gateSmooth) * targetGate;

      const out = s * this.gateGain;
      outL[i] = out;
      if (outR) outR[i] = out;

      const outAbs = Math.abs(out);
      if (outAbs > this.peak) this.peak = outAbs;
      this.sumSq += out * out;
      this.sampleCount++;
    }

    // Post meter update ~20 times/sec
    this.meterCounter += inCh.length;
    if (this.meterCounter >= sampleRate / 20) {
      const rms = Math.sqrt(this.sumSq / Math.max(1, this.sampleCount));
      this.port.postMessage({
        peak: this.peak,
        rms,
        gateOpen: this.gateGain > 0.5,
      });
      this.meterCounter = 0;
      this.peak = 0;
      this.sumSq = 0;
      this.sampleCount = 0;
    }

    return true;
  }
}

registerProcessor("input-chain-processor", InputChainProcessor);
