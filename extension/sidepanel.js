"use strict";

// ── 定数 ──────────────────────────────────────────────────────────────────
const OPENAI_API_URL   = "https://api.openai.com/v1/audio/transcriptions";
const TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const STORAGE_KEY      = "openaiApiKey";
const MIME_TYPE        = "audio/webm;codecs=opus";
const MAX_SEGMENT_DURATION_MS = 8 * 60 * 1000; // 1パートを独立ファイルで安全に作る

// ── DOM ───────────────────────────────────────────────────────────────────
const startBtn     = document.getElementById("startBtn");
const stopBtn      = document.getElementById("stopBtn");
const statusDot    = document.getElementById("statusDot");
const statusText   = document.getElementById("statusText");
const transcriptEl = document.getElementById("transcript");
const errorBox     = document.getElementById("errorBox");
const apiKeyEditor = document.getElementById("apiKeyEditor");
const apiKeySummary = document.getElementById("apiKeySummary");
const apiKeySavedActions = document.getElementById("apiKeySavedActions");
const apiKeyInput  = document.getElementById("apiKeyInput");
const saveKeyBtn   = document.getElementById("saveKeyBtn");
const editKeyBtn   = document.getElementById("editKeyBtn");
const cancelEditKeyBtn = document.getElementById("cancelEditKeyBtn");
const clearKeyBtn  = document.getElementById("clearKeyBtn");
const apiKeyStatus = document.getElementById("apiKeyStatus");

// ── 状態定義 ──────────────────────────────────────────────────────────────
const STATES = {
  needsKey:     { label: "APIキー未設定",   dot: "" },
  editingKey:   { label: "APIキー変更中",  dot: "" },
  idle:         { label: "待機中",          dot: "" },
  recording:    { label: "録音中",          dot: "recording" },
  transcribing: { label: "文字起こし中...", dot: "busy" },
  done:         { label: "完了",            dot: "done" },
  error:        { label: "エラー",          dot: "error" },
};

// ── 状態管理 ──────────────────────────────────────────────────────────────
let currentState = "needsKey";

function setState(key) {
  currentState = key;
  const s = STATES[key];
  statusText.textContent = s.label;
  statusDot.className    = "status-dot" + (s.dot ? " " + s.dot : "");
  syncControls();
}

function showError(msg) {
  errorBox.style.display = "block";
  errorBox.textContent   = "エラー: " + msg;
  setState("error");
}

function clearError() {
  errorBox.style.display = "none";
  errorBox.textContent   = "";
}

let storedApiKey = "";
let apiKeyEditorMode = "editing";

function getDraftApiKey() {
  return apiKeyInput.value.trim();
}

function hasStoredApiKey() {
  return storedApiKey !== "";
}

function isEditingApiKey() {
  return apiKeyEditorMode === "editing";
}

function syncControls() {
  const isRecording = currentState === "recording";
  const isBusy      = currentState === "transcribing";
  const hasApiKey   = hasStoredApiKey();
  const isEditing   = isEditingApiKey();
  const draftApiKey = getDraftApiKey();

  startBtn.disabled        = !hasApiKey || isEditing || isRecording || isBusy;
  stopBtn.disabled         = !isRecording;
  apiKeyInput.disabled     = !isEditing || isRecording || isBusy;
  saveKeyBtn.disabled      = !isEditing || isRecording || isBusy || draftApiKey === "";
  editKeyBtn.disabled      = !hasApiKey || isEditing || isRecording || isBusy;
  cancelEditKeyBtn.disabled = !hasApiKey || !isEditing || isRecording || isBusy;
  clearKeyBtn.disabled     = !hasApiKey || isEditing || isRecording || isBusy;
}

function renderApiKeySection() {
  const hasApiKey = hasStoredApiKey();
  const isEditing = isEditingApiKey();

  apiKeyEditor.hidden       = !isEditing;
  apiKeySummary.hidden      = !hasApiKey || isEditing;
  apiKeySavedActions.hidden = !hasApiKey || isEditing;
  editKeyBtn.hidden         = !hasApiKey || isEditing;
  clearKeyBtn.hidden        = !hasApiKey || isEditing;
  cancelEditKeyBtn.hidden   = !hasApiKey || !isEditing;

  if (!hasApiKey) {
    apiKeyStatus.textContent = "未設定";
  } else if (isEditing) {
    apiKeyStatus.textContent = "変更中";
  } else {
    apiKeyStatus.textContent = "保存済み";
  }

  syncControls();
}

function refreshReadyState() {
  if (currentState === "recording" || currentState === "transcribing") return;

  if (!hasStoredApiKey()) {
    setState("needsKey");
    return;
  }

  setState(isEditingApiKey() ? "editingKey" : "idle");
}

