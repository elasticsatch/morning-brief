/**
 * @deprecated フォールバック専用。
 * Slack App が承認された環境では GAS の SLACK_USER_TOKEN による直接取得を使用してください。
 * Slack App の認可が降りない場合のフォールバックとしてのみ維持しています。
 */
const DEFAULT_SETTINGS = {
  workspaceId: "",
  gasWebAppUrl: "",
  webhookToken: "",
  autoScheduleEnabled: true,
  weekdayRunTimeJst: "06:45",
  s1Channels: [],
  s1WildcardPrefix: "cust-",
  intelWildcardPrefix: "intel-",
  extraCustChannels: [],
  s2Channels: [],
  s4Channels: [],
  s5Channels: [],
  s6Channels: [],
  sw1Channels: []
};

const ALARM_NAME = "morningBriefSlackCheck";
let isRunning = false;

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get("settings");
  if (!stored.settings) {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  }
  await ensureAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureAlarm();
  await maybeRunScheduledCheck();
});

async function ensureAlarm() {
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 5 });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await maybeRunScheduledCheck();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "RUN_NOW") {
    runSlackHarvestAndSend({ manual: true, triggerBrief: msg.triggerBrief !== false })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true;
  }
  if (msg && msg.type === "GET_STATUS") {
    chrome.storage.local
      .get(["settings", "lastRunStatus", "lastSuccessDateJst", "discoveredCustChannels", "lastPayload"])
      .then((data) => sendResponse({ ok: true, isRunning, ...data }));
    return true;
  }
  if (msg && msg.type === "SLACK_API_PROXY") {
    proxySlackApiFetch(msg.url, msg.fields)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
    return true;
  }
});

async function proxySlackApiFetch(url, fields) {
  const fd = new FormData();
  Object.entries(fields || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null) fd.append(k, String(v));
  });
  const resp = await fetch(url, {
    method: "POST",
    credentials: "include",
    body: fd
  });
  return await resp.json();
}

function getJstDateParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short"
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    parts[p.type] = p.value;
  }
  const dateJst = `${parts.year}-${parts.month}-${parts.day}`;
  const timeJst = `${parts.hour}:${parts.minute}`;
  const weekdayMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  const dow = weekdayMap[parts.weekday] || 1;
  return { dateJst, timeJst, dow, isMonday: dow === 1, isWeekend: dow >= 6 };
}

function computeSlackWindow(now = new Date()) {
  const info = getJstDateParts(now);
  const todayMidnightJstMs = new Date(`${info.dateJst}T00:00:00+09:00`).getTime();

  let prevBizBackDays = 1;
  if (info.dow === 1) prevBizBackDays = 3; // 月 -> 金 00:00 JST
  else if (info.dow === 7) prevBizBackDays = 2; // 日 -> 金 00:00 JST
  else if (info.dow === 6) prevBizBackDays = 1; // 土 -> 金 00:00 JST

  const dailyOldestSec = Math.floor((todayMidnightJstMs - prevBizBackDays * 86400000) / 1000);
  const weeklyOldestSec = Math.floor((todayMidnightJstMs - 7 * 86400000) / 1000);

  return { ...info, dailyOldestSec, weeklyOldestSec };
}

async function maybeRunScheduledCheck() {
  if (isRunning) return;
  const {
    settings = DEFAULT_SETTINGS,
    lastSuccessDateJst,
    lastAutoAttemptAt = 0
  } = await chrome.storage.local.get(["settings", "lastSuccessDateJst", "lastAutoAttemptAt"]);
  if (!settings.autoScheduleEnabled || !settings.gasWebAppUrl) return;

  const jst = getJstDateParts();
  if (jst.isWeekend) return;
  if (lastSuccessDateJst === jst.dateJst) return;
  if (jst.timeJst < (settings.weekdayRunTimeJst || "06:45")) return;
  if (Date.now() - Number(lastAutoAttemptAt) < 30 * 60 * 1000) return;

  await chrome.storage.local.set({ lastAutoAttemptAt: Date.now() });
  await runSlackHarvestAndSend({ manual: false, triggerBrief: true });
}

async function setStatus(statusObj) {
  await chrome.storage.local.set({
    lastRunStatus: {
      updatedAt: new Date().toISOString(),
      ...statusObj
    }
  });
}

