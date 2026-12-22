export function createRadioBrowserPlayback({ getAudio, getGeneration, setStatus, streamUrl, hlsPlayback, speechSuppressionDisabled, startSpeechDetection }) {
  // Wait longer after each failure; about four minutes in total.
  const retryDelays = [1, 2, 5, 10, 20, 30, 30, 30, 60, 60];
  let attempts = 0;
  let attemptGeneration = -1;
  let retryTimer = null;
  let userPaused = false;
  let broken = false;
  let resume = () => {};

  // Called by the pause button: a dropped stream fires no usable pause event.
  function setPaused(paused) {
    userPaused = paused;
    if (!paused) return resume();
    if (retryTimer) setStatus("PAUSED");
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  async function play(station, isHls) {
    const audio = getAudio();
    const generation = getGeneration();
    clearTimeout(retryTimer);
    retryTimer = null;
    userPaused = false;
    broken = false;
    if (generation !== attemptGeneration) {
      attemptGeneration = generation;
      attempts = 0;
    }
    const isStale = () => generation !== getGeneration() || audio !== getAudio();
    function reconnect() {
      if (isStale()) return;
      broken = true;
      if (retryTimer || userPaused) return;
      if (attempts >= retryDelays.length) {
        setStatus("STREAM UNAVAILABLE");
        return;
      }
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!userPaused && !isStale()) void play(station, isHls);
      }, retryDelays[attempts++] * 1000);
      // Other error listeners run after this one; report the retry last.
      setTimeout(() => { if (retryTimer && !isStale()) setStatus("RECONNECTING TO LIVE RADIO"); }, 0);
    }
    resume = () => {
      if (!broken || isStale()) return;
      attempts = 0;
      void play(station, isHls);
    };
    try {
      audio.pause();
      audio.onplaying = () => {
        attempts = 0;
        broken = false;
        setStatus("ON AIR", true);
      };
      audio.onerror = () => {
        setStatus("STREAM UNAVAILABLE");
        reconnect();
      };
      // A live stream that ends has lost its connection.
      audio.onended = reconnect;
      audio.onpause = () => { if (!audio.error && !audio.ended) userPaused = true; };
      audio.onplay = () => {
        userPaused = false;
        if (audio.error || audio.ended) reconnect();
      };
      audio.onwaiting = () => setStatus("BUFFERING");
      audio.removeAttribute("src");
      audio.load();
      setStatus("CONNECTING TO LIVE RADIO");
      if (isHls) {
        await hlsPlayback.play(station, reconnect);
      } else {
        audio.src = streamUrl(station.url);
        await audio.play();
        if (generation === getGeneration() && !speechSuppressionDisabled(station.url)) startSpeechDetection(station);
      }
      return true;
    } catch (error) {
      if (generation === getGeneration()) setStatus(`PLAYBACK FAILED · ${error.name || error.message}`);
      return false;
    }
  }

  return Object.freeze({ play, setPaused });
}
