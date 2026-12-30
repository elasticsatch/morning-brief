const gasUrlEl = document.getElementById("gasUrl");
const webhookTokenEl = document.getElementById("webhookToken");
const runTimeEl = document.getElementById("runTime");
const autoEnabledEl = document.getElementById("autoEnabled");
const extraCustEl = document.getElementById("extraCust");
const statusBoxEl = document.getElementById("statusBox");
const custInfoEl = document.getElementById("custInfo");
const runNowBtn = document.getElementById("runNowBtn");
const saveBtn = document.getElementById("saveBtn");
const downloadJsonBtn = document.getElementById("downloadJsonBtn");

let cachedLastPayload = null;

async function refreshStatus() {
  const resp = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
  if (!resp || !resp.ok) return;

  const s = resp.settings || {};
  if (!gasUrlEl.dataset.edited) gasUrlEl.value = s.gasWebAppUrl || "";
  if (!webhookTokenEl.dataset.edited) webhookTokenEl.value = s.webhookToken || "";
  if (!runTimeEl.dataset.edited) runTimeEl.value = s.weekdayRunTimeJst || "06:45";
  if (!autoEnabledEl.dataset.edited) autoEnabledEl.checked = s.autoScheduleEnabled !== false;
  if (!extraCustEl.dataset.edited) {
    extraCustEl.value = (s.extraCustChannels || []).join(", ");
  }

  cachedLastPayload = resp.lastPayload || null;
  runNowBtn.disabled = Boolean(resp.isRunning);

  const st = resp.lastRunStatus;
  statusBoxEl.className = "status";
  if (!st) {
    statusBoxEl.textContent = "まだ実行履歴がありません。GAS Web App URL を設定して「今すぐ収集」を押してください。";
  } else {
    if (st.state === "error") statusBoxEl.classList.add("error");
    if (st.state === "success") statusBoxEl.classList.add("success");
    statusBoxEl.textContent = st.message || "";
  }

  const discovered = resp.discoveredCustChannels || [];
  custInfoEl.textContent = discovered.length
    ? `検出済み顧客チャネル: ${discovered.join(", ")}`
    : "検出済み顧客チャネル: なし（初回実行時に自動検出します）";
}

[gasUrlEl, webhookTokenEl, runTimeEl, autoEnabledEl, extraCustEl].forEach((el) => {
  el.addEventListener("input", () => {
    el.dataset.edited = "1";
  });
});

saveBtn.addEventListener("click", async () => {
  const stored = await chrome.storage.local.get("settings");
  const current = stored.settings || {};
  const extraCust = extraCustEl.value
    .split(/[,\s]+/)
    .map((v) => v.trim().replace(/^#/, ""))
    .filter(Boolean);

  const updated = {
    ...current,
    gasWebAppUrl: gasUrlEl.value.trim(),
    webhookToken: webhookTokenEl.value.trim(),
    weekdayRunTimeJst: runTimeEl.value || "06:45",
    autoScheduleEnabled: autoEnabledEl.checked,
    extraCustChannels: extraCust
  };
  await chrome.storage.local.set({ settings: updated });
  [gasUrlEl, webhookTokenEl, runTimeEl, autoEnabledEl, extraCustEl].forEach((el) => {
    delete el.dataset.edited;
  });
  statusBoxEl.className = "status success";
  statusBoxEl.textContent = "設定を保存しました。";
});

runNowBtn.addEventListener("click", async () => {
  runNowBtn.disabled = true;
  statusBoxEl.className = "status";
  statusBoxEl.textContent = "バックグラウンドタブで Slack 収集を開始しました（約 30〜50 秒）...";
  const resp = await chrome.runtime.sendMessage({ type: "RUN_NOW", triggerBrief: true });
  await refreshStatus();
  if (resp && !resp.ok) {
    statusBoxEl.className = "status error";
    statusBoxEl.textContent = `エラー: ${resp.error}`;
  }
});

downloadJsonBtn.addEventListener("click", () => {
  if (!cachedLastPayload) {
    statusBoxEl.textContent = "まだ保存された Slack JSON がありません。先に一度実行してください。";
    return;
  }
  const blob = new Blob([JSON.stringify(cachedLastPayload, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `slack-raw-${cachedLastPayload.dateJst || "latest"}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

refreshStatus();
setInterval(refreshStatus, 2500);
