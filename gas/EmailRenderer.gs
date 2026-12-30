/**
 * Morning Brief — Responsive HTML Email Renderer & Gmail API MIME Delivery
 */

/**
 * 直近保存済みの Morning Brief ペイロードから即座に HTML メールをテスト送信する
 */
function testSendMorningBriefEmail() {
  var cfg = getConfig_();
  var cachedFile = findFileInFolderByName_(cfg.briefFolderId, "last-brief-payload.json", null);
  if (!cachedFile) {
    Logger.log("last-brief-payload.json が見つからないため、runMorningBrief を実行して送信します。");
    return runMorningBrief({ allowOverwriteExisting: true });
  }
  var payload = JSON.parse(cachedFile.getBlob().getDataAsString("UTF-8"));
  var res = sendMorningBriefEmail_(
    cfg,
    payload.docTitle,
    payload.docUrl,
    payload.windowInfo,
    payload.structuredBrief,
    payload.archiveSummary
  );
  Logger.log("testSendMorningBriefEmail result: " + JSON.stringify(res));
  return res;
}

/**
 * Morning Brief HTML メール配信 + 旧 Morning Brief メールの自動既読化・アーカイブ
 * （既存の gmail.modify スコープのみ動作するため追加の OAuth 再承認不要）
 */
function sendMorningBriefEmail_(cfg, docTitle, docUrl, win, brief, archiveSummary) {
  var recipient = (cfg.emailRecipient || Session.getActiveUser().getEmail() || "").trim();
  if (!recipient) {
    throw new Error("送信先メールアドレスを取得できませんでした（EMAIL_RECIPIENT 未設定）。");
  }

  // 受信箱に残っている過去の Morning Brief メール（前日以前および同日 Slack 追補前の旧版）を既読化・アーカイブし、
  // 常に受信トレイには最新の 1 通だけが残る状態を保つ
  var archivedOld = 0;
  try {
    var prevThreads = GmailApp.search('in:inbox subject:"Morning Brief 20"', 0, 20);
    prevThreads.forEach(function (th) {
      var subj = (th.getFirstMessageSubject() || "").trim();
      if (/^Morning Brief \d{4}-\d{2}-\d{2}/.test(subj)) {
        th.markRead();
        th.moveToArchive();
        archivedOld++;
      }
    });
  } catch (archErr) {
    Logger.log("旧 Morning Brief メールのアーカイブをスキップ: " + archErr);
  }

  var htmlBody = buildMorningBriefHtmlEmail_(docTitle, docUrl, win, brief, archiveSummary, cfg);
  var sendResp = sendMimeEmailViaGmailApi_(recipient, docTitle, htmlBody);

  return {
    ok: true,
    recipient: recipient,
    messageId: sendResp.id || "",
    threadId: sendResp.threadId || "",
    archivedPreviousCount: archivedOld
  };
}

