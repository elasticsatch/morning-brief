/**
 * Morning Brief Automation — Main Entrypoint, Config Merge & Drive State
 *
 * Modules in `gas/`:
 *   - Config.gs         (user copy of Config.example.gs; gitignored as Config.local.gs)
 *   - Main.gs           (entrypoints, triggers, config merge, Drive helpers)
 *   - DataSources.gs    (abstract DataSource, concrete source classes, BriefCategory collections)
 *   - Summarizer.gs     (I18N labels & Gemini API multi-language structured summarization)
 *   - DocRenderer.gs    (Google Docs REST API Elastic Internal template renderer)
 *   - EmailRenderer.gs  (responsive HTML email & Gmail API MIME delivery)
 */

var DEFAULT_USER_CONFIG_ = {
  general: {
    language: "en",
    labels: {},
    authorLine: "Morning Brief",
    personaDescription:
      "Personal daily Morning Brief summarization engine for security and engineering professionals",
    timeZone: "UTC",
    frameworkDocId: "",
    briefFolderId: "",
    geminiModel: "gemini-2.5-pro",
    enableEmailDelivery: true,
    emailRecipient: ""
  },
  scheduleToday: {
    enabled: true,
    calendarId: "primary",
    excludeDeclined: true
  },
  team: {
    slack: {
      channels: []
    },
    gmail: {
      queries: [
        {
          label: "team_recent",
          q: 'newer_than:3d -from:notifications@github.com -filename:ics -subject:"Invitation:" -subject:"Accepted:" -subject:"Updated invitation:" -subject:"Morning Brief 20"',
          max: 50
        },
        {
          label: "docusign",
          q: "from:docusign newer_than:14d",
          max: 15
        }
      ],
      excludeSubjectRegexes: ["^Morning Brief \\d{4}-\\d{2}-\\d{2}"],
      autoArchive: {
        enabled: true
      }
    }
  },
  product: {
    slack: {
      channels: []
    },
    eah: {
      enabled: true,
      label: "All Hands Recording",
      gmailQuery: 'subject:"[RECORDING]" newer_than:14d -from:notifications@github.com'
    },
    gmail: {
      queries: [
        {
          label: "product_forums",
          q: '(category:forums OR label:leadership OR label:must-read OR from:release-team) newer_than:4d -from:notifications@github.com -subject:"Morning Brief 20"',
          max: 40,
          autoArchiveCandidate: true
        }
      ]
    },
    web: {
      feeds: []
    },
    promptNote:
      "Summarize official release notes and advisories using [GA], [Bug], [Vulnerability], [Breaking], or [Preview] tags."
  },
  webUpdates: {
    feeds: [
      {
        id: "security_labs",
        label: "Elastic Security Labs",
        url: "https://www.elastic.co/security-labs/rss/feed.xml",
        type: "rss2",
        maxDescLen: 2200,
        filterRule: "Include all new posts with a concise ~2-line summary."
      }
    ]
  },
  customers: {
    slack: {
      wildcardPrefix: "cust-",
      extraChannels: []
    },
    gmail: {
      protectedDomains: ["gov", "go.jp"],
      queries: [
        {
          label: "customer_and_action_inbox",
          q: '(label:action-required OR is:starred OR (in:inbox newer_than:14d -category:promotions -category:social -category:forums)) -from:notifications@github.com -subject:"Morning Brief 20"',
          max: 35,
          includeOlderIfUnreplied: true
        }
      ]
    },
    web: {
      feeds: [],
      searchHint: ""
    }
  },
  domains: {
    priorityOrder: [
      "Product",
      "Strategy & Direction",
      "Threats",
      "AI & LLM Security",
      "Competitors & Market",
      "Customer Industry & Regulation",
      "Pricing & Licensing"
    ],
    slack: {
      wildcardPrefix: "intel-",
      channels: []
    },
    feeds: [
      {
        id: "cisa_kev",
        domain: "Threats & Regulation",
        label: "CISA KEV (Known Exploited Vulnerabilities)",
        url: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
        fallbackUrls: [
          "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json"
        ],
        type: "cisa_kev_json"
      },
      {
        id: "the_hacker_news",
        domain: "Threats & AI",
        label: "The Hacker News",
        url: "https://feeds.feedburner.com/TheHackersNews",
        type: "rss2"
      },
      {
        id: "bleeping_computer",
        domain: "Threats & AI",
        label: "BleepingComputer",
        url: "https://www.bleepingcomputer.com/feed/",
        type: "rss2"
      },
      {
        id: "google_cloud_sec",
        domain: "Competitors & Market",
        label: "Google Cloud Security",
        url: "https://cloudblog.withgoogle.com/products/identity-security/rss/",
        type: "rss2"
      },
      {
        id: "microsoft_sec",
        domain: "Competitors, Threats & AI",
        label: "Microsoft Security Blog",
        url: "https://www.microsoft.com/en-us/security/blog/feed/",
        type: "rss2"
      },
      {
        id: "crowdstrike_blog",
        domain: "Competitors & Market",
        label: "CrowdStrike Blog",
        url: "https://www.crowdstrike.com/en-us/blog/feed/",
        type: "rss2"
      }
    ],
    dailyWorldTrends: {
      enabled: true,
      topics: [
        {
          label: "Threat Landscape",
          prompt:
            "Active global attack campaigns, actively exploited zero-days, and SaaS/supply-chain compromises"
        },
        {
          label: "AI & LLM Security",
          prompt:
            "AI agent abuse/defense, LLM platform security incidents, and major model security updates"
        },
        {
          label: "Competitors & Market (SIEM/XDR)",
          prompt:
            "Major announcements from Google SecOps, Splunk/Cisco, Microsoft Sentinel/Defender, and CrowdStrike"
        },
        {
          label: "Customer Industry & Regulation",
          prompt:
            "Major cyber regulatory announcements from CISA, ENISA, NCSC, NIST, and critical infrastructure regulators"
        }
      ]
    }
  },
  slackAdvanced: {
    allowPrivateChannels: true,
    workspaceId: "",
    preseededChannelIds: {}
  }
};

