/* Browser listening for the standalone site.
   It gives the game the same start / stop / onPartial / onFinal / onState
   calls it uses inside Claude, built on the browser's own speech recognition
   (Safari on iPhone and iPad, Chrome on a computer). */
(function () {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  function makeDictation() {
    const subs = { partial: [], final: [], state: [] };
    const emit = (k, v) => subs[k].slice().forEach(f => { try { f(v); } catch (e) {} });
    const on = k => f => { subs[k].push(f); return () => { subs[k] = subs[k].filter(g => g !== f); }; };

    let rec = null, state = "idle", wantOn = false;
    let pending = null;            // {resolve, reject} for a start() still opening
    let stopWaiters = [];
    let lastPartial = "", gotFinal = false;
    let quickEnds = 0, sessionStart = 0, gen = 0;

    function setState(s, reason) {
      if (s === state && !reason) return;
      state = s;
      emit("state", reason ? { state: s, reason } : { state: s });
    }
    function goIdle(reason) {
      wantOn = false; rec = null;
      if (pending) { pending.reject({ code: reason, message: reason }); pending = null; }
      setState("idle", reason);
      stopWaiters.forEach(r => r()); stopWaiters = [];
    }

    function openSession() {
      const r = new SR();
      r.lang = "en-US"; r.interimResults = true; r.continuous = false; r.maxAlternatives = 3;
      lastPartial = ""; gotFinal = false; sessionStart = Date.now();

      r.onstart = () => {
        setState("listening");
        if (pending) { pending.resolve(); pending = null; }
      };
      r.onresult = e => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          const best = (res[0] && res[0].transcript || "").trim();
          if (!best) continue;
          if (res.isFinal) {
            gotFinal = true;
            // every guess the browser made, so "to", "too" and "two" all count
            const all = [...res].map(a => a.transcript.trim()).filter(Boolean);
            emit("partial", { text: "" });
            emit("final", { text: [...new Set(all)].join(" / ") });
          } else {
            lastPartial = best;
            emit("partial", { text: best });
          }
        }
      };
      r.onerror = e => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed") goIdle("not_granted");
        else if (e.error === "audio-capture" || e.error === "network") goIdle("upstream_error");
        // "no-speech" and "aborted" just end this session; onend decides what next
      };
      r.onend = () => {
        if (rec !== r) return;
        if (!gotFinal && lastPartial) emit("final", { text: lastPartial }); // Safari sometimes skips the final
        if (!wantOn) { goIdle("stopped"); return; }
        // keep listening card after card: open a fresh session
        quickEnds = Date.now() - sessionStart < 400 ? quickEnds + 1 : 0;
        if (quickEnds >= 5) { goIdle("upstream_error"); return; }
        try { rec = openSession(); } catch (err) { goIdle("upstream_error"); }
      };
      r.start();
      return r;
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && state !== "idle") {
        const r = rec; wantOn = false; rec = null;
        try { r && r.abort(); } catch (e) {}
        goIdle("hidden");
      }
    });

    return Object.freeze({
      start() {
        if (state !== "idle" && wantOn) return Promise.resolve();
        gen++;
        const old = rec; rec = null;
        try { old && old.abort(); } catch (e) {}
        stopWaiters.forEach(r => r()); stopWaiters = [];
        wantOn = true;
        setState("starting");
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
          try { rec = openSession(); }   // must run inside the tap that called start()
          catch (err) { goIdle("upstream_error"); }
        });
      },
      stop() {
        if (state === "idle") return Promise.resolve();
        const tok = ++gen;
        wantOn = false;
        setState("finishing");
        return new Promise(resolve => {
          stopWaiters.push(resolve);
          try { rec ? rec.stop() : goIdle("stopped"); } catch (e) { goIdle("stopped"); }
          setTimeout(() => { if (gen === tok && state !== "idle") goIdle("stopped"); }, 1500);
        });
      },
      active: () => state !== "idle",
      onPartial: on("partial"),
      onFinal: on("final"),
      onState: on("state")
    });
  }

  const dictation = SR ? makeDictation() : null;
  // tts and permissions stay empty here: the game falls back to the browser voice
  window.claude = { use: name => Promise.resolve(name === "dictation" ? dictation : null) };
})();
