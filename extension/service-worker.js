export {};

const NOTIFICATION_ICON_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAZklEQVR42u3QQREAAAQAMOl89Q8gBzmcPVZgUdnzWQgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAH3LUOJkkp9qtFVAAAAAElFTkSuQmCC";

// アイコンクリック時のタブIDを保持する
// service worker が再起動しても chrome.storage.session に残す
chrome.action.onClicked.addListener((tab) => {
  chrome.storage.session.set({ targetTabId: tab.id });
  chrome.sidePanel.open({ tabId: tab.id });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "SHOW_NOTIFICATION") {
    chrome.notifications.create(`tab-transcriber-${Date.now()}`, {
      type: "basic",
      iconUrl: NOTIFICATION_ICON_URL,
      title: typeof msg.title === "string" ? msg.title : "Tab Transcriber",
      message: typeof msg.message === "string" ? msg.message : "",
      priority: 2,
    }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }

      sendResponse({ ok: true });
    });

    return true;
  }

  if (msg.type !== "GET_STREAM_ID") return;

  chrome.storage.session.get("targetTabId", ({ targetTabId }) => {
    if (!targetTabId) {
      sendResponse({
        ok: false,
        error: "対象タブが不明です。いったん side panel を閉じ、動画ページでアイコンをクリックし直してください。",
      });
      return;
    }

    chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
      if (chrome.runtime.lastError || !streamId) {
        sendResponse({
          ok: false,
          error: chrome.runtime.lastError?.message ?? "streamId の取得に失敗しました",
        });
      } else {
        sendResponse({ ok: true, streamId, targetTabId });
      }
    });
  });

  return true;
});
