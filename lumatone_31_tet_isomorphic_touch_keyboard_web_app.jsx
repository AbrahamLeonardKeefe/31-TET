import React, { useEffect, useMemo, useRef, useState } from "react";

// Lumatone 31-TET Isomorphic Touch Keyboard (JS version)
// - Pure JavaScript/React (no TypeScript)
// - Hexagonal isomorphic layout, multitouch via Pointer Events
// - Polyphonic WebAudio synth with ADSR
// - Scale highlighting & customizable axis intervals
// Fixes: robust pointer-capture handling (avoids NotFoundError) and gesture-prevention hints.

// -------------------- Utility: Hex grid math (axial coords) --------------------
function axialToPixel(q, r, size) {
  // pointy-top hex layout
  const x = size * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r);
  const y = size * ((3 / 2) * r);
  return { x, y };
}

function hexCorners(cx, cy, size) {
  const corners = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30); // pointy top
    corners.push({ x: cx + size * Math.cos(angle), y: cy + size * Math.sin(angle) });
  }
  return corners;
}

// Point-in-hex test using polygon winding
function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// -------------------- Pitch, tuning, and scales --------------------
const TET = 31;
const STEP_RATIO = Math.pow(2, 1 / TET);

function freqFromIndex(index, a4Index, a4Freq) {
  const stepsFromA4 = index - a4Index;
  return a4Freq * Math.pow(STEP_RATIO, stepsFromA4);
}

// Common 31-TET intervals (in steps)
const INTERVALS_31 = {
  unison: 0,
  minorSecond: 2,
  neutralSecond: 3,
  majorSecond: 5,
  minorThird: 8,
  majorThird: 10,
  perfectFourth: 13,
  tritone: 15,
  perfectFifth: 18,
  minorSixth: 21,
  majorSixth: 23,
  minorSeventh: 26,
  majorSeventh: 28,
  octave: 31,
};

// Simple scale definitions as step sets modulo 31
const SCALES = {
  "Chromatic (31)": Array.from({ length: 31 }, (_, i) => i),
  "Diatonic (heptatonic)": [0, 5, 10, 13, 18, 23, 28],
  "Harmonic Minor": [0, 5, 8, 10, 13, 18, 27],
  "Major Pentatonic": [0, 5, 10, 18, 23],
  "Minor Pentatonic": [0, 8, 13, 18, 26],
};

// -------------------- WebAudio Synth --------------------
function useAudio() {
  const ctxRef = useRef(null);
  const masterRef = useRef(null);
  const activeVoices = useRef(new Map()); // id -> { osc, gain }
  const [ready, setReady] = useState(false);

  function ensureContext() {
    if (!ctxRef.current) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
      ctxRef.current = ctx;
      masterRef.current = master;
    }
    return ctxRef.current;
  }

  const start = async () => {
    const ctx = ensureContext();
    if (ctx.state !== "running") await ctx.resume();
    setReady(true);
  };

  const noteOn = (freq, id, attack = 0.01, decay = 0.05, sustain = 0.7, release = 0.2, oscType = "sine") => {
    const ctx = ensureContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = oscType;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + attack);
    gain.gain.linearRampToValueAtTime(sustain, now + attack + decay);

    osc.connect(gain);
    gain.connect(masterRef.current);
    osc.start();

    activeVoices.current.set(id, { osc, gain });
  };

  const noteOff = (id, release = 0.2) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const v = activeVoices.current.get(id);
    if (!v) return;
    const now = ctx.currentTime;
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setValueAtTime(v.gain.gain.value, now);
    v.gain.gain.linearRampToValueAtTime(0, now + release);
    v.osc.stop(now + release + 0.01);
    setTimeout(() => {
      try { v.gain.disconnect(); v.osc.disconnect(); } catch {}
      activeVoices.current.delete(id);
    }, (release + 0.05) * 1000);
  };

  const setMasterGain = (val) => {
    if (!masterRef.current) return;
    masterRef.current.gain.value = val;
  };

  return { start, noteOn, noteOff, setMasterGain, ready };
}

