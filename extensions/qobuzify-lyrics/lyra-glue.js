// Lyra adapter for qobuzify-lyrics.
//
// The extension already has an "own renderer" seam (QZLyricsRenderer, the dead qzrender scaffold) whose
// API the lyrics view drives: make({mount,getPos,isPlaying,onSeek,onClose}) -> { render(ly), start, stop,
// status(msg), scrollToTop, lineCount, destroy }, fed the bare Qobuzify {Type, Content} lyric object.
// Lyra speaks all of that natively (Lyra.parse eats the {Type, Content} object; r.load/start/stop/status/
// setCover/resync/lineCount/destroy). So this is a thin shim: point QZLyricsRenderer at Lyra. Nothing in
// Lyra is edited - lyra.js is shipped verbatim and only WRAPPED here.
//
// Prepended (with lyra.js) ahead of index.js at bake time, so window.Lyra + window.QZLyricsRenderer both
// exist before the extension body runs. With OWN_RENDERER = true, the extension uses this and never loads
// any prebuilt vendor bundle for this extension.
(function () {
  if (typeof window === "undefined" || !window.Lyra || !window.Lyra.create) return;

  // Zero-width characters some providers leave in lyric text (ZWSP, ZWNJ, ZWJ, word joiner, BOM). They are
  // invisible, but they break word grouping and make blank-looking lines and empty-looking syllables.
  var ZW = /[\u200B-\u200D\u2060\uFEFF]/g, HAS_ZW = /[\u200B-\u200D\u2060\uFEFF]/;
  function noZw(s) { return String(s == null ? "" : s).replace(ZW, ""); }

  // Hand Lyra something it renders correctly, without touching Lyra:
  //  - Static (plain-text) sheets keep their text in `Lines`, which Lyra's JSON adapter does not read (it
  //    wants `Content`), so they used to come out empty. Build Lyra's own unsynced model for them instead:
  //    timing "none" puts Lyra in its static mode (no active line, no follow scroll, no click-to-seek, the
  //    per-frame loop early-outs to user scrolling only), exactly what Lyra.parse does for plain text.
  //  - Strip zero-width characters from every Text field before parsing. Done on a copy, so the object the
  //    extension caches stays as the server sent it.
  //  - {lines: [...]} is already a model (the extension's "clear" call): pass it through untouched.
  function prepare(ly) {
    if (!ly || typeof ly !== "object" || ly.lines) return ly;
    if (ly.Type === "Static" && !(ly.Content && ly.Content.length)) {
      var rows = Array.isArray(ly.Lines) ? ly.Lines : [];
      var lines = [];
      for (var i = 0; i < rows.length; i++) {
        var t = noZw(rows[i] && rows[i].Text).replace(/\s+/g, " ").trim();
        if (!t) continue;
        lines.push({ kind: "line", start: 0, end: 0, text: t, align: "start", agent: null, songPart: null, key: null, words: [], background: [] });
      }
      return { timing: "none", duration: 0, songwriters: [], lines: lines };
    }
    var s;
    try { s = JSON.stringify(ly); } catch (e) { return ly; }
    if (!HAS_ZW.test(s)) return ly;
    try { return JSON.parse(s, function (k, v) { return k === "Text" && typeof v === "string" ? noZw(v) : v; }); } catch (e) { return ly; }
  }

  window.QZLyricsRenderer = {
    make: function (o) {
      var r = window.Lyra.create({
        mount: o.mount,
        getPos: o.getPos,
        isPlaying: o.isPlaying,
        // Lyra hands over the clicked line's NOMINAL start, but it lights lines timingOffsetMs early (its own
        // 110ms perceptual lead plus the user's timing nudge, see setUserOffset). Seeking to the nominal time
        // therefore landed with the line already lit for that long (or, with a "later" nudge, on the line
        // before). Shift the target by the same live offset so the clicked line lights exactly as the seek
        // lands and the audio is the part the user's timing correction says belongs to it.
        onSeek: function (ms) {
          var off = (r && r.settings && typeof r.settings.timingOffsetMs === "number") ? r.settings.timingOffsetMs : baseOffset;
          if (o.onSeek) o.onSeek(Math.max(0, (+ms || 0) - off));
        },
        onClose: o.onClose,
        onRefetch: o.onRefetch,   // "Wrong lyrics?" pill -> host hits /v1/refetch, swaps in a different version
        // Lyra drives its own ambient album-art background; the extension forwards the cover via setCover
        // (see setCoverBg in index.js), so its own #qz-cbg is redundant while Lyra is active.
        settings: { background: true, glow: true, cascade: true, depthBlur: true },
      });
      // Lyra's own perceptual lead (timingOffsetMs, 110 by default). The user's timing nudge is ADDED to it,
      // so "in sync" keeps Lyra's tuned lead instead of zeroing it.
      var baseOffset = (r.settings && typeof r.settings.timingOffsetMs === "number") ? r.settings.timingOffsetMs : 110;
      return {
        render: function (ly) { return r.load(prepare(ly)); },
        start: function () { r.start(); },
        stop: function () { r.stop(); },
        destroy: function () { r.destroy(); },
        status: function (m) { r.status(m); },
        setCover: function (url, accent) { r.setCover(url, accent); },
        // Audio-reactive background: the host fetches /v2/analysis and hands the analysis object straight
        // through. Lyra tolerates null (it just stops reacting), so a miss needs no special casing here.
        setAnalysis: function (a) { if (r.setAnalysis) r.setAnalysis(a); },
        // The extension calls scrollToTop() on a track change to reset scroll; Lyra rebuilds and snaps to the
        // new track's anchor inside load(), and resync() re-anchors without a transition catch-up, so this is
        // the right equivalent.
        scrollToTop: function () { r.resync(); },
        remeasure: function () { r.remeasure(); },
        // ms > 0 = lyrics earlier. Goes through Lyra's public setOffset, read once per frame by its clock.
        setUserOffset: function (ms) { if (r.setOffset) r.setOffset(baseOffset + (+ms || 0)); },
        get lineCount() { return r.lineCount; },
      };
    },
  };
})();