function enterApiKeyEditMode() {
  apiKeyEditorMode = "editing";
  apiKeyInput.value = "";
  renderApiKeySection();
  refreshReadyState();
}

function exitApiKeyEditMode() {
  apiKeyEditorMode = "hidden";
  apiKeyInput.value = "";
  renderApiKeySection();
  refreshReadyState();
}

function storageGetString(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(key, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve(typeof result[key] === "string" ? result[key] : "");
    });
  });
}

function storageSetString(key, value) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve();
    });
  });
}

function storageRemove(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(key, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve();
    });
  });
}

async function loadStoredApiKey() {
  try {
    storedApiKey = await storageGetString(STORAGE_KEY);
    apiKeyEditorMode = hasStoredApiKey() ? "hidden" : "editing";
    apiKeyInput.value = "";
    renderApiKeySection();
    refreshReadyState();
  } catch (e) {
    showError("保存済み APIキーの読み込みに失敗しました: " + e.message);
  }
}

// ── 録音ロジック ──────────────────────────────────────────────────────────
let recorder = null; // MediaRecorder インスタンス
let recordingTabId = null;
let recordingSession = null;
let activeTranscriptSession = null;

// MediaRecorder の timeslice 断片は単体ファイルとして壊れることがあるため、
// パートごとに recorder を stop/start して、1パート=1つの完結した音声ファイルを作る。
function createRecordingSession(stream) {
  return {
    stream,
    currentSegmentChunks: [],
    segmentTimerId: null,
    nextSegmentNumber: 1,
    hasQueuedSegments: false,
    hasTranscriptText: false,
    fatalError: null,
    finalStopReason: null,
    stopMode: null,
    transcriptionChain: Promise.resolve(),
  };
}

function normalizeError(error) {
  return error instanceof Error ? error : new Error(String(error));
}

function beginTranscriptSession() {
  activeTranscriptSession = { hasOutput: false };
}

function endTranscriptSession() {
  activeTranscriptSession = null;
}

function appendTranscriptSegment(text) {
  if (!text) return;

  if (!activeTranscriptSession) {
    beginTranscriptSession();
  }

  if (!activeTranscriptSession.hasOutput && transcriptEl.dataset.empty !== "true") {
    const sep = document.createElement("hr");
    transcriptEl.appendChild(sep);
  }

  activeTranscriptSession.hasOutput = true;

  const p = document.createElement("p");
  p.textContent = text;
  transcriptEl.appendChild(p);
  transcriptEl.dataset.empty = "false";
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function getRecordingEndedNotification(reason) {
  if (reason === "media-ended") {
    return {
      title: "Tab Transcriber",
      message: "動画の終了を検知して録音を停止しました。文字起こしを続けます。",
    };
  }

  if (reason === "transcription-error") {
    return {
      title: "Tab Transcriber",
      message: "文字起こし中のエラーにより録音を停止しました。画面のエラー内容を確認してください。",
    };
  }

  if (reason === "recording-error") {
    return {
      title: "Tab Transcriber",
      message: "録音中のエラーにより録音を停止しました。画面のエラー内容を確認してください。",
    };
  }

  if (reason === "panel-closed") {
    return {
      title: "Tab Transcriber",
      message: "サイドパネルが閉じられたため録音を停止しました。",
    };
  }

  return {
    title: "Tab Transcriber",
    message: "録音が終了しました。文字起こしを続けます。",
  };
}

async function notifyRecordingEnded(reason) {
  const notification = getRecordingEndedNotification(reason);

  try {
    await chrome.runtime.sendMessage({
      type: "SHOW_NOTIFICATION",
      title: notification.title,
      message: notification.message,
    });
  } catch {
    // 通知失敗は録音処理を止めない
  }
}

function resetRecordingTarget() {
  recordingTabId = null;
}

function resetRecordingSession() {
  if (recordingSession?.segmentTimerId) {
    clearTimeout(recordingSession.segmentTimerId);
  }

  recordingSession = null;
  recorder = null;
}

function clearSegmentTimer(session = recordingSession) {
  if (!session?.segmentTimerId) return;

  clearTimeout(session.segmentTimerId);
  session.segmentTimerId = null;
}

function resetCurrentSegment(session) {
  session.currentSegmentChunks = [];
}

function consumeCurrentSegmentBlob(session) {
  if (session.currentSegmentChunks.length === 0) return null;

  const blob = new Blob(session.currentSegmentChunks, { type: MIME_TYPE });
  resetCurrentSegment(session);

  return blob;
}

function scheduleSegmentRollover(session) {
  clearSegmentTimer(session);

  session.segmentTimerId = setTimeout(() => {
    if (recordingSession !== session) return;
    requestSegmentRollover();
  }, MAX_SEGMENT_DURATION_MS);
}

async function transcribeAudioSegment(blob, segmentNumber) {
  const apiKey = storedApiKey;
  if (!apiKey) {
    throw new Error("OpenAI APIキーを保存してください。");
  }

  const form = new FormData();
  form.append("file", blob, `audio-part-${segmentNumber}.webm`);
  form.append("model", TRANSCRIBE_MODEL);
  form.append("language", "ja");

  let res;
  try {
    res = await fetch(OPENAI_API_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
      },
      body: form,
    });
  } catch {
    throw new Error(`パート ${segmentNumber} の送信に失敗しました。APIキーとネットワーク接続を確認してください。`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`パート ${segmentNumber} のOpenAI APIレスポンス解析に失敗しました。`);
  }

  if (!res.ok) {
    const message = data?.error?.message ?? data?.error ?? ("HTTP " + res.status);
    throw new Error(`パート ${segmentNumber} の文字起こしに失敗しました: ${message}`);
  }

  if (typeof data?.text !== "string") {
    throw new Error(`パート ${segmentNumber} の文字起こし結果を取得できませんでした。`);
  }

  return data.text.trim();
}