function deepMergeConfig_(base, override) {
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    return override !== undefined ? override : base;
  }
  var out = {};
  Object.keys(base || {}).forEach(function (k) {
    out[k] = base[k];
  });
  Object.keys(override).forEach(function (k) {
    var bv = out[k];
    var ov = override[k];
    if (
      bv &&
      ov &&
      typeof bv === "object" &&
      typeof ov === "object" &&
      !Array.isArray(bv) &&
      !Array.isArray(ov)
    ) {
      out[k] = deepMergeConfig_(bv, ov);
    } else if (ov !== undefined) {
      out[k] = ov;
    }
  });
  return out;
}

function cleanSlackChannelName_(name) {
  return String(name || "")
    .trim()
    .replace(/^#/, "")
    .replace(/\*+$/, "");
}

function parseSlackChannelList_(raw) {
  var seen = {};
  var out = [];
  var items = Array.isArray(raw) ? raw : String(raw || "").split(/[,\s]+/);
  items.forEach(function (part) {
    var cleaned = cleanSlackChannelName_(part);
    if (cleaned && !seen[cleaned]) {
      seen[cleaned] = true;
      out.push(cleaned);
    }
  });
  return out;
}

function uniqueStrings_(arr) {
  var seen = {};
  var out = [];
  (arr || []).forEach(function (v) {
    if (v && !seen[v]) {
      seen[v] = true;
      out.push(v);
    }
  });
  return out;
}

function getConfig_() {
  var props = PropertiesService.getScriptProperties().getProperties();
  var userCfg = typeof USER_CONFIG !== "undefined" && USER_CONFIG ? USER_CONFIG : {};
  var merged = deepMergeConfig_(DEFAULT_USER_CONFIG_, userCfg);

  var folderId = (
    props.BRIEF_FOLDER_ID ||
    props.INTEL_FOLDER_ID ||
    merged.general.briefFolderId ||
    ""
  ).trim();
  var frameworkDocId = (props.FRAMEWORK_DOC_ID || merged.general.frameworkDocId || "").trim();
  var language = (props.BRIEF_LANGUAGE || merged.general.language || "en").trim();
  var timeZone = (props.BRIEF_TIMEZONE || merged.general.timeZone || "UTC").trim();

  var protectedDomainsSource =
    props.PROTECTED_DOMAINS !== undefined
      ? String(props.PROTECTED_DOMAINS).split(",")
      : merged.customers.gmail.protectedDomains || [];
  var protectedDomains = protectedDomainsSource
    .map(function (s) {
      return String(s || "").trim().toLowerCase();
    })
    .filter(Boolean);

  var enableGmailAutoArchive =
    props.ENABLE_GMAIL_AUTO_ARCHIVE !== undefined
      ? props.ENABLE_GMAIL_AUTO_ARCHIVE === "true"
      : Boolean(merged.team.gmail.autoArchive && merged.team.gmail.autoArchive.enabled);

  var enableEmailDelivery =
    props.ENABLE_EMAIL_DELIVERY !== undefined
      ? props.ENABLE_EMAIL_DELIVERY === "true"
      : merged.general.enableEmailDelivery !== false;

  var allowPrivateChannels =
    props.SLACK_ALLOW_PRIVATE_CHANNELS !== undefined
      ? props.SLACK_ALLOW_PRIVATE_CHANNELS === "true"
      : merged.slackAdvanced.allowPrivateChannels !== false;

  var productSlackCfg = (merged.product && merged.product.slack) || {};
  var mergedProductChannels = uniqueStrings_(
    parseSlackChannelList_(productSlackCfg.channels)
      .concat(parseSlackChannelList_(productSlackCfg.releaseChannels))
      .concat(parseSlackChannelList_(productSlackCfg.securityUpdateChannels))
      .concat(parseSlackChannelList_(productSlackCfg.intelReleaseChannels))
      .concat(parseSlackChannelList_(productSlackCfg.projectChannels))
  );

  var teamSlackChannels = parseSlackChannelList_(
    props.SLACK_TEAM_CHANNELS !== undefined
      ? props.SLACK_TEAM_CHANNELS
      : props.SLACK_S1_CHANNELS !== undefined
        ? props.SLACK_S1_CHANNELS
        : merged.team.slack.channels
  );
  var customerWildcardPrefix = cleanSlackChannelName_(
    props.SLACK_CUSTOMER_PREFIX !== undefined
      ? props.SLACK_CUSTOMER_PREFIX
      : props.SLACK_S1_WILDCARD_PREFIX !== undefined
        ? props.SLACK_S1_WILDCARD_PREFIX
        : merged.customers.slack.wildcardPrefix
  );
  var customerExtraChannels = parseSlackChannelList_(
    props.SLACK_CUSTOMER_CHANNELS !== undefined
      ? props.SLACK_CUSTOMER_CHANNELS
      : props.SLACK_EXTRA_CUST_CHANNELS !== undefined
        ? props.SLACK_EXTRA_CUST_CHANNELS
        : merged.customers.slack.extraChannels
  );
  var productSlackChannels =
    props.SLACK_PRODUCT_CHANNELS !== undefined
      ? parseSlackChannelList_(props.SLACK_PRODUCT_CHANNELS)
      : uniqueStrings_(
          mergedProductChannels
            .concat(parseSlackChannelList_(props.SLACK_S2_CHANNELS))
            .concat(parseSlackChannelList_(props.SLACK_S4_CHANNELS))
            .concat(parseSlackChannelList_(props.SLACK_S5_CHANNELS))
            .concat(parseSlackChannelList_(props.SLACK_S6_CHANNELS))
        );
  var domainWildcardPrefix = cleanSlackChannelName_(
    props.SLACK_DOMAIN_PREFIX !== undefined
      ? props.SLACK_DOMAIN_PREFIX
      : props.SLACK_INTEL_WILDCARD_PREFIX !== undefined
        ? props.SLACK_INTEL_WILDCARD_PREFIX
        : merged.domains.slack.wildcardPrefix
  );
  var domainSlackChannels = parseSlackChannelList_(
    props.SLACK_DOMAIN_CHANNELS !== undefined
      ? props.SLACK_DOMAIN_CHANNELS
      : props.SLACK_SW1_CHANNELS !== undefined
        ? props.SLACK_SW1_CHANNELS
        : merged.domains.slack.channels
  );

  return {
    geminiApiKey: (props.GEMINI_API_KEY || "").trim(),
    geminiModel: (props.GEMINI_MODEL || merged.general.geminiModel || "gemini-2.5-pro").trim(),
    frameworkDocId: frameworkDocId,
    briefFolderId: folderId,
    intelFolderId: folderId,
    language: language,
    labels: merged.general.labels || {},
    authorLine: merged.general.authorLine || "Morning Brief",
    personaDescription:
      merged.general.personaDescription || DEFAULT_USER_CONFIG_.general.personaDescription,
    timeZone: timeZone,
    webhookToken: (props.WEBHOOK_TOKEN || "").trim(),
    slackUserToken: (props.SLACK_USER_TOKEN || "").trim(),
    slackAllowPrivateChannels: allowPrivateChannels,
    slackWorkspaceId: (props.SLACK_WORKSPACE_ID || merged.slackAdvanced.workspaceId || "").trim(),
    slackPreseededChannelIds: merged.slackAdvanced.preseededChannelIds || {},
    slackByCategory: {
      teamChannels: teamSlackChannels,
      customerWildcardPrefix: customerWildcardPrefix,
      customerExtraChannels: customerExtraChannels,
      productChannels: productSlackChannels,
      domainWildcardPrefix: domainWildcardPrefix,
      domainChannels: domainSlackChannels
    },
    scheduleToday: merged.scheduleToday,
    team: merged.team,
    product: merged.product,
    webUpdates: merged.webUpdates,
    customers: merged.customers,
    domains: merged.domains,
    enableGmailAutoArchive: enableGmailAutoArchive,
    enableEmailDelivery: enableEmailDelivery,
    emailRecipient: (props.EMAIL_RECIPIENT || merged.general.emailRecipient || "").trim(),
    protectedDomains: protectedDomains
  };
}

function installDailyWeekdayTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === "runScheduledMorningBrief") {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger("runScheduledMorningBrief")
    .timeBased()
    .everyDays(1)
    .atHour(7)
    .create();
  Logger.log("Installed daily trigger for runScheduledMorningBrief (skips Sat/Sun automatically).");
}

