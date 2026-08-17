(() => {
  'use strict';
  const script = document.currentScript;
  const nonce = script && script.dataset.vtNonce;
  const player = window.ytInitialPlayerResponse;
  window.postMessage({
    source: 'video-transcriber-extension',
    type: 'VT_PLAYER_RESPONSE',
    nonce,
    player: player ? {
      captions: player.captions || null,
      videoDetails: player.videoDetails || null,
    } : null,
  }, location.origin);
})();