function queueSegmentTranscription(session, blob, segmentNumber) {
  session.hasQueuedSegments = true;

  session.transcriptionChain = session.transcriptionChain
    .then(async () => {
      if (session.fatalError) return;

      try {
        const text = await transcribeAudioSegment(blob, segmentNumber);
        if (!text) return;

        appendTranscriptSegment(text);
        session.hasTranscriptText = true;
      } catch (error) {
        const normalized = normalizeError(error);

        if (!session.fatalError) {
          session.fatalError = normalized;
          requestFinalStop("transcription-error");
        }
      }
    });
}

function enqueueCurrentSegment(session) {
  const blob = consumeCurrentSegmentBlob(session);
  if (!blob) return false;

  const segmentNumber = session.nextSegmentNumber++;
  queueSegmentTranscription(session, blob, segmentNumber);

  return true;
}

function appendChunkToCurrentSegment(blob) {
  const session = recordingSession;
  if (!session || blob.size === 0 || session.fatalError) return;

  session.currentSegmentChunks.push(blob);
}

function requestSegmentRollover() {
  const session = recordingSession;
  if (!session || session.finalStopReason || session.stopMode) return false;
  if (!recorder || recorder.state !== "recording") return false;

  session.stopMode = "rollover";
  clearSegmentTimer(session);
  recorder.stop();

  return true;
}

function requestFinalStop(reason = "manual") {
  const session = recordingSession;
  if (!session) return false;

  session.finalStopReason ??= reason;

  if (!recorder || recorder.state !== "recording") {
    return false;
  }

  if (!session.stopMode) {
    session.stopMode = "final";
    clearSegmentTimer(session);
    recorder.stop();
    return true;
  }

  return false;
}

function stopStream(stream = recordingSession?.stream ?? recorder?.stream) {
  if (!stream) return;

  stream.getTracks().forEach((track) => track.stop());
}

function buildRecordingError(message) {
  return new Error(message);
}

async function finalizeRecordingSession(session) {
  if (recordingSession !== session) return;

  clearSegmentTimer(session);
  stopStream(session.stream);
  resetRecordingTarget();
  recorder = null;

  const stopReason = session.finalStopReason ?? "manual";
  await notifyRecordingEnded(stopReason);
  setState("transcribing");

  try {
    await session.transcriptionChain;

    if (session.fatalError) {
      throw session.fatalError;
    }

    if (!session.hasQueuedSegments) {
      throw new Error("録音データが空です。動画が再生されているか確認してください。");
    }

    if (!session.hasTranscriptText) {
      throw new Error("文字起こし結果が空でした。音声が含まれているか確認してください。");
    }

    setState("done");
  } catch (error) {
    showError(normalizeError(error).message);
  } finally {
    if (recordingSession === session) {
      resetRecordingSession();
    }
    endTranscriptSession();
  }
}

function handleRecorderError(error) {
  const session = recordingSession;
  if (!session || session.fatalError) return;

  session.fatalError = normalizeError(error);
  session.finalStopReason ??= "recording-error";

  if (!session.stopMode && recorder?.state === "recording") {
    session.stopMode = "final";
    clearSegmentTimer(session);
    recorder.stop();
  }
}

function createSegmentRecorder(stream) {
  return new MediaRecorder(stream, { mimeType: MIME_TYPE });
}