function runScheduledMorningBrief() {
  var cfg = getConfig_();
  var tz = cfg.timeZone || "UTC";
  var now = new Date();
  var dow = Number(Utilities.formatDate(now, tz, "u")); // 1=Mon .. 7=Sun
  if (dow === 6 || dow === 7) {
    Logger.log("Weekend in " + tz + "; skipping scheduled run.");
    return;
  }
  runMorningBrief({ allowOverwriteExisting: false });
}

function runMorningBriefFromSlackTrigger() {
  cleanupOneOffTriggers_("runMorningBriefFromSlackTrigger");
  runMorningBrief({ allowOverwriteExisting: true });
}

function testRunMorningBrief() {
  runMorningBrief({ allowOverwriteExisting: true });
}

function testSlackUserToken() {
  var cfg = getConfig_();
  if (!cfg.slackUserToken) {
    throw new Error(
      "SLACK_USER_TOKEN is not configured in Script Properties. Add SLACK_USER_TOKEN (xoxp-...) under Project Settings > Script Properties."
    );
  }
  var windowInfo = computeTimeWindow_(new Date(), cfg);
  var result = collectSlackViaUserToken_(windowInfo, cfg);
  var stats = result.payload.stats || {};
  Logger.log(
    JSON.stringify(
      {
        ok: true,
        source: result.source,
        teamUrl: result.payload.teamUrl,
        userId: result.payload.userId,
        grantedScopes: stats.grantedScopes || [],
        privateChannelsEnabled: Boolean(stats.privateChannelsEnabled),
        discoveredCustChannels: result.payload.discoveredCustChannels || [],
        totalMessages: stats.totalMessages || 0,
        queriesExecuted: stats.queriesExecuted || 0,
        elapsedSeconds: stats.elapsedSeconds || 0,
        queryErrors: stats.queryErrors || []
      },
      null,
      2
    )
  );
  return result;
}

