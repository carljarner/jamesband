/* A lead sheet, drawn read only: a fixed A4 page of freely-positioned
 * elements (title boxes, bar lines, chord/plain text, repeat marks, arrows,
 * notation glyphs), driven entirely by `model.elements`. Sheets are made on
 * leadsheets.dk; here they can be transposed (a full re-render of the SVG,
 * cheap at the size of a lead sheet), printed and shared as a PDF, and the
 * gig pages use the same drawing for their lead-sheet PDF and live mode.
 */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const PAGE_W = 794, PAGE_H = 1123; // A4 portrait @ 96dpi
  const PAGE_MARGIN = 28;
  // Extra space above everything on a sheet (~0.5 cm): the page is drawn
  // from y = -PAGE_TOP_PAD, so the sheets' own coordinates stay as they are.
  const PAGE_TOP_PAD = 19;
  const ROW_MAX_CHORDS = 8; // chord slots per bar
  const REPEAT_MARK_W = 14;
  const REST_SIZE = 0.6; // a "-" rest's glyph size as a fraction of the row height; full size dwarfs the chords
  const SLOT_CHORD_PAD = 5; // gap between a slot's left edge and the chord in it, in bars with several slots
  const SLOT_CHORD_OVERHANG = 4; // how far the last chord of a crowded bar may run past its barline
  const CHORD_FONT_SIZE = 14; // a chord in a row's slot, unless it has to shrink to fit

  // Codepoints verified directly against fonts/MuseJazz.otf's cmap (this
  // font implements SMuFL's Rests range at the standard codepoints, but not
  // the "Individual notes" range -- notes instead use its Metronome Marks
  // glyphs, which are the same complete notehead+stem+flag shapes).
  const NOTE_CODES = {
    whole: '\uECA2', half: '\uECA3', quarter: '\uECA5', '8th': '\uECA7', '16th': '\uECA9',
  };
  const AUG_DOT = '\uECB7';
  const SIMILE_MARK = '\uE500';
  // The slash of the font's repeat signs (its outline, in 1/1000 em with y up,
  // as in the font), which a repeat of several bars is drawn with.
  const REPEAT_SLASH = 'M463 238L468 258L461 264C303 140 157 0 31 -166L19 -185L7 -212L0 -238L10 -242C136 -76 282 64 440 188L452 207Z';
  // A free-floating glyph (currently just the fermata tile) is drawn a bit
  // wider and shorter than its font glyph, so it reads better sitting over a
  // chord than the font's own proportions do.
  const GLYPH_SCALE_X = 1.15, GLYPH_SCALE_Y = 0.8;
  const REST_CODES = {
    whole: '\uE4E3', half: '\uE4E4', quarter: '\uE4E5', '8th': '\uE4E6', '16th': '\uE4E7',
  };

  // Note staff glyphs: unlike the rhythm-only notation above, these are the
  // font's real individual SMuFL glyphs (clefs, accidentals, noteheads,
  // flags) at their standard codepoints -- verified directly against the
  // font's outlines, not just its cmap.
  const CLEF_CODES = { treble: '\uE050', bass: '\uE062' };
  const ACCIDENTAL_CODES = { sharp: '\uE262', flat: '\uE260', natural: '\uE261' };
  const FLAG_CODES = { '8th-up': '\uE240', '8th-down': '\uE241', '16th-up': '\uE242', '16th-down': '\uE243' };
  // Half of each notehead glyph's advance width in em (the glyphs have no
  // side bearing, so that's also their ink half-width), measured from
  // fonts/MuseJazz.otf. Where a stem has to sit to actually touch the head.
  const NOTEHEAD_HALF_W_EM = { black: 0.1645, half: 0.182, whole: 0.2275 };
  function noteheadHalfW(duration, size) {
    if (duration >= 32) return NOTEHEAD_HALF_W_EM.whole * size;
    if (duration >= 16) return NOTEHEAD_HALF_W_EM.half * size;
    return NOTEHEAD_HALF_W_EM.black * size;
  }
  // Kept in step with `.el-notegroup-stem { stroke-width }` in style.css.
  const NOTESTAFF_STEM_W = 1.5;
  function noteheadCode(duration) {
    if (duration === 32 || duration === 48) return '\uE0A2'; // noteheadWhole
    if (duration === 16 || duration === 24) return '\uE0A3'; // noteheadHalf
    return '\uE0A4'; // noteheadBlack
  }

  // Rhythm bar: one bar, internally gridded at 32nd-note resolution -- even
  // though the finest value a sheet uses is a 16th (2 units), the extra
  // headroom keeps dotted values (which are always an even number of
  // 32nds: 3 sixteenths, 6 eighths, ...) landing on whole-unit boundaries.
  // A plain 16th rest is the default fill. The bar's actual total length and
  // beat grouping come from its time signature (numerator/denominator),
  // stored per-bar rather than assumed fixed at 4/4.
  function barTotalUnits(numerator, denominator) { return numerator * (32 / denominator); }
  function barBeatUnits(denominator) { return 32 / denominator; }
  // A slot can be longer than the group's own note: a quarter in an 8th
  // triplet takes two of its three places. Where each slot starts and how
  // many places it covers, plus the group's number (the places in all).
  function tupletSlots(cell) {
    let at = 0;
    const slots = cell.cells.map(sub => { const s = { start: at, span: sub.duration / cell.unit }; at += s.span; return s; });
    return { slots, places: at };
  }
  function staffBarUnits(el) { return barTotalUnits(el.numerator || 4, el.denominator || 4); }
  // A staff's flat cell list cut into bars of `barUnits` (no cell crosses a boundary).
  function splitStaffBars(cells, barUnits) {
    const bars = [[]];
    let used = 0;
    cells.forEach(c => {
      if (used >= barUnits) { bars.push([]); used = 0; }
      bars[bars.length - 1].push(c);
      used += c.duration;
    });
    return bars;
  }
  // Notes flagged short enough to beam (16th, 8th, dotted 8th).
  const BEAM_ELIGIBLE_DURATIONS = new Set([2, 4, 6]);

  // How narrow a bar can be squeezed is just every cell at its floor width
  // (see allocateCellWidths below) -- below that, cells would have to
  // overlap their neighbors to fit. A tuplet cell is one array entry but
  // draws `count` noteheads side by side, so it needs `count` floors' worth
  // of room, not one.
  const RHYTHM_MIN_CELL_PX = 8;
  function cellFloorSlots(cell) { return cell.type === 'tuplet' ? cell.cells.length : 1; }

  // Splits a bar's total pixel width `w` across its cells. While there's
  // enough room, each cell gets a share proportional to its duration (a
  // half note's slot is twice a quarter's), same as a plain uniform scale.
  // Once the bar is squeezed too narrow for that -- some cell's share
  // would dip below the minimum width a glyph needs to not overlap its
  // neighbor -- the squeeze no longer lands evenly. Every cell keeps its
  // floor width no matter what; the actual reduction comes out of
  // whichever cells still have slack above the floor, biggest-duration
  // (biggest gap) cells first, since a whole note or a half rest has far
  // more empty space in its slot than a 16th note does and so has far
  // more room to give up before it, too, is pulled down to the floor.
  // Standard "water-filling" allocation.
  function allocateCellWidths(cells, w) {
    const n = cells.length;
    // A tuplet cell needs `count` floors' worth of room (see cellFloorSlots),
    // everything else just one.
    const floors = cells.map(c => cellFloorSlots(c) * RHYTHM_MIN_CELL_PX);
    const weights = cells.map(c => c.duration);
    const totalWeight = weights.reduce((s, d) => s + d, 0);

    const proportional = weights.map(wt => (wt / totalWeight) * w);
    if (proportional.every((pw, i) => pw >= floors[i] - 1e-6)) return proportional;

    const result = new Array(n).fill(0);
    const active = new Set(cells.map((_, i) => i));
    let remaining = w;
    let remainingWeight = totalWeight;
    let changed = true;
    while (changed && active.size > 0) {
      changed = false;
      for (const i of Array.from(active)) {
        const share = (weights[i] / remainingWeight) * remaining;
        if (share <= floors[i]) {
          result[i] = floors[i];
          remaining -= floors[i];
          remainingWeight -= weights[i];
          active.delete(i);
          changed = true;
        }
      }
    }
    for (const i of active) result[i] = (weights[i] / remainingWeight) * remaining;
    return result;
  }
  function rhythmCellGlyph(cell) {
    if (cell.type === 'rest') {
      switch (cell.duration) {
        case 2: return REST_CODES['16th'];
        case 4: return REST_CODES['8th'];
        case 6: return REST_CODES['8th'] + AUG_DOT;
        case 8: return REST_CODES.quarter;
        case 12: return REST_CODES.quarter + AUG_DOT;
        case 16: return REST_CODES.half;
        case 32: return REST_CODES.whole;
        default: return REST_CODES['16th'];
      }
    }
    switch (cell.duration) {
      case 2: return NOTE_CODES['16th'];
      case 4: return NOTE_CODES['8th'];
      case 6: return NOTE_CODES['8th'] + AUG_DOT;
      case 8: return NOTE_CODES.quarter;
      case 12: return NOTE_CODES.quarter + AUG_DOT;
      case 16: return NOTE_CODES.half;
      case 24: return NOTE_CODES.half + AUG_DOT;
      case 32: return NOTE_CODES.whole;
      case 48: return NOTE_CODES.whole + AUG_DOT;
      default: return REST_CODES['16th'];
    }
  }

  /* ---------- Articulations (staccato / accent / fermata) ---------- */
  // Draws a note's articulations relative to its own ink. Staccato and accent
  // go on the notehead's side, away from the stem (staccato closest, accent
  // beyond it): below the note when `headSide` is 1 (stem up, the default and
  // always so on a rhythm bar), above it when -1 (stem down). A fermata always
  // goes above, beyond anything else there. `anchor` is `{ aboveX, aboveY,
  // belowX, belowY }`: the x to center the glyphs on above/below, and the
  // highest / lowest ink of the note itself (stem tip or beam, notehead, ...).
  // `unit` is a size reference (roughly the note's staff/bar height).
  function articulationMetrics(unit) {
    return { gap: unit * 0.08, margin: unit * 0.1, stroke: Math.max(1.1, unit * 0.045), dotR: Math.max(1.4, unit * 0.055), accentHalfH: unit * 0.12 };
  }
  // How far the staccato/accent stack reaches past the head (margin included).
  function headArticulationDepth(articulations, unit) {
    const m = articulationMetrics(unit);
    let d = 0;
    if (articulations.includes('staccato')) d += 2 * m.dotR + m.gap;
    if (articulations.includes('accent')) d += 2 * m.accentHalfH;
    return d ? m.margin + d : 0;
  }
  // How far a note's articulations reach beyond its own ink on one side
  // (`side` 1 = below, -1 = above), so a tie can clear them. 0 when there are
  // none there.
  function articulationDepth(articulations, unit, side, headSide = 1) {
    if (!articulations || !articulations.length) return 0;
    const m = articulationMetrics(unit);
    let d = side === headSide ? headArticulationDepth(articulations, unit) : 0;
    if (side < 0 && articulations.includes('fermata')) d += m.margin + unit * 0.32;
    return d;
  }
  function drawArticulations(container, anchor, articulations, unit, headSide = 1) {
    if (!articulations || !articulations.length) return;
    const { gap, margin, stroke, dotR, accentHalfH } = articulationMetrics(unit);
    const x = headSide > 0 ? anchor.belowX : anchor.aboveX;
    // The edge of the next glyph nearest the note; moves away from it.
    let edge = headSide > 0 ? anchor.belowY + margin : anchor.aboveY - margin;
    if (articulations.includes('staccato')) {
      container.appendChild(svgCircle(x, edge + headSide * dotR, dotR, { cls: 'el-artic-dot' }));
      edge += headSide * (2 * dotR + gap);
    }
    if (articulations.includes('accent')) {
      const w = unit * 0.34, hh = accentHalfH;
      const cy = edge + headSide * hh;
      container.appendChild(svgPath(`M ${x - w / 2} ${cy - hh} L ${x + w / 2} ${cy} L ${x - w / 2} ${cy + hh}`,
        { cls: 'el-artic-line', 'stroke-width': stroke }));
    }
    if (articulations.includes('fermata')) { // an arc with a dot under its middle
      const cx = anchor.aboveX;
      const base = anchor.aboveY - margin - (headSide < 0 ? headArticulationDepth(articulations, unit) : 0);
      const w = unit * 0.6, rise = unit * 0.3;
      container.appendChild(svgPath(
        `M ${cx - w / 2} ${base} C ${cx - w / 2} ${base - rise * 1.35}, ${cx + w / 2} ${base - rise * 1.35}, ${cx + w / 2} ${base}`,
        { cls: 'el-artic-line', 'stroke-width': stroke }));
      container.appendChild(svgCircle(cx, base - rise * 0.22, Math.max(1.3, unit * 0.05), { cls: 'el-artic-dot' }));
    }
  }

  /* ---------- Ties ---------- */
  // `tie: true` on a note joins it to the note right after it in reading
  // order: across a barline, and into, within or out of a tuplet (a tuplet
  // slot is addressed by `subIdx`, see cellPlaces). It is only drawn while
  // that next place is a note.
  function noteAt(cells, idx, subIdx = null) {
    const c = cells[idx];
    return c && subIdx != null ? c.cells[subIdx] : c;
  }
  // The place right after (idx, subIdx): the tuplet's next slot, else the
  // next cell (its first slot, if it is a tuplet). Null at the end.
  function nextPlace(cells, idx, subIdx = null) {
    const c = cells[idx];
    if (subIdx != null && subIdx < c.cells.length - 1) return { idx, subIdx: subIdx + 1 };
    const n = cells[idx + 1];
    if (!n) return null;
    return { idx: idx + 1, subIdx: n.type === 'tuplet' ? 0 : null };
  }
  function canTieCell(cells, idx, subIdx = null) {
    const c = noteAt(cells, idx, subIdx), next = nextPlace(cells, idx, subIdx);
    return !!c && c.type === 'note' && !!next && noteAt(cells, next.idx, next.subIdx).type === 'note';
  }
  function isTiedToNext(cells, idx, subIdx = null) { return canTieCell(cells, idx, subIdx) && !!noteAt(cells, idx, subIdx).tie; }
  // Every note and rest in reading order, tuplet slots included, as `{ idx, subIdx, cell }`.
  function cellPlaces(cells) {
    const out = [];
    cells.forEach((c, idx) => {
      if (c.type === 'tuplet') c.cells.forEach((cell, subIdx) => out.push({ idx, subIdx, cell }));
      else out.push({ idx, subIdx: null, cell: c });
    });
    return out;
  }

  /* ---------- Slurs ---------- */
  // A slur runs from a note marked `slurStart` to the next note after it
  // marked `slurEnd`, in reading order (tuplet slots included). Slurs don't
  // overlap, but one may end on the note the next one starts on.
  // `slurSpans` pairs them up, as `{ from, to }` indexes into cellPlaces.
  function slurSpans(cells) {
    const spans = [];
    let open = null;
    cellPlaces(cells).forEach((p, k) => {
      if (p.cell.type !== 'note') return;
      if (open != null && p.cell.slurEnd) { spans.push({ from: open, to: k }); open = null; }
      if (p.cell.slurStart && open == null) open = k;
    });
    return spans;
  }
  // A tie is a crescent, thickest in the middle, from (x1, y1) to (x2, y2),
  // bowing down (`dir` 1) or up (-1). `unit` is a size reference (roughly the
  // staff / bar height). A slur is drawn the same way, with its own `bulge`
  // (how far the control points stand off the line; the curve itself peaks
  // at 3/4 of that).
  function drawTie(container, x1, y1, x2, y2, dir, unit, bulgeOverride = null) {
    const len = x2 - x1;
    if (len < 2) return;
    const thick = Math.max(1.3, unit * 0.06);
    const bulge = bulgeOverride != null ? Math.max(bulgeOverride, thick + unit * 0.05) : clamp(len * 0.25, thick + unit * 0.05, unit * 0.32);
    const k = len * 0.28;
    container.appendChild(svgPath(
      `M ${x1} ${y1} C ${x1 + k} ${y1 + dir * bulge}, ${x2 - k} ${y2 + dir * bulge}, ${x2} ${y2} ` +
      `C ${x2 - k} ${y2 + dir * (bulge - thick)}, ${x1 + k} ${y1 + dir * (bulge - thick)}, ${x1} ${y1} Z`,
      { cls: 'el-tie' }));
  }

  /* ---------- Tuplet grouping marks ---------- */
  // The number is sized here (inline, so it scales with the staff instead of
  // the stylesheet's fixed size) and placed by its digit height, which is
  // about 0.72 of the font size.
  const TUPLET_DIGIT_H = 0.72;
  function tupletNumberText(number, x, baselineY, numberSize) {
    return svgText(String(number), x, baselineY, {
      cls: 'el-tuplet-number', anchor: 'middle', size: numberSize, style: `font-size:${numberSize}px`,
    });
  }
  // A run of tuplet sub-notes that's beamed together (an eighth-note
  // triplet whose 3 slots are all notes) reads as one group from the beam
  // alone -- it just needs its number ("3", "5") centered over it, no bracket. `y` is the
  // beam's own y, `beamThick` its thickness; the number sits clear of it on the
  // beam's outer side (`dir` 1 = below the beam, -1 = above, matching a stem
  // pointing that way).
  function drawTupletNumber(container, x1, x2, y, dir, numberSize, number = 3, beamThick = 0) {
    const clear = beamThick / 2 + numberSize * 0.3;
    const baseline = dir < 0 ? y - clear : y + clear + numberSize * TUPLET_DIGIT_H;
    container.appendChild(tupletNumberText(number, (x1 + x2) / 2, baseline, numberSize));
  }
  // Anything else (a quarter-note triplet, never beam-eligible, or any
  // triplet with a rest in it) gets a real bracket instead: two short
  // horizontal strokes in from the group's outer x's, leaving a gap at the
  // middle for the number (centered on the line), each end bent toward the
  // notes with a short tick. `dir` 1 draws it below the notes (ticks pointing
  // up into them), -1 above (ticks pointing down).
  function drawTupletBracket(container, x1, x2, y, dir, tickLen, numberSize, number = 3) {
    const gap = Math.min((x2 - x1) * 0.34, numberSize * 1.3);
    const midL = (x1 + x2) / 2 - gap / 2, midR = (x1 + x2) / 2 + gap / 2;
    if (midL > x1) container.appendChild(svgLine(x1, y, midL, y, { cls: 'el-tuplet-bracket' }));
    if (x2 > midR) container.appendChild(svgLine(midR, y, x2, y, { cls: 'el-tuplet-bracket' }));
    container.appendChild(svgLine(x1, y, x1, y - dir * tickLen, { cls: 'el-tuplet-bracket' }));
    container.appendChild(svgLine(x2, y, x2, y - dir * tickLen, { cls: 'el-tuplet-bracket' }));
    container.appendChild(tupletNumberText(number, (x1 + x2) / 2, y + numberSize * TUPLET_DIGIT_H / 2, numberSize));
  }

  /* ---------- Note staff (pitched notation) ---------- */
  // A staff position is a clef-independent integer step: 0 = bottom line, 1
  // = space above it, 2 = next line, ... 8 = top line (even = line, odd =
  // space); negative/>8 extend onto ledger lines. Changing an element's clef
  // never touches its notes' stored positions -- the same step sounding a
  // different pitch under a different clef is correct notation behavior,
  // not something to "fix."
  const STAFF_PITCH_MIN = -6, STAFF_PITCH_MAX = 14, STAFF_DEFAULT_PITCH = 4;
  // Ledger positions needed to reach `position`: every even step strictly
  // between the staff and the note (inclusive of the note's own position if
  // it itself sits on a line), so a note in a ledger space gets the line(s)
  // below/above it but nothing drawn through its own notehead.
  function ledgerStepsFor(position) {
    const steps = [];
    if (position <= -2) {
      for (let s = -2; s >= Math.ceil(position / 2) * 2; s -= 2) steps.push(s);
    } else if (position >= 10) {
      for (let s = 10; s <= Math.floor(position / 2) * 2; s += 2) steps.push(s);
    }
    return steps;
  }

  // Key signature: a signed sharp/flat count, own to each note staff. The circle-of-fifths
  // orders below double as both "which letters are altered" and, combined
  // with a fixed per-clef glyph-position table, "where the signature is
  // drawn" -- the latter is a fixed engraving convention, not derived from
  // the former.
  const KEYSIG_SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const KEYSIG_FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  function alteredLettersForKeySignature(k) {
    if (k > 0) return new Set(KEYSIG_SHARP_ORDER.slice(0, k));
    if (k < 0) return new Set(KEYSIG_FLAT_ORDER.slice(0, -k));
    return new Set();
  }
  const KEYSIG_GLYPH_POSITIONS = {
    treble: { sharp: [8, 5, 9, 6, 3, 7, 4], flat: [4, 7, 3, 6, 2, 5, 1] },
    bass: { sharp: [6, 3, 7, 4, 1, 5, 2], flat: [2, 5, 1, 4, 0, 3, -1] },
  };
  // Everything before the notes scales with the staff height `h`. The clef
  // is drawn at the full staff height on the smallest staff, but grows
  // slower than the staff above that (CLEF_GROWTH of its rate), so a big
  // staff doesn't get an outsized clef. Each glyph's room is its own ink
  // width (advance widths measured from fonts/MuseJazz.otf, in em; the glyphs
  // have no side bearing) plus gaps, so the clef never runs into the key.
  // Either can be hidden (`hideClef` / `hideKey`), which frees its room;
  // hiding the key only hides the drawing -- the notes still follow it.
  const CLEF_GROWTH = 0.7;
  const CLEF_FULL_SIZE_H = 24; // the smallest staff leadsheets.dk allows
  const CLEF_ADVANCE_EM = { treble: 0.711, bass: 0.906 };
  const KEYSIG_ADVANCE_EM = { sharp: 0.28, flat: 0.234 };
  const KEYSIG_SIZE = 0.65, KEYSIG_STEP = 0.3; // glyph size and spacing, per unit of staff height
  function clefSize(h) { return h <= CLEF_FULL_SIZE_H ? h : CLEF_FULL_SIZE_H + (h - CLEF_FULL_SIZE_H) * CLEF_GROWTH; }
  function notestaffClefWidth(el) {
    if (el.hideClef) return el.h * 0.1;
    return el.h * 0.03 + CLEF_ADVANCE_EM[el.clef || 'treble'] * clefSize(el.h) + el.h * 0.12;
  }
  function notestaffKeySigWidth(el, k = displayedKeySignature(el)) {
    if (!k || el.hideKey) return 0;
    return (Math.abs(k) - 1) * KEYSIG_STEP * el.h + KEYSIG_ADVANCE_EM[k > 0 ? 'sharp' : 'flat'] * KEYSIG_SIZE * el.h + el.h * 0.2;
  }
  // The time signature is off unless `showTime` is set. Its digits are drawn
  // two staff spaces tall (SMuFL timeSig0-9, advance widths in em measured
  // from MuseJazz.otf); common/cut time use their own symbol.
  const TIMESIG_DIGIT_EM = [0.317, 0.255, 0.313, 0.322, 0.370, 0.312, 0.318, 0.311, 0.339, 0.324];
  const TIMESIG_SYMBOL_EM = 0.724, TIMESIG_SIZE = 0.86, TIMESIG_SYMBOL_SIZE = 0.42;
  function timeSigNumberEm(n) { return String(n).split('').reduce((w, d) => w + TIMESIG_DIGIT_EM[Number(d)], 0); }
  function timeSigInkWidth(el) {
    return el.timeSymbol
      ? TIMESIG_SYMBOL_EM * TIMESIG_SYMBOL_SIZE * el.h
      : Math.max(timeSigNumberEm(el.numerator || 4), timeSigNumberEm(el.denominator || 4)) * TIMESIG_SIZE * el.h;
  }
  function notestaffTimeSigWidth(el) {
    if (!el.showTime) return 0;
    return timeSigInkWidth(el) + el.h * 0.25;
  }
  function notestaffLeadWidth(el) {
    return notestaffClefWidth(el) + notestaffKeySigWidth(el) + notestaffTimeSigWidth(el) + el.h * 0.13;
  }
  // The width the notes get as drawn. `el.w` is stored for the staff's own
  // key; transposing the sheet redraws the signature with more or fewer
  // accidentals, and the notes give up or take that room so the staff keeps
  // its overall length -- unless they can't be squeezed that far (see
  // staffMinWidth).
  function staffKeyShift(el) {
    return notestaffKeySigWidth(el, el.keySignature || 0) - notestaffKeySigWidth(el);
  }
  function staffNotesWidth(el) {
    return Math.max(el.w + staffKeyShift(el), staffMinWidth(el));
  }
  // Bottom line = step 0, top line = step 8, so the full 5-line staff spans
  // el.h; el.h/8 is one staff step in pixels.
  function pitchToY(position, el) {
    return el.y + el.h - position * (el.h / 8);
  }
  // Where a staff's cells go, bar by bar. Every bar gets an equal share of the
  // staff's width `w`, and its cells are spread inside it with a little air
  // after the opening barline and before the closing one. Without that, the
  // first head of every bar after the first sat right on the barline (a head
  // is drawn from the start of its cell, which lies flush against it), while
  // the last note of the bar before had a whole cell of room.
  // Returns per-cell `widths` and `offsets` (from the staff's first bar) and
  // the `barlines` between bars (also from there, the closing one not counted).
  function staffBarPads(el) {
    const size = el.h * 0.65;
    return { left: size * 0.4, right: size * 0.2 };
  }
  function staffLayout(el, cells, w) {
    const bars = splitStaffBars(cells, staffBarUnits(el));
    const barW = w / bars.length;
    const { left, right } = staffBarPads(el);
    const widths = [], offsets = [], barlines = [];
    bars.forEach((barCells, b) => {
      const start = b * barW;
      if (b > 0) barlines.push(start);
      let px = start + left;
      allocateCellWidths(barCells, Math.max(barW - left - right, 0)).forEach(cw => {
        widths.push(cw);
        offsets.push(px);
        px += cw;
      });
    });
    return { widths, offsets, barlines };
  }
  // The narrowest a staff can be squeezed: every cell of its fullest bar at
  // its floor width (see allocateCellWidths), plus the bar padding, per bar.
  function staffMinWidth(el) {
    const bars = splitStaffBars(el.cells, staffBarUnits(el));
    const { left, right } = staffBarPads(el);
    const floorSlots = bars.map(b => b.reduce((s, c) => s + cellFloorSlots(c), 0));
    return bars.length * (Math.max(...floorSlots) * RHYTHM_MIN_CELL_PX + left + right);
  }

  let model = JSON.parse(JSON.stringify(initialSheet));
  model.elements = model.elements || [];

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // Sheets are made and edited on leadsheets.dk; here they're only viewed:
  // see the sheet, transpose it, follow its links and print it. A screen
  // too narrow for the three columns side by side gets the narrow layout,
  // and a phone-sized one the phone layout.
  const viewerMQ = matchMedia('(max-width: 700px)');
  const narrowMQ = matchMedia('(max-width: 1199px)');
  // The PDF of the current render (see "sheet as PDF"); any re-render makes
  // it stale.
  let sheetPdf = null;
  // The singer drawn in the top left corner -- set only while building a
  // gig's lead-sheet PDF (see buildLeadSheetBundle).
  let bundleSinger = '';

  /* ---------- small SVG and DOM helpers ---------- */
  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'cls') el.setAttribute('class', v);
      else el.setAttribute(k, v);
    }
    return el;
  }
  function svgRect(x, y, w, h, opts = {}) { return svgEl('rect', { x, y, width: w, height: h, ...opts }); }
  function svgLine(x1, y1, x2, y2, opts = {}) { return svgEl('line', { x1, y1, x2, y2, ...opts }); }
  function svgCircle(cx, cy, r, opts = {}) { return svgEl('circle', { cx, cy, r, ...opts }); }
  function svgGroup(opts = {}) { return svgEl('g', opts); }
  function svgPath(d, opts = {}) { return svgEl('path', { d, fill: 'none', ...opts }); }
  function svgText(text, x, y, opts = {}) {
    const el = svgEl('text', { x, y, 'text-anchor': opts.anchor || 'start', 'font-size': opts.size || 13, ...opts });
    el.textContent = text;
    return el;
  }

  function mk(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  const _measureCanvas = document.createElement('canvas');
  const _measureCtx = _measureCanvas.getContext('2d');
  function measureTextWidth(text, size, font) {
    _measureCtx.font = `${size}px ${font || 'MuseJazzText, cursive'}`;
    return _measureCtx.measureText(text || '').width;
  }

  /* ---------- transposing ---------- */
  // The stored chords are always in the sheet's original key. Transposing is a
  // view: displayChord() is what gets drawn. The state is per page view; it
  // is never saved with the sheet.
  const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const NOTE_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const FLAT_MAJOR_ROOTS = [1, 3, 5, 8, 10]; // Db Eb F Ab Bb
  const transposeState = { semitones: 0, flats: false, flatsChosen: false };
  // Whether what's drawn differs from what's stored: transposed, or -- in the
  // sheet's own key -- spelled with the other accidentals (C# for Db) because
  // that was picked in the transpose box.
  function respelled() {
    const t = transposeState;
    return !!t.semitones || (t.flatsChosen && t.flats !== keyPrefersFlats(model.key));
  }

  function noteSemitone(letter, acc) {
    const shift = acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : 0;
    return (NOTE_SEMITONE[letter.toUpperCase()] + shift + 12) % 12;
  }
  // `lower`: a slash bass may be written in lower case (B7/d#), and stays so.
  function noteName(semitone, flats, lower) {
    const name = (flats ? FLAT_NAMES : SHARP_NAMES)[((semitone % 12) + 12) % 12];
    return lower ? name.charAt(0).toLowerCase() + name.slice(1) : name;
  }

  // The root of a chord symbol: its letter and accidental. A # or b straight
  // after the letter belongs to the root (Bb7, F#m, A#9), except before a
  // number that is not a chord number: A#4 is A with a #4, not A# with a 4.
  // parseChordSegments and transposeChordText both read roots through this, so
  // drawing and transposing can't disagree.
  const ROOT_ACCIDENTAL_NUMBERS = new Set(['5', '6', '7', '9', '11', '13', '69']);
  function readChordRoot(s) {
    const m = /^([A-G])([#b♯♭])?/.exec(s);
    if (!m) return null;
    let acc = m[2] || '';
    if (acc) {
      const num = /^\d+/.exec(s.slice(m[0].length));
      if (num && !ROOT_ACCIDENTAL_NUMBERS.has(num[0])) acc = '';
    }
    return { letter: m[1], acc, length: 1 + acc.length };
  }

  // Same reading of a chord as parseChordSegments: a root letter and its
  // accidental, then a slash bass unless the "/" is part of a number (6/9) or a
  // bracket. Everything between them (m7b5, (#11) ...) is intervals and stays.
  // Shorthand and other text without a root (-, r, N.C., x2) is left alone.
  // With `semitones` 0 it just respells the notes (C# as Db) by `flats`.
  function transposeChordText(text, semitones, flats) {
    const s = String(text || '');
    // A chord box holding just a new bass note ("/d") means "same chord as
    // last written, new bass" -- there's no root to read, but the bass note
    // itself is still a real note and needs transposing like any other.
    if (s[0] === '/') {
      const bass = /^\/([A-Ga-g])([#b♯♭])?/.exec(s);
      if (!bass) return s;
      return '/' + noteName(noteSemitone(bass[1], bass[2]) + semitones, flats, bass[1] === bass[1].toLowerCase())
        + s.slice(bass[0].length);
    }
    const root = readChordRoot(s);
    if (!root) return s;
    let out = noteName(noteSemitone(root.letter, root.acc) + semitones, flats);
    let rest = s.slice(root.length);
    let depth = 0, slash = -1;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i];
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if (c === '/' && !depth && !/\d/.test(rest[i + 1] || '')) { slash = i; break; }
    }
    if (slash >= 0) {
      const bass = /^([A-Ga-g])([#b♯♭])?/.exec(rest.slice(slash + 1));
      if (bass) {
        out += rest.slice(0, slash + 1)
          + noteName(noteSemitone(bass[1], bass[2]) + semitones, flats, bass[1] === bass[1].toLowerCase());
        rest = rest.slice(slash + 1 + bass[0].length);
      }
    }
    return out + rest;
  }

  // The sheet's key text ("Am", "Bb", "F# minor") as a root plus what follows it.
  function parseKey(str) {
    const m = /^\s*([A-Ga-g])([#b♯♭])?(.*?)\s*$/.exec(String(str || ''));
    if (!m) return null;
    return { semitone: noteSemitone(m[1], m[2]), acc: m[2] || '', suffix: m[3], minor: /^\s*(?:m(?!aj)|[Mm]in|-)/.test(m[3]) };
  }
  // Which spelling a key is written in: flat keys by their relative major
  // (Ebm counts as flat although its major is Gb).
  function semitonePrefersFlats(semitone, minor) {
    const major = minor ? (semitone + 3) % 12 : semitone;
    return FLAT_MAJOR_ROOTS.includes(major) || (minor && major === 6);
  }
  function keyPrefersFlats(str) {
    const k = parseKey(str);
    if (!k) return false;
    return k.acc ? k.acc === 'b' || k.acc === '♭' : semitonePrefersFlats(k.semitone, k.minor);
  }
  // Whole tones, like a singer says it: Am -> Bm is "1 up", Am -> G#m "0.5 down".
  function formatAmount(semitones) {
    if (!semitones) return 'original';
    return `${Math.abs(semitones) / 2} ${semitones > 0 ? 'up' : 'down'}`;
  }

  function displayChord(text) {
    const t = transposeState;
    return respelled() ? transposeChordText(text, t.semitones, t.flats) : text;
  }
  // The key as it should read now: the sheet's own text until transposed.
  function transposedKeyName() {
    const k = parseKey(model.key);
    const t = transposeState;
    if (!k || !respelled()) return String(model.key || '').trim();
    return noteName(k.semitone + t.semitones, t.flats) + k.suffix;
  }

  /* ---------- note staff: key and transposing ---------- */
  // Stored staff data is in the sheet's original key, exactly like the chords;
  // transposing only changes what is drawn (see renderNoteStaffEl).
  const mod12 = n => ((n % 12) + 12) % 12;
  // The key signature (-7..7) of the major key on tonic `pc`; where two spell
  // the same pitch (B / Cb, F# / Gb, C# / Db) `flats` picks.
  function sigForTonic(pc, flats) {
    const r = mod12(7 * pc);
    if (r <= 4) return r;
    if (r >= 8) return r - 12;
    return flats ? r - 12 : r;
  }
  function transposeKeySignature(sig, semitones, flats) {
    return sigForTonic(mod12(7 * sig) + semitones, flats);
  }
  // The signature drawn for a staff: transposed with the sheet.
  function displayedKeySignature(el) {
    const t = transposeState;
    return respelled() ? transposeKeySignature(el.keySignature || 0, t.semitones, t.flats) : (el.keySignature || 0);
  }

  const LETTERS_FROM_C = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  // A staff step's diatonic index (octave * 7 + letter counted from C) at the
  // bottom line: E4 in treble, G2 in bass.
  const STAFF_CLEF_DIATONIC_BASE = { treble: 30, bass: 18 };
  function keySigAlteration(letter, sig) {
    return alteredLettersForKeySignature(sig).has(letter) ? (sig > 0 ? 1 : -1) : 0;
  }
  // Moves one note of a staff from the key signature `fromSig` to `toSig`,
  // `semitones` up, and spells it there: a letter the new signature already
  // alters when that gives the pitch, else a natural, else a sharp or flat
  // (flat under a flat signature, or in C when `flats`). The accidental is
  // only set when the signature doesn't already say it. Returns the new
  // {pitch, accidental}; the notes always stay within the staff's range.
  function transposeStaffNote(cell, clef, fromSig, toSig, semitones, flats) {
    const step = cell.pitch != null ? cell.pitch : STAFF_DEFAULT_PITCH;
    const diatonic = STAFF_CLEF_DIATONIC_BASE[clef] + step;
    const letter = LETTERS_FROM_C[diatonic % 7];
    const oct = Math.floor(diatonic / 7);
    const alt = cell.accidental === 'sharp' ? 1 : cell.accidental === 'flat' ? -1
      : cell.accidental === 'natural' ? 0 : keySigAlteration(letter, fromSig);
    const pc = mod12(oct * 12 + NOTE_SEMITONE[letter] + alt + semitones);

    let newLetter = LETTERS_FROM_C.find(l => mod12(NOTE_SEMITONE[l] + keySigAlteration(l, toSig)) === pc);
    let newAlt = newLetter ? keySigAlteration(newLetter, toSig) : 0;
    if (!newLetter) {
      newLetter = LETTERS_FROM_C.find(l => NOTE_SEMITONE[l] === pc);
      if (!newLetter) {
        const useFlats = toSig < 0 || (toSig === 0 && flats);
        newLetter = LETTERS_FROM_C.find(l => NOTE_SEMITONE[l] === mod12(pc + (useFlats ? 1 : -1)));
        newAlt = useFlats ? -1 : 1;
      }
    }
    // The letter's own octave (a Cb or B# lands in the neighbouring one).
    const absSemi = oct * 12 + NOTE_SEMITONE[letter] + alt + semitones;
    const newOct = (absSemi - newAlt - NOTE_SEMITONE[newLetter]) / 12;
    let pitch = newOct * 7 + LETTERS_FROM_C.indexOf(newLetter) - STAFF_CLEF_DIATONIC_BASE[clef];
    while (pitch > STAFF_PITCH_MAX) pitch -= 7;
    while (pitch < STAFF_PITCH_MIN) pitch += 7;
    const accidental = newAlt === keySigAlteration(newLetter, toSig) ? null
      : newAlt > 0 ? 'sharp' : newAlt < 0 ? 'flat' : 'natural';
    return { pitch, accidental };
  }
  // A note of `el` as it's drawn: transposed with the sheet, else as stored.
  function displayedStaffNote(el, cell) {
    const t = transposeState;
    if (!respelled()) return { pitch: cell.pitch != null ? cell.pitch : STAFF_DEFAULT_PITCH, accidental: cell.accidental || null };
    return transposeStaffNote(cell, el.clef || 'treble', el.keySignature || 0, displayedKeySignature(el), t.semitones, t.flats);
  }
  // A loose key signature to C cancels the key before it (`cancel`, a signed
  // count stored like `keySignature`) with naturals. The cancelled key moves
  // with the sheet too, but the naturals only show while the key as shown is C.
  function displayedCancel(el) {
    const t = transposeState;
    const c = el.cancel || 0;
    return c && respelled() ? transposeKeySignature(c, t.semitones, t.flats) : c;
  }
  // What a loose key signature draws: `{ positions, code }`, or null for C with nothing to cancel.
  function looseKeySigGlyphs(el) {
    const k = displayedKeySignature(el);
    const c = k ? 0 : displayedCancel(el);
    if (!k && !c) return null;
    const kind = (k || c) > 0 ? 'sharp' : 'flat';
    return {
      positions: KEYSIG_GLYPH_POSITIONS[el.clef || 'treble'][kind].slice(0, Math.abs(k || c)),
      code: ACCIDENTAL_CODES[k ? kind : 'natural'],
      advance: k ? KEYSIG_ADVANCE_EM[kind] * KEYSIG_SIZE * el.h : measureTextWidth(ACCIDENTAL_CODES.natural, KEYSIG_SIZE * el.h, 'MuseJazz'),
    };
  }

  // Splits a chord symbol into runs, the way it's engraved on a real chart.
  // Each run has a `kind` (see CHORD_RUN_STYLE): `base` -- the root letter,
  // quality words (m, maj, dim, sus, add...); `acc` -- the root's accidental,
  // raised and a bit smaller; `sup` -- raised: extension numbers and altered
  // tones (F#m7 -> F + ^# + m + ^7,
  // Cm7b5 -> C + m + ^7b5, C7(#11) -> C + ^7(#11), Ao7 -> A + ^o7); `bass` -- a slash bass
  // note, smaller and dropped a little (Bb7/D -> B + ^b + ^7 + /D); `bassSup`
  // -- that bass note's own accidental, raised within the small run.
  // The stored text stays plain; this only affects how it's drawn.
  const CHORD_TRIANGLE_GLYPH = '\uE18A'; // MuseJazz Text's csymMajorSeventh
  function parseChordSegments(text) {
    const s = String(text || '');
    const segs = [];
    const push = (t, kind) => {
      if (!t) return;
      const last = segs[segs.length - 1];
      if (last && last.kind === kind) last.text += t;
      else segs.push({ text: t, kind });
    };
    // A chord box holding just a new bass note ("/d") means "same chord as
    // last written, new bass" -- draw it in the same raised/smaller bass
    // style as a slash bass following a root (see the loop below).
    if (s[0] === '/') {
      const bass = /^\/[A-Ga-g]?/.exec(s)[0];
      push(bass, 'bass');
      let i = bass.length;
      const bacc = /^[#b♯♭]/.exec(s.slice(i));
      if (bacc) { push(bacc[0], 'bassSup'); i += 1; }
      push(s.slice(i), 'bass');
      return segs;
    }
    const root = readChordRoot(s);
    if (!root) return s ? [{ text: s, kind: 'base' }] : []; // N.C., %, x2...
    push(root.letter, 'base');
    if (root.acc) push(root.acc, 'acc');
    let i = root.length;
    while (i < s.length) {
      const rest = s.slice(i);
      if (rest[0] === '/' && !/^\/\d/.test(rest)) { // slash bass; "6/9" is not one
        const bass = /^\/[A-Ga-g]?/.exec(rest)[0];
        push(bass, 'bass');
        i += bass.length;
        const bacc = /^[#b♯♭]/.exec(s.slice(i));
        if (bacc) { push(bacc[0], 'bassSup'); i += 1; }
        push(s.slice(i), 'bass');
        break;
      }
      // The major-7 triangle is raised with the number after it, in the
      // chord font's own glyph (it has no plain △ or Δ).
      if (/^[△Δ]/.test(rest)) { push(CHORD_TRIANGLE_GLYPH, 'sup'); i += 1; continue; }
      // "o" is the diminished sign (Ao7); not the o of a word like "Coda".
      let m = /^\([^)]*\)/.exec(rest) || /^o(?![A-Za-z])/.exec(rest) || /^[#b♯♭]?\d+(?:\/\d+)?/.exec(rest);
      // "+"/"-" only count as an alteration after a number ("7-9"); before one
      // they're the chord's quality ("C-7"), which stays on the baseline.
      if (!m && /[\d)]/.test(s[i - 1])) m = /^[+-]\d+(?:\/\d+)?/.exec(rest);
      if (m) { push(m[0], 'sup'); i += m[0].length; }
      else { push(rest[0], 'base'); i += 1; }
    }
    return segs;
  }

  // Font size and vertical lift of each run kind, as fractions of the chord's
  // font size (lift > 0 is up).
  const CHORD_SUP_SCALE = 0.9, CHORD_SUP_RAISE = 0.4;
  const CHORD_BASS_SCALE = 0.8, CHORD_BASS_DROP = 0.15;
  const CHORD_ACC_SCALE = 0.75; // the root's # / b: raised like the numbers, but a bit smaller
  const CHORD_RUN_STYLE = {
    base: { scale: 1, lift: 0 },
    sup: { scale: CHORD_SUP_SCALE, lift: CHORD_SUP_RAISE },
    acc: { scale: CHORD_ACC_SCALE, lift: CHORD_SUP_RAISE },
    bass: { scale: CHORD_BASS_SCALE, lift: -CHORD_BASS_DROP },
    bassSup: { scale: CHORD_BASS_SCALE * CHORD_ACC_SCALE, lift: CHORD_SUP_RAISE * CHORD_BASS_SCALE - CHORD_BASS_DROP },
  };
  function measureChordWidth(text, size) {
    return parseChordSegments(text).reduce(
      (w, seg) => w + measureTextWidth(seg.text, size * CHORD_RUN_STYLE[seg.kind].scale), 0);
  }
  // Same as svgText, but with the smaller/shifted runs as tspans (dy, not
  // baseline-shift, which Safari/Firefox don't all honour). Each run's dy is
  // relative to the run before it.
  function svgChordText(text, x, y, opts = {}) {
    const size = opts.size || 13;
    const el = svgText('', x, y, opts);
    let lift = 0;
    for (const seg of parseChordSegments(text)) {
      const style = CHORD_RUN_STYLE[seg.kind];
      const span = svgEl('tspan', {});
      if (style.scale !== 1) span.setAttribute('font-size', size * style.scale);
      if (style.lift !== lift) span.setAttribute('dy', -(style.lift - lift) * size);
      lift = style.lift;
      span.textContent = seg.text;
      el.appendChild(span);
    }
    return el;
  }

  // Barlines get a slight hand-drawn wobble instead of a perfectly straight
  // vector line: a gentle bow through a random-ish midpoint, seeded from the
  // element's own id so the wiggle is fixed (stable across re-renders, not
  // re-randomized on every drag) rather than a plain straight `<line>`.
  function seedFromString(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return h;
  }
  function seededRandom(seed) {
    const x = Math.sin(seed) * 10000;
    return x - Math.floor(x);
  }
  function svgHandDrawnBarline(x, yTop, height, seed, cls) {
    const r1 = (seededRandom(seed) - 0.5) * 2;
    const r2 = (seededRandom(seed + 1) - 0.5) * 2;
    const topX = x + r1 * 1.1;
    const bottomX = x - r1 * 0.7;
    const midX = x + r2 * 1.4;
    const midY = yTop + height / 2;
    const d = `M ${topX} ${yTop} Q ${midX} ${midY} ${bottomX} ${yTop + height}`;
    return svgPath(d, { cls });
  }

  // Same idea as the barline wobble, extended to a closed rectangle: each
  // corner gets a small stable jitter and each edge a slight bow, so a
  // title box reads as a hand-drawn rectangle instead of a CAD-perfect one.
  // A hand-drawn box, like the boxed section labels in the reference chart:
  // a plain white fill underneath, with the 4 sides drawn as independent
  // strokes that slightly overshoot past each corner instead of meeting
  // exactly -- the way a pen-drawn rectangle's corners rarely line up
  // perfectly. Returns the group to append.
  function svgHandDrawnRect(x, y, w, h, seed) {
    const jitter = 1, bow = 1.3, overshoot = 2.2;
    const rand = tag => (seededRandom(seedFromString(`${seed}-${tag}`)) - 0.5) * 2;

    const TL = { x: x + rand('tlx') * jitter, y: y + rand('tly') * jitter };
    const TR = { x: x + w + rand('trx') * jitter, y: y + rand('try') * jitter };
    const BR = { x: x + w + rand('brx') * jitter, y: y + h + rand('bry') * jitter };
    const BL = { x: x + rand('blx') * jitter, y: y + h + rand('bly') * jitter };

    function fillEdge(p0, p1, tag) {
      const mx = (p0.x + p1.x) / 2 + rand(`${tag}fx`) * (bow * 0.6);
      const my = (p0.y + p1.y) / 2 + rand(`${tag}fy`) * (bow * 0.6);
      return `Q ${mx} ${my} ${p1.x} ${p1.y}`;
    }
    const fillD = [
      `M ${TL.x} ${TL.y}`, fillEdge(TL, TR, 'e0'), fillEdge(TR, BR, 'e1'),
      fillEdge(BR, BL, 'e2'), fillEdge(BL, TL, 'e3'), 'Z',
    ].join(' ');
    const fillPath = svgPath(fillD, { cls: 'el-title-box-fill' });

    function strokeSide(p0, p1, tag) {
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const o0 = overshoot * (0.35 + 0.65 * Math.abs(rand(`${tag}o0`)));
      const o1 = overshoot * (0.35 + 0.65 * Math.abs(rand(`${tag}o1`)));
      const sx = p0.x - ux * o0, sy = p0.y - uy * o0;
      const ex = p1.x + ux * o1, ey = p1.y + uy * o1;
      const mx = (sx + ex) / 2 + rand(`${tag}mx`) * bow;
      const my = (sy + ey) / 2 + rand(`${tag}my`) * bow;
      return svgPath(`M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`, { cls: 'el-title-box-stroke' });
    }

    const group = svgGroup();
    group.appendChild(fillPath);
    group.appendChild(strokeSide(TL, TR, 'top'));
    group.appendChild(strokeSide(TR, BR, 'right'));
    group.appendChild(strokeSide(BR, BL, 'bottom'));
    group.appendChild(strokeSide(BL, TL, 'left'));
    return group;
  }

  function ensureDefs(svg) {
    const defs = svgEl('defs');
    const marker = svgEl('marker', { id: 'arrowhead', markerWidth: 8, markerHeight: 8, refX: 6, refY: 3, orient: 'auto' });
    marker.appendChild(svgEl('path', { d: 'M0,0 L6,3 L0,6 Z', cls: 'el-arrowhead-fill' }));
    defs.appendChild(marker);
    svg.appendChild(defs);
  }

  /* ---------- time signatures, beams and text boxes ---------- */
  const TIMESIG_SYMBOL_CODES = { common: '', cut: '' };
  // SMuFL time-signature digits (timeSig0-9 in MuseJazz).
  function timeSigDigits(n) { return String(n).split('').map(d => String.fromCodePoint(0xE080 + Number(d))).join(''); }

  // How long a beam may run: a beat, except in compound x/8 time (6/8, 9/8,
  // 12/8, and 3/8's single beat), where eighths group in threes, and other x/8
  // times, where they go in pairs.
  function beamGroupUnits(el) {
    const num = el.numerator || 4, den = el.denominator || 4;
    if (den === 8) return num % 3 === 0 ? 12 : 8;
    return barBeatUnits(den);
  }

  // `chord`: size for a chord symbol's raised numbers (see parseChordSegments).
  function textBoxSize(text, fontSize, chord) {
    const w = Math.max(50, (chord ? measureChordWidth(text, fontSize) : measureTextWidth(text, fontSize)) + 16);
    const h = fontSize + 14;
    return { w, h };
  }

  /* ---------- row chord slots ---------- */
  // How many chord boxes each bar of a row has. Bars usually all share the
  // row's `chordsPerBar`; `chordCounts` (one entry per bar) is only present
  // while some bar differs. The flat `row.chords` list holds the boxes bar by
  // bar, so box `k` of bar `i` is at (boxes in the bars before `i`) + k.
  function rowBarCounts(row) {
    if (Array.isArray(row.chordCounts) && row.chordCounts.length === row.barCount) {
      return row.chordCounts.map(c => clamp(Math.round(c) || 0, 0, ROW_MAX_CHORDS));
    }
    return Array(row.barCount).fill(row.chordsPerBar || 0);
  }

  // The chord boxes of a row: each bar is split into `counts[bar]` equal slots, with
  // the first/last bar inset where a repeat mark sits on that edge. `idx` is
  // the slot's index into `row.chords` (and its position in the returned
  // list), `n` how many slots share its bar.
  function chordSlotRects(x, y, w, h, counts, repeatStart, repeatEnd) {
    const rects = [];
    const barCount = counts.length;
    if (!barCount) return rects;
    const barW = w / barCount;
    for (let i = 0; i < barCount; i++) {
      const n = counts[i];
      if (!(n > 0)) continue;
      const left = x + i * barW + (i === 0 && repeatStart ? REPEAT_MARK_W : 0);
      const right = x + (i + 1) * barW - (i === barCount - 1 && repeatEnd ? REPEAT_MARK_W : 0);
      const slotW = (right - left) / n;
      for (let k = 0; k < n; k++) {
        rects.push({ x: left + k * slotW, y, w: slotW, h, bar: i, k, idx: rects.length, n });
      }
    }
    return rects;
  }
  function rowChordSlots(row) {
    return chordSlotRects(row.x, row.y, row.w, row.h, rowBarCounts(row), row.repeatStart, row.repeatEnd);
  }

  // Largest chord size that still fits the room (`gap` is the breathing room
  // it needs in total): shrinks for long chords in narrow slots (8 to a bar)
  // rather than spilling over the barlines.
  function slotFontSize(text, room, h, gap = 4) {
    let size = Math.min(CHORD_FONT_SIZE, h * 0.55);
    while (size > 7 && measureChordWidth(text, size) + gap > room) size -= 0.5;
    return Math.max(size, 7);
  }

  // The rest a "-" draws: the longest standard rest that fits its box, taking
  // the bar as 4/4 (rows carry no time signature) -- a whole rest with 1 box in
  // the bar, a half with 2, a quarter with 3-4, an eighth with 5-8. `rise` (a
  // fraction of the glyph size) nudges each glyph so it sits centred in the
  // bar: the whole rest hangs below its origin, the half rest sits on top.
  function restForSlots(n) {
    if (n <= 1) return { code: REST_CODES.whole, rise: -1 / 16 };
    if (n === 2) return { code: REST_CODES.half, rise: 1 / 16 };
    if (n <= 4) return { code: REST_CODES.quarter, rise: 0 };
    return { code: REST_CODES['8th'], rise: 0 };
  }

  // Shorthand typed into a chord box that is drawn as a symbol instead of
  // text. The stored text stays what was typed.
  //   -    a rest as long as the box (see restForSlots)
  //   r    a repeat-previous-bar sign spanning the whole bar
  //   -4   a rest of 4 bars, drawn in this one bar
  //   r-   with r in the next bar: one repeat sign across both (see joinedBars)
  //   --   with - in the next bar: one long rest across both
  // (A chord with a trailing "-", "Am-", is a tie to the next chord instead;
  // see chordTie.) A Mac or iPad may turn "--" into a dash as it's typed.
  function readShorthand(text) {
    const t = String(text || '').trim().toLowerCase().replace(/[\u2013\u2014]/g, '--');
    const one = /^(r|-)(-?)$/.exec(t);
    if (one) return { kind: one[1] === 'r' ? 'repeat' : 'rest', joins: !!one[2], bars: 1 };
    const many = /^-\s*([1-9]\d?)$/.exec(t);
    return many ? { kind: 'rest', joins: false, bars: Number(many[1]) } : null;
  }
  // What a box's own shorthand draws, if it is any. `n` is how many boxes share
  // the bar. A bar waiting to be joined with one that isn't there ("r-" last in
  // the row) looks like a plain repeat or rest.
  function barSymbol(text, n) {
    const s = readShorthand(text);
    if (!s) return null;
    if (s.kind === 'repeat') return { code: SIMILE_MARK, rise: 0, across: 'bar' };
    if (s.bars > 1) return { restBars: s.bars, across: 'bar' };
    return { ...restForSlots(n || 1), across: 'slot' };
  }

  // The runs of bars in a row that share one sign: every bar but the last ends
  // in "-" ("r-", "r-", "r"), and none of them holds anything else. `texts[bar]`
  // lists what is written in a bar's boxes, the empty ones left out.
  function joinedBars(texts) {
    const bars = texts.map(t => {
      const s = t.length === 1 ? readShorthand(t[0]) : null;
      return s && s.bars === 1 ? s : null;
    });
    const runs = [];
    for (let from = 0; from < bars.length;) {
      let to = from;
      while (bars[to] && bars[to].joins && bars[to + 1] && bars[to + 1].kind === bars[from].kind) to++;
      if (to > from) runs.push({ from, to, kind: bars[from].kind });
      from = to + 1;
    }
    return runs;
  }

  // The number over a sign for several bars, centred on (cx, cy).
  function drawBarsNumber(g, count, cx, cy, h, bold = 0) {
    g.appendChild(svgText(timeSigDigits(count), cx, cy, {
      cls: bold ? 'el-glyph-text el-bars-ink' : 'el-glyph-text', anchor: 'middle', size: h * 0.62, 'stroke-width': bold,
    }));
  }
  // A rest of `count` bars between `x` and `x + w`: a thick line with a short
  // upright at each end, and the number over it, all inside the row's height.
  function drawBarsRest(g, count, x, w, y, h) {
    const pad = Math.min(w * 0.14, h * 0.45);
    const x1 = x + pad, x2 = x + w - pad, cy = y + h * 0.7, end = h * 0.21;
    const line = (xa, ya, xb, yb, width) => g.appendChild(svgLine(xa, ya, xb, yb, { cls: 'el-bars-ink', 'stroke-width': width }));
    line(x1, cy, x2, cy, h * 0.15);
    line(x1, cy - end, x1, cy + end, h * 0.05);
    line(x2, cy - end, x2, cy + end, h * 0.05);
    drawBarsNumber(g, count, (x1 + x2) / 2, y + h * 0.24, h);
  }
  // A repeat of the previous `count` bars, centred on `cx`, with a slash per
  // bar (4 at the most). Bigger and bolder than the font's own signs, which are
  // easy to miss across several empty bars, and with the slashes further apart,
  // so they stay clear of each other and of a barline between them. The number
  // goes above the row: with an even number of bars that barline is right under it.
  const REPEAT_BARS = { scale: 1.2, slashGap: 240, bold: 42, dotR: 82 }; // all but `scale` in 1/1000 em
  function drawBarsRepeat(g, count, cx, y, h) {
    const { scale, slashGap, bold, dotR } = REPEAT_BARS;
    const em = h * scale / 1000, cy = y + h / 2;
    const slashes = Math.min(count, 4), lastX = (slashes - 1) * slashGap;
    const left = cx - (468 + lastX) / 2 * em; // a slash is 468 wide
    for (let i = 0; i < slashes; i++) {
      g.appendChild(svgPath(REPEAT_SLASH, {
        cls: 'el-repeat-dot el-bars-ink', 'stroke-width': bold,
        transform: `translate(${left + i * slashGap * em} ${cy}) scale(${em} ${-em})`,
      }));
    }
    g.appendChild(svgCircle(left + 80 * em, cy - 124 * em, dotR * em, { cls: 'el-repeat-dot' }));
    g.appendChild(svgCircle(left + (lastX + 388) * em, cy + 124 * em, dotR * em, { cls: 'el-repeat-dot' }));
    drawBarsNumber(g, count, cx, y - h * 0.26, h * 1.1, h * 0.018);
  }

  // A chord typed with a trailing "-" ("Am-") is tied to the next chord in its
  // row. `chord` is the text to draw (the dash dropped); a "-" alone is a rest,
  // and one inside a chord ("C-7", "Bb7-9") is part of it.
  function chordTie(text) {
    const s = String(text || '').trim();
    const m = /^(.*\S)-$/.exec(s);
    if (m && readChordRoot(m[1])) return { chord: m[1], tied: true };
    return { chord: s, tied: false };
  }

  // Where a chord drawn in slot `s` runs horizontally: from its left edge
  // (`x1`) to its right (`x2`). In a bar with several slots it starts at the
  // slot's left edge; in a one-slot bar it is centred.
  function chordSlotSpan(text, s, size) {
    const w = measureChordWidth(text, size);
    const x1 = s.n > 1 ? s.x + SLOT_CHORD_PAD : s.x + s.w / 2 - w / 2;
    return { x1, x2: x1 + w };
  }

  // Draws a slot's content: the chord, or, if it's shorthand for a symbol, that
  // symbol -- a rest centred in its own slot, a repeat sign centred across the
  // whole bar `bar`. A chord never moves out of its slot: in a
  // bar with one slot it is centred; in a bar with several it starts at the
  // slot's left edge, so `Am F _ _` and `_ _ Am F` read differently.
  function drawSlotContent(g, text, s, bar, h, chordSize, perBar) {
    const sym = barSymbol(text, s.n);
    if (sym && sym.restBars) {
      drawBarsRest(g, sym.restBars, bar.x, bar.w, s.y, h);
      return;
    }
    if (sym) {
      const room = sym.across === 'slot' ? s.w : bar.w;
      const cx = sym.across === 'slot' ? s.x + s.w / 2 : bar.x + bar.w / 2;
      let size = sym.across === 'slot' ? h * REST_SIZE : h;
      const gw = measureTextWidth(sym.code, size, 'MuseJazz');
      if (gw > room - 4) size *= Math.max(room - 4, 4) / gw; // very narrow bars / boxes
      g.appendChild(svgText(sym.code, cx, s.y + h / 2 + sym.rise * size, {
        cls: 'el-glyph-text', anchor: 'middle', size,
      }));
      return;
    }
    const size = chordSize || slotFontSize(text, s.w, h);
    const left = perBar > 1;
    g.appendChild(svgChordText(text, left ? s.x + SLOT_CHORD_PAD : s.x + s.w / 2, s.y + h / 2 + size * 0.35, {
      cls: 'el-chord-text', anchor: left ? 'start' : 'middle', size,
    }));
  }

  /* ---------- rendering ---------- */
  // Title/chordText/text all share this: an optional hand-drawn box with
  // the text inside it, sized to fit the text.
  function renderTextEl(svg, el, opts) {
    const fontSize = el.fontSize;
    const shown = opts.chord ? displayChord(el.text) : el.text;
    const { w, h } = textBoxSize(shown, fontSize, opts.chord);
    const g = svgGroup({ cls: 'el-group' });
    if (opts.boxed) g.appendChild(svgHandDrawnRect(el.x, el.y, w, h, el.id));

    const textX = opts.boxed ? el.x + w / 2 : el.x + 8;
    const draw = opts.chord ? svgChordText : svgText;
    g.appendChild(draw(shown || '', textX, el.y + h / 2 + fontSize * 0.35, {
      cls: opts.textCls, anchor: opts.boxed ? 'middle' : 'start', size: fontSize,
    }));
    svg.appendChild(g);
  }

  function renderRowEl(svg, el) {
    const n = el.barCount, w = el.w, h = el.h;
    const barW = w / n;
    const g = svgGroup({ cls: 'el-group' });

    // The chord slots, under the barlines and repeat marks.
    const slots = rowChordSlots(el);
    const barExtent = {}; // bar index -> the x-range its boxes span
    slots.forEach(s => {
      const e = barExtent[s.bar] || (barExtent[s.bar] = { x: s.x, right: s.x + s.w });
      e.x = Math.min(e.x, s.x);
      e.right = Math.max(e.right, s.x + s.w);
    });
    const chordAt = s => displayChord((el.chords && el.chords[s.idx]) || '');
    // How much room a chord may take: its own slot plus the empty slots after
    // it in the same bar (`Am _ F G`: the Am can run into the empty slot).
    // This only limits its size -- it never changes where the chord sits.
    const roomOf = s => {
      let last = s;
      for (let j = s.idx + 1; j < slots.length && slots[j].bar === s.bar && !chordAt(slots[j]); j++) last = slots[j];
      const w = last.x + last.w - s.x;
      // Left-aligned chords start a little inside their slot, which only costs
      // room at the end of the bar (the next chord starts inside its slot too).
      // The bar's last chord may also run a little past the barline.
      return s.n > 1 && last.k === s.n - 1 ? w - SLOT_CHORD_PAD + SLOT_CHORD_OVERHANG : w;
    };
    const gapOf = s => (s.n > 1 ? 2 : 4);
    const texts = Array.from({ length: n }, () => []);
    slots.forEach(s => { const t = chordAt(s).trim(); if (t) texts[s.bar].push(t); });
    const runs = joinedBars(texts);
    const runAt = bar => runs.find(r => bar >= r.from && bar <= r.to);
    const drawn = []; // per slot: where its chord was drawn, for the ties below
    slots.forEach(s => {
      const tie = chordTie(chordAt(s));
      const text = tie.chord;
      // Each chord is as big as its own spot allows: a roomy one-chord bar
      // keeps the full size, and only a chord squeezed into a crowded bar shrinks.
      const chordSize = text && !barSymbol(text) ? slotFontSize(text, roomOf(s), h, gapOf(s)) : 0;
      if (chordSize) drawn[s.idx] = { tied: tie.tied, size: chordSize, ...chordSlotSpan(text, s, chordSize) };
      const ext = barExtent[s.bar];
      const bar = { x: ext.x, w: ext.right - ext.x };
      if (text && !runAt(s.bar)) drawSlotContent(g, text, s, bar, h, chordSize, s.n);
    });
    // One sign across the bars that were joined. They keep their width.
    runs.forEach(r => {
      const count = r.to - r.from + 1;
      if (r.kind === 'repeat') drawBarsRepeat(g, count, el.x + (r.from + count / 2) * barW, el.y, h);
      else drawBarsRest(g, count, barExtent[r.from].x, barExtent[r.to].right - barExtent[r.from].x, el.y, h);
    });

    // A chord typed "Am-" is tied to the next chord in the row (across
    // barlines, over empty boxes); the tie bows down under the baseline. It
    // isn't drawn when nothing but a rest or a repeat sign follows.
    slots.forEach(s => {
      const from = drawn[s.idx];
      if (!from || !from.tied) return;
      let next = null;
      for (let j = s.idx + 1; j < slots.length && !next; j++) {
        const t = chordAt(slots[j]);
        if (!t) continue;
        if (barSymbol(t)) break;
        next = drawn[j];
      }
      if (!next) return;
      const y = s.y + h / 2 + from.size * 0.35 + from.size * 0.12;
      // It starts a little under the first chord, so it is wide even between
      // neighbouring chords, and ends just short of the next one.
      drawTie(g, from.x2 - from.size * 0.4, y, next.x1 - 2, y, 1, h * 1.4);
    });

    for (let i = 0; i <= n; i++) {
      if (i === 0 && el.repeatStart) continue; // a repeat mark replaces the plain barline at that edge
      if (i === n && el.repeatEnd) continue;
      // A long rest has no barlines in it (its number says how many bars it
      // is); a repeat sign is written on top of them.
      const run = i > 0 && i < n ? runAt(i) : null;
      if (run && run.kind === 'rest' && i > run.from) continue;
      const lx = el.x + i * barW;
      g.appendChild(svgHandDrawnBarline(lx, el.y, h, seedFromString(`${el.id}-${i}`), 'el-row-divider'));
    }

    if (el.repeatStart) {
      drawRepeatMark(g, el.x, el.y, REPEAT_MARK_W, h, 'start', `${el.id}-repeatStart`);
    }
    if (el.repeatEnd) {
      const rx = el.x + w - REPEAT_MARK_W;
      drawRepeatMark(g, rx, el.y, REPEAT_MARK_W, h, 'end', `${el.id}-repeatEnd`);
    }
    svg.appendChild(g);
  }

  // Shared by the standalone repeat element and repeat marks attached to a
  // row's edge -- both draw the same thick/thin/dots glyph, now with the
  // same hand-drawn wobble as plain barlines. `seedBase` must be a stable
  // id (not x/y), so the wobble doesn't re-randomize as the element moves.
  function drawRepeatMark(g, x, y, w, h, kind, seedBase) {
    if (kind === 'start') {
      g.appendChild(svgHandDrawnBarline(x + w * (2 / 18), y, h, seedFromString(`${seedBase}-thick`), 'el-repeat-thick'));
      g.appendChild(svgHandDrawnBarline(x + w * (6 / 18), y, h, seedFromString(`${seedBase}-thin`), 'el-repeat-thin'));
      g.appendChild(svgCircle(x + w * (11 / 18), y + h * 0.35, 2, { cls: 'el-repeat-dot' }));
      g.appendChild(svgCircle(x + w * (11 / 18), y + h * 0.65, 2, { cls: 'el-repeat-dot' }));
    } else {
      g.appendChild(svgCircle(x + w * (3 / 18), y + h * 0.35, 2, { cls: 'el-repeat-dot' }));
      g.appendChild(svgCircle(x + w * (3 / 18), y + h * 0.65, 2, { cls: 'el-repeat-dot' }));
      g.appendChild(svgHandDrawnBarline(x + w * (8 / 18), y, h, seedFromString(`${seedBase}-thin`), 'el-repeat-thin'));
      g.appendChild(svgHandDrawnBarline(x + w * (12 / 18), y, h, seedFromString(`${seedBase}-thick`), 'el-repeat-thick'));
    }
  }

  function renderRepeatEl(svg, el) {
    const w = el.w, h = el.h;
    const g = svgGroup({ cls: 'el-group' });
    drawRepeatMark(g, el.x, el.y, w, h, el.kind, el.id);
    svg.appendChild(g);
  }

  // A crescendo (<) or diminuendo (>) hairpin: two lines meeting at one end
  // and opening to the box's full height at the other.
  function renderHairpinEl(svg, el) {
    const { w, h } = el;
    const g = svgGroup({ cls: 'el-group' });
    const [tipX, openX] = el.kind === 'dim' ? [el.x + w, el.x] : [el.x, el.x + w];
    const d = `M ${openX} ${el.y} L ${tipX} ${el.y + h / 2} L ${openX} ${el.y + h}`;
    g.appendChild(svgPath(d, { cls: 'el-hairpin-line' }));
    svg.appendChild(g);
  }

  // A volta ("1st/2nd ending") bracket: a line along the top with a hook down
  // at the left, open at the right, and its number tucked under the line.
  function renderVoltaEl(svg, el) {
    const { w, h } = el;
    const g = svgGroup({ cls: 'el-group' });
    const d = `M ${el.x} ${el.y + h} L ${el.x} ${el.y} L ${el.x + w} ${el.y}`;
    g.appendChild(svgPath(d, { cls: 'el-volta-line' }));
    g.appendChild(svgText(el.text || '', el.x + el.fontSize * 0.6, el.y + h / 2 + el.fontSize * 0.35 + 1, {
      cls: 'el-volta-text', size: el.fontSize,
    }));
    svg.appendChild(g);
  }

  // An arrow curves through its `bow` offset from the straight line's
  // midpoint; at (0, 0) the control point sits on the line, so it's straight.
  function renderArrowEl(svg, el) {
    const bow = el.bow || { dx: 0, dy: 0 };
    const cx = (el.x1 + el.x2) / 2 + bow.dx, cy = (el.y1 + el.y2) / 2 + bow.dy;
    const d = `M ${el.x1} ${el.y1} Q ${cx} ${cy} ${el.x2} ${el.y2}`;
    const g = svgGroup({ cls: 'el-group' });

    const path = svgPath(d, { cls: 'el-arrow-path' });
    path.setAttribute('marker-end', 'url(#arrowhead)');
    g.appendChild(path);
    svg.appendChild(g);
  }

  // A loose time or key signature: the staff's own drawing of it, on an
  // imaginary staff from (el.x, el.y) of height el.h with no lines.
  function renderLooseSigEl(svg, el) {
    const g = svgGroup({ cls: 'el-group' });
    if (el.type === 'timesig') drawTimeSigAt(g, el, el.x + timeSigInkWidth(el) / 2);
    else {
      const glyphs = looseKeySigGlyphs(el);
      if (glyphs) drawKeySigGlyphs(g, el, el.x, glyphs.positions, glyphs.code);
    }
    svg.appendChild(g);
  }

  function renderGlyphEl(svg, el) {
    const size = el.fontSize;
    const g = svgGroup({ cls: 'el-group' });
    // Scaled around (el.x, el.y) -- its left edge / baseline -- so widening
    // and shortening it doesn't shift where it sits.
    const text = svgText(el.code, el.x, el.y, { cls: 'el-glyph-text', size });
    text.setAttribute('transform', `translate(${el.x} ${el.y}) scale(${GLYPH_SCALE_X} ${GLYPH_SCALE_Y}) translate(${-el.x} ${-el.y})`);
    g.appendChild(text);
    svg.appendChild(g);
  }

  // Notes are drawn entirely by hand (no font note glyphs) with a slash
  // notehead instead of a filled oval -- the "rhythm notation" convention
  // used on real charts where a note's pitch doesn't matter, only its
  // rhythm, so the head is a tick rather than a dot. `nx` is the note's
  // left-anchored rhythmic position (see the beam-run loop below for why
  // that anchor matters); the notehead's own footprint is still `headW`
  // (so note spacing/beam alignment don't shift), but only a shorter
  // stroke is actually drawn, anchored at the stem-attachment end so the
  // stem still meets it with no gap. Hands back the point its stem
  // should start from.
  function drawNoteheadSlash(container, nx, y, headW, h) {
    const x2 = nx + headW, y2 = y - headW * 0.38;
    const fullX1 = nx, fullY1 = y + headW * 0.38;
    const drawnFraction = 0.7;
    const x1 = x2 - (x2 - fullX1) * drawnFraction;
    const y1 = y2 - (y2 - fullY1) * drawnFraction;
    const line = svgLine(x1, y1, x2, y2, { cls: 'el-notehead-slash' });
    line.setAttribute('stroke-width', h * 0.1);
    container.appendChild(line);
    return { stemX: x2, stemY: y2 };
  }

  // Half and whole notes have an open head, as in ordinary slash notation: the
  // tick drawn twice, side by side, and closed with flat ends. It has the
  // tick's angle and height on the line. The whole's is bigger, since it has
  // no stem to tell it by. Only these two are ever this long (dotted too).
  const isOpenHead = duration => duration >= 16;
  const isWholeNote = duration => duration >= 32;
  // `run`: how far a long side goes sideways (0.7 is the tick's own), `endW`:
  // how long the flat ends are, which is what sets the hollow's width.
  function openHeadSize(duration, headW) {
    return isWholeNote(duration) ? { run: headW, endW: headW * 0.73 } : { run: headW * 0.7, endW: headW * 0.63 };
  }
  // Where a head's two ends are, counted from the note's `nx`. An open one is
  // moved in until its ink starts where the tick's does, clear of a barline.
  function rhythmHeadEnds(duration, headW) {
    if (!isOpenHead(duration)) return { left: 0, right: headW };
    const { run, endW } = openHeadSize(duration, headW);
    const left = headW * 0.24;
    return { left, right: left + run + endW };
  }
  function rhythmHeadMid(duration, headW) {
    const { left, right } = rhythmHeadEnds(duration, headW);
    return (left + right) / 2;
  }
  function drawNoteheadOpen(container, nx, y, duration, headW, h) {
    const { run, endW } = openHeadSize(duration, headW);
    const { left, right } = rhythmHeadEnds(duration, headW);
    const x1 = nx + left, x2 = nx + right;
    // The tick rises 0.76 for each step sideways, and its middle is a little above `y`.
    const midY = y - headW * 0.114, rise = run * 0.76;
    const topY = midY - rise / 2, bottomY = midY + rise / 2;
    container.appendChild(svgPath(
      `M ${x1} ${bottomY} L ${x2 - endW} ${topY} L ${x2} ${topY} L ${x1 + endW} ${bottomY} Z`,
      { cls: 'el-notehead-slash', 'stroke-width': h * 0.065, 'stroke-linejoin': 'round' }));
    return { stemX: x2, stemY: topY };
  }

  // A standalone note (not part of a beamed run): slash notehead, a stem
  // (except whole notes, which conventionally have none), and hand-drawn
  // flags for any duration short enough to need them (a beamed run gets
  // its flags as a shared beam instead -- see the run-drawing loop below).
  function drawSingleNote(container, nx, y, cell, h, headW, stemLen) {
    y += h * 0.05; // nudged down slightly relative to rests, for visual balance
    const { stemX, stemY } = isOpenHead(cell.duration)
      ? drawNoteheadOpen(container, nx, y, cell.duration, headW, h)
      : drawNoteheadSlash(container, nx, y, headW, h);
    if (cell.duration === 6 || cell.duration === 12 || cell.duration === 24 || cell.duration === 48) {
      container.appendChild(svgText(AUG_DOT, stemX + h * 0.08, y, { cls: 'el-glyph-text', size: h }));
    }
    const wholeNote = isWholeNote(cell.duration);
    const midX = nx + rhythmHeadMid(cell.duration, headW);
    drawArticulations(container, {
      aboveX: wholeNote ? midX : stemX,
      aboveY: wholeNote ? stemY - h * 0.05 : y - stemLen,
      belowX: midX,
      belowY: y + headW * 0.38 + h * 0.05,
    }, cell.articulations, h * 1.2);
    if (wholeNote) return; // whole notes: no stem
    const stemTopY = y - stemLen;
    container.appendChild(svgLine(stemX, stemY, stemX, stemTopY, { cls: 'el-notegroup-stem' }));
    if (cell.duration === 2 || cell.duration === 4 || cell.duration === 6) {
      const flagCount = cell.duration === 2 ? 2 : 1;
      const flagGap = h * 0.22, flagLen = h * 0.26;
      for (let f = 0; f < flagCount; f++) {
        const fy = stemTopY + f * flagGap;
        const flag = svgLine(stemX, fy, stemX + flagLen, fy + flagLen, { cls: 'el-notegroup-beam' });
        flag.setAttribute('stroke-width', h * 0.1);
        container.appendChild(flag);
      }
    }
  }

  // Groups indices of `cells` into beam runs: consecutive beam-eligible
  // notes (per BEAM_ELIGIBLE_DURATIONS) that don't cross a beat boundary
  // (beatUnits 32nds, per the bar's time signature). Shared by the rhythm
  // tool's rhythm-only beaming and the note staff's pitched beaming.
  // Dotted-8th notes beam together with 8ths/16ths too -- the classic
  // "dotted-eighth + sixteenth" pattern is always beamed in standard
  // notation. Beams never cross from one beat into the next, even if the
  // notes on either side would otherwise be beam-eligible and adjacent -- so
  // a run also breaks at every beat boundary, not just at rests/long notes.
  // `barUnits` (several bars): beats count from each barline, and a beam never
  // crosses one -- which matters where the beat grid doesn't fit the bar (5/8).
  function computeBeamRuns(cells, positions, beatUnits, barUnits) {
    const runs = [];
    let runStart = null;
    const beatOf = p => (barUnits ? Math.floor(p / barUnits) * 1000 + Math.floor((p % barUnits) / beatUnits) : Math.floor(p / beatUnits));
    for (let i = 0; i < cells.length; i++) {
      const eligible = cells[i].type === 'note' && BEAM_ELIGIBLE_DURATIONS.has(cells[i].duration);
      const crossedBeat = runStart !== null && beatOf(positions[i]) !== beatOf(positions[i - 1]);
      if (runStart !== null && (!eligible || crossedBeat)) {
        runs.push({ start: runStart, end: i - 1 });
        runStart = null;
      }
      if (eligible && runStart === null) runStart = i;
    }
    if (runStart !== null) runs.push({ start: runStart, end: cells.length - 1 });
    const runOf = new Map();
    runs.forEach(r => { for (let i = r.start; i <= r.end; i++) runOf.set(i, r); });
    return { runs, runOf };
  }

  // Draws one tuplet group inside a rhythm bar: its places (3 for a
  // triplet) as equal widths spanning `[x, x+w)`, a slot as wide as the
  // places it covers (see tupletSlots). Beamed together (with a plain
  // "3" over the beam) when every slot is a note of a beam-eligible shape;
  // bracketed (with a "3" in its gap) otherwise -- a quarter-note triplet
  // is never beam-eligible, and a beam is never drawn over a rest.
  function renderTupletGroupRhythm(container, cell, x, w, y, h) {
    const { slots, places: n } = tupletSlots(cell);
    const placeW = w / n;
    const headW = h * 0.33;
    const stemLen = h * 0.68;
    const beamThick = h * 0.16;
    const beamY = y - stemLen;
    const slotX = k => x + slots[k].start * placeW;
    const slotW = k => slots[k].span * placeW;

    const beamed = cell.cells.every(sub => sub.type === 'note' && sub.duration === cell.unit) && BEAM_ELIGIBLE_DURATIONS.has(cell.unit);
    if (beamed) {
      const stemXs = [];
      cell.cells.forEach((sub, k) => {
        const nx = slotX(k);
        const noteY = y + h * 0.05;
        const { stemX, stemY } = drawNoteheadSlash(container, nx, noteY, headW, h);
        stemXs.push(stemX);
        container.appendChild(svgLine(stemX, stemY, stemX, beamY, { cls: 'el-notegroup-stem' }));
        drawArticulations(container, {
          aboveX: stemX, aboveY: beamY - beamThick / 2,
          belowX: nx + headW / 2, belowY: noteY + headW * 0.38 + h * 0.05,
        }, sub.articulations, h * 1.2);
      });
      const primary = svgLine(stemXs[0], beamY, stemXs[stemXs.length - 1], beamY, { cls: 'el-notegroup-beam' });
      primary.setAttribute('stroke-width', beamThick);
      container.appendChild(primary);
      drawTupletNumber(container, stemXs[0], stemXs[stemXs.length - 1], beamY, -1, h * 0.55, n, beamThick);
    } else {
      cell.cells.forEach((sub, k) => {
        const nx = slotX(k);
        if (sub.type === 'rest') {
          container.appendChild(svgText(rhythmCellGlyph(sub), nx + slotW(k) / 2, y - h * 0.05, { cls: 'el-glyph-text', anchor: 'middle', size: h }));
        } else {
          drawSingleNote(container, nx, y, sub, h, headW, stemLen);
        }
      });
      // Clear of the stem tips (and its ticks with it), not on them.
      drawTupletBracket(container, x + w * 0.04, x + w * 0.96, beamY - h * 0.3, -1, h * 0.12, h * 0.55, n);
    }
  }

  // Draws a whole rhythm bar's worth of cells into `container`. Rests get
  // their font glyph; every note is hand-drawn (see
  // drawSingleNote/drawNoteheadSlash above), with runs of 2+ consecutive
  // 8th/16th notes beamed together instead of each getting its own flags.
  // `w` is the bar's total width, split across cells by
  // allocateCellWidths (duration-proportional until the bar gets too
  // narrow for that -- see its own comment); `h`
  // drives every vertical/glyph measurement (stem length, beam spacing,
  // note size) -- the two are independent so an on-page bar can be
  // stretched wider without its notes getting bigger, or taller without
  // spacing the units out.
  function renderRhythmCells(container, cells, x, y, w, h, beatUnits, barUnits) {
    const cellBoxes = [];
    const totalUnits = cells.reduce((s, c) => s + c.duration, 0);
    // Several bars (`barUnits` each) get an equal share of `w` apiece.
    const bars = barUnits && totalUnits > barUnits ? splitStaffBars(cells, barUnits) : [cells];
    const barW = w / bars.length;
    const cellWidths = [].concat(...bars.map(b => allocateCellWidths(b, barW)));
    const positionsPx = [];
    bars.forEach((b, bi) => {
      let px = bi * barW;
      b.forEach(c => { positionsPx.push(px); px += cellWidths[positionsPx.length - 1]; });
    });
    const headW = h * 0.33;
    // 0.68em matches this font's own combined note glyphs (e.g. metNoteQuarterUp
    // spans 0.811em total, notehead alone 0.27em -> ~0.68em of stem above it),
    // so a hand-built beamed note lines up visually with a plain single note.
    const stemLen = h * 0.68;
    const beamThick = h * 0.16;
    const beamGap = h * 0.22;
    const beamY = y - stemLen;
    for (let bi = 1; bi < bars.length; bi++) {
      container.appendChild(svgLine(x + bi * barW, beamY - beamThick, x + bi * barW, y + h * 0.45, { cls: 'el-rhythm-barline' }));
    }

    let cursor = 0;
    const positions = cells.map(c => { const p = cursor; cursor += c.duration; return p; });
    // The 16th's partial second beam back toward a dotted-8th neighbor is
    // handled below (only plain 16ths count toward the secondary-beam
    // connections); which cells beam together at all comes from the shared
    // beat-boundary-aware grouping in computeBeamRuns.
    const { runOf } = computeBeamRuns(cells, positions, beatUnits, barUnits);

    cells.forEach((cell, i) => {
      const cellX = x + positionsPx[i];
      const cellW = cellWidths[i];
      cellBoxes[i] = { x: cellX, w: cellW };

      if (cell.type === 'tuplet') {
        const { slots, places } = tupletSlots(cell);
        const pw = cellW / places;
        cellBoxes[i].subs = slots.map(sl => ({ x: cellX + sl.start * pw, w: sl.span * pw }));
        renderTupletGroupRhythm(container, cell, cellX, cellW, y, h);
        return;
      }

      const run = runOf.get(i);
      if (run && run.end > run.start) {
        if (i === run.start) {
          const runCells = cells.slice(run.start, run.end + 1);
          const stemXs = [];
          for (let k = run.start; k <= run.end; k++) {
            // Anchored at the note's own starting position (not centered in
            // its span) so a note never visually shifts when its own or a
            // neighbor's duration changes -- only its neighbors' positions
            // (which is the actual timing) move.
            const nx = x + positionsPx[k];
            const noteY = y + h * 0.05; // nudged down slightly relative to rests, for visual balance
            const { stemX, stemY } = drawNoteheadSlash(container, nx, noteY, headW, h);
            if (cells[k].duration === 6) {
              container.appendChild(svgText(AUG_DOT, stemX + h * 0.08, noteY, { cls: 'el-glyph-text', size: h }));
            }
            stemXs.push(stemX);
            container.appendChild(svgLine(stemX, stemY, stemX, beamY, { cls: 'el-notegroup-stem' }));
            drawArticulations(container, {
              aboveX: stemX, aboveY: beamY - beamThick / 2,
              belowX: nx + headW / 2, belowY: noteY + headW * 0.38 + h * 0.05,
            }, cells[k].articulations, h * 1.2);
          }
          // Primary beam always spans the whole run. A secondary beam only
          // applies where 16th notes need it: a full second stroke between
          // two adjacent 16ths, or a short "broken" stub on a 16th that has
          // no 16th neighbor to connect to (8ths and dotted-8ths in the run
          // get no second beam of their own, matching standard engraving).
          const primary = svgLine(stemXs[0], beamY, stemXs[stemXs.length - 1], beamY, { cls: 'el-notegroup-beam' });
          primary.setAttribute('stroke-width', beamThick);
          container.appendChild(primary);

          // Group the run's 16th notes into their own maximal contiguous
          // stretches: a stretch of 2+ gets one continuous secondary beam
          // spanning it (not one segment per adjacent pair); a lone 16th
          // with no 16th neighbor gets a short broken-beam stub instead,
          // pointing toward whichever side still has notes left in the run.
          const beam2Y = beamY + beamGap;
          const sixteenthStretches = [];
          let sStart = null;
          for (let k = 0; k <= runCells.length; k++) {
            const is16 = k < runCells.length && runCells[k].duration === 2;
            if (is16) {
              if (sStart === null) sStart = k;
            } else if (sStart !== null) {
              sixteenthStretches.push({ start: sStart, end: k - 1 });
              sStart = null;
            }
          }
          sixteenthStretches.forEach(sr => {
            if (sr.end > sr.start) {
              const seg = svgLine(stemXs[sr.start], beam2Y, stemXs[sr.end], beam2Y, { cls: 'el-notegroup-beam' });
              seg.setAttribute('stroke-width', beamThick);
              container.appendChild(seg);
            } else {
              const dir = sr.start < runCells.length - 1 ? 1 : -1;
              // About a third of the way to the neighboring stem.
              const stubLen = Math.abs(stemXs[sr.start + dir] - stemXs[sr.start]) * 0.3;
              const stub = svgLine(stemXs[sr.start], beam2Y, stemXs[sr.start] + dir * stubLen, beam2Y, { cls: 'el-notegroup-beam' });
              stub.setAttribute('stroke-width', beamThick);
              container.appendChild(stub);
            }
          });
        }
        return;
      }

      // A rest is picked fresh from the menu each time (never grown/shrunk
      // in place the way a note's own duration can cycle), so centering it
      // in its own span is always stable; only notes need the
      // left-anchored/"don't move" treatment above.
      if (cell.type === 'rest') {
        const cx = x + positionsPx[i] + cellWidths[i] / 2;
        const restY = y - h * 0.05; // nudged up slightly relative to notes, for visual balance
        container.appendChild(svgText(rhythmCellGlyph(cell), cx, restY, { cls: 'el-glyph-text', anchor: 'middle', size: h }));
      } else {
        const nx = x + positionsPx[i];
        drawSingleNote(container, nx, y, cell, h, headW, stemLen);
      }
    });

    // A tie under the slashes, from one note to the next (past its dot),
    // tuplet slots included: a slot's slash sits at its slot's left edge.
    const places = cellPlaces(cells);
    const noteX = p => (p.subIdx != null ? cellBoxes[p.idx].subs[p.subIdx].x : x + positionsPx[p.idx]);
    places.forEach((p, k) => {
      if (!isTiedToNext(cells, p.idx, p.subIdx)) return;
      const cell = p.cell, next = places[k + 1];
      const dotted = cell.duration === 6 || cell.duration === 12 || cell.duration === 24 || cell.duration === 48;
      const depth = Math.max(articulationDepth(cell.articulations, h * 1.2, 1), articulationDepth(next.cell.articulations, h * 1.2, 1));
      const tieY = y + h * 0.05 + headW * 0.38 + (depth ? h * 0.05 + depth : h * 0.08);
      drawTie(container, noteX(p) + rhythmHeadEnds(cell.duration, headW).right - headW * 0.2 + (dotted ? h * 0.25 : 0), tieY, noteX(next) + headW * 0.2, tieY, 1, h * 1.2);
    });
    // A slur, under the slashes too, a little below where a tie would go.
    slurSpans(cells).forEach(({ from, to }) => {
      const a = places[from], b = places[to];
      const depth = Math.max(articulationDepth(a.cell.articulations, h * 1.2, 1), articulationDepth(b.cell.articulations, h * 1.2, 1));
      const slurY = y + h * 0.05 + headW * 0.38 + (depth ? h * 0.05 + depth : h * 0.12);
      const midX = p => noteX(p) + rhythmHeadMid(p.cell.duration, headW);
      const x1 = midX(a), x2 = midX(b);
      drawTie(container, x1, slurY, x2, slurY, 1, h * 1.2, clamp((x2 - x1) * 0.12, h * 0.3, h * 0.55));
    });

  }

  function renderRhythmBarEl(svg, el) {
    const g = svgGroup({ cls: 'el-group' });
    renderRhythmCells(g, el.cells, el.x, el.y, el.w, el.h, beamGroupUnits(el), staffBarUnits(el));
    svg.appendChild(g);
  }

  /* ---------- note staff (pitched notation) rendering ---------- */
  function drawStaffLines(container, el, notesW = el.w) {
    const lineGap = el.h / 4;
    const fullW = notestaffLeadWidth(el) + notesW;
    for (let i = 0; i < 5; i++) {
      const ly = el.y + i * lineGap;
      container.appendChild(svgLine(el.x, ly, el.x + fullW, ly, { cls: 'el-staff-line' }));
    }
  }

  // 1 em == the staff's full height, but neither clef anchors on the bottom
  // line in this font: the treble clef's coil is designed to wrap the G
  // line (step 2, 2nd from bottom), and the bass clef's two dots straddle
  // the F line (step 6, 2nd from top) -- anchoring either on the bottom
  // line instead pulls the whole glyph down past where it belongs.
  // Verified empirically against the font's own glyph metrics, not just by
  // convention (this font's clefs don't follow the common bottom-line-anchor
  // convention other SMuFL fonts use).
  const CLEF_ANCHOR_POSITION = { treble: 2, bass: 6 };
  function drawClef(container, el) {
    if (el.hideClef) return;
    container.appendChild(svgText(CLEF_CODES[el.clef], el.x + el.h * 0.03, pitchToY(CLEF_ANCHOR_POSITION[el.clef], el), {
      cls: 'el-notestaff-clef', anchor: 'start', size: clefSize(el.h),
    }));
  }

  // After the clef and key: the two numbers in the upper and lower half of
  // the staff, or the common/cut symbol across the middle line.
  function drawTimeSignature(container, el) {
    if (!el.showTime) return;
    drawTimeSigAt(container, el, el.x + notestaffClefWidth(el) + notestaffKeySigWidth(el) + timeSigInkWidth(el) / 2);
  }
  // The numbers (or symbol) centred on `cx`, on `el`'s staff (or the
  // imaginary staff of a loose time signature).
  function drawTimeSigAt(container, el, cx) {
    if (el.timeSymbol) {
      container.appendChild(svgText(TIMESIG_SYMBOL_CODES[el.timeSymbol], cx, pitchToY(4, el), {
        cls: 'el-notestaff-timesig', anchor: 'middle', size: el.h * TIMESIG_SYMBOL_SIZE,
      }));
      return;
    }
    [[el.numerator || 4, 6], [el.denominator || 4, 2]].forEach(([n, pos]) => {
      container.appendChild(svgText(timeSigDigits(n), cx, pitchToY(pos, el), {
        cls: 'el-notestaff-timesig', anchor: 'middle', size: el.h * TIMESIG_SIZE,
      }));
    });
  }

  // `startX`: where the first accidental goes -- after the clef on a staff,
  // at the element's own left edge for a loose key signature.
  function drawKeySignature(container, el, startX = el.x + notestaffClefWidth(el)) {
    const k = displayedKeySignature(el);
    if (!k || el.hideKey) return;
    const kind = k > 0 ? 'sharp' : 'flat';
    drawKeySigGlyphs(container, el, startX, KEYSIG_GLYPH_POSITIONS[el.clef || 'treble'][kind].slice(0, Math.abs(k)), ACCIDENTAL_CODES[kind]);
  }
  function drawKeySigGlyphs(container, el, startX, positions, code) {
    positions.forEach((pos, i) => {
      container.appendChild(svgText(code, startX + i * KEYSIG_STEP * el.h, pitchToY(pos, el), {
        cls: 'el-notestaff-keysig', anchor: 'start', size: el.h * KEYSIG_SIZE,
      }));
    });
  }

  // A vertical line across the staff at every bar boundary of `cells` (laid
  // out from `x` over width `w`, as renderStaffCells does), and one closing
  // the last bar.
  function drawStaffBarlines(container, el, x, w, cells) {
    staffLayout(el, cells, w).barlines.forEach(px => {
      container.appendChild(svgLine(x + px, el.y, x + px, el.y + el.h, { cls: 'el-staff-barline' }));
    });
    container.appendChild(svgLine(x + w, el.y, x + w, el.y + el.h, { cls: 'el-staff-barline' }));
  }

  function drawLedgerLines(container, el, cx, position, halfLen) {
    ledgerStepsFor(position).forEach(s => {
      container.appendChild(svgLine(cx - halfLen, pitchToY(s, el), cx + halfLen, pitchToY(s, el), { cls: 'el-ledger-line' }));
    });
  }

  // Which way a note's stem points: its own `stem` ('up' / 'down') when set,
  // else up below the middle line. A beamed group (a run, or a beamed tuplet)
  // can only point one way: the first note in it with its own `stem` decides,
  // else the group's average pitch.
  function stemUpOf(cell, pitch) { return cell.stem ? cell.stem === 'up' : pitch < 4; }
  function groupStemUp(cells, pitches) {
    const own = cells.find(c => c.stem);
    if (own) return own.stem === 'up';
    return pitches.reduce((sum, p) => sum + p, 0) / pitches.length < 4;
  }

  // Sibling of renderTupletGroupRhythm: draws one tuplet group on the note
  // staff -- its places as equal widths spanning `[x, x+w)`, a slot as
  // wide as the places it covers (see tupletSlots), with real pitched noteheads (ledger lines, accidentals, a
  // stem direction from each note's own pitch) instead of the rhythm
  // tool's slashes. `i` is the tuplet's own index in the outer `cells`.
  function renderTupletGroupStaff(container, cell, x, w, el, i, showsAccidental) {
    const subCells = cell.cells;
    const { slots, places: n } = tupletSlots(cell);
    const placeW = w / n;
    const noteSize = el.h * 0.65;
    const stemLen = el.h * 0.68;
    const beamThick = el.h * 0.12;
    const stemHalf = NOTESTAFF_STEM_W / 2;
    const midlineY = pitchToY(4, el);

    const slotX = k => x + slots[k].start * placeW;
    const slotW = k => slots[k].span * placeW;
    // A note sits in its first place (as a plain note sits at its cell's
    // start); a rest is centred in all of them.
    const cx = k => slotX(k) + (subCells[k].type === 'rest' ? slotW(k) : placeW) / 2;
    const pitchOf = k => (subCells[k].pitch != null ? subCells[k].pitch : STAFF_DEFAULT_PITCH);
    const halfWOf = k => noteheadHalfW(subCells[k].duration, noteSize);
    const stemXOf = (k, up) => cx(k) + (up ? 1 : -1) * (halfWOf(k) - stemHalf);

    subCells.forEach((sub, k) => {
      if (sub.type === 'rest') {
        container.appendChild(svgText(rhythmCellGlyph(sub), cx(k), midlineY, { cls: 'el-glyph-text', anchor: 'middle', size: el.h * 0.75 }));
        return;
      }
      const pitch = pitchOf(k), noteY = pitchToY(pitch, el), halfW = halfWOf(k);
      drawLedgerLines(container, el, cx(k), pitch, halfW + noteSize * 0.1);
      if (sub.accidental && showsAccidental(i, k)) {
        container.appendChild(svgText(ACCIDENTAL_CODES[sub.accidental], cx(k) - halfW - noteSize * 0.14, noteY, {
          cls: 'el-notestaff-accidental', anchor: 'end', size: noteSize,
        }));
      }
      container.appendChild(svgText(noteheadCode(sub.duration), cx(k), noteY, {
        cls: `el-notehead-oval ${sub.duration >= 16 ? 'el-notehead-oval-open' : 'el-notehead-oval-filled'}`,
        anchor: 'middle', size: noteSize,
      }));
    });

    // Eighth- or 16th-shaped slots that are all notes beam together (with
    // the plain number over the beam); a quarter-shaped tuplet is never
    // beam-eligible, and any group containing a rest falls back to individual
    // stems/flags plus a bracket (with the number in its gap) -- same choice
    // as the rhythm tool.
    const beamed = subCells.every(sub => sub.type === 'note' && sub.duration === cell.unit) && BEAM_ELIGIBLE_DURATIONS.has(cell.unit);
    // Per slot, which way its stem points (a tie bows the other way) and
    // where it ends (what a slur over it has to clear).
    const stems = [];
    if (beamed) {
      const stemUp = groupStemUp(subCells, subCells.map((sub, k) => pitchOf(k)));
      const extremePitch = stemUp
        ? Math.max(...subCells.map((s, k) => pitchOf(k)))
        : Math.min(...subCells.map((s, k) => pitchOf(k)));
      const beamY = pitchToY(extremePitch, el) + (stemUp ? -stemLen : stemLen);
      const stemXs = [];
      subCells.forEach((sub, k) => {
        stems[k] = { stemUp, tipY: beamY + (stemUp ? -1 : 1) * beamThick / 2 };
        const stemX = stemXOf(k, stemUp);
        stemXs.push(stemX);
        const stemStartY = pitchToY(pitchOf(k), el) + (stemUp ? -1 : 1) * noteSize * 0.04;
        container.appendChild(svgLine(stemX, stemStartY, stemX, beamY, { cls: 'el-notegroup-stem' }));
        drawArticulations(container, stemUp
          ? { aboveX: stemX, aboveY: beamY - beamThick / 2, belowX: cx(k), belowY: pitchToY(pitchOf(k), el) + el.h / 8 }
          : { aboveX: cx(k), aboveY: pitchToY(pitchOf(k), el) - el.h / 8, belowX: stemX, belowY: beamY + beamThick / 2 },
          sub.articulations, el.h * 0.85, stemUp ? 1 : -1);
      });
      // 16th-shaped slots get a second beam, inside the first.
      const beamYs = cell.unit === 2 ? [beamY, beamY + (stemUp ? 1 : -1) * el.h * 0.16] : [beamY];
      beamYs.forEach(by => {
        const beam = svgLine(stemXs[0] - stemHalf, by, stemXs[stemXs.length - 1] + stemHalf, by, { cls: 'el-notegroup-beam' });
        beam.setAttribute('stroke-width', beamThick);
        container.appendChild(beam);
      });
      drawTupletNumber(container, stemXs[0], stemXs[stemXs.length - 1], beamY, stemUp ? -1 : 1, el.h * 0.4, n, beamThick);
    } else {
      let topY = pitchToY(STAFF_PITCH_MAX, el);
      subCells.forEach((sub, k) => {
        if (sub.type === 'rest') return;
        const pitch = pitchOf(k);
        const stemUp = stemUpOf(sub, pitch);
        const stemX = stemXOf(k, stemUp);
        const noteY = pitchToY(pitch, el);
        const stemStartY = noteY + (stemUp ? -1 : 1) * noteSize * 0.04;
        const stemTipY = stemUp ? noteY - stemLen : noteY + stemLen;
        stems[k] = { stemUp, tipY: stemTipY };
        container.appendChild(svgLine(stemX, stemStartY, stemX, stemTipY, { cls: 'el-notegroup-stem' }));
        topY = Math.min(topY, stemTipY);
        if (sub.duration === 2 || sub.duration === 4 || sub.duration === 6) {
          const flagCode = sub.duration === 2
            ? (stemUp ? FLAG_CODES['16th-up'] : FLAG_CODES['16th-down'])
            : (stemUp ? FLAG_CODES['8th-up'] : FLAG_CODES['8th-down']);
          container.appendChild(svgText(flagCode, stemX - stemHalf, stemTipY, { cls: 'el-notestaff-flag', anchor: 'start', size: noteSize }));
        }
        drawArticulations(container, stemUp
          ? { aboveX: stemX, aboveY: stemTipY, belowX: cx(k), belowY: noteY + el.h / 8 }
          : { aboveX: cx(k), aboveY: noteY - el.h / 8, belowX: stemX, belowY: stemTipY },
          sub.articulations, el.h * 0.85, stemUp ? 1 : -1);
      });
      drawTupletBracket(container, x + w * 0.04, x + w * 0.96, topY - el.h * 0.2, -1, el.h * 0.1, el.h * 0.4, n);
    }
    return stems;
  }

  // Sibling of renderRhythmCells: real pitched noteheads (the font's actual
  // notehead/clef/accidental glyphs, not the rhythm tool's hand-drawn slash)
  // positioned per-cell by pitch (staff step) rather than one fixed
  // baseline. Cell x-layout/width/duration mechanics (allocateCellWidths,
  // beat-boundary beam runs) are identical to the rhythm tool -- only what's
  // drawn at each cell, and its vertical position, differ.
  //
  // Like the rhythm tool, a note is anchored at the start of its cell, not
  // centered in it, so it never shifts when its own or a neighbor's duration
  // changes: it sits at the centre of a 16th-sized slot, which is exactly
  // where a 16th rest in that cell is drawn. (Rests are picked fresh from the
  // menu, never resized in place, so they stay centered in their span.)
  //
  // Returns `cellBoxes`, where each cell (and each tuplet slot, in `subs`)
  // sits: `{ x, w, cx }`, cx being where its head or rest is centred.
  function renderStaffCells(container, cells, x, y, w, el) {
    const totalUnits = cells.reduce((s, c) => s + c.duration, 0);
    const { widths: cellWidths, offsets: positionsPx } = staffLayout(el, cells, w);
    let cursor = 0;
    const positions = cells.map(c => { const p = cursor; cursor += c.duration; return p; });
    const { runOf } = computeBeamRuns(cells, positions, beamGroupUnits(el), staffBarUnits(el));

    const noteSize = el.h * 0.65;
    const stemLen = el.h * 0.68;
    const beamThick = el.h * 0.12;
    const beamGap = el.h * 0.16;
    const midlineY = pitchToY(4, el);
    const stemHalf = NOTESTAFF_STEM_W / 2;

    const slotW = 2 * cellWidths.reduce((s, cw) => s + cw, 0) / totalUnits; // a 16th's share of the room
    const noteCx = k => x + positionsPx[k] + Math.min(cellWidths[k], slotW) / 2;
    const restCx = k => x + positionsPx[k] + cellWidths[k] / 2;
    const pitchOf = k => (cells[k].pitch != null ? cells[k].pitch : STAFF_DEFAULT_PITCH);
    const halfWOf = k => noteheadHalfW(cells[k].duration, noteSize);
    // The stem sits on the head's right edge going up, left edge going down
    // (pulled in by half its own width so it overlaps the head instead of
    // leaving a hairline gap), and starts slightly off-center like a real
    // engraved stem does.
    const stemXOf = (k, up) => noteCx(k) + (up ? 1 : -1) * (halfWOf(k) - stemHalf);
    const stemStartYOf = (k, up) => pitchToY(pitchOf(k), el) + (up ? -1 : 1) * noteSize * 0.04;

    const cellBoxes = cells.map((cell, i) => {
      const bx = x + positionsPx[i], bw = cellWidths[i];
      if (cell.type !== 'tuplet') return { x: bx, w: bw, cx: cell.type === 'rest' ? restCx(i) : noteCx(i) };
      const { slots, places } = tupletSlots(cell);
      const pw = bw / places;
      return { x: bx, w: bw, cx: bx + bw / 2, subs: slots.map((sl, k) => ({
        x: bx + sl.start * pw, w: sl.span * pw,
        cx: bx + sl.start * pw + (cell.cells[k].type === 'rest' ? sl.span * pw : pw) / 2,
      })) };
    });

    // A note tied from one in the same bar goes without its accidental: the
    // first note's covers it. Across a barline, each note shows its own.
    const barUnits = staffBarUnits(el);
    const accidentalCarried = new Set();
    cellPlaces(cells).forEach((p, k, all) => {
      const next = all[k + 1];
      if (isTiedToNext(cells, p.idx, p.subIdx) && Math.floor(positions[p.idx] / barUnits) === Math.floor(positions[next.idx] / barUnits)) {
        accidentalCarried.add(`${next.idx}.${next.subIdx}`);
      }
    });
    const showsAccidental = (idx, subIdx = null) => !accidentalCarried.has(`${idx}.${subIdx}`);

    const tupletStems = new Map(); // tuplet index -> its slots' stems (see renderTupletGroupStaff)
    cells.forEach((cell, i) => {
      if (cell.type === 'tuplet') {
        tupletStems.set(i, renderTupletGroupStaff(container, cell, x + positionsPx[i], cellWidths[i], el, i, showsAccidental));
      }
    });

    const handledRunStarts = new Set();
    // Where each note's articulations go (see drawArticulations): its highest
    // and lowest ink -- the stem tip / beam on whichever side the stem points,
    // else the notehead -- and the x to center on at each end.
    const articulationAnchor = new Map();
    const stemUpAt = new Map(); // which way each note's stem points (a tie bows the other way)
    const stemTipAt = new Map(); // where it ends (what a slur over it has to clear); none on a whole note
    const headTopY = k => pitchToY(pitchOf(k), el) - el.h / 8;
    const headBottomY = k => pitchToY(pitchOf(k), el) + el.h / 8;
    cells.forEach((cell, i) => {
      // Already fully drawn (noteheads/rests, beam or bracket) in the pass
      // above -- see renderTupletGroupStaff.
      if (cell.type === 'tuplet') return;
      if (cell.type === 'rest') {
        container.appendChild(svgText(rhythmCellGlyph(cell), restCx(i), midlineY, { cls: 'el-glyph-text', anchor: 'middle', size: el.h * 0.75 }));
        return;
      }
      const cx = noteCx(i), halfW = halfWOf(i);
      const pitch = pitchOf(i);
      const noteY = pitchToY(pitch, el);
      drawLedgerLines(container, el, cx, pitch, halfW + noteSize * 0.1);

      if (cell.accidental && showsAccidental(i)) {
        container.appendChild(svgText(ACCIDENTAL_CODES[cell.accidental], cx - halfW - noteSize * 0.14, noteY, {
          cls: 'el-notestaff-accidental', anchor: 'end', size: noteSize,
        }));
      }
      container.appendChild(svgText(noteheadCode(cell.duration), cx, noteY, {
        cls: `el-notehead-oval ${cell.duration >= 16 ? 'el-notehead-oval-open' : 'el-notehead-oval-filled'}`,
        anchor: 'middle', size: noteSize,
      }));
      if (cell.duration === 6 || cell.duration === 12 || cell.duration === 24 || cell.duration === 48) {
        // A note on a line gets its dot in the space above, like engraved
        // music, not struck through by the line.
        const dotY = pitch % 2 === 0 ? noteY - el.h / 8 : noteY;
        container.appendChild(svgText(AUG_DOT, cx + halfW + noteSize * 0.1, dotY, { cls: 'el-glyph-text', size: noteSize }));
      }
      if (cell.duration === 32 || cell.duration === 48) { // whole notes: no stem, but a side for ties and articulations
        stemUpAt.set(i, stemUpOf(cell, pitch));
        articulationAnchor.set(i, { aboveX: cx, aboveY: headTopY(i), belowX: cx, belowY: headBottomY(i) });
        return;
      }

      const run = runOf.get(i);
      if (run && run.end > run.start) {
        if (handledRunStarts.has(run.start)) return;
        handledRunStarts.add(run.start);
        const runCells = cells.slice(run.start, run.end + 1);
        const stemUp = groupStemUp(runCells, runCells.map((c, k) => pitchOf(run.start + k)));
        for (let k = run.start; k <= run.end; k++) stemUpAt.set(k, stemUp);
        const extremePitch = stemUp
          ? Math.max(...runCells.map((c, k) => pitchOf(run.start + k)))
          : Math.min(...runCells.map((c, k) => pitchOf(run.start + k)));
        const beamY = pitchToY(extremePitch, el) + (stemUp ? -stemLen : stemLen);
        const stemXs = [];
        for (let k = run.start; k <= run.end; k++) {
          const stemX = stemXOf(k, stemUp);
          stemXs.push(stemX);
          stemTipAt.set(k, beamY + (stemUp ? -1 : 1) * beamThick / 2);
          container.appendChild(svgLine(stemX, stemStartYOf(k, stemUp), stemX, beamY, { cls: 'el-notegroup-stem' }));
          articulationAnchor.set(k, stemUp
            ? { aboveX: stemX, aboveY: beamY - beamThick / 2, belowX: noteCx(k), belowY: headBottomY(k) }
            : { aboveX: noteCx(k), aboveY: headTopY(k), belowX: stemX, belowY: beamY + beamThick / 2 });
        }
        // Beams run out to the stems' outer edges so they cover the stem ends.
        const primary = svgLine(stemXs[0] - stemHalf, beamY, stemXs[stemXs.length - 1] + stemHalf, beamY, { cls: 'el-notegroup-beam' });
        primary.setAttribute('stroke-width', beamThick);
        container.appendChild(primary);

        const beam2Y = beamY + (stemUp ? beamGap : -beamGap);
        let sStart = null;
        const stretches = [];
        for (let k = 0; k <= runCells.length; k++) {
          const is16 = k < runCells.length && runCells[k].duration === 2;
          if (is16) { if (sStart === null) sStart = k; }
          else if (sStart !== null) { stretches.push({ start: sStart, end: k - 1 }); sStart = null; }
        }
        stretches.forEach(sr => {
          if (sr.end > sr.start) {
            const seg = svgLine(stemXs[sr.start] - stemHalf, beam2Y, stemXs[sr.end] + stemHalf, beam2Y, { cls: 'el-notegroup-beam' });
            seg.setAttribute('stroke-width', beamThick);
            container.appendChild(seg);
          } else {
            const dir = sr.start < runCells.length - 1 ? 1 : -1;
            // A broken-beam stub reaches about a third of the way to the
            // neighboring stem it points at.
            const stubLen = Math.abs(stemXs[sr.start + dir] - stemXs[sr.start]) * 0.3;
            const stub = svgLine(stemXs[sr.start] - dir * stemHalf, beam2Y, stemXs[sr.start] + dir * stubLen, beam2Y, { cls: 'el-notegroup-beam' });
            stub.setAttribute('stroke-width', beamThick);
            container.appendChild(stub);
          }
        });
      } else {
        const stemUp = stemUpOf(cell, pitch);
        stemUpAt.set(i, stemUp);
        const stemX = stemXOf(i, stemUp);
        const stemTipY = stemUp ? noteY - stemLen : noteY + stemLen;
        stemTipAt.set(i, stemTipY);
        container.appendChild(svgLine(stemX, stemStartYOf(i, stemUp), stemX, stemTipY, { cls: 'el-notegroup-stem' }));
        articulationAnchor.set(i, stemUp
          ? { aboveX: stemX, aboveY: stemTipY, belowX: cx, belowY: headBottomY(i) }
          : { aboveX: cx, aboveY: headTopY(i), belowX: stemX, belowY: stemTipY });
        if (cell.duration === 2 || cell.duration === 4 || cell.duration === 6) {
          const flagCode = cell.duration === 2
            ? (stemUp ? FLAG_CODES['16th-up'] : FLAG_CODES['16th-down'])
            : (stemUp ? FLAG_CODES['8th-up'] : FLAG_CODES['8th-down']);
          container.appendChild(svgText(flagCode, stemX - stemHalf, stemTipY, { cls: 'el-notestaff-flag', anchor: 'start', size: noteSize }));
        }
      }
    });

    articulationAnchor.forEach((a, i) => {
      drawArticulations(container, a, cells[i].articulations, el.h * 0.85, stemUpAt.get(i) ? 1 : -1);
    });

    // A tie runs from a note to the one after it, on the side opposite its
    // stem (its notehead's side), starting after its augmentation dot and
    // stopping short of the next note's accidental. Tuplet slots tie the
    // same way, into, within and out of the group.
    const places = cellPlaces(cells).map(p => {
      if (p.subIdx == null) return { ...p, cx: noteCx(p.idx), stemUp: stemUpAt.get(p.idx), tipY: stemTipAt.get(p.idx) };
      const stem = (tupletStems.get(p.idx) || [])[p.subIdx] || {};
      return { ...p, cx: cellBoxes[p.idx].subs[p.subIdx].cx, stemUp: stem.stemUp, tipY: stem.tipY };
    });
    const placePitch = p => (p.cell.pitch != null ? p.cell.pitch : STAFF_DEFAULT_PITCH);
    places.forEach((p, k) => {
      if (!isTiedToNext(cells, p.idx, p.subIdx)) return;
      const cell = p.cell, next = places[k + 1];
      const dir = p.stemUp ? 1 : -1;
      const halfW = noteheadHalfW(cell.duration, noteSize), nextHalfW = noteheadHalfW(next.cell.duration, noteSize);
      const dotted = cell.duration === 6 || cell.duration === 12 || cell.duration === 24 || cell.duration === 48;
      const x1 = p.cx + halfW * 0.5 + (dotted ? noteSize * 0.3 : 0);
      const x2 = next.cx - (next.cell.accidental && showsAccidental(next.idx, next.subIdx) ? nextHalfW + noteSize * 0.5 : nextHalfW * 0.5);
      // Just off the heads, or past whatever articulations sit on that side.
      const depth = Math.max(articulationDepth(cell.articulations, el.h * 0.85, dir, dir),
        articulationDepth(next.cell.articulations, el.h * 0.85, dir, next.stemUp ? 1 : -1));
      const edge = depth ? el.h / 8 + depth : el.h * 0.1;
      drawTie(container, x1, pitchToY(placePitch(p), el) + dir * edge, x2, pitchToY(placePitch(next), el) + dir * edge, dir, el.h);
    });

    // A slur goes under the notes when every stem in it points up, else over
    // them. It starts and ends just off its end notes (their stem tips, when
    // the stem is on the slur's side) and arches high enough to clear the
    // notes in between.
    slurSpans(cells).forEach(({ from, to }) => {
      const span = places.slice(from, to + 1).filter(p => p.cell.type === 'note');
      const dir = span.every(p => p.stemUp) ? 1 : -1;
      const inkY = p => {
        const stemOnSide = p.tipY != null && (p.stemUp ? -1 : 1) === dir;
        const y = stemOnSide ? p.tipY : pitchToY(placePitch(p), el) + dir * el.h / 8;
        return y + dir * (el.h * 0.12 + articulationDepth(p.cell.articulations, el.h * 0.85, dir, p.stemUp ? 1 : -1));
      };
      const a = places[from], b = places[to];
      const x1 = a.cx, x2 = b.cx, y1 = inkY(a), y2 = inkY(b);
      if (x2 - x1 < 2) return;
      let bulge = clamp((x2 - x1) * 0.12, el.h * 0.25, el.h * 0.6);
      span.slice(1, -1).forEach(p => {
        const t = clamp((p.cx - x1) / (x2 - x1), 0.05, 0.95);
        const need = dir * (inkY(p) - (y1 + (y2 - y1) * t));
        bulge = Math.max(bulge, need / (3 * t * (1 - t)));
      });
      drawTie(container, x1, y1, x2, y2, dir, el.h, Math.min(bulge, el.h * 2));
    });

    return cellBoxes;
  }

  // Transposed with the sheet, a staff's notes are drawn from copies with the
  // pitch and accidental as they read now; the stored cells stay as they were
  // written.
  function displayedCells(el) {
    const show = c => {
      if (c.type !== 'note') return c;
      const n = displayedStaffNote(el, c);
      return { ...c, pitch: n.pitch, accidental: n.accidental };
    };
    return el.cells.map(c => (c.type === 'tuplet' ? { ...c, cells: c.cells.map(show) } : show(c)));
  }

  // Every chord symbol on staff `el`, above the staff at its note's head
  // (`cellBoxes` from renderStaffCells), plus however far it was dragged
  // (`chordDx` / `chordDy`, in staff heights).
  function drawStaffChords(container, el, cellBoxes) {
    const size = el.h * 0.5;
    cellPlaces(el.cells).forEach(({ idx, subIdx, cell }) => {
      if (!cell.chord) return;
      const box = subIdx != null ? cellBoxes[idx].subs[subIdx] : cellBoxes[idx];
      const dx0 = cell.chordDx || 0, dy0 = cell.chordDy || 0;
      const x = box.cx - size * 0.3 + dx0 * el.h, y = el.y - el.h * 0.55 + dy0 * el.h;
      container.appendChild(svgChordText(displayChord(cell.chord), x, y, { cls: 'el-chord-text', size }));
    });
  }

  function renderNoteStaffEl(svg, el) {
    const g = svgGroup({ cls: 'el-group' });
    const leadW = notestaffLeadWidth(el);
    const notesW = staffNotesWidth(el);

    drawStaffLines(g, el, notesW);
    drawClef(g, el);
    drawKeySignature(g, el);
    drawTimeSignature(g, el);
    drawStaffBarlines(g, el, el.x + leadW, notesW, el.cells);

    const cellBoxes = renderStaffCells(g, displayedCells(el), el.x + leadW, el.y, notesW, el);
    drawStaffChords(g, el, cellBoxes);
    svg.appendChild(g);
  }

  function renderElement(svg, el) {
    if (el.type === 'title') renderTextEl(svg, el, { boxed: true, textCls: 'el-title-text' });
    else if (el.type === 'chordText') renderTextEl(svg, el, { boxed: false, textCls: 'el-chord-text', chord: true });
    else if (el.type === 'text') renderTextEl(svg, el, { boxed: false, textCls: 'el-text-text' });
    else if (el.type === 'row') renderRowEl(svg, el);
    else if (el.type === 'repeat') renderRepeatEl(svg, el);
    else if (el.type === 'volta') renderVoltaEl(svg, el);
    else if (el.type === 'hairpin') renderHairpinEl(svg, el);
    else if (el.type === 'arrow') renderArrowEl(svg, el);
    else if (el.type === 'glyph') renderGlyphEl(svg, el);
    else if (el.type === 'timesig' || el.type === 'keysig') renderLooseSigEl(svg, el);
    else if (el.type === 'rhythmbar') renderRhythmBarEl(svg, el);
    else if (el.type === 'notestaff') renderNoteStaffEl(svg, el);
  }

  function renderSvg() {
    sheetPdfGen++;
    if (sheetPdf) dropSheetPdf();
    const svg = document.getElementById('sheet-svg');
    svg.setAttribute('viewBox', `0 ${-PAGE_TOP_PAD} ${PAGE_W} ${PAGE_H}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    ensureDefs(svg);

    svg.appendChild(svgRect(0, -PAGE_TOP_PAD, PAGE_W, PAGE_H, { cls: 'page-bg' }));

    const titleStr = model.title || 'Untitled';
    svg.appendChild(svgText(titleStr, PAGE_W / 2, PAGE_MARGIN, { cls: 'page-title-text', anchor: 'middle', size: 22 }));
    const artistStr = String(model.artist || '').trim();
    if (artistStr) {
      svg.appendChild(svgText(artistStr, PAGE_W / 2, PAGE_MARGIN + 22, { cls: 'page-key-text', anchor: 'middle', size: 13 }));
    }
    // Transposed, the key also says how far from the sheet's own key it is,
    // in whole tones like the transpose box: "Key: F (0.5 ↓)".
    const t = transposeState.semitones;
    const keyStr = t ? `${transposedKeyName()} (${Math.abs(t) / 2} ${t > 0 ? '↑' : '↓'})` : transposedKeyName();
    if (keyStr) {
      svg.appendChild(svgText(`Key: ${keyStr}`, PAGE_W - PAGE_MARGIN, PAGE_MARGIN, { cls: 'page-key-text', anchor: 'end', size: 15 }));
    }
    // Only in a gig's lead-sheet PDF: who sings it at that gig.
    if (bundleSinger) {
      svg.appendChild(svgText(`Singer: ${bundleSinger}`, PAGE_MARGIN, PAGE_MARGIN, { cls: 'page-key-text', anchor: 'start', size: 15 }));
    }

    model.elements.forEach(el => renderElement(svg, el));
  }

  function render() {
    document.getElementById('viewer-title').textContent = model.title || 'Untitled';
    document.getElementById('viewer-artist').textContent = model.artist || '';
    renderRepertoireLink();
    renderPracticeLinks();
    renderTransposeBox();
    renderSvg();
  }

  /* ---------- transpose box ---------- */
  // Rebuilt whenever the transposition changes. Transposing only changes the
  // view; nothing is saved.
  const transposeBox = document.getElementById('transpose-box');
  function renderTransposeBox() {
    const t = transposeState;
    const key = parseKey(model.key);
    if (!key) t.semitones = 0;
    transposeBox.textContent = '';
    if (!key) {
      transposeBox.appendChild(mk('div', 'eb-hint', "This sheet has no key set, so it can't be transposed."));
      return;
    }
    const apply = () => { renderTransposeBox(); renderSvg(); };

    const line = mk('div', 'tr-key-line');
    line.appendChild(mk('span', 'tr-key', `Key: ${transposedKeyName()} (${formatAmount(t.semitones)})`));
    transposeBox.appendChild(line);

    const grid = mk('div', 'tr-keys');
    const shortSuffix = key.minor ? 'm' : '';
    for (let s = 0; s < 12; s++) {
      let d = (((s - key.semitone) % 12) + 12) % 12;
      if (d > 6) d -= 12; // the shorter way round; a tritone goes up
      const flats = t.flatsChosen ? t.flats
        : d === 0 ? keyPrefersFlats(model.key) : semitonePrefersFlats(s, key.minor);
      const b = mk('button', d === t.semitones ? 'eb-btn eb-btn--on' : 'eb-btn', noteName(s, flats) + shortSuffix);
      b.type = 'button';
      b.title = d === 0 ? 'Original key' : formatAmount(d);
      b.addEventListener('click', () => {
        t.semitones = d;
        if (d && !t.flatsChosen) t.flats = semitonePrefersFlats(s, key.minor);
        apply();
      });
      grid.appendChild(b);
    }
    transposeBox.appendChild(grid);

    const acc = mk('div', 'eb-field tr-acc');
    acc.appendChild(mk('span', 'eb-label', 'Accidentals'));
    const seg = mk('span', 'eb-seg');
    [['♯', false, 'Sharps'], ['♭', true, 'Flats']].forEach(([label, flats, title]) => {
      // Untouched, the original key shows its own spelling.
      const current = t.semitones || t.flatsChosen ? t.flats : keyPrefersFlats(model.key);
      const b = mk('button', current === flats ? 'eb-btn eb-btn--on' : 'eb-btn', label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', () => { t.flats = flats; t.flatsChosen = true; apply(); });
      seg.appendChild(b);
    });
    acc.appendChild(seg);
    transposeBox.appendChild(acc);
  }

  /* ---------- song ---------- */
  // Which song this sheet is for: a repertoire song, or a new song from an
  // upcoming setlist (the gig lead-sheet PDF finds sheets through it).
  // Connected by title automatically; picking one here connects it by hand
  // and saves straight away, and picking the connected song again
  // disconnects it. A song can only have one sheet, so songs another sheet
  // has are greyed out and struck through.
  const songChoices = typeof songChoicesData === 'undefined' ? { new_songs: [], repertoire: [] } : songChoicesData;
  const songButton = document.getElementById('sheet-repertoire');
  const songList = document.getElementById('sheet-song-list');
  const repertoireHint = document.getElementById('sheet-repertoire-hint');
  const linkStatus = document.getElementById('sheet-link-status');
  const NEW_PREFIX = 'new:';
  function linkValue() {
    if (model.repertoire_id) return model.repertoire_id;
    if (model.new_song) return NEW_PREFIX + model.new_song;
    return '';
  }
  function choiceFor(value) {
    if (!value) return null;
    if (value.startsWith(NEW_PREFIX)) {
      const title = value.slice(NEW_PREFIX.length).trim().toLowerCase();
      return songChoices.new_songs.find(s => s.title.trim().toLowerCase() === title) || null;
    }
    return songChoices.repertoire.find(s => s.id === value) || null;
  }
  function setSongListOpen(open) {
    songList.hidden = !open;
    songButton.setAttribute('aria-expanded', String(open));
    if (open) {
      const on = songList.querySelector('.is-on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
  }
  function renderRepertoireLink() {
    const value = linkValue();
    const song = choiceFor(value);
    const name = song ? song.title : (model.new_song || '');

    songButton.textContent = '';
    songButton.appendChild(mk('span', 'song-pick__label' + (value ? '' : ' is-empty'), value ? name : '(not connected)'));
    songButton.appendChild(mk('span', 'song-pick__caret', '▾'));

    songList.textContent = '';
    const addItem = (label, itemValue, takenBy) => {
      const on = itemValue === value;
      const item = mk('button', 'song-pick__item' + (on ? ' is-on' : '') + (takenBy ? ' is-taken' : ''), label);
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(on));
      if (takenBy) {
        item.disabled = true;
        item.title = `Has a sheet: ${takenBy}`;
      } else if (on) {
        item.title = 'Connected. Pick it again to disconnect.';
      }
      item.addEventListener('click', () => pickSong(on ? '' : itemValue));
      songList.appendChild(item);
    };
    const addGroup = (label, songs, valueOf) => {
      if (!songs.length) return;
      songList.appendChild(mk('div', 'song-pick__heading', label));
      songs.forEach(s => addItem(s.title, valueOf(s), s.sheet_id && s.sheet_id !== leadsheetId ? s.sheet_title : null));
    };
    if (value && !song) {
      // A new song that's no longer on an upcoming setlist.
      songList.appendChild(mk('div', 'song-pick__heading', 'Connected'));
      addItem(name, value, null);
    }
    addGroup('New songs', songChoices.new_songs, s => NEW_PREFIX + s.title);
    addGroup('Repertoire', songChoices.repertoire, s => s.id);

    linkStatus.hidden = !!value;

    const sheetKey = String(model.key || '').trim();
    const differs = !model.new_song && song && song.key && sheetKey && song.key !== sheetKey;
    repertoireHint.hidden = !differs;
    repertoireHint.textContent = differs
      ? `The repertoire key is ${song.key}. Gig PDFs transpose from this sheet's key (${sheetKey}) to the singer's key.`
      : '';
  }
  async function pickSong(value) {
    setSongListOpen(false);
    const body = !value ? {} : value.startsWith(NEW_PREFIX)
      ? { new_song: value.slice(NEW_PREFIX.length) }
      : { repertoire_id: value };
    try {
      const resp = await fetch(`/leadsheets/${leadsheetId}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(await resp.text());
      location.reload();
    } catch (err) {
      UI.toast(`Couldn't connect the song: ${err.message || err}`, true);
    }
  }
  songButton.addEventListener('click', () => setSongListOpen(songList.hidden));
  document.addEventListener('click', e => {
    if (!songList.hidden && !songList.contains(e.target) && !songButton.contains(e.target)) setSongListOpen(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !songList.hidden) { setSongListOpen(false); songButton.focus(); }
  });

  document.getElementById('practice-print-btn').addEventListener('click', () => window.print());

  /* ---------- practice links ---------- */
  // Links to the song's lyrics and recordings, saved with the sheet on
  // leadsheets.dk.
  const PRACTICE_LINKS = [
    ['lyrics_url', 'Lyrics'],
    ['youtube_url', 'YouTube'],
    ['spotify_url', 'Spotify'],
  ];
  function renderPracticeLinks() {
    const box = document.getElementById('practice-links');
    box.textContent = '';
    PRACTICE_LINKS.forEach(([field, label]) => {
      let url = String(model[field] || '').trim();
      if (!url) return;
      if (!url.includes('://')) url = 'https://' + url;
      const a = mk('a', 'practice-link', label);
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      box.appendChild(a);
    });
    if (!box.firstChild) box.appendChild(mk('div', 'eb-hint', 'No links yet.'));
  }

  /* ---------- sheet as PDF (phones) ---------- */
  // The phone viewer has two ways out for the sheet as it looks now
  // (transposition included), as an A4 PDF: the top PDF button opens it in a
  // new tab, and the Share button at the bottom hands it to the OS share
  // sheet -- Messages, WhatsApp, Mail, AirDrop... (shown only where the
  // browser can share files).
  // The PDF is one full-page JPEG of the sheet drawn at ~240 dpi: the SVG is
  // inlined (computed styles + the MuseJazz fonts as data URIs, since an SVG
  // loaded as an image sees neither the page's CSS nor its fonts), drawn onto
  // a canvas, and wrapped in a minimal hand-written PDF.
  const SHARE_SCALE = 2.5;
  const SHARE_STYLE_PROPS = [
    'display', 'visibility', 'opacity', 'fill', 'fill-opacity', 'stroke', 'stroke-opacity',
    'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'font-family',
    'font-size', 'font-weight', 'font-style', 'letter-spacing', 'text-anchor', 'dominant-baseline',
  ];
  const viewerPdfBtn = document.getElementById('viewer-pdf-btn');
  const viewerShareBtn = document.getElementById('viewer-share-btn');
  const canShareFiles = (() => {
    try {
      return !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] }));
    } catch (err) { return false; }
  })();
  let shareFontCss = null;
  let sheetPdfBuild = null; // { gen, promise } while a PDF is being made
  let sheetPdfGen = 0;      // bumped by every re-render

  async function loadShareFontCss() {
    if (shareFontCss) return shareFontCss;
    const faces = await Promise.all(['MuseJazzText', 'MuseJazz'].map(async name => {
      const buf = await (await fetch(`/static/fonts/${name}.woff2`)).arrayBuffer();
      let bin = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return `@font-face{font-family:'${name}';src:url(data:font/woff2;base64,${btoa(bin)}) format('woff2');}`;
    }));
    return (shareFontCss = faces.join(''));
  }

  function sheetSvgMarkup(fontCss) {
    const src = document.getElementById('sheet-svg');
    const clone = src.cloneNode(true);
    const srcEls = src.querySelectorAll('*');
    const cloneEls = clone.querySelectorAll('*');
    srcEls.forEach((el, i) => {
      const cs = getComputedStyle(el);
      cloneEls[i].setAttribute('style', SHARE_STYLE_PROPS.map(p => `${p}:${cs.getPropertyValue(p)}`).join(';'));
    });
    // Same clean-up as the print stylesheet: white paper.
    clone.querySelectorAll('.page-bg, .el-title-box-fill').forEach(n => { n.style.fill = '#fff'; n.style.stroke = 'none'; });
    clone.removeAttribute('id');
    clone.removeAttribute('class');
    clone.setAttribute('width', PAGE_W);
    clone.setAttribute('height', PAGE_H);
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = fontCss;
    clone.insertBefore(style, clone.firstChild);
    return new XMLSerializer().serializeToString(clone);
  }

  // Chromium-based browsers (Chrome, Edge, Brave, Opera, Android Chrome; the
  // UA's "Chrome/"), but no browser on iOS, which are all WebKit underneath
  // (their UAs say CriOS/EdgiOS instead). Firefox keeps the wait: untested.
  const FONTS_READY_AT_DECODE = /(Chrome|Chromium|Edg|OPR)\//.test(navigator.userAgent)
    && !/iPhone|iPad|iPod/.test(navigator.userAgent);

  // The page that's on the sheet now.
  async function sheetJpegBytes() {
    return markupJpegBytes(sheetSvgMarkup(await loadShareFontCss()));
  }

  async function markupJpegBytes(markup) {
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(PAGE_W * SHARE_SCALE);
      canvas.height = Math.round(PAGE_H * SHARE_SCALE);
      const ctx = canvas.getContext('2d');
      const draw = () => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      // WebKit can paint an SVG image before its embedded fonts are ready;
      // drawing a second time a moment later picks them up. Chromium has them
      // by the time decode() resolves (the pages come out byte-identical
      // either way), so it skips the wait: a setlist PDF is then ~6x faster.
      draw();
      if (!FONTS_READY_AT_DECODE) {
        await new Promise(r => setTimeout(r, 150));
        draw();
      }
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
      const { width: w, height: h } = canvas;
      // Safari allows a page only so much canvas memory, and is slow to take
      // back what isn't used any more. An empty canvas gives it back at once.
      canvas.width = canvas.height = 0;
      return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // The pages of a longer PDF. They're drawn one after another on the one
  // sheet there is, but once a page's markup is taken, making a JPEG of it is
  // mostly waiting (see markupJpegBytes), so a few are made at the same time.
  // Only a few, since each has a full-size canvas.
  const JPEGS_AT_ONCE = 4;

  function jpegPages(fontCss) {
    const pages = []; // promises, in page order
    const making = new Set();
    return {
      push: jpeg => pages.push(jpeg),
      // Adds the page that's on the sheet now. The sheet is free for the
      // next one when this resolves.
      async pushSheet() {
        const page = markupJpegBytes(sheetSvgMarkup(fontCss));
        pages.push(page);
        making.add(page);
        page.catch(() => {}).then(() => making.delete(page)); // all() reports the error
        if (making.size >= JPEGS_AT_ONCE) await Promise.race(making);
      },
      all: () => Promise.all(pages),
    };
  }

  // An A4 PDF with one JPEG per page, edge to edge (DCTDecode takes the JPEG
  // bytes as they are). Objects: 1 catalog, 2 page tree, then for page i a
  // page (3+3i), its image (4+3i) and its content stream (5+3i).
  function jpegsToPdf(jpegs) {
    const enc = new TextEncoder();
    const parts = [];
    const offsets = [];
    let len = 0;
    const push = p => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); len += b.length; };
    const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n${body}\nendobj\n`); };
    const pw = 595.28, ph = 841.89;
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    const pageObj = i => 3 + 3 * i;
    push('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Kids [${jpegs.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${jpegs.length} >>`);
    jpegs.forEach(({ bytes, w, h }, i) => {
      const n = pageObj(i);
      obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`);
      offsets[n + 1] = len;
      push(`${n + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
      push(bytes);
      push('\nendstream\nendobj\n');
      obj(n + 2, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    });
    const size = pageObj(jpegs.length);
    const xref = len;
    push(`xref\n0 ${size}\n0000000000 65535 f \n${offsets.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
    push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }
  function jpegToPdf(jpeg) { return jpegsToPdf([jpeg]); }

  // A plain A4 page with a heading and a bulleted list, as a JPEG for
  // jpegsToPdf -- the gig PDF's front page listing songs without a sheet
  // (like the lyrics PDF's note page).
  async function notePageJpeg(heading, lines) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(PAGE_W * SHARE_SCALE);
    canvas.height = Math.round(PAGE_H * SHARE_SCALE);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(SHARE_SCALE, SHARE_SCALE);
    ctx.fillStyle = '#1a1815';
    ctx.textBaseline = 'alphabetic';
    const left = PAGE_MARGIN, maxW = PAGE_W - 2 * PAGE_MARGIN;
    let y = PAGE_MARGIN + 10;
    ctx.font = 'bold 18px Helvetica, Arial, sans-serif';
    ctx.fillText(heading, left, y);
    y += 30;
    ctx.font = '12px Helvetica, Arial, sans-serif';
    for (const line of lines) {
      // Wrap on words so a long note stays on the page.
      const words = `• ${line}`.split(' ');
      let current = '';
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(next).width > maxW) {
          ctx.fillText(current, left, y);
          y += 16;
          current = `   ${word}`;
        } else {
          current = next;
        }
      }
      ctx.fillText(current, left, y);
      y += 20;
    }
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w: canvas.width, h: canvas.height };
  }

  function shareFileName() {
    const base = (model.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, '').trim() || 'Lead sheet';
    const key = respelled() ? transposedKeyName() : '';
    return key ? `${base} (${key}).pdf` : `${base}.pdf`;
  }

  // Old blob URLs are revoked a while later rather than at once, so a tab
  // still loading one isn't cut off.
  function dropSheetPdf() {
    const { url } = sheetPdf;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    sheetPdf = null;
    viewerShareBtn.textContent = 'Share';
  }

  // The current render's PDF ({ file, url }), made once and reused until the
  // next re-render.
  function getSheetPdf() {
    if (sheetPdf) return Promise.resolve(sheetPdf);
    if (sheetPdfBuild && sheetPdfBuild.gen === sheetPdfGen) return sheetPdfBuild.promise;
    const gen = sheetPdfGen;
    const promise = sheetJpegBytes().then(jpeg => {
      const file = new File([jpegToPdf(jpeg)], shareFileName(), { type: 'application/pdf' });
      const pdf = { file, url: URL.createObjectURL(file) };
      if (gen === sheetPdfGen) sheetPdf = pdf;
      return pdf;
    }).finally(() => { if (sheetPdfBuild && sheetPdfBuild.gen === gen) sheetPdfBuild = null; });
    sheetPdfBuild = { gen, promise };
    return promise;
  }

  viewerPdfBtn.addEventListener('click', async () => {
    if (sheetPdf) { window.open(sheetPdf.url, '_blank'); return; }
    // Browsers only allow a new tab straight from the tap, so open it now and
    // point it at the PDF once that's ready -- with replace(), so the tab's
    // history holds just the PDF and Back closes it and returns to this tab
    // (as phones do for a tab opened from another one).
    const tab = window.open('', '_blank');
    if (tab) tab.document.write('<p style="font:16px system-ui;padding:1rem">Preparing PDF…</p>');
    try {
      const { url } = await getSheetPdf();
      if (tab) tab.location.replace(url);
      else location.href = url;
    } catch (err) {
      if (tab) tab.close();
    }
  });

  async function shareSheetPdf(file) {
    try {
      await navigator.share({ files: [file], title: model.title || 'Lead sheet' });
    } catch (err) {
      // Building the PDF took longer than the browser lets a tap count as
      // "the user asked to share". It's ready now, so the next tap shares
      // straight away. (AbortError is just the share sheet being dismissed.)
      if (err.name === 'NotAllowedError') viewerShareBtn.textContent = 'Tap to share';
    }
  }

  viewerShareBtn.addEventListener('click', async () => {
    if (sheetPdf) { viewerShareBtn.textContent = 'Share'; shareSheetPdf(sheetPdf.file); return; }
    if (viewerShareBtn.disabled) return;
    viewerShareBtn.disabled = true;
    viewerShareBtn.textContent = 'Preparing…';
    try {
      const { file } = await getSheetPdf();
      viewerShareBtn.textContent = 'Share';
      await shareSheetPdf(file);
    } catch (err) {
      viewerShareBtn.textContent = 'Share';
    } finally {
      viewerShareBtn.disabled = false;
    }
  });
  document.getElementById('viewer-share').hidden = !canShareFiles;

  // The layout for the screen's width, on load and whenever a rotate or
  // resize crosses a breakpoint.
  function applyViewerMode() {
    const narrow = narrowMQ.matches && !viewerMQ.matches;
    document.body.classList.toggle('lead-viewer', viewerMQ.matches);
    // Only phones have the PDF and Share buttons: get the fonts ready for
    // them, since a share has to come soon after the tap. (Live mode and the
    // gig PDF load this script too, but never show those.)
    if (viewerMQ.matches && !window.LEADSHEET_BUNDLE_PAGE) loadShareFontCss().catch(() => {});
    document.body.classList.toggle('lead-narrow', narrow);
    // Between phone and full width there's no right column, so the links
    // box moves to the top of the left one.
    // The Song box stays above it.
    const practiceBox = document.querySelector('.practice-box');
    const songBox = document.querySelector('.link-box');
    const column = document.getElementById(narrow ? 'left-column' : 'right-column');
    column.prepend(songBox, practiceBox);
  }
  function refreshForMode() { applyViewerMode(); renderPracticeLinks(); renderTransposeBox(); renderSvg(); }
  viewerMQ.addEventListener('change', refreshForMode);
  narrowMQ.addEventListener('change', refreshForMode);
  applyViewerMode();

  /* ---------- gig lead-sheet PDF ---------- */
  // The gig's lead-sheets page (leadsheets_bundle.html) loads this script
  // with the sheet page's markup hidden, and uses the same drawing to make one
  // PDF of every song's sheet in setlist order. `plan` comes from
  // gig_bundle.build_leadsheet_plan: each page's sheet plus how far to
  // transpose it and whether to spell it with flats.
  // The gig's setlist as a page of its own, drawn on the sheet like a lead
  // sheet's header: "Treasure (C#m)" per song in the title font, one column
  // per set (at most three). The text is sized as if there were three
  // columns whatever the count, so one or two sets don't get huge type, and
  // shrinks further only when a set is too long for the page.
  function renderSetlistSvg(sets, subtitle) {
    const svg = document.getElementById('sheet-svg');
    svg.setAttribute('viewBox', `0 ${-PAGE_TOP_PAD} ${PAGE_W} ${PAGE_H}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.appendChild(svgRect(0, -PAGE_TOP_PAD, PAGE_W, PAGE_H, { cls: 'page-bg' }));
    svg.appendChild(svgText('Setlist', PAGE_W / 2, PAGE_MARGIN, { cls: 'page-title-text', anchor: 'middle', size: 22 }));
    if (subtitle) {
      svg.appendChild(svgText(subtitle, PAGE_W / 2, PAGE_MARGIN + 22, { cls: 'page-key-text', anchor: 'middle', size: 13 }));
    }

    const cols = sets.slice(0, 3);
    const labelled = cols.length > 1;
    const top = PAGE_MARGIN + 70;
    const bottom = PAGE_H - PAGE_TOP_PAD - PAGE_MARGIN; // the page ends there, drawn from -PAGE_TOP_PAD
    const colW = (PAGE_W - 2 * PAGE_MARGIN) / cols.length;
    const gap = 24;
    const rows = Math.max(...cols.map(c => c.length)) + (labelled ? 1.5 : 0);
    const lines = cols.map(c => c.map(song => song.key ? `${song.title} (${song.key})` : song.title));
    const widest = Math.max(...lines.flat().map(t => measureTextWidth(t, 100) / 100));
    const threeColW = (PAGE_W - 2 * PAGE_MARGIN) / 3;
    const lineH = Math.min(44, (bottom - top) / rows);
    const size = Math.min(26, (threeColW - gap) / widest, lineH * 0.62);

    lines.forEach((col, i) => {
      const x = PAGE_MARGIN + i * colW + gap / 2;
      let y = top;
      if (labelled) {
        svg.appendChild(svgText(`Set ${i + 1}`, x, y, { cls: 'page-key-text', size: 15 }));
        y += lineH * 1.5;
      }
      col.forEach(text => {
        svg.appendChild(svgText(text, x, y, { cls: 'page-title-text', size }));
        y += lineH;
      });
    });
  }

  // The page before each set's sheets in a gig's lead-sheet PDF with its
  // setlist: "Set 2" in the middle of a blank page, in the setlist page's
  // title font.
  function renderSetDividerSvg(setNumber) {
    const svg = document.getElementById('sheet-svg');
    svg.setAttribute('viewBox', `0 ${-PAGE_TOP_PAD} ${PAGE_W} ${PAGE_H}`);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.appendChild(svgRect(0, -PAGE_TOP_PAD, PAGE_W, PAGE_H, { cls: 'page-bg' }));
    const size = 64;
    // The page's middle (it's drawn from -PAGE_TOP_PAD), less the text's
    // drop below its baseline-to-middle.
    const y = PAGE_H / 2 - PAGE_TOP_PAD + size * 0.35;
    svg.appendChild(svgText(`Set ${setNumber}`, PAGE_W / 2, y, { cls: 'page-title-text', anchor: 'middle', size }));
  }

  // The front page of a gig's lead-sheet PDF with its setlist: black, like
  // the logo's own background, with the logo across the full width of the
  // page, in the middle.
  async function coverPageJpeg() {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(PAGE_W * SHARE_SCALE);
    canvas.height = Math.round(PAGE_H * SHARE_SCALE);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const logo = new Image();
    logo.src = '/static/logo.png';
    try {
      await logo.decode();
      const size = canvas.width;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(logo, (canvas.width - size) / 2, (canvas.height - size) / 2, size, size);
    } catch (err) { /* no logo: the page stays black */ }
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.92));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w: canvas.width, h: canvas.height };
  }

  // Draws one of the plan's pages on the sheet: its sheet at its
  // transposition, with its singer.
  function showBundlePage(page) {
    model = JSON.parse(JSON.stringify(page.sheet));
    model.elements = model.elements || [];
    transposeState.semitones = page.semitones;
    transposeState.flats = page.flats;
    bundleSinger = page.singer || '';
    renderSvg();
  }

  async function buildLeadSheetBundle(plan, onProgress) {
    await Promise.all(['MuseJazzText', 'MuseJazz'].map(f => document.fonts.load(`20px ${f}`))).catch(() => {});
    const jpegs = jpegPages(await loadShareFontCss());
    const withSetlist = Boolean(plan.sets && plan.sets.length);
    if (withSetlist) jpegs.push(await coverPageJpeg());
    const noteLines = plan.missing.map(t => `No lead sheet: ${t}`).concat(plan.notes);
    if (noteLines.length) jpegs.push(await notePageJpeg('Lead sheets to check', noteLines));
    if (withSetlist) {
      renderSetlistSvg(plan.sets, plan.subtitle || '');
      await jpegs.pushSheet();
    }
    for (let i = 0; i < plan.pages.length; i++) {
      const page = plan.pages[i];
      onProgress(i + 1, plan.pages.length);
      if (withSetlist && (i === 0 || page.set !== plan.pages[i - 1].set)) {
        renderSetDividerSvg(page.set);
        await jpegs.pushSheet();
      }
      showBundlePage(page);
      await jpegs.pushSheet();
    }
    const done = await jpegs.all();
    if (!done.length) done.push(await notePageJpeg('No lead sheets', ['This gig has no songs yet.']));
    return new File([jpegsToPdf(done)], plan.filename, { type: 'application/pdf' });
  }

  if (window.LEADSHEET_BUNDLE_PAGE) {
    window.buildLeadSheetBundle = buildLeadSheetBundle;
    // Live mode shows the sheets on screen instead: one page's sheet as
    // standalone SVG markup (the page's own CSS has the fonts).
    window.renderLeadSheetMarkup = page => { showBundlePage(page); return sheetSvgMarkup(''); };
    return;
  }

  // Section boxes are as wide as their text, which can only be measured once
  // the music fonts are in. If they weren't yet, draw the sheet again when they
  // are, so it looks as it does in live mode and the PDF. Whether they were is
  // measured rather than asked with document.fonts.check(), because Safari
  // answers yes on a first visit while the fonts are still on their way.
  const musicFonts = [['MuseJazzText', 'Verse'], ['MuseJazz', ACCIDENTAL_CODES.natural]];
  const fontWidths = () => musicFonts.map(([font, text]) => measureTextWidth(text, 100, font)).join();
  const widthsBefore = fontWidths();
  render();
  Promise.all(musicFonts.map(([font]) => document.fonts.load(`20px ${font}`)))
    .then(() => { if (fontWidths() !== widthsBefore) renderSvg(); })
    .catch(() => {});
})();