function startSegmentRecorder(session) {
  resetCurrentSegment(session);
  clearSegmentTimer(session);
  session.stopMode = null;

  const nextRecorder = createSegmentRecorder(session.stream);

  nextRecorder.ondataavailable = (event) => {
    appendChunkToCurrentSegment(event.data);
  };

  nextRecorder.onerror = (event) => {
    handleRecorderError(
      buildRecordingError("録音中にエラーが発生しました: " + (event.error?.message ?? "不明"))
    );
  };

  nextRecorder.onstop = async () => {
    if (recordingSession !== session) return;

    clearSegmentTimer(session);
    const shouldFinalize = session.finalStopReason !== null || session.fatalError !== null || session.stopMode === "final";
    const previousStopMode = session.stopMode;
    session.stopMode = null;

    enqueueCurrentSegment(session);

    if (shouldFinalize) {
      await finalizeRecordingSession(session);
      return;
    }

    if (previousStopMode === "rollover") {
      try {
        startSegmentRecorder(session);
      } catch (error) {
        session.fatalError = normalizeError(error);
        session.finalStopReason ??= "recording-error";
        await finalizeRecordingSession(session);
      }
    }
  };

  recorder = nextRecorder;
  nextRecorder.start();
  scheduleSegmentRollover(session);
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== "MEDIA_PLAYBACK_ENDED") return;
  if (!sender.tab?.id || sender.tab.id !== recordingTabId) return;

  requestFinalStop("media-ended");
});

saveKeyBtn.addEventListener("click", async () => {
  clearError();

  const apiKey = getDraftApiKey();
  if (!apiKey) {
    showError("OpenAI APIキーを入力してください。");
    return;
  }

  try {
    await storageSetString(STORAGE_KEY, apiKey);
    storedApiKey = apiKey;
    exitApiKeyEditMode();
  } catch (e) {
    showError("APIキーの保存に失敗しました: " + e.message);
  }
});

editKeyBtn.addEventListener("click", () => {
  clearError();
  enterApiKeyEditMode();
});

cancelEditKeyBtn.addEventListener("click", () => {
  clearError();
  exitApiKeyEditMode();
});

clearKeyBtn.addEventListener("click", async () => {
  clearError();

  try {
    await storageRemove(STORAGE_KEY);
    storedApiKey = "";
    apiKeyEditorMode = "editing";
    apiKeyInput.value = "";
    renderApiKeySection();
    refreshReadyState();
  } catch (e) {
    showError("APIキーの削除に失敗しました: " + e.message);
  }
});

apiKeyInput.addEventListener("input", () => {
  clearError();
  syncControls();
  refreshReadyState();
});

startBtn.addEventListener("click", async () => {
  clearError();

  if (!hasStoredApiKey()) {
    showError("OpenAI APIキーを保存してください。");
    return;
  }

  if (isEditingApiKey()) {
    showError("新しいAPIキーを保存するか、変更をキャンセルしてください。");
    return;
  }

  stopStream(recordingSession?.stream);
  resetRecordingTarget();
  resetRecordingSession();
  endTranscriptSession();

  // ① service worker 経由でタブの streamId を取得（tabCapture API）
  //    tabId はアイコンクリック時に service worker が保存したものを使う
  let streamId;
  try {
    const res = await chrome.runtime.sendMessage({ type: "GET_STREAM_ID" });
    if (!res?.ok) throw new Error(res?.error ?? "原因不明");
    streamId = res.streamId;
    recordingTabId = res.targetTabId ?? null;
  } catch (e) {
    resetRecordingTarget();
    showError("タブ音声の取得に失敗しました: " + e.message);
    return;
  }

  // ③ streamId を AudioStream に変換（getUserMedia はここで呼ぶ）
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource:   "tab",
          chromeMediaSourceId: streamId,
        },
      },
      video: false,
    });
  } catch (e) {
    resetRecordingTarget();
    showError("録音の開始に失敗しました: " + e.message);
    return;
  }

  try {
    recordingSession = createRecordingSession(stream);
    beginTranscriptSession();
    startSegmentRecorder(recordingSession);
    setState("recording");
  } catch (e) {
    stopStream(stream);
    resetRecordingTarget();
    resetRecordingSession();
    endTranscriptSession();
    showError("録音の開始に失敗しました: " + e.message);
  }
});

stopBtn.addEventListener("click", () => {
  requestFinalStop("manual");
});

// ── side panel を閉じたとき録音を自動停止 ────────────────────────────────
window.addEventListener("pagehide", () => {
  requestFinalStop("panel-closed");
});

// ── 初期化 ────────────────────────────────────────────────────────────────
setState("needsKey");
loadStoredApiKey();