/**
 * @deprecated Fallback endpoint for the deprecated Chrome extension collector.
 */
function doPost(e) {
  try {
    var cfg = getConfig_();
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : "";
    if (!raw) {
      return jsonResponse_({ ok: false, error: "Empty request body" });
    }
    var payload = JSON.parse(raw);
    if (cfg.webhookToken && payload.token !== cfg.webhookToken) {
      return jsonResponse_({ ok: false, error: "Invalid webhook token" });
    }

    if (payload.action === "sendTestEmail") {
      var emailRes = testSendMorningBriefEmail();
      return jsonResponse_({ ok: true, emailResult: emailRes });
    }

    var todayStr = Utilities.formatDate(new Date(), cfg.timeZone || "UTC", "yyyy-MM-dd");
    var targetDate = payload.dateJst || payload.dateLocal || todayStr;
    var fileName = "slack-raw-" + targetDate + ".json";
    var savedId = upsertJsonFileInFolder_(cfg.intelFolderId, fileName, payload);

    var briefRes = null;
    if (payload.triggerBrief !== false) {
      cleanupOneOffTriggers_("runMorningBriefFromSlackTrigger");
      briefRes = runMorningBrief({ allowOverwriteExisting: true });
    }

    return jsonResponse_({
      ok: true,
      dateJst: targetDate,
      savedFileId: savedId,
      briefUpdated: Boolean(briefRes && briefRes.docUrl),
      docTitle: briefRes ? briefRes.docTitle : "",
      docUrl: briefRes ? briefRes.docUrl : ""
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doGet() {
  var cfg = getConfig_();
  var todayStr = Utilities.formatDate(new Date(), cfg.timeZone || "UTC", "yyyy-MM-dd");
  return jsonResponse_({
    ok: true,
    service: "Morning Brief GAS Endpoint",
    todayLocal: todayStr,
    todayJst: todayStr,
    timeZone: cfg.timeZone || "UTC",
    language: cfg.language || "en"
  });
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function cleanupOneOffTriggers_(handlerName) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === handlerName) {
      ScriptApp.deleteTrigger(t);
    }
  });
}

/**
 * Main orchestration flow powered by MorningBriefPipeline (Category -> DataSource collections).
 */
function runMorningBrief(options) {
  options = options || {};
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    Logger.log("Another runMorningBrief execution is already in progress.");
    return;
  }

  try {
    var cfg = getConfig_();
    if (!cfg.geminiApiKey) {
      throw new Error(
        "GEMINI_API_KEY is not configured in Script Properties. Add GEMINI_API_KEY under Project Settings > Script Properties."
      );
    }
    if (!cfg.briefFolderId) {
      throw new Error(
        "Output Google Drive folder ID is not configured. Set general.briefFolderId in Config.gs or BRIEF_FOLDER_ID in Script Properties."
      );
    }

    var windowInfo = computeTimeWindow_(new Date(), cfg);
    var docTitle = "Morning Brief " + windowInfo.todayStr;
    var existingDocFile = findFileInFolderByName_(
      cfg.briefFolderId,
      docTitle,
      MimeType.GOOGLE_DOCS
    );

    if (existingDocFile && !options.allowOverwriteExisting) {
      Logger.log("Skipping because today's Doc already exists: " + docTitle);
      return;
    }

    var frameworkText = DEFAULT_FRAMEWORK_SPEC_;
    if (cfg.frameworkDocId) {
      try {
        frameworkText = readGoogleDocPlainText_(cfg.frameworkDocId);
        if (!frameworkText || frameworkText.trim().length < 100) {
          throw new Error("Empty framework content");
        }
      } catch (fwErr) {
        Logger.log("Framework Doc fetch failed: " + fwErr);
        writeFailureOnlyDoc_(
          cfg.intelFolderId,
          existingDocFile,
          docTitle,
          getLanguageBase_(cfg.language) === "ja" ? "フレームワーク取得失敗" : "Framework fetch failed"
        );
        return;
      }
    }

    var seenHistory = loadSeenHistory_(cfg.intelFolderId);
    var pipeline = MorningBriefPipeline.fromConfig(cfg);
    var collected = pipeline.collect(windowInfo);

    var promptPayload = {
      meta: {
        today: windowInfo.todayStr,
        now: windowInfo.nowLocalStr,
        timeZone: windowInfo.timeZone,
        tzAbbr: windowInfo.tzAbbr,
        language: cfg.language,
        dayOfWeek: windowInfo.dayName,
        isMonday: windowInfo.isMonday,
        newSince: windowInfo.prevBizStartLocalStr
      },
      previouslySurfacedItems: (seenHistory.items || [])
        .filter(function (it) {
          return it.date !== windowInfo.todayStr;
        })
        .slice(-60),
      categories: collected.categories,
      collectionErrors: collected.collectionErrors
    };

    var structuredBrief = callGeminiForBrief_(cfg, frameworkText, promptPayload, windowInfo.isMonday);

    var i18n = getI18nLabels_(cfg);
    var archiveSummary = i18n.gmailArchiveDisabled;
    if (cfg.enableGmailAutoArchive && collected.gmailResult) {
      archiveSummary = autoArchiveRoutineGmail_(collected.gmailResult.archivableThreadIds, cfg);
    }

    var docUrl = renderBriefGoogleDoc_(
      cfg.intelFolderId,
      existingDocFile,
      docTitle,
      windowInfo,
      structuredBrief,
      archiveSummary,
      collected.slackMessageCount,
      cfg
    );

    upsertJsonFileInFolder_(cfg.intelFolderId, "last-brief-payload.json", {
      savedAt: new Date().toISOString(),
      docTitle: docTitle,
      docUrl: docUrl,
      windowInfo: {
        todayStr: windowInfo.todayStr,
        dayName: windowInfo.dayName,
        timeZone: windowInfo.timeZone,
        tzAbbr: windowInfo.tzAbbr,
        prevBizStartLocalStr: windowInfo.prevBizStartLocalStr,
        prevBizStartJstStr: windowInfo.prevBizStartLocalStr
      },
      structuredBrief: structuredBrief,
      archiveSummary: archiveSummary
    });

    var emailResult = null;
    if (cfg.enableEmailDelivery) {
      try {
        emailResult = sendMorningBriefEmail_(
          cfg,
          docTitle,
          docUrl,
          windowInfo,
          structuredBrief,
          archiveSummary
        );
      } catch (mailErr) {
        Logger.log("Morning Brief email delivery error: " + mailErr);
        emailResult = {
          ok: false,
          error: String(mailErr && mailErr.message ? mailErr.message : mailErr)
        };
      }
    }

    updateSeenHistory_(cfg.intelFolderId, seenHistory, windowInfo.todayStr, structuredBrief);
    upsertJsonFileInFolder_(cfg.intelFolderId, "last-run-status.json", {
      ok: true,
      completedAt: new Date().toISOString(),
      dateLocal: windowInfo.todayStr,
      docTitle: docTitle,
      docUrl: docUrl,
      emailResult: emailResult,
      slackAvailable: Boolean(collected.slackResult && collected.slackResult.available),
      slackSource:
        collected.slackResult && collected.slackResult.source ? collected.slackResult.source : "none",
      slackMessageCount: collected.slackMessageCount || 0
    });
    Logger.log("Completed " + docTitle + ": " + docUrl);
    return { docTitle: docTitle, docUrl: docUrl };
  } catch (runErr) {
    Logger.log("runMorningBrief failed: " + (runErr && runErr.stack ? runErr.stack : runErr));
    try {
      var errCfg = getConfig_();
      upsertJsonFileInFolder_(errCfg.intelFolderId, "last-run-status.json", {
        ok: false,
        failedAt: new Date().toISOString(),
        error: String(runErr && runErr.message ? runErr.message : runErr),
        stack: String(runErr && runErr.stack ? runErr.stack : "")
      });
    } catch (_) {}
    throw runErr;
  } finally {
    lock.releaseLock();
  }
}