function escapeHtml_(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatEmailLinkIcon_(url) {
  if (!url || !/^https?:\/\//i.test(url)) return "";
  return (
    '&nbsp;<a href="' +
    escapeHtml_(url) +
    '" target="_blank" rel="noopener noreferrer" style="color:#0B64DD;font-weight:700;text-decoration:none;">↗</a>'
  );
}

function buildMorningBriefHtmlEmail_(docTitle, docUrl, win, brief, archiveSummary, cfg) {
  var C = BRAND_COLORS;
  var i18n = getI18nLabels_(cfg);
  var norm = function (s) {
    return normalizeTextForLocale_(s, cfg);
  };
  var parts = [];

  parts.push(
    "<!DOCTYPE html>",
    '<html lang="' +
      escapeHtml_(i18n.htmlLang || "en") +
      '"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">',
    "<title>" + escapeHtml_(docTitle) + "</title></head>",
    '<body style="margin:0;padding:0;background-color:#F5F7FA;font-family:\'Inter\',-apple-system,BlinkMacSystemFont,\'Hiragino Sans\',\'Noto Sans JP\',Arial,sans-serif;color:' +
      C.INK +
      ';-webkit-text-size-adjust:100%;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F5F7FA;padding:16px 8px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="680" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:680px;background-color:#FFFFFF;border-collapse:collapse;text-align:left;">'
  );

  // Masthead (Elastic Internal style in #0B64DD Elastic Blue with inline CID logo + geometric pattern + White CTA button)
  var tzAbbr = (win && win.tzAbbr) || (cfg && cfg.timeZone) || "UTC";
  var prevSinceStr = (win && (win.prevBizStartLocalStr || win.prevBizStartJstStr)) || "";
  var authorSuffix = cfg && cfg.authorLine ? " — " + cfg.authorLine : "";
  var dateAuthor =
    (win.todayStr || "") +
    (win.dayName ? i18n.openParen + win.dayName + i18n.closeParen : "") +
    authorSuffix;
  var scopeLine =
    i18n.scopePrefix +
    prevSinceStr +
    " " +
    tzAbbr +
    i18n.scopeSuffix +
    "  •  " +
    i18n.gmailArchivePrefix +
    (archiveSummary || "");

  parts.push(
    "<tr><td>",
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:' +
      C.ELASTIC_BLUE +
      ';border-collapse:collapse;">',
    "<tr>",
    '<td valign="middle" style="padding:20px 14px 20px 28px;background-color:' +
      C.ELASTIC_BLUE +
      ';">',
    '<img src="cid:elasticLogo" alt="Elastic" width="94" height="33" style="display:block;border:0;margin:0 0 14px 0;">',
    '<div style="font-size:23px;line-height:1.2;font-weight:700;color:#FFFFFF;margin:0 0 8px 0;letter-spacing:-0.01em;">' +
      escapeHtml_(docTitle) +
      "</div>",
    '<div style="font-size:13px;line-height:1.45;font-weight:500;color:#FFFFFF;margin:0 0 4px 0;">' +
      escapeHtml_(dateAuthor) +
      "</div>",
    '<div style="font-size:11.5px;line-height:1.45;color:' +
      C.MASTHEAD_SUB +
      ';margin:0 0 14px 0;">' +
      escapeHtml_(scopeLine) +
      "</div>"
  );
  if (docUrl) {
    parts.push(
      '<a href="' +
        escapeHtml_(docUrl) +
        '" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#FFFFFF;color:' +
        C.ELASTIC_BLUE +
        ';font-size:12px;line-height:1.2;font-weight:600;text-decoration:none;padding:7px 13px;border-radius:4px;">' +
        escapeHtml_(i18n.openInDocs) +
        "</a>"
    );
  }
  parts.push(
    "</td>",
    '<td width="180" valign="top" align="right" style="width:180px;padding:0;background-color:' +
      C.ELASTIC_BLUE +
      ';">',
    '<img src="cid:mastheadPattern" alt="" width="180" height="203" style="display:block;border:0;margin-left:auto;">',
    "</td>",
    "</tr></table>",
    "</td></tr>"
  );

  // Caution Callout strictly if a data source failed
  if (brief.sourceErrors && brief.sourceErrors.length) {
    parts.push(
      "<tr><td style=\"background-color:" +
        C.BG_GOLD_TINT +
        ";padding:11px 28px;font-size:13px;line-height:1.5;color:" +
        C.GOLD_TEXT +
        ';">',
      "<strong>" + escapeHtml_(i18n.pleaseNote) + "</strong>" +
        escapeHtml_(brief.sourceErrors.map(norm).join(" / ")),
      "</td></tr>"
    );
  }

  parts.push('<tr><td style="padding:4px 28px 32px 28px;">');

  var hasSection = false;
  function pushSectionHeader(title) {
    var topMargin = hasSection ? "28px" : "20px";
    hasSection = true;
    parts.push(
      '<h2 style="font-size:18px;line-height:1.3;font-weight:700;color:' +
        C.DARK_INK +
        ";margin:" +
        topMargin +
        ' 0 12px 0;padding:0;border:none;">' +
        escapeHtml_(norm(title)) +
        "</h2>"
    );
  }

  function pushSubHeader(title) {
    var clean = norm(String(title || "").replace(/^\[\d+\]\s*/, ""));
    parts.push(
      '<h3 style="font-size:14px;line-height:1.35;font-weight:600;color:' +
        C.INK +
        ';margin:18px 0 8px 0;padding:0;border:none;">' +
        escapeHtml_(clean) +
        "</h3>"
    );
  }

  function pushGrayTable(h1, h2, rows) {
    parts.push(
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 8px 0;">',
      "<tr>",
      '<th align="left" style="width:28%;min-width:108px;padding:4px 10px 6px 12px;font-size:12px;font-weight:600;color:' +
        C.MUTED +
        ';background-color:#FFFFFF;">' +
        escapeHtml_(norm(h1)) +
        "</th>",
      '<th align="left" style="padding:4px 12px 6px 10px;font-size:12px;font-weight:600;color:' +
        C.MUTED +
        ';background-color:#FFFFFF;">' +
        escapeHtml_(norm(h2)) +
        "</th>",
      "</tr>"
    );
    rows.forEach(function (r) {
      parts.push(
        "<tr>",
        '<td valign="top" style="padding:10px 10px 10px 12px;background-color:' +
          C.BG_LIGHT +
          ';border-bottom:2px solid #FFFFFF;font-size:13px;line-height:1.5;font-weight:700;color:' +
          C.DARK_INK +
          ';">➤&nbsp;&nbsp;' +
          escapeHtml_(norm(r.col1 || "-")) +
          "</td>",
        '<td valign="top" style="padding:10px 12px 10px 10px;background-color:' +
          C.BG_LIGHT +
          ';border-bottom:2px solid #FFFFFF;font-size:14px;line-height:1.65;color:' +
          C.INK +
          ';">' +
          escapeHtml_(norm(r.text || "")) +
          formatEmailLinkIcon_(r.url) +
          "</td>",
        "</tr>"
      );
    });
    parts.push("</table>");
  }

  function pushBulletItems(items, renderLiHtml) {
    parts.push('<ul style="margin:0 0 8px 0;padding-left:20px;">');
    items.forEach(function (it, idx) {
      var mb = idx === items.length - 1 ? "0" : "11px";
      parts.push(
        '<li style="margin:0 0 ' +
          mb +
          " 0;font-size:14px;line-height:1.65;color:" +
          C.INK +
          ';">' +
          renderLiHtml(it) +
          "</li>"
      );
    });
    parts.push("</ul>");
  }

  // 1. Today's Schedule
  var schedToday = brief.scheduleToday || [];
  if (schedToday.length) {
    pushSectionHeader(i18n.sections.scheduleToday);
    pushGrayTable(
      i18n.tableHeaders.time,
      i18n.tableHeaders.event,
      schedToday.map(function (ev) {
        return {
          col1: String(ev.time || i18n.allDay).replace(/^(?:本日|Today)\s*/i, ""),
          text: ev.text || "",
          url: ev.url || ""
        };
      })
    );
  }

  // 2. Action Items
  var actionList = brief.actionItems || brief.actionItemsNeedsAttention || [];
  if (actionList.length) {
    pushSectionHeader(i18n.sections.actionItems);
    pushBulletItems(actionList, function (it) {
      var lead = it.lead || it.text || "";
      var detail = it.lead ? it.reason || it.text || "" : it.reason || "";
      var html = "";
      if (lead) {
        html +=
          '<strong style="color:' +
          C.DARK_INK +
          ';">' +
          escapeHtml_(norm(lead)) +
          "</strong>";
      }
      if (lead && detail) html += " — ";
      if (detail) html += escapeHtml_(norm(detail));
      html += formatEmailLinkIcon_(it.url);
      return html;
    });
  }

  // 3. Customers
  var custs = brief.customers || [];
  if (custs.length) {
    pushSectionHeader(i18n.sections.customers);
    pushGrayTable(
      i18n.tableHeaders.customer,
      i18n.tableHeaders.customerContext,
      custs.map(function (it) {
        return {
          col1: it.customer || i18n.defaultCustomer,
          text: it.text || "",
          url: it.url || ""
        };
      })
    );
  }

  // 4. Team
  var teamList = brief.team || [];
  if (teamList.length) {
    pushSectionHeader(i18n.sections.team);
    pushBulletItems(teamList, function (it) {
      var html = "";
      if (it.lead) {
        html +=
          '<strong style="color:' +
          C.DARK_INK +
          ';">' +
          escapeHtml_(norm(it.lead)) +
          "</strong>";
        if (it.text) html += " — ";
      }
      if (it.text) html += escapeHtml_(norm(it.text));
      html += formatEmailLinkIcon_(it.url);
      return html;
    });
  }

  // 5. Product Updates
  var prods = brief.productChanges || [];
  if (prods.length) {
    pushSectionHeader(i18n.sections.product);
    pushGrayTable(
      i18n.tableHeaders.categoryVersion,
      i18n.tableHeaders.changes,
      prods.map(function (it) {
        var tag = it.tag || i18n.defaultUpdateTag;
        return {
          col1: tag + (it.version ? " " + it.version : ""),
          text: it.text || "",
          url: it.url || ""
        };
      })
    );
  }

  // 6. Web Updates
  var webGroups = normalizeWebUpdateGroups_(brief);
  function renderWebArticleHtml(it) {
    var head = "";
    if (it.date) {
      head +=
        '<span style="font-family:\'Geist Mono\',Menlo,Consolas,monospace;font-size:12px;color:' +
        C.MUTED +
        ';">[' +
        escapeHtml_(it.date) +
        "]</span> ";
    }
    head +=
      '<strong style="color:' +
      C.DARK_INK +
      ';">' +
      escapeHtml_(norm(it.title || "")) +
      "</strong>" +
      formatEmailLinkIcon_(it.url);
    if (it.summary) {
      head +=
        '<div style="margin-top:3px;font-size:13.5px;line-height:1.65;color:' +
        C.INK +
        ';">' +
        escapeHtml_(norm(it.summary)) +
        "</div>";
    }
    return head;
  }
  if (webGroups.length) {
    pushSectionHeader(i18n.sections.webUpdates);
    webGroups.forEach(function (wg) {
      pushSubHeader(wg.source);
      pushBulletItems(wg.items, renderWebArticleHtml);
    });
  }

  // 7. Events
  var evList = brief.events || [];
  if (evList.length) {
    pushSectionHeader(i18n.sections.events);
    pushBulletItems(evList, function (it) {
      return escapeHtml_(norm(it.text || "")) + formatEmailLinkIcon_(it.url);
    });
  }

  // 8. Domain & Industry Trends
  var domainGroups = (brief.domainUpdates || []).filter(function (du) {
    return du && du.items && du.items.length > 0;
  });
  if (domainGroups.length) {
    pushSectionHeader(i18n.sections.domainUpdates);
    domainGroups.forEach(function (du) {
      pushSubHeader(du.domain || "");
      pushBulletItems(du.items, function (item) {
        var html = "";
        if (item.lead) {
          html +=
            '<strong style="color:' +
            C.DARK_INK +
            ';">' +
            escapeHtml_(norm(item.lead)) +
            "</strong>";
          if (item.text) html += " — ";
        }
        if (item.text) html += escapeHtml_(norm(item.text));
        html += formatEmailLinkIcon_(item.url);
        return html;
      });
    });
  }

  // 9. Source Links
  var rawLinks = brief.rawLinks || [];
  if (rawLinks.length) {
    pushSectionHeader(i18n.sections.rawLinks);
    pushBulletItems(rawLinks, function (it) {
      return escapeHtml_(norm(it.label || it.url || "")) + formatEmailLinkIcon_(it.url);
    });
  }

  parts.push("</td></tr></table></td></tr></table></body></html>");
  return parts.join("\n");
}

function wrapBase64_(b64) {
  return String(b64 || "").replace(/(.{76})/g, "$1\r\n");
}

function sendMimeEmailViaGmailApi_(recipient, subjectStr, htmlBody) {
  var senderEmail = (Session.getActiveUser().getEmail() || recipient).trim();
  var boundary = "===MorningBriefMime_" + new Date().getTime() + "===";
  var encodedSubject =
    "=?UTF-8?B?" + Utilities.base64Encode(subjectStr, Utilities.Charset.UTF_8) + "?=";
  var htmlB64 = wrapBase64_(Utilities.base64Encode(htmlBody, Utilities.Charset.UTF_8));
  var logoBlob = loadMastheadAssetBlob_(MASTHEAD_ASSETS.LOGO_FILE_ID, MASTHEAD_ASSETS.LOGO_FILE_NAME);
  var patBlob = loadMastheadAssetBlob_(MASTHEAD_ASSETS.PATTERN_FILE_ID, MASTHEAD_ASSETS.PATTERN_FILE_NAME);
  var logoB64 = wrapBase64_(Utilities.base64Encode(logoBlob.getBytes()));
  var patB64 = wrapBase64_(Utilities.base64Encode(patBlob.getBytes()));

  var mimeLines = [
    'From: "Morning Brief" <' + senderEmail + ">",
    "To: " + recipient,
    "Subject: " + encodedSubject,
    "MIME-Version: 1.0",
    'Content-Type: multipart/related; boundary="' + boundary + '"',
    "",
    "--" + boundary,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    htmlB64,
    "",
    "--" + boundary,
    'Content-Type: image/png; name="elastic-logo.png"',
    "Content-Transfer-Encoding: base64",
    "Content-ID: <elasticLogo>",
    'Content-Disposition: inline; filename="elastic-logo.png"',
    "",
    logoB64,
    "",
    "--" + boundary,
    'Content-Type: image/png; name="masthead-pattern.png"',
    "Content-Transfer-Encoding: base64",
    "Content-ID: <mastheadPattern>",
    'Content-Disposition: inline; filename="masthead-pattern.png"',
    "",
    patB64,
    "",
    "--" + boundary + "--",
    ""
  ];

  var rawMime = mimeLines.join("\r\n");
  var rawWebSafe = Utilities.base64EncodeWebSafe(rawMime, Utilities.Charset.UTF_8).replace(
    /=+$/,
    ""
  );

  var resp = UrlFetchApp.fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ raw: rawWebSafe })
    }
  );

  var code = resp.getResponseCode();
  var text = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("Gmail API send failed (" + code + "): " + text.slice(0, 400));
  }
  return JSON.parse(text);
}

