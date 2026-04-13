let activeMediaElement = null;

function isMediaElement(value) {
  return value instanceof HTMLMediaElement;
}

function pickCurrentlyPlayingMedia() {
  return Array.from(document.querySelectorAll("video, audio")).find((media) => {
    return !media.paused && !media.ended && media.readyState > 0;
  }) ?? null;
}

document.addEventListener("play", (event) => {
  if (!isMediaElement(event.target)) return;
  activeMediaElement = event.target;
}, true);

document.addEventListener("ended", (event) => {
  if (!isMediaElement(event.target)) return;

  const endedMedia = event.target;
  const trackedMedia = activeMediaElement ?? pickCurrentlyPlayingMedia();
  if (trackedMedia && endedMedia !== trackedMedia) return;

  activeMediaElement = null;
  chrome.runtime.sendMessage({ type: "MEDIA_PLAYBACK_ENDED" });
}, true);

// ページ情報を side panel へ提供するだけのシンプルなスクリプト
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "GET_PAGE_INFO") {
    sendResponse({ title: document.title, url: location.href });
  }
});