function computeTimeWindow_(now, cfg) {
  var tz = (cfg && cfg.timeZone) || "Asia/Tokyo";
  var i18n = getI18nLabels_(cfg);
  var todayStr = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  var nowLocalStr = Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm");
  var tzAbbr = Utilities.formatDate(now, tz, "z") || tz;
  var offsetStr = Utilities.formatDate(now, tz, "XXX") || "+00:00";
  var dow = Number(Utilities.formatDate(now, tz, "u")); // 1=Mon .. 7=Sun
  var dayNames = i18n.dayNames || I18N_LABELS_.en.dayNames;

  var backDays = 1;
  if (dow === 1) backDays = 3;
  else if (dow === 7) backDays = 2;
  else if (dow === 6) backDays = 1;

  var todayMidnight = parseLocalMidnight_(todayStr, offsetStr);
  var prevBizStart = new Date(todayMidnight.getTime() - backDays * 86400000);
  var prevBizStartLocalStr = Utilities.formatDate(prevBizStart, tz, "yyyy-MM-dd HH:mm");
  var prevBizDateStr = Utilities.formatDate(prevBizStart, tz, "yyyy-MM-dd");

  var daysUntilFriday = dow <= 5 ? 5 - dow : 12 - dow;
  var fridayEnd = new Date(todayMidnight.getTime() + (daysUntilFriday + 1) * 86400000 - 1000);

  return {
    now: now,
    timeZone: tz,
    tzAbbr: tzAbbr,
    todayStr: todayStr,
    nowLocalStr: nowLocalStr,
    nowJstStr: nowLocalStr,
    dow: dow,
    dayName: dayNames[dow] || "",
    isMonday: dow === 1,
    todayMidnight: todayMidnight,
    todayMidnightJst: todayMidnight,
    prevBizStart: prevBizStart,
    prevBizDateStr: prevBizDateStr,
    prevBizStartLocalStr: prevBizStartLocalStr,
    prevBizStartJstStr: prevBizStartLocalStr,
    fridayEnd: fridayEnd
  };
}

