/**
 * @deprecated フォールバック専用。
 * Slack App が承認された環境では GAS の SLACK_USER_TOKEN による直接取得を使用してください。
 */
(() => {
  if (window.__morningBriefSameOriginSlackLoaded) return;
  window.__morningBriefSameOriginSlackLoaded = true;

  const PRESEEDED_CHANNEL_IDS = {};

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "FAST_HARVEST_SLACK") {
      fastHarvestSlack(msg.plan)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            authFailed: Boolean(err && err.authFailed),
            error: String(err && err.message ? err.message : err)
          })
        );
      return true;
    }
  });

  /**
   * ワークスペースの同一オリジン（https://<workspace>.slack.com/robots.txt 等）上から /api/* を直接 POST する。
   * 同一オリジン (sec-fetch-site: same-origin) のため、SameSite=Lax の d Cookie が 100% 付与され CORS も起きない。
   */
  async function callSameOriginSlackApi(token, method, params) {
    const fd = new FormData();
    fd.append("token", token);
    fd.append("_x_mode", "online");
    fd.append("_x_sonic", "true");
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null) fd.append(k, String(v));
    });

    const resp = await fetch(`${window.location.origin}/api/${method}`, {
      method: "POST",
      credentials: "include",
      body: fd
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} on ${method}`);
    }
    return await resp.json();
  }

  async function selectValidToken(tokens) {
    const triedErrors = [];
    for (const tok of tokens || []) {
      try {
        const res = await callSameOriginSlackApi(tok, "auth.test", {});
        if (res && res.ok) {
          return {
            token: tok,
            userId: res.user_id || "",
            teamUrl: (res.url || window.location.origin).replace(/\/+$/, "")
          };
        }
        triedErrors.push((res && res.error) || "auth_test_not_ok");
      } catch (e) {
        triedErrors.push(String(e && e.message ? e.message : e));
      }
    }
    const err = new Error(`auth.test 失敗 (${triedErrors.join(", ") || "no tokens"})`);
    err.authFailed = true;
    throw err;
  }

  async function loadJoinedChannels(token, channelIdMap, wildcardPrefix, intelWildcardPrefix) {
    const discoveredCust = new Set();
    const discoveredIntel = new Set();
    let cursor = "";

    for (let page = 0; page < 5; page++) {
      const params = {
        types: "public_channel,private_channel",
        exclude_archived: "true",
        limit: "600"
      };
      if (cursor) params.cursor = cursor;
      const data = await callSameOriginSlackApi(token, "users.conversations", params);
      if (!data || !data.ok) break;

      for (const ch of data.channels || []) {
        if (!ch || !ch.name || !ch.id) continue;
        channelIdMap[ch.name] = ch.id;
        if (wildcardPrefix && ch.name.startsWith(wildcardPrefix)) {
          discoveredCust.add(ch.name);
        }
        if (intelWildcardPrefix && ch.name.startsWith(intelWildcardPrefix)) {
          discoveredIntel.add(ch.name);
        }
      }

      cursor =
        data.response_metadata && data.response_metadata.next_cursor
          ? data.response_metadata.next_cursor.trim()
          : "";
      if (!cursor) break;
    }

    return {
      cust: Array.from(discoveredCust).sort(),
      intel: Array.from(discoveredIntel).sort()
    };
  }

  async function fetchViaSearchFallback(token, chName, oldestSec, channelIdMap) {
    const oldestDate = new Date((oldestSec - 86400) * 1000).toISOString().slice(0, 10);
    const data = await callSameOriginSlackApi(token, "search.messages", {
      query: `in:#${chName} after:${oldestDate}`,
      sort: "timestamp",
      sort_dir: "desc",
      count: "35"
    });

    if (!data || !data.ok) {
      return null;
    }

    const matches = (data.messages && data.messages.matches) || [];
    const results = [];
    for (const m of matches) {
      if (m.channel && m.channel.id && m.channel.name === chName) {
        channelIdMap[chName] = m.channel.id;
      }
      if (!m || !m.ts || Number(m.ts) < oldestSec) continue;
      const fullText = extractFullMessageText(m);
      if (!fullText) continue;
      results.push({
        channel: `#${chName}`,
        userId: m.user || "",
        sender: m.username || m.user || "bot",
        timestamp: formatTsJst(m.ts),
        tsNum: Number(m.ts),
        permalink: m.permalink || "",
        text: fullText.slice(0, 3000)
      });
    }
    return results;
  }

  async function resolveMissingPublicChannels(token, missingNames, channelIdMap) {
    const remaining = new Set(missingNames.filter((n) => !channelIdMap[n]));
    if (!remaining.size) return;

    let cursor = "";
    for (let page = 0; page < 8 && remaining.size > 0; page++) {
      const params = {
        types: "public_channel",
        exclude_archived: "true",
        limit: "1000"
      };
      if (cursor) params.cursor = cursor;
      const data = await callSameOriginSlackApi(token, "conversations.list", params);
      if (!data || !data.ok) break;

      for (const ch of data.channels || []) {
        if (ch && ch.name && ch.id && remaining.has(ch.name)) {
          channelIdMap[ch.name] = ch.id;
          remaining.delete(ch.name);
        }
      }

      cursor =
        data.response_metadata && data.response_metadata.next_cursor
          ? data.response_metadata.next_cursor.trim()
          : "";
      if (!cursor) break;
    }
  }

  async function fetchChannelWindowMessages(auth, chName, chId, oldestSec) {
    const hist = await callSameOriginSlackApi(auth.token, "conversations.history", {
      channel: chId,
      limit: "35"
    });

    if (!hist || !hist.ok) {
      throw new Error((hist && hist.error) || "conversations_history_failed");
    }

    const rawTop = hist.messages || [];
    const results = [];
    const mentions = [];
    const activeThreadParents = [];

    for (const m of rawTop) {
      if (!m || !m.ts) continue;
      if (m.subtype && /^channel_(join|leave|archive|unarchive|purpose|topic)$/.test(m.subtype)) {
        continue;
      }

      const tsNum = Number(m.ts);
      const latestReplyNum = Number(m.latest_reply || 0);

      if (tsNum >= oldestSec) {
        const rec = toRawRecord(auth.teamUrl, chName, chId, m, false);
        if (rec) {
          results.push(rec);
          if (isMentionForMe(m, auth.userId)) {
            mentions.push(rec);
          }
        }
      }

      if (m.reply_count > 0 && latestReplyNum >= oldestSec) {
        activeThreadParents.push(m);
      }
    }

    for (const parent of activeThreadParents.slice(0, 4)) {
      try {
        const rep = await callSameOriginSlackApi(auth.token, "conversations.replies", {
          channel: chId,
          ts: parent.ts,
          oldest: String(oldestSec),
          limit: "25",
          inclusive: "true"
        });
        if (!rep || !rep.ok) continue;

        const parentSnippet = extractFullMessageText(parent).slice(0, 140).replace(/\s+/g, " ");
        const iParticipated =
          auth.userId &&
          (parent.user === auth.userId ||
            (Array.isArray(parent.reply_users) && parent.reply_users.includes(auth.userId)));

        for (const r of rep.messages || []) {
          if (!r || !r.ts || r.ts === parent.ts) continue;
          if (Number(r.ts) < oldestSec) continue;
          const rec = toRawRecord(auth.teamUrl, chName, chId, r, true, parentSnippet);
          if (rec) {
            results.push(rec);
            if (isMentionForMe(r, auth.userId) || (iParticipated && r.user !== auth.userId)) {
              mentions.push(rec);
            }
          }
        }
      } catch (_) {}
    }

    return { results, mentions };
  }

  function isMentionForMe(m, myUserId) {
    if (!myUserId) return false;
    const txt = `${m.text || ""} ${JSON.stringify(m.attachments || [])}`;
    return txt.includes(`<@${myUserId}>`);
  }

  function toRawRecord(permalinkHost, chName, chId, m, isReply, parentSnippet) {
    const fullText = extractFullMessageText(m);
    if (!fullText) return null;

    const pTs = String(m.ts).replace(".", "");
    const permalink =
      isReply && m.thread_ts && m.thread_ts !== m.ts
        ? `${permalinkHost}/archives/${chId}/p${pTs}?thread_ts=${m.thread_ts}&cid=${chId}`
        : `${permalinkHost}/archives/${chId}/p${pTs}`;

    const decoratedText =
      isReply && parentSnippet ? `[スレッド返信 / 親: ${parentSnippet}]\n${fullText}` : fullText;

    return {
      channel: `#${chName}`,
      userId: m.user || "",
      sender: m.username || (m.bot_profile && m.bot_profile.name) || m.user || "bot",
      timestamp: formatTsJst(m.ts),
      tsNum: Number(m.ts),
      permalink,
      text: decoratedText.slice(0, 3000)
    };
  }

  async function resolveUserNames(token, records, userNameMap) {
    const missingIds = new Set();
    for (const r of records) {
      if (r.userId && /^U[A-Z0-9]+$/.test(r.userId) && !userNameMap[r.userId]) {
        missingIds.add(r.userId);
      }
      const inlineMatches = (r.text || "").match(/<@(U[A-Z0-9]+)>/g) || [];
      for (const tag of inlineMatches) {
        const uid = tag.slice(2, -1);
        if (!userNameMap[uid]) missingIds.add(uid);
      }
    }

    const toFetch = Array.from(missingIds).slice(0, 40);
    await runWithConcurrency(toFetch, 6, async (uid) => {
      try {
        const info = await callSameOriginSlackApi(token, "users.info", { user: uid });
        if (info && info.ok && info.user) {
          const p = info.user.profile || {};
          const display =
            p.display_name || p.real_name || info.user.real_name || info.user.name || uid;
          userNameMap[uid] = display;
        }
      } catch (_) {}
    });

    for (const r of records) {
      if (r.userId && userNameMap[r.userId]) {
        r.sender = userNameMap[r.userId];
      }
      if (r.text) {
        r.text = r.text.replace(/<@(U[A-Z0-9]+)>/g, (_m, uid) =>
          userNameMap[uid] ? `@${userNameMap[uid]}` : `<@${uid}>`
        );
      }
      delete r.userId;
      delete r.tsNum;
    }
  }

  function formatTsJst(ts) {
    const sec = Number(String(ts || "").split(".")[0]);
    if (!sec || Number.isNaN(sec)) return "";
    const fmt = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
    return fmt.format(new Date(sec * 1000)) + " JST";
  }

  function extractFullMessageText(m) {
    const parts = [];
    if (m.text && String(m.text).trim()) {
      parts.push(String(m.text).trim());
    }
    if (Array.isArray(m.attachments)) {
      for (const att of m.attachments) {
        const attText = [att.pretext, att.title, att.text, att.fallback]
          .filter((x) => x && String(x).trim())
          .join("\n")
          .trim();
        if (attText && !parts.includes(attText)) {
          parts.push(attText);
        }
      }
    }
    if (!parts.length && Array.isArray(m.blocks)) {
      const extracted = extractTextFromBlocks(m.blocks);
      if (extracted) parts.push(extracted);
    }
    return parts.join("\n").slice(0, 3000);
  }

  function extractTextFromBlocks(blocks) {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (typeof node.text === "string" && node.text.trim()) {
        out.push(node.text.trim());
      }
      if (Array.isArray(node.elements)) node.elements.forEach(walk);
      if (Array.isArray(node.fields)) node.fields.forEach(walk);
    };
    blocks.forEach(walk);
    return out.join(" ").trim().slice(0, 2000);
  }

  async function runWithConcurrency(items, concurrency, workerFn) {
    if (!items.length) return;
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (idx < items.length) {
        const current = items[idx++];
        await workerFn(current);
      }
    });
    await Promise.all(workers);
  }

  function dedupeRecords(list) {
    const seen = new Set();
    const out = [];
    for (const r of list) {
      const k = r.permalink || `${r.channel}|${r.timestamp}|${(r.text || "").slice(0, 60)}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(r);
      }
    }
    return out;
  }

  async function fastHarvestSlack(plan) {
    // 1. 同一オリジン上で auth.test を実行して有効なトークンを確定（失敗時は即座に authFailed を返す）
    const auth = await selectValidToken(plan.tokens || []);
    const channelIdMap = { ...PRESEEDED_CHANNEL_IDS, ...(plan.channelIdMap || {}) };
    const userNameMap = { ...(plan.userNameMap || {}) };

    // 2. 参加中の全チャネル ID マップと顧客・業界動向プレフィックス一致チャネルを取得
    const joinedDiscovery = await loadJoinedChannels(
      auth.token,
      channelIdMap,
      plan.s1WildcardPrefix || "cust-",
      plan.intelWildcardPrefix || "intel-"
    );
    const discoveredCust = joinedDiscovery.cust;
    const discoveredIntel = joinedDiscovery.intel;

    const allCust = Array.from(
      new Set([
        ...(plan.extraCustChannels || []),
        ...(plan.cachedCustChannels || []),
        ...discoveredCust
      ])
    ).sort();

    const s1All = Array.from(new Set([...(plan.s1Channels || []), ...allCust]));
    const s4Set = new Set(plan.s4Channels || []);
    const s5Set = new Set(plan.s5Channels || []);
    const extraIntelChannels = discoveredIntel.filter((c) => !s4Set.has(c) && !s5Set.has(c));

    const channelSpecs = [];
    for (const ch of s1All) {
      channelSpecs.push({ bucket: "S1", name: ch, oldestSec: plan.dailyOldestSec });
    }
    for (const ch of plan.s2Channels || []) {
      channelSpecs.push({ bucket: "S2", name: ch, oldestSec: plan.dailyOldestSec });
    }
    for (const ch of plan.s4Channels || []) {
      channelSpecs.push({ bucket: "S4", name: ch, oldestSec: plan.dailyOldestSec });
    }
    for (const ch of plan.s5Channels || []) {
      channelSpecs.push({ bucket: "S5", name: ch, oldestSec: plan.dailyOldestSec });
    }
    for (const ch of plan.s6Channels || []) {
      channelSpecs.push({ bucket: "S6", name: ch, oldestSec: plan.dailyOldestSec });
    }
    // 参加中の業界動向・インテル系チャネルを毎日収集
    const swOldest = plan.isMonday ? plan.weeklyOldestSec : plan.dailyOldestSec;
    for (const ch of Array.from(new Set([...(plan.sw1Channels || []), ...extraIntelChannels]))) {
      channelSpecs.push({ bucket: "SW1", name: ch, oldestSec: swOldest });
    }

    const buckets = { S1: [], S2: [], S3: [], S4: [], S5: [], S6: [], SW1: [] };
    const allRecordsForNameResolution = [];
    const queryErrors = [];

    // 3. 未参加パブリックチャネルがあれば先に軽量な search.messages で解決を試み、残りのみ conversations.list で解決
    const missingBefore = channelSpecs.filter((s) => !channelIdMap[s.name]);
    const stillUnresolvedNames = [];
    for (const spec of missingBefore) {
      const searchFallback = await fetchViaSearchFallback(
        auth.token,
        spec.name,
        spec.oldestSec,
        channelIdMap
      ).catch(() => null);
      if (searchFallback !== null) {
        if (searchFallback.length) {
          buckets[spec.bucket].push(...searchFallback);
          allRecordsForNameResolution.push(...searchFallback);
        }
        spec.handledBySearch = true;
      } else {
        stillUnresolvedNames.push(spec.name);
      }
    }

    if (stillUnresolvedNames.length) {
      await resolveMissingPublicChannels(auth.token, stillUnresolvedNames, channelIdMap);
    }

    // 4. 6並列で各チャネルの投稿＋アクティブスレッド返信を高速取得
    const remainingSpecs = channelSpecs.filter((s) => !s.handledBySearch);
    await runWithConcurrency(remainingSpecs, 3, async (spec) => {
      const chId = channelIdMap[spec.name];
      if (!chId) {
        queryErrors.push(`#${spec.name}: channel_not_found`);
        return;
      }
      try {
        const { results, mentions } = await fetchChannelWindowMessages(
          auth,
          spec.name,
          chId,
          spec.oldestSec
        );
        if (results.length) {
          buckets[spec.bucket].push(...results);
          allRecordsForNameResolution.push(...results);
        }
        if (mentions.length) {
          buckets.S3.push(...mentions);
          allRecordsForNameResolution.push(...mentions);
        }
      } catch (err) {
        queryErrors.push(`#${spec.name}: ${String(err && err.message ? err.message : err)}`);
      }
    });

    // 5. User ID -> 表示名の解決
    await resolveUserNames(auth.token, allRecordsForNameResolution, userNameMap);

    let totalMessages = 0;
    for (const k of Object.keys(buckets)) {
      buckets[k] = dedupeRecords(buckets[k]);
      if (k !== "S3") {
        totalMessages += buckets[k].length;
      }
    }
    totalMessages += buckets.S3.length;

    return {
      ok: true,
      discoveredCustChannels: allCust,
      channelIdMap,
      userNameMap,
      buckets,
      stats: {
        queriesExecuted: channelSpecs.length,
        totalMessages,
        discoveredCustCount: allCust.length,
        queryErrors
      }
    };
  }
})();