// -------------------- Main Component --------------------
export default function Lumatone31TETApp() {
  // Grid & layout
  const [cols, setCols] = useState(11);
  const [rows, setRows] = useState(7);
  const [hexSize, setHexSize] = useState(36);
  const appRef = useRef(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Mapping and tuning
  const [aSteps, setASteps] = useState(INTERVALS_31.perfectFifth); // q-axis (+18)
  const [bSteps, setBSteps] = useState(INTERVALS_31.majorThird); // r-axis (+10)
  const [rootIndex, setRootIndex] = useState(0); // can be used to shift center
  const [a4Freq, setA4Freq] = useState(440);
  const [octaveShift, setOctaveShift] = useState(0);

  // UI & sound
  const [scaleName, setScaleName] = useState("Diatonic (heptatonic)");
  const [volume, setVolume] = useState(0.8);
  const [wave, setWave] = useState("sine");
  const [instrument, setInstrument] = useState("waveform"); // "waveform" | "piano" | "strings"
  const [attack, setAttack] = useState(0.01);
  const [decay, setDecay] = useState(0.06);
  const [sustain, setSustain] = useState(0.75);
  const [release, setRelease] = useState(0.2);
  const [labelMode, setLabelMode] = useState("steps"); // "steps" | "12-sharps" | "12-flats"

  const svgRef = useRef(null);
  const pointerToKey = useRef(new Map()); // pointerId -> hex.id

  // ------- Audio engine with basic instruments -------
  function useAudioWithInstruments() {
    const ctxRef = useRef(null);
    const masterRef = useRef(null);
    const active = useRef(new Map()); // id -> { stop }
    const [ready, setReady] = useState(false);

    function ensureContext() {
      if (!ctxRef.current) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx();
        const master = ctx.createGain();
        master.gain.value = 0.9;
        master.connect(ctx.destination);
        ctxRef.current = ctx;
        masterRef.current = master;
      }
      return ctxRef.current;
    }

    const start = async () => {
      const ctx = ensureContext();
      if (ctx.state !== "running") await ctx.resume();
      setReady(true);
    };

    function createVoice(freq, id, env, wave, instrument) {
      const ctx = ensureContext();
      const now = ctx.currentTime;

      // Common nodes
      const vca = ctx.createGain();
      vca.gain.setValueAtTime(0, now);

      let srcNodes = [];
      let filter = null;

      if (instrument === "waveform") {
        const osc = ctx.createOscillator();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now);
        osc.connect(vca);
        srcNodes.push(osc);
        osc.start();
      } else if (instrument === "piano") {
        // Simple subtractive piano-ish: two detuned sources + short attack, longer release; gentle lowpass
        filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(3000, now);
        filter.Q.value = 0.4;

        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        osc1.type = "triangle";
        osc2.type = "sawtooth";
        osc1.frequency.setValueAtTime(freq, now);
        osc2.frequency.setValueAtTime(freq * 1.003, now);

        const pre = ctx.createGain();
        pre.gain.setValueAtTime(0.7, now);

        osc1.connect(pre);
        osc2.connect(pre);
        pre.connect(filter);
        filter.connect(vca);

        srcNodes.push(osc1, osc2, pre, filter);
        osc1.start();
        osc2.start();
      } else if (instrument === "strings") {
        // Slow-attack strings: 3 detuned saws + lowpass
        filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2000, now);
        filter.Q.value = 0.7;

        const mkSaw = (detune) => {
          const o = ctx.createOscillator();
          o.type = "sawtooth";
          o.frequency.setValueAtTime(freq * detune, now);
          return o;
        };
        const o1 = mkSaw(1.0);
        const o2 = mkSaw(0.997);
        const o3 = mkSaw(1.004);

        const pre = ctx.createGain();
        pre.gain.setValueAtTime(0.5, now);

        o1.connect(pre); o2.connect(pre); o3.connect(pre);
        pre.connect(filter);
        filter.connect(vca);

        srcNodes.push(o1, o2, o3, pre, filter);
        o1.start(); o2.start(); o3.start();

        // Gentler default envelope for strings
        env = { attack: Math.max(env.attack, 0.05), decay: env.decay, sustain: Math.max(env.sustain, 0.7), release: Math.max(env.release, 0.4) };
      }

      // Envelope on VCA
      vca.connect(masterRef.current);
      vca.gain.cancelScheduledValues(now);
      vca.gain.setValueAtTime(0, now);
      vca.gain.linearRampToValueAtTime(1, now + env.attack);
      vca.gain.linearRampToValueAtTime(env.sustain, now + env.attack + env.decay);

      const stop = (rel) => {
        const t = ctx.currentTime;
        vca.gain.cancelScheduledValues(t);
        vca.gain.setValueAtTime(vca.gain.value, t);
        vca.gain.linearRampToValueAtTime(0, t + rel);
        // stop oscillators slightly after envelope reaches 0
        if (srcNodes) {
          srcNodes.forEach((n) => {
            try {
              if (n.stop) n.stop(t + rel + 0.01);
            } catch {}
          });
        }
        setTimeout(() => {
          try { vca.disconnect(); if (filter) filter.disconnect(); } catch {}
        }, (rel + 0.05) * 1000);
      };

      return { stop };
    }

    const noteOn = (freq, id, env, wave, instrument) => {
      const voice = createVoice(freq, id, env, wave, instrument);
      active.current.set(id, voice);
    };

    const noteOff = (id, release = 0.2) => {
      const v = active.current.get(id);
      if (!v) return;
      v.stop(release);
      active.current.delete(id);
    };

    const setMasterGain = (val) => {
      if (!masterRef.current) return;
      masterRef.current.gain.value = val;
    };

    return { start, noteOn, noteOff, setMasterGain, ready };
  }

  const { start, noteOn, noteOff, setMasterGain, ready } = useAudioWithInstruments();

  useEffect(() => {
    setMasterGain(volume);
  }, [volume, setMasterGain]);

  // A4 is at absolute index 0 by convention
  const a4Index = 0;

  // Build grid keys
  const keys = useMemo(() => {
    const list = [];
    const qRange = Math.floor(cols / 2);
    const rRange = Math.floor(rows / 2);

    for (let ri = -rRange; ri <= rRange; ri++) {
      for (let qi = -qRange; qi <= qRange; qi++) {
        const { x, y } = axialToPixel(qi, ri, hexSize);
        const poly = hexCorners(x, y, hexSize - 1);
        const absoluteIndex = rootIndex + qi * aSteps + ri * bSteps + octaveShift * INTERVALS_31.octave;
        list.push({ id: `${qi},${ri}`, q: qi, r: ri, x, y, polygon: poly, pitchIndex: absoluteIndex });
      }
    }
    return list;
  }, [cols, rows, hexSize, rootIndex, aSteps, bSteps, octaveShift]);

  // Determine SVG bounds
  const bounds = useMemo(() => {
    if (keys.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    keys.forEach((k) => {
      k.polygon.forEach((p) => {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      });
    });
    const pad = 20;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }, [keys]);

  // Pitch class (mod 31)
  function pc31(index) {
    let m = ((index % TET) + TET) % TET;
    return m;
  }

  // Note label maps (A4 at index 0 => pc 0 = A). Only label selected anchor steps to avoid misleading names.
  const LABELS_SHARP = {
    0: "A", 2: "A#", 5: "B", 8: "C", 10: "C#", 13: "D", 15: "D#", 18: "E", 21: "F", 23: "F#", 26: "G", 28: "G#"
  };
  const LABELS_FLAT = {
    0: "A", 3: "Bb", 5: "B", 8: "C", 10: "Db", 13: "D", 15: "Eb", 18: "E", 21: "F", 23: "Gb", 26: "G", 28: "Ab"
  };

  function labelFor(pc) {
    if (labelMode === "steps") return String(pc);
    if (labelMode === "12-sharps") return LABELS_SHARP[pc] || "";
    if (labelMode === "12-flats") return LABELS_FLAT[pc] || "";
    return String(pc);
  }

  // The selected scale as a set for quick membership testing
  const scaleSet = useMemo(() => new Set(SCALES[scaleName].map((s) => ((s % TET) + TET) % TET)), [scaleName]);

  function keyFill(k) {
    const inScale = scaleSet.has(pc31(k.pitchIndex));
    if (pc31(k.pitchIndex) === 0) return "fill-emerald-500"; // root highlight
    return inScale ? "fill-zinc-200" : "fill-white";
  }

  function keyStroke(k) {
    const inScale = scaleSet.has(pc31(k.pitchIndex));
    return inScale ? "stroke-zinc-500" : "stroke-zinc-300";
  }

  // Pointer interaction
  function screenToSvgPoint(e, svg) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const inv = ctm.inverse();
    const sp = pt.matrixTransform(inv);
    return { x: sp.x, y: sp.y };
  }

  function findKeyAt(svg, x, y) {
    for (const k of keys) {
      if (pointInPolygon(x, y, k.polygon)) return k;
    }
    return null;
  }

  const activePointerVoiceIds = useRef(new Map()); // pointerId -> voiceId
  const nextVoiceId = useRef(1);

  const envRef = useRef({ attack, decay, sustain, release });
  useEffect(() => { envRef.current = { attack, decay, sustain, release }; }, [attack, decay, sustain, release]);

  // Prevent default gesture behaviour on the SVG element (pinch-zoom, long-press context menu, etc.)
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    // enforce CSS-level properties too (some browsers respect these best)
    try {
      svg.style.touchAction = 'none';
      svg.style.WebkitTouchCallout = 'none';
      svg.style.msTouchAction = 'none';
      svg.style.userSelect = 'none';
    } catch (e) {}

    const prevent = (ev) => { try { ev.preventDefault(); } catch (e) {} };

    svg.addEventListener('contextmenu', prevent);
    // touch events must be registered with passive: false to allow preventDefault
    svg.addEventListener('touchstart', prevent, { passive: false });
    svg.addEventListener('touchmove', prevent, { passive: false });
    svg.addEventListener('touchend', prevent, { passive: false });
    svg.addEventListener('wheel', prevent, { passive: false });

    return () => {
      svg.removeEventListener('contextmenu', prevent);
      svg.removeEventListener('touchstart', prevent);
      svg.removeEventListener('touchmove', prevent);
      svg.removeEventListener('touchend', prevent);
      svg.removeEventListener('wheel', prevent);
    };
  }, []);

  const onPointerDown = async (e) => {
    // Best-effort prevent default built-in gestures
    try { e.preventDefault(); } catch (err) {}

    const svg = svgRef.current; if (!svg) return;
    if (!ready) await start();

    // setPointerCapture may throw NotFoundError in some edge cases (browser/platform quirk)
    // so call it safely inside try/catch. Prefer the currentTarget (the element where handler is attached).
    try {
      const targetEl = e.currentTarget || svg;
      if (targetEl && typeof targetEl.setPointerCapture === 'function') {
        targetEl.setPointerCapture(e.pointerId);
      }
    } catch (err) {
      // ignore - pointer might already be captured or invalid on some platforms
      // console.debug('setPointerCapture failed (ignored):', err);
    }

    const sp = screenToSvgPoint(e, svg);
    const key = findKeyAt(svg, sp.x, sp.y);
    if (key) {
      const voiceId = nextVoiceId.current++;
      activePointerVoiceIds.current.set(e.pointerId, voiceId);
      const freq = freqFromIndex(key.pitchIndex, a4Index, a4Freq);
      noteOn(freq, voiceId, envRef.current, wave, instrument);
      pointerToKey.current.set(e.pointerId, key.id);
    }
  };

  const onPointerMove = (e) => {
    try { e.preventDefault(); } catch (err) {}
    const svg = svgRef.current; if (!svg) return;
    if (!activePointerVoiceIds.current.has(e.pointerId)) return;
    const sp = screenToSvgPoint(e, svg);
    const key = findKeyAt(svg, sp.x, sp.y);
    const prevKeyId = pointerToKey.current.get(e.pointerId);
    if (!key) return;
    if (key.id !== prevKeyId) {
      const voiceId = activePointerVoiceIds.current.get(e.pointerId);
      noteOff(voiceId, envRef.current.release * 0.6);
      const newVoiceId = nextVoiceId.current++;
      activePointerVoiceIds.current.set(e.pointerId, newVoiceId);
      const freq = freqFromIndex(key.pitchIndex, a4Index, a4Freq);
      noteOn(freq, newVoiceId, envRef.current, wave, instrument);
      pointerToKey.current.set(e.pointerId, key.id);
    }
  };

  const onPointerUpOrCancel = (e) => {
    try { e.preventDefault(); } catch (err) {}
    const svg = svgRef.current; if (!svg) return;
    // releasePointerCapture may throw if there is no capture; guard with try/catch
    try {
      if (svg.hasPointerCapture && svg.hasPointerCapture(e.pointerId)) {
        svg.releasePointerCapture(e.pointerId);
      }
    } catch (err) {
      // ignore
    }

    const voiceId = activePointerVoiceIds.current.get(e.pointerId);
    if (voiceId !== undefined) {
      noteOff(voiceId, envRef.current.release);
      activePointerVoiceIds.current.delete(e.pointerId);
    }
    pointerToKey.current.delete(e.pointerId);
  };

  // Fullscreen
  const toggleFullscreen = async () => {
    const el = appRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      try { await el.requestFullscreen(); setIsFullscreen(true); } catch {}
    } else {
      try { await document.exitFullscreen(); setIsFullscreen(false); } catch {}
    }
  };

  const width = Math.max(640, Math.ceil(bounds.maxX - bounds.minX));
  const height = Math.max(isFullscreen ? window.innerHeight * 0.65 : 420, Math.ceil(bounds.maxY - bounds.minY));

  return (
    <div ref={appRef} className={`min-h-screen w-full ${isFullscreen ? 'bg-white' : 'bg-gradient-to-b from-zinc-50 to-zinc-100'} text-zinc-900`}>
      <div className="mx-auto max-w-6xl p-4 md:p-6">
        <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 mb-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-semibold tracking-tight">Lumatone 31‑TET Isomorphic Touch Keyboard</h1>
            <p className="text-sm text-zinc-600">Hex grid • Multitouch • WebAudio • Fifth/Third mapping (editable)</p>
          </div>
          <div className="flex flex-wrap gap-3 items-center">
            <button
              onClick={start}
              className="px-3 py-2 rounded-2xl bg-emerald-600 text-white shadow hover:bg-emerald-700 active:scale-[0.99]"
            >
              {ready ? "Audio Ready" : "Enable Audio"}
            </button>
            <button onClick={toggleFullscreen} className="px-3 py-2 rounded-2xl bg-zinc-900 text-white shadow hover:bg-zinc-800 active:scale-[0.99]">
              {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            </button>
            <label className="flex items-center gap-2 text-sm">
              Vol
              <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(parseFloat(e.target.value))} />
            </label>
          </div>
        </header>

        <section className="grid gap-3 md:grid-cols-3">
          <div className="col-span-2 rounded-2xl bg-white shadow p-3 md:p-4">
            <svg
              ref={svgRef}
              viewBox={`${bounds.minX} ${bounds.minY} ${width} ${height}`}
              style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
              className={`w-full ${isFullscreen ? 'h-[72vh]' : 'h-[56vh] md:h-[64vh]'} select-none rounded-xl ring-1 ring-zinc-200 bg-gradient-to-br from-white to-zinc-50`}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUpOrCancel}
              onPointerCancel={onPointerUpOrCancel}
            >
              {keys.map((k) => (
                <g key={k.id}>
                  <polygon
                    points={k.polygon.map((p) => `${p.x},${p.y}`).join(" ")}
                    className={`${keyFill(k)} ${keyStroke(k)} stroke-[1] cursor-pointer transition-[fill] duration-75`}
                  />
                  <text
                    x={k.x}
                    y={k.y + 4}
                    fontSize={12}
                    textAnchor="middle"
                    className="fill-zinc-700 select-none"
                  >
                    {labelFor(pc31(k.pitchIndex))}
                  </text>
                </g>
              ))}
            </svg>
          </div>

          <div className="rounded-2xl bg-white shadow p-4 space-y-4">
            <h2 className="font-medium">Controls</h2>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex flex-col gap-1">
                Columns
                <input type="range" min={5} max={19} value={cols} onChange={(e) => setCols(parseInt(e.target.value))} />
                <span className="text-xs text-zinc-500">{cols}</span>
              </label>
              <label className="flex flex-col gap-1">
                Rows
                <input type="range" min={3} max={13} value={rows} onChange={(e) => setRows(parseInt(e.target.value))} />
                <span className="text-xs text-zinc-500">{rows}</span>
              </label>
              <label className="flex flex-col gap-1">
                Hex Size
                <input type="range" min={20} max={64} value={hexSize} onChange={(e) => setHexSize(parseInt(e.target.value))} />
                <span className="text-xs text-zinc-500">{hexSize}px</span>
              </label>
              <label className="flex flex-col gap-1">
                Octave Shift
                <input type="range" min={-2} max={2} value={octaveShift} onChange={(e) => setOctaveShift(parseInt(e.target.value))} />
                <span className="text-xs text-zinc-500">{octaveShift}</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex flex-col gap-1">
                q‑axis (a)
                <select value={aSteps} onChange={(e) => setASteps(parseInt(e.target.value))} className="border rounded-xl px-2 py-1">
                  {Object.entries(INTERVALS_31).map(([name, steps]) => (
                    <option key={name} value={steps}>{name} (+{steps})</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                r‑axis (b)
                <select value={bSteps} onChange={(e) => setBSteps(parseInt(e.target.value))} className="border rounded-xl px-2 py-1">
                  {Object.entries(INTERVALS_31).map(([name, steps]) => (
                    <option key={name} value={steps}>{name} (+{steps})</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex flex-col gap-1">
                A4 (Hz)
                <input type="number" value={a4Freq} onChange={(e) => setA4Freq(parseFloat(e.target.value || "440"))} className="border rounded-xl px-2 py-1" />
              </label>
              <label className="flex flex-col gap-1">
                Instrument
                <select value={instrument} onChange={(e) => setInstrument(e.target.value)} className="border rounded-xl px-2 py-1">
                  <option value="waveform">Waveform (basic)</option>
                  <option value="piano">Piano (synth)</option>
                  <option value="strings">Strings (synth)</option>
                </select>
              </label>
            </div>

            {instrument === 'waveform' && (
              <div className="grid grid-cols-1 gap-3 text-sm">
                <label className="flex flex-col gap-1">
                  Waveform
                  <select value={wave} onChange={(e) => setWave(e.target.value)} className="border rounded-xl px-2 py-1">
                    {["sine", "triangle", "sawtooth", "square"].map((w) => (
                      <option key={w} value={w}>{w}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            <div className="grid grid-cols-4 gap-3 text-sm">
              <label className="flex flex-col gap-1">
                A
                <input type="range" min={0} max={0.5} step={0.005} value={attack} onChange={(e) => setAttack(parseFloat(e.target.value))} />
                <span className="text-xs text-zinc-500">{attack.toFixed(3)}s</span>
              </label>
              <label className="flex flex-col gap-1">
                D
                <input type="range" min={0} max={0.8} step={0.005} value={decay} onChange={(e) => setDecay(parseFloat(e.target.value))} />
                <span className="text-xs text-zinc-500">{decay.toFixed(3)}s</span>
              </label>
              <label className="flex flex-col gap-1">
                S
                <input type="range" min={0} max={1} step={0.01} value={sustain} onChange={(e) => setSustain(parseFloat(e.target.value))} />
                <span className="text-xs text-zinc-500">{sustain.toFixed(2)}</span>
              </label>
              <label className="flex flex-col gap-1">
                R
                <input type="range" min={0} max={1.2} step={0.005} value={release} onChange={(e) => setRelease(parseFloat(e.target.value))} />
                <span className="text-xs text-zinc-500">{release.toFixed(3)}s</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex flex-col gap-1">
                Labels
                <select value={labelMode} onChange={(e) => setLabelMode(e.target.value)} className="border rounded-xl px-2 py-1">
                  <option value="steps">31‑TET steps</option>
                  <option value="12-sharps">12‑TET labels (♯)</option>
                  <option value="12-flats">12‑TET labels (♭)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                Scale Highlight
                <select value={scaleName} onChange={(e) => setScaleName(e.target.value)} className="border rounded-xl px-2 py-1">
                  {Object.keys(SCALES).map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="text-xs text-zinc-500 leading-relaxed">
              <p>
                Tip: The mapping defaults to a Wicki‑Hayden‑like layout where moving right is +{INTERVALS_31.perfectFifth} (fifth) and moving down‑right is +{INTERVALS_31.majorThird} (third). Try other interval pairs for different isomorphic feels.
              </p>
              <p className="mt-1">Multitouch is supported. On mobile, tap the green button to enable audio first.</p>
            </div>
          </div>
        </section>

        <footer className="mt-6 text-xs text-zinc-500 text-center">
          <p>31‑TET step ratio ≈ {STEP_RATIO.toFixed(5)}. Perfect fifth ≈ +18 steps, perfect fourth ≈ +13 steps.</p>
        </footer>
      </div>
    </div>
  );
}