function cleanChannelName(name) {
  return String(name || "")
    .trim()
    .replace(/^#/, "")
    .replace(/\*+$/, "");
}

async function runSlackHarvestAndSend({ manual = false, triggerBrief = true } = {}) {
  if (isRunning) {
    return { ok: false, error: "既に Slack 収集が実行中です。" };
  }
  isRunning = true;
  let workerTabId = null;

  let gasKeepAliveTimer = null;

  try {
    const startMs = Date.now();
    const stored = await chrome.storage.local.get([
      "settings",
      "discoveredCustChannels",
      "custDiscoveredAt",
      "channelIdMap",
      "userNameMap"
    ]);
    const settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
    const cachedCust = Array.isArray(stored.discoveredCustChannels)
      ? stored.discoveredCustChannels
      : [];
    const jstWin = computeSlackWindow();

    await setStatus({
      state: "running",
      message: "① Slack セッションから並列高速収集中（約 2〜5 秒）..."
    });

    const tab = await chrome.tabs.create({
      url: "https://app.slack.com/robots.txt",
      active: false
    });
    workerTabId = tab.id;

    await waitForTabComplete(workerTabId, 8000);

    // Step 1: app.slack.com の localStorage からトークンとホスト候補一覧を取得
    const [{ result: sessionDiscovery }] = await chrome.scripting.executeScript({
      target: { tabId: workerTabId },
      args: [settings.workspaceId || ""],
      func: (workspaceId) => {
        const raw =
          window.localStorage.getItem("localConfig_v2") ||
          window.localStorage.getItem("localConfig_v3");
        if (!raw) {
          return { ok: false, error: "app.slack.com に未ログインです（localConfig_v2 なし）" };
        }
        const cfg = JSON.parse(raw);
        const teams = Object.values(cfg.teams || {}).filter((t) => t && t.token);
        if (!teams.length) {
          return { ok: false, error: "app.slack.com に有効なトークンが見つかりません" };
        }

        // 指定ワークスペースがあれば最優先で並べる
        teams.sort((a, b) => {
          const score = (t) => {
            let s = 0;
            if (workspaceId && (t.id === workspaceId || t.team_id === workspaceId)) s += 100;
            if (!t.is_enterprise) s += 10;
            return s;
          };
          return score(b) - score(a);
        });

        const hosts = [];
        const tokens = [];
        for (const t of teams) {
          if (t.url) {
            try {
              const u = new URL(t.url);
              if (u.origin.endsWith(".slack.com") && !hosts.includes(u.origin)) {
                hosts.push(u.origin);
              }
            } catch (_) {}
          }
          if (t.domain && !hosts.includes(`https://${t.domain}.slack.com`)) {
            hosts.push(`https://${t.domain}.slack.com`);
          }
          if (t.token && !tokens.includes(t.token)) {
            tokens.push(t.token);
          }
        }

        return { ok: true, hosts, tokens };
      }
    });

    if (!sessionDiscovery || !sessionDiscovery.ok) {
      throw new Error(
        (sessionDiscovery && sessionDiscovery.error) ||
          "Slack Web のログイン情報が見つかりません。Chrome で https://app.slack.com にログインしてください。"
      );
    }

    // Step 2: 同一オリジン (https://elastic.slack.com/robots.txt 等) に遷移して実行する
    // これにより SameSite=Lax の d Cookie が Chrome から 100% 自動送信され、CORS も発生しない
    let fastResp = null;
    const authErrors = [];

    for (const host of sessionDiscovery.hosts) {
      await navigateTabAndWait(workerTabId, `${host}/robots.txt`, 8000);
      await chrome.scripting.executeScript({
        target: { tabId: workerTabId },
        files: ["content-slack.js"]
      });

      const attempt = await chrome.tabs.sendMessage(workerTabId, {
        type: "FAST_HARVEST_SLACK",
        plan: {
          host,
          tokens: sessionDiscovery.tokens,
          workspaceId: settings.workspaceId || "",
          isMonday: jstWin.isMonday,
          dailyOldestSec: jstWin.dailyOldestSec,
          weeklyOldestSec: jstWin.weeklyOldestSec,
          s1Channels: (settings.s1Channels || []).map(cleanChannelName).filter(Boolean),
          s1WildcardPrefix: settings.s1WildcardPrefix || "cust-",
          intelWildcardPrefix: settings.intelWildcardPrefix || "intel-",
          extraCustChannels: (settings.extraCustChannels || []).map(cleanChannelName).filter(Boolean),
          cachedCustChannels: cachedCust.map(cleanChannelName).filter(Boolean),
          channelIdMap: stored.channelIdMap || {},
          userNameMap: stored.userNameMap || {},
          s2Channels: (settings.s2Channels || []).map(cleanChannelName).filter(Boolean),
          s4Channels: (settings.s4Channels || []).map(cleanChannelName).filter(Boolean),
          s5Channels: (settings.s5Channels || []).map(cleanChannelName).filter(Boolean),
          s6Channels: (settings.s6Channels || []).map(cleanChannelName).filter(Boolean),
          sw1Channels: (settings.sw1Channels || []).map(cleanChannelName).filter(Boolean)
        }
      });

      if (attempt && attempt.ok) {
        fastResp = attempt;
        break;
      }
      authErrors.push(`${host}: ${(attempt && attempt.error) || "failed"}`);
      if (!attempt || !attempt.authFailed) {
        break;
      }
    }

    if (!fastResp || !fastResp.ok) {
      throw new Error(`Slack 認証または収集に失敗しました (${authErrors.join(" / ")})`);
    }

    if (workerTabId !== null) {
      try {
        await chrome.tabs.remove(workerTabId);
      } catch (_) {}
      workerTabId = null;
    }

    const allCustChannels = Array.from(
      new Set([
        ...(settings.extraCustChannels || []),
        ...cachedCust,
        ...(fastResp.discoveredCustChannels || [])
      ])
    )
      .map(cleanChannelName)
      .filter(Boolean)
      .sort();

    await chrome.storage.local.set({
      discoveredCustChannels: allCustChannels,
      custDiscoveredAt: Date.now(),
      channelIdMap: fastResp.channelIdMap || stored.channelIdMap || {},
      userNameMap: fastResp.userNameMap || stored.userNameMap || {}
    });

    const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
    const stats = {
      ...fastResp.stats,
      elapsedSeconds: Number(elapsedSec)
    };

    const payload = {
      dateJst: jstWin.dateJst,
      collectedAt: new Date().toISOString(),
      manual,
      triggerBrief,
      token: settings.webhookToken || "",
      window: {
        dailyOldestSec: jstWin.dailyOldestSec,
        weeklyOldestSec: jstWin.weeklyOldestSec,
        isMonday: jstWin.isMonday
      },
      discoveredCustChannels: allCustChannels,
      buckets: fastResp.buckets,
      stats
    };

    await chrome.storage.local.set({ lastPayload: payload });

    let gasResult = null;
    if (settings.gasWebAppUrl) {
      const gasStartMs = Date.now();
      await setStatus({
        state: "running",
        message: `① Slack ${stats.totalMessages} 件を ${elapsedSec} 秒で収集完了 → ② Gemini で Google Doc を生成・更新中 (0秒経過)...`
      });

      // GAS 同期実行中 (約 40〜70 秒) に MV3 Service Worker が 30 秒制限で寝ないよう 5 秒ごとに進捗更新
      gasKeepAliveTimer = setInterval(() => {
        const sec = Math.round((Date.now() - gasStartMs) / 1000);
        setStatus({
          state: "running",
          message: `① Slack ${stats.totalMessages} 件 (${elapsedSec}秒) → ② Gemini で Google Doc を生成・更新中 (${sec}秒経過)...`
        }).catch(() => {});
      }, 5000);

      gasResult = await postToGasWebApp(settings.gasWebAppUrl, payload);
      clearInterval(gasKeepAliveTimer);
      gasKeepAliveTimer = null;
    }

    await chrome.storage.local.set({ lastSuccessDateJst: jstWin.dateJst });
    const errNote =
      stats.queryErrors && stats.queryErrors.length
        ? `（未解決チャネル等 ${stats.queryErrors.length} 件）`
        : "";
    const docLabel =
      gasResult && gasResult.docTitle ? `${gasResult.docTitle} を更新しました！` : "GAS 送信完了";
    await setStatus({
      state: "success",
      dateJst: jstWin.dateJst,
      message: settings.gasWebAppUrl
        ? `完了: Slack ${stats.totalMessages} 件（収集 ${elapsedSec} 秒）を反映して ${docLabel}${errNote}`
        : `収集完了: Slack ${stats.totalMessages} 件（${elapsedSec} 秒）${errNote}`,
      stats,
      gasResult
    });

    return { ok: true, stats, gasResult };
  } catch (err) {
    if (gasKeepAliveTimer) {
      clearInterval(gasKeepAliveTimer);
      gasKeepAliveTimer = null;
    }
    const errMsg = String(err && err.message ? err.message : err);
    await setStatus({
      state: "error",
      message: `エラー: ${errMsg}`
    });
    return { ok: false, error: errMsg };
  } finally {
    if (workerTabId !== null) {
      try {
        await chrome.tabs.remove(workerTabId);
      } catch (_) {}
    }
    isRunning = false;
  }
}

function navigateTabAndWait(tabId, url, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url }).catch(() => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    });
  });
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function postToGasWebApp(url, payload) {
  // text/plain を指定することで CORS プリフライト(OPTIONS)を回避し、Google セッション Cookie 付きで POST する
  const resp = await fetch(url, {
    method: "POST",
    credentials: "include",
    redirect: "follow",
    headers: {
      "Content-Type": "text/plain;charset=utf-8"
    },
    body: JSON.stringify(payload)
  });

  const text = await resp.text();
  try {
    const parsed = JSON.parse(text);
    if (!parsed.ok) {
      throw new Error(parsed.error || "GAS returned ok=false");
    }
    return parsed;
  } catch (e) {
    if (text.includes("accounts.google.com") || text.includes("ServiceLogin")) {
      throw new Error(
        "GAS Web App の Google 認証が必要です。設定した GAS Web App URL を一度 Chrome の新しいタブで開いてアクセス承認してください。"
      );
    }
    throw new Error(`GAS 応答の解析失敗 (HTTP ${resp.status}): ${text.slice(0, 180)}`);
  }
}