function computeJstWindow_(now, cfg) {
  return computeTimeWindow_(now, cfg || { timeZone: "Asia/Tokyo", language: "ja" });
}

function parseLocalMidnight_(yyyyMmDd, offsetStr) {
  var off = offsetStr === "Z" ? "Z" : offsetStr || "+00:00";
  return new Date(yyyyMmDd + "T00:00:00" + off);
}

function parseJstMidnight_(yyyyMmDd) {
  return new Date(yyyyMmDd + "T00:00:00+09:00");
}

function readGoogleDocPlainText_(docId) {
  var doc = DocumentApp.openById(docId);
  return doc.getBody().getText();
}

function loadSeenHistory_(folderId) {
  var file =
    findFileInFolderByName_(folderId, "seen-brief-history.json", null) ||
    findFileInFolderByName_(folderId, "seen-intel-history.json", null);
  if (!file) return { items: [] };
  try {
    return JSON.parse(file.getBlob().getDataAsString("UTF-8"));
  } catch (_) {
    return { items: [] };
  }
}

function updateSeenHistory_(folderId, history, todayStr, brief) {
  var items = (history && history.items) || [];
  var existingKeys = {};
  items.forEach(function (it) {
    existingKeys[it.key] = true;
  });

  function pushItem(key, title) {
    if (!key || existingKeys[key]) return;
    existingKeys[key] = true;
    items.push({ date: todayStr, key: key, title: String(title || "").slice(0, 120) });
  }

  (brief.actionItems || brief.actionItemsNeedsAttention || []).forEach(function (it) {
    pushItem(it.dedupeKey || it.url || it.lead || it.text, it.lead || it.text);
  });
  (brief.domainUpdates || []).forEach(function (du) {
    (du.items || []).forEach(function (item) {
      pushItem(item.dedupeKey || item.url || item.lead || item.text, item.lead || item.text);
    });
  });

  var cutoff = new Date(new Date().getTime() - 14 * 86400000);
  var cutoffStr = Utilities.formatDate(cutoff, "UTC", "yyyy-MM-dd");
  history.items = items
    .filter(function (it) {
      return !it.date || it.date >= cutoffStr;
    })
    .slice(-150);

  upsertJsonFileInFolder_(folderId, "seen-brief-history.json", history);
}

function findFileInFolderByName_(folderId, name, mimeType) {
  var folder = DriveApp.getFolderById(folderId);
  var files = folder.getFilesByName(name);
  while (files.hasNext()) {
    var f = files.next();
    if (f.isTrashed()) continue;
    if (!mimeType || f.getMimeType() === mimeType) {
      return f;
    }
  }
  return null;
}

function upsertJsonFileInFolder_(folderId, fileName, dataObj) {
  var jsonStr = JSON.stringify(dataObj, null, 2);
  var existing = findFileInFolderByName_(folderId, fileName, null);
  if (existing) {
    existing.setContent(jsonStr);
    return existing.getId();
  }
  var folder = DriveApp.getFolderById(folderId);
  var created = folder.createFile(fileName, jsonStr, MimeType.PLAIN_TEXT);
  return created.getId();
}
