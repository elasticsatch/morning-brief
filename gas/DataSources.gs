/**
 * Morning Brief — Object-Oriented DataSource & Category Collection Layer (GAS V8)
 *
 * All base and concrete classes live in this single file so Google Apps Script's
 * global file-evaluation order can never trigger class TDZ ReferenceErrors.
 *
 * Hierarchy:
 *   DataSource (abstract base)
 *    ├── CalendarDataSource
 *    ├── GmailCategoryDataSource   (backed by shared GmailInboxClient)
 *    ├── SlackCategoryDataSource   (backed by shared SlackWorkspaceClient)
 *    ├── DriveTranscriptDataSource
 *    ├── RssFeedDataSource         (1 feed = 1 instance, RSS 2.0 / RDF)
 *    └── WebSearchDataSource       (Gemini Google Search Grounding)
 *
 *   BriefCategory (Collection<DataSource>)
 *    └── DomainTrendsCategory      (Collection<DataSource> + priorityOrder)
 *
 *   MorningBriefPipeline           (Collection<BriefCategory>)
 */

class DataSource {
  constructor(options) {
    if (new.target === DataSource) {
      throw new Error("DataSource is an abstract class and cannot be instantiated directly.");
    }
    var opts = options || {};
    this.id = opts.id || opts.type || "unknown_source";
    this.label = opts.label || this.id;
    this.category = opts.category || "";
    this.type = opts.type || "generic";
    this.enabled = opts.enabled !== false;
  }

  /**
   * Template Method: handles enabled gating, timing, and fault isolation uniformly.
   */
  collect(ctx) {
    if (!this.enabled) {
      return {
        ok: true,
        skipped: true,
        sourceId: this.id,
        type: this.type,
        label: this.label,
        data: null
      };
    }
    var startMs = new Date().getTime();
    try {
      var data = this.fetch(ctx);
      return {
        ok: true,
        skipped: false,
        sourceId: this.id,
        type: this.type,
        label: this.label,
        elapsedMs: new Date().getTime() - startMs,
        data: data
      };
    } catch (err) {
      var msg = String(err && err.message ? err.message : err);
      Logger.log("Fetch failed [" + this.category + "/" + this.label + "]: " + msg);
      return {
        ok: false,
        skipped: false,
        sourceId: this.id,
        type: this.type,
        label: this.label,
        elapsedMs: new Date().getTime() - startMs,
        errorLine: "取得失敗: " + this.label + " (" + msg + ")"
      };
    }
  }

  /**
   * Abstract method — subclasses must override.
   */
  fetch(_ctx) {
    throw new Error("DataSource.fetch(ctx) must be implemented by " + this.constructor.name);
  }
}

class CalendarDataSource extends DataSource {
  constructor(scheduleCfg) {
    var s = scheduleCfg || {};
    super({
      id: "google_calendar",
      label: "Calendar",
      category: "scheduleToday",
      type: "calendar",
      enabled: s.enabled !== false
    });
    this.calendarId = String(s.calendarId || "primary").trim();
    this.excludeDeclined = s.excludeDeclined !== false;
  }

  fetch(ctx) {
    var win = ctx.win;
    var cfg = ctx.cfg;
    var cal =
      !this.calendarId || this.calendarId === "primary"
        ? CalendarApp.getDefaultCalendar()
        : CalendarApp.getCalendarById(this.calendarId);
    if (!cal) {
      throw new Error("Calendar not found: " + this.calendarId);
    }
    var tz = (win && win.timeZone) || (cfg && cfg.timeZone) || "UTC";
    var endOfToday = new Date(win.todayMidnight.getTime() + 86400000 - 1000);
    var events = cal.getEvents(win.todayMidnight, endOfToday);
    var todayEvents = [];

    events.forEach(
      function (ev) {
        var myStatus = String(ev.getMyStatus());
        if (this.excludeDeclined && myStatus === "NO") return;
        var start = ev.getStartTime();
        var end = ev.getEndTime();
        todayEvents.push({
          title: ev.getTitle(),
          startLocal: Utilities.formatDate(start, tz, "yyyy-MM-dd HH:mm"),
          endLocal: Utilities.formatDate(end, tz, "HH:mm"),
          isAllDay: ev.isAllDayEvent(),
          myStatus: myStatus,
          location: (ev.getLocation() || "").slice(0, 120)
        });
      }.bind(this)
    );

    return { today: todayEvents };
  }
}

/**
 * Shared Gmail batch client so multiple category GmailCategoryDataSource instances
 * share a single pass of search + deduplication + protected-domain classification.
 */
class GmailInboxClient {
  constructor() {
    this._cached = null;
    this._error = null;
  }

  load(ctx) {
    if (this._error) throw this._error;
    if (this._cached) return this._cached;
    try {
      this._cached = collectGmail_(ctx.win, ctx.cfg);
      return this._cached;
    } catch (err) {
      this._error = err;
      throw err;
    }
  }

  getCached() {
    return this._cached;
  }
}

class GmailCategoryDataSource extends DataSource {
  constructor(category, gmailClient, label) {
    super({
      id: "gmail_" + category,
      label: label || "Gmail (" + category + ")",
      category: category,
      type: "email",
      enabled: true
    });
    this.gmailClient = gmailClient;
  }

  fetch(ctx) {
    var result = this.gmailClient.load(ctx);
    return (result && result.byCategory && result.byCategory[this.category]) || [];
  }
}

/**
 * Shared Slack batch client so multiple category SlackCategoryDataSource instances
 * share a single User Token / fallback harvest pass.
 */
class SlackWorkspaceClient {
  constructor() {
    this._cached = null;
    this._normalized = null;
    this._error = null;
  }

  load(ctx) {
    if (this._error) throw this._error;
    if (this._cached) return this._cached;
    try {
      this._cached = collectSlack_(ctx.win, ctx.cfg);
      var payload =
        this._cached && this._cached.available ? this._cached.payload : null;
      this._normalized = normalizeSlackCategories_(payload, ctx.cfg);
      return this._cached;
    } catch (err) {
      this._error = err;
      throw err;
    }
  }

  getCategoryMessages(ctx, bucketKey) {
    this.load(ctx);
    return (this._normalized && this._normalized[bucketKey]) || [];
  }

  getCached() {
    return this._cached;
  }
}

class SlackCategoryDataSource extends DataSource {
  constructor(category, slackClient, bucketKey, label) {
    super({
      id: "slack_" + category,
      label: label || "Slack (" + category + ")",
      category: category,
      type: "slack",
      enabled: true
    });
    this.slackClient = slackClient;
    this.bucketKey = bucketKey || category;
  }

  fetch(ctx) {
    return this.slackClient.getCategoryMessages(ctx, this.bucketKey);
  }
}

class DriveTranscriptDataSource extends DataSource {
  constructor(category, eahCfg) {
    var c = eahCfg || {};
    super({
      id: "recording_" + category,
      label: c.label || "All Hands Recording",
      category: category,
      type: "recording",
      enabled: c.enabled !== false && Boolean(c.gmailQuery)
    });
    this.eahCfg = c;
  }

  fetch(ctx) {
    return collectEahTranscript_(ctx.cfg);
  }
}

class RssFeedDataSource extends DataSource {
  constructor(category, feedSpec, options) {
    var spec = feedSpec || {};
    var opts = options || {};
    var feedLabel = spec.label || spec.id || spec.url || "RSS Feed";
    super({
      id: "rss_" + (spec.id || feedLabel),
      label: feedLabel,
      category: category,
      type: "rss",
      enabled: Boolean(spec.url)
    });
    this.feed = spec;
    this.defaultMaxDescLen = opts.defaultMaxDescLen || 1500;
    this.lookbackMode = opts.lookbackMode || "prevBiz"; // "prevBiz" | "trend"
    this.maxItems = opts.maxItems || 0;
  }

  fetch(ctx) {
    var win = ctx.win;
    var feed = this.feed;
    var tz = (win && win.timeZone) || "UTC";
    var cutoffMs =
      this.lookbackMode === "trend"
        ? win.todayMidnight.getTime() - (win.isMonday ? 7 * 86400000 : 4 * 86400000)
        : win.prevBizStart.getTime();
    var maxDesc = feed.maxDescLen || this.defaultMaxDescLen;
    var xml = fetchText_(feed.url);
    var parsed =
      feed.type === "rdf" ? parseRdfItems_(xml, maxDesc, tz) : parseRss2Items_(xml, maxDesc, tz);
    var urlDateRe = feed.dateFromUrlRegex ? new RegExp(feed.dateFromUrlRegex) : null;
    var titleDateRe = feed.dateFromTitleRegex ? new RegExp(feed.dateFromTitleRegex) : null;

    var items = parsed
      .filter(function (item) {
        if (item.date && item.date.getTime() >= cutoffMs) return true;
        if (!item.date && !urlDateRe && !titleDateRe) return true;
        if (urlDateRe) {
          var um = (item.link || "").match(urlDateRe);
          if (um && um.length >= 4) {
            return um[1] + "-" + um[2] + "-" + um[3] >= win.prevBizDateStr;
          }
        }
        if (titleDateRe) {
          var tm = (item.title || "").match(titleDateRe);
          if (tm && tm.length >= 4) {
            return tm[1] + "-" + tm[2] + "-" + tm[3] >= win.prevBizDateStr;
          }
        }
        return false;
      })
      .map(function (item) {
        var dateLocal = item.dateLocal || item.dateJst || "";
        if (!dateLocal && urlDateRe) {
          var um2 = (item.link || "").match(urlDateRe);
          if (um2 && um2.length >= 4) dateLocal = um2[1] + "-" + um2[2] + "-" + um2[3];
        }
        var out = {
          title: item.title,
          link: item.link,
          dateJst: dateLocal,
          dateLocal: dateLocal,
          summary: item.summary
        };
        if (item.subjects && item.subjects.length) {
          out.subjects = item.subjects;
        }
        return out;
      });

    if (this.maxItems > 0) {
      items = items.slice(0, this.maxItems);
    }

    return {
      id: feed.id || this.label,
      source: this.label,
      label: this.label,
      domainHint: feed.domain || "",
      filterRule: feed.filterRule || "",
      items: items
    };
  }
}

class JsonFeedDataSource extends DataSource {
  constructor(category, feedSpec, options) {
    var spec = feedSpec || {};
    var opts = options || {};
    var feedLabel = spec.label || spec.id || spec.url || "JSON Feed";
    super({
      id: "json_" + (spec.id || feedLabel),
      label: feedLabel,
      category: category,
      type: "json_feed",
      enabled: Boolean(spec.url)
    });
    this.feed = spec;
    this.defaultMaxDescLen = opts.defaultMaxDescLen || 1500;
    this.lookbackMode = opts.lookbackMode || "prevBiz";
    this.maxItems = opts.maxItems || 0;
  }

  fetch(ctx) {
    var win = ctx.win;
    var feed = this.feed;
    var tz = (win && win.timeZone) || "UTC";
    var cutoffMs =
      this.lookbackMode === "trend"
        ? win.todayMidnight.getTime() - (win.isMonday ? 7 * 86400000 : 4 * 86400000)
        : win.prevBizStart.getTime();
    var cutoffDateStr = Utilities.formatDate(new Date(cutoffMs), tz, "yyyy-MM-dd");
    var maxDesc = feed.maxDescLen || this.defaultMaxDescLen;

    var candidateUrls = [feed.url].concat(Array.isArray(feed.fallbackUrls) ? feed.fallbackUrls : []);
    var rawText = null;
    var lastErr = null;
    var usedUrl = "";
    for (var i = 0; i < candidateUrls.length; i++) {
      var u = candidateUrls[i];
      if (!u) continue;
      try {
        rawText = fetchText_(u);
        usedUrl = u;
        if (i > 0) {
          Logger.log(
            "JsonFeedDataSource [" +
              this.label +
              "] fell back to secondary URL (" +
              u +
              ") after primary error: " +
              (lastErr ? lastErr.message || lastErr : "unknown")
          );
        }
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (rawText === null) {
      throw lastErr || new Error("No reachable JSON feed URL for " + this.label);
    }

    var parsedJson = JSON.parse(rawText);
    var items = [];

    if (feed.type === "cisa_kev_json") {
      var vulns = Array.isArray(parsedJson && parsedJson.vulnerabilities)
        ? parsedJson.vulnerabilities
        : [];
      items = vulns
        .filter(function (v) {
          var added = String((v && v.dateAdded) || "").trim();
          return added && added >= cutoffDateStr;
        })
        .sort(function (a, b) {
          var da = String(a.dateAdded || "");
          var db = String(b.dateAdded || "");
          if (da !== db) return da < db ? 1 : -1;
          return String(a.cveID || "") < String(b.cveID || "") ? 1 : -1;
        })
        .map(function (v) {
          var cve = String(v.cveID || "").trim();
          var vendor = String(v.vendorProject || "").trim();
          var product = String(v.product || "").trim();
          var vulnName = String(v.vulnerabilityName || "").trim();
          var dateAdded = String(v.dateAdded || "").trim();
          var dueDate = String(v.dueDate || "").trim();
          var ransomware = String(v.knownRansomwareCampaignUse || "").trim();
          var descParts = [];
          if (v.shortDescription) descParts.push(String(v.shortDescription).trim());
          if (v.requiredAction) descParts.push("Action: " + String(v.requiredAction).trim());
          if (dueDate) descParts.push("Due: " + dueDate);
          if (ransomware && ransomware.toLowerCase() !== "unknown") {
            descParts.push("Ransomware: " + ransomware);
          }
          return {
            title:
              (cve ? "[" + cve + "] " : "") +
              (vendor || product ? vendor + (product ? " " + product : "") + ": " : "") +
              vulnName,
            link: cve
              ? "https://nvd.nist.gov/vuln/detail/" + encodeURIComponent(cve)
              : "https://www.cisa.gov/known-exploited-vulnerabilities-catalog",
            dateJst: dateAdded,
            dateLocal: dateAdded,
            summary: descParts.join(" | ").slice(0, maxDesc)
          };
        });
    } else {
      var list = Array.isArray(parsedJson)
        ? parsedJson
        : Array.isArray(parsedJson && feed.itemsPath && parsedJson[feed.itemsPath])
          ? parsedJson[feed.itemsPath]
          : [];
      var titleKey = feed.titleField || "title";
      var linkKey = feed.linkField || "url";
      var dateKey = feed.dateField || "date";
      var summaryKey = feed.summaryField || "summary";
      items = list
        .map(function (entry) {
          var dStr = String((entry && entry[dateKey]) || "").slice(0, 10);
          return {
            title: String((entry && entry[titleKey]) || "").trim(),
            link: String((entry && entry[linkKey]) || "").trim(),
            dateJst: dStr,
            dateLocal: dStr,
            summary: String((entry && entry[summaryKey]) || "").trim().slice(0, maxDesc)
          };
        })
        .filter(function (item) {
          if (!item.title) return false;
          if (!item.dateLocal) return true;
          return item.dateLocal >= cutoffDateStr;
        });
    }

    if (this.maxItems > 0) {
      items = items.slice(0, this.maxItems);
    }

    return {
      id: feed.id || this.label,
      source: this.label,
      label: this.label,
      domainHint: feed.domain || "",
      filterRule: feed.filterRule || "",
      feedUrlUsed: usedUrl,
      items: items
    };
  }
}

function createFeedDataSource_(category, feedSpec, options) {
  var t = String((feedSpec && feedSpec.type) || "rss2").toLowerCase();
  if (t === "cisa_kev_json" || t === "json") {
    return new JsonFeedDataSource(category, feedSpec, options);
  }
  return new RssFeedDataSource(category, feedSpec, options);
}

class WebSearchDataSource extends DataSource {
  constructor(category, trendCfg) {
    var t = trendCfg || {};
    super({
      id: "web_search_" + category,
      label: "Daily Web Grounding",
      category: category,
      type: "web_search",
      enabled: t.enabled !== false && Array.isArray(t.topics) && t.topics.length > 0
    });
    this.trendCfg = t;
  }

  fetch(ctx) {
    return collectDailyWorldTrends_(ctx.win, ctx.cfg);
  }
}

/**
 * Collection of DataSource instances belonging to a single Morning Brief category.
 */
class BriefCategory {
  constructor(name, sources, meta) {
    this.name = name;
    this.sources = [];
    this.meta = meta || {};
    (sources || []).forEach(
      function (src) {
        this.addSource(src);
      }.bind(this)
    );
  }

  addSource(source) {
    if (!(source instanceof DataSource)) {
      throw new Error("BriefCategory.addSource expects a DataSource instance.");
    }
    this.sources.push(source);
    return this;
  }

  collectAll(ctx) {
    var results = [];
    var byType = {};
    var errors = [];
    this.sources.forEach(function (src) {
      var res = src.collect(ctx);
      results.push(res);
      if (!byType[src.type]) byType[src.type] = [];
      byType[src.type].push(res);
      if (!res.ok && res.errorLine) {
        errors.push(res.errorLine);
      }
    });
    return {
      name: this.name,
      meta: this.meta,
      results: results,
      byType: byType,
      errors: errors
    };
  }
}

/**
 * Specialized BriefCategory collection for Domain & Industry Trends, carrying priorityOrder.
 */
class DomainTrendsCategory extends BriefCategory {
  constructor(priorityOrder, sources) {
    super("domains", sources, { priorityOrder: priorityOrder || [] });
    this.priorityOrder = priorityOrder || [];
  }
}

/**
 * Top-level collection of BriefCategory instances orchestrating all data collection.
 */
class MorningBriefPipeline {
  constructor(cfg, categories, sharedClients) {
    this.cfg = cfg;
    this.categories = categories || {};
    this.gmailClient = sharedClients.gmailClient;
    this.slackClient = sharedClients.slackClient;
  }

  static fromConfig(cfg) {
    var gmailClient = new GmailInboxClient();
    var slackClient = new SlackWorkspaceClient();

    var scheduleCategory = new BriefCategory("scheduleToday", [
      new CalendarDataSource(cfg.scheduleToday)
    ]);

    var actionCategory = new BriefCategory("actionItems", [
      new SlackCategoryDataSource("actionItems", slackClient, "mentions", "Slack Mentions"),
      new GmailCategoryDataSource("actionItems", gmailClient, "Gmail Unreplied/Starred")
    ]);

    var customerSources = [
      new SlackCategoryDataSource("customers", slackClient, "customers", "Slack (Customers)"),
      new GmailCategoryDataSource("customers", gmailClient, "Gmail (Customers)")
    ];
    ((cfg.customers && cfg.customers.web && cfg.customers.web.feeds) || []).forEach(function (f) {
      customerSources.push(
        createFeedDataSource_("customers", f, { defaultMaxDescLen: 1500, lookbackMode: "prevBiz" })
      );
    });
    var customersCategory = new BriefCategory("customers", customerSources, {
      searchHint: (cfg.customers && cfg.customers.web && cfg.customers.web.searchHint) || ""
    });

    var teamCategory = new BriefCategory("team", [
      new SlackCategoryDataSource("team", slackClient, "team", "Slack (Team)"),
      new GmailCategoryDataSource("team", gmailClient, "Gmail (Team)")
    ]);

    var productSources = [
      new SlackCategoryDataSource("product", slackClient, "product", "Slack (Product)"),
      new DriveTranscriptDataSource("product", cfg.product && cfg.product.eah),
      new GmailCategoryDataSource("product", gmailClient, "Gmail (Product)")
    ];
    ((cfg.product && cfg.product.web && cfg.product.web.feeds) || []).forEach(function (f) {
      productSources.push(
        createFeedDataSource_("product", f, { defaultMaxDescLen: 1800, lookbackMode: "prevBiz" })
      );
    });
    var productCategory = new BriefCategory("product", productSources);

    var webUpdateSources = ((cfg.webUpdates && cfg.webUpdates.feeds) || []).map(function (f) {
      return createFeedDataSource_("webUpdates", f, {
        defaultMaxDescLen: 2200,
        lookbackMode: "prevBiz"
      });
    });
    var webUpdatesCategory = new BriefCategory("webUpdates", webUpdateSources);

    var domainSources = [
      new SlackCategoryDataSource("domains", slackClient, "domains", "Slack (Domains)")
    ];
    ((cfg.domains && cfg.domains.feeds) || []).forEach(function (f) {
      domainSources.push(
        createFeedDataSource_("domains", f, {
          defaultMaxDescLen: 900,
          lookbackMode: "trend",
          maxItems: 8
        })
      );
    });
    domainSources.push(
      new WebSearchDataSource("domains", cfg.domains && cfg.domains.dailyWorldTrends)
    );
    var domainsCategory = new DomainTrendsCategory(
      (cfg.domains && cfg.domains.priorityOrder) || [],
      domainSources
    );

    return new MorningBriefPipeline(
      cfg,
      {
        scheduleToday: scheduleCategory,
        actionItems: actionCategory,
        customers: customersCategory,
        team: teamCategory,
        product: productCategory,
        webUpdates: webUpdatesCategory,
        domains: domainsCategory
      },
      { gmailClient: gmailClient, slackClient: slackClient }
    );
  }

  collect(win) {
    var ctx = { win: win, cfg: this.cfg };
    var rawByCat = {};
    var allErrors = [];
    var seenError = {};

    Object.keys(this.categories).forEach(
      function (catName) {
        var catResult = this.categories[catName].collectAll(ctx);
        rawByCat[catName] = catResult;
        catResult.errors.forEach(function (errLine) {
          if (!seenError[errLine]) {
            seenError[errLine] = true;
            allErrors.push(errLine);
          }
        });
      }.bind(this)
    );

    var firstData = function (catResult, type, fallback) {
      var list = (catResult && catResult.byType && catResult.byType[type]) || [];
      if (!list.length) return fallback;
      var first = list[0];
      return first.ok ? first.data : { error: first.errorLine };
    };

    var feedsData = function (catResult, omitEmpty) {
      var list = ((catResult && catResult.byType && catResult.byType.rss) || []).concat(
        (catResult && catResult.byType && catResult.byType.json_feed) || []
      );
      var out = [];
      list.forEach(function (res) {
        if (res.skipped) return;
        if (!res.ok) {
          out.push({ label: res.label, error: res.errorLine, items: [] });
          return;
        }
        if (omitEmpty && (!res.data || !res.data.items || !res.data.items.length)) return;
        out.push(res.data);
      });
      return out;
    };

    var gmailCached = this.gmailClient.getCached();
    var slackCached = this.slackClient.getCached();
    var slackPayload = slackCached && slackCached.available ? slackCached.payload : null;
    var slackStatus = slackCached
      ? {
          available: Boolean(slackCached.available),
          source: slackCached.source || "none",
          note: slackCached.note || "",
          stats: (slackPayload && slackPayload.stats) || null
        }
      : { available: false, source: "none" };

    var aggregatedCategories = {
      scheduleToday: {
        calendar: firstData(rawByCat.scheduleToday, "calendar", { today: [] })
      },
      actionItems: {
        slackMentionsAndThreads: firstData(rawByCat.actionItems, "slack", []),
        unrepliedOrStarredEmails: firstData(rawByCat.actionItems, "email", [])
      },
      customers: {
        slack: firstData(rawByCat.customers, "slack", []),
        emails: firstData(rawByCat.customers, "email", []),
        webFeeds: feedsData(rawByCat.customers, false),
        searchHint: (rawByCat.customers.meta && rawByCat.customers.meta.searchHint) || ""
      },
      team: {
        slack: firstData(rawByCat.team, "slack", []),
        emails: firstData(rawByCat.team, "email", [])
      },
      product: {
        slack: firstData(rawByCat.product, "slack", []),
        recordings: firstData(rawByCat.product, "recording", { hasNew: false }),
        emails: firstData(rawByCat.product, "email", []),
        webFeeds: feedsData(rawByCat.product, false)
      },
      webUpdates: {
        feeds: feedsData(rawByCat.webUpdates, false)
      },
      domains: {
        priorityOrder: this.categories.domains.priorityOrder,
        slack: firstData(rawByCat.domains, "slack", []),
        externalFeeds: feedsData(rawByCat.domains, true),
        dailyWebSearch: firstData(rawByCat.domains, "web_search", null)
      },
      sourceStatus: {
        slack: slackStatus,
        gmailCounts: gmailCached ? gmailCached.counts : null
      }
    };

    return {
      categories: aggregatedCategories,
      collectionErrors: allErrors,
      gmailResult: gmailCached,
      slackResult: slackCached,
      slackMessageCount:
        slackPayload && slackPayload.stats ? slackPayload.stats.totalMessages : null
    };
  }
}

// ===== Shared Low-Level Collectors & Helpers =====

function normalizeSlackCategories_(slackPayload, cfg) {
  var empty = { team: [], customers: [], product: [], domains: [], mentions: [] };
  if (!slackPayload) return empty;
  if (slackPayload.categories) {
    return {
      team: slackPayload.categories.team || [],
      customers: slackPayload.categories.customers || [],
      product: slackPayload.categories.product || [],
      domains: slackPayload.categories.domains || [],
      mentions: slackPayload.categories.mentions || []
    };
  }
  // Backward-compatible adapter for legacy Chrome extension payloads (S1..S6, SW1)
  var b = slackPayload.buckets || {};
  var custPrefix = (cfg && cfg.slackByCategory && cfg.slackByCategory.customerWildcardPrefix) || "";
  var extraCustMap = {};
  ((cfg && cfg.slackByCategory && cfg.slackByCategory.customerExtraChannels) || []).forEach(
    function (c) {
      extraCustMap[c] = true;
    }
  );
  var teamMsgs = [];
  var customerMsgs = [];
  (b.S1 || []).forEach(function (m) {
    var chName = cleanSlackChannelName_(m && m.channel);
    if ((custPrefix && chName.indexOf(custPrefix) === 0) || extraCustMap[chName]) {
      customerMsgs.push(m);
    } else {
      teamMsgs.push(m);
    }
  });
  return {
    team: teamMsgs,
    customers: customerMsgs,
    product: [].concat(b.S2 || [], b.S4 || [], b.S5 || [], b.S6 || []),
    domains: b.SW1 || [],
    mentions: b.S3 || []
  };
}

function collectGmail_(win, cfg) {
  var myEmail = (Session.getActiveUser().getEmail() || "").toLowerCase();
  var taggedQueries = [];
  var pushCategoryQueries = function (categoryName, list) {
    (list || []).forEach(function (spec) {
      if (!spec || !spec.q) return;
      taggedQueries.push({
        category: categoryName,
        label: spec.label || spec.bucket || categoryName,
        q: spec.q,
        max: spec.max || 35,
        autoArchiveCandidate: Boolean(spec.autoArchiveCandidate) || spec.bucket === "G2_FORUMS",
        includeOlderIfUnreplied:
          Boolean(spec.includeOlderIfUnreplied) || spec.bucket === "G3_ACTION"
      });
    });
  };
  pushCategoryQueries("team", cfg.team && cfg.team.gmail && cfg.team.gmail.queries);
  pushCategoryQueries("product", cfg.product && cfg.product.gmail && cfg.product.gmail.queries);
  pushCategoryQueries("customers", cfg.customers && cfg.customers.gmail && cfg.customers.gmail.queries);

  var excludeRegexes = ((cfg.team && cfg.team.gmail && cfg.team.gmail.excludeSubjectRegexes) || [])
    .map(function (pat) {
      try {
        return new RegExp(pat, "i");
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);

  var threadMap = {};
  var archivableThreadIds = [];

  taggedQueries.forEach(function (spec) {
    var threads = GmailApp.search(spec.q, 0, spec.max);
    threads.forEach(function (th) {
      var id = th.getId();
      if (!threadMap[id]) {
        threadMap[id] = {
          thread: th,
          categories: [],
          queryLabels: [],
          autoArchiveCandidate: false,
          includeOlderIfUnreplied: false
        };
      }
      if (threadMap[id].categories.indexOf(spec.category) === -1) {
        threadMap[id].categories.push(spec.category);
      }
      if (threadMap[id].queryLabels.indexOf(spec.label) === -1) {
        threadMap[id].queryLabels.push(spec.label);
      }
      if (spec.autoArchiveCandidate) threadMap[id].autoArchiveCandidate = true;
      if (spec.includeOlderIfUnreplied) threadMap[id].includeOlderIfUnreplied = true;
    });
  });

  var outThreads = [];
  var byCategory = { team: [], product: [], customers: [], actionItems: [] };

  Object.keys(threadMap).forEach(function (id) {
    var entry = threadMap[id];
    var th = entry.thread;
    var msgs = th.getMessages();
    if (!msgs || !msgs.length) return;

    var lastMsg = msgs[msgs.length - 1];
    var lastDate = lastMsg.getDate();
    var subject = th.getFirstMessageSubject() || "(No subject)";

    for (var exIdx = 0; exIdx < excludeRegexes.length; exIdx++) {
      if (excludeRegexes[exIdx].test(subject.trim())) return;
    }
    if (/^Morning Brief \d{4}-\d{2}-\d{2}/i.test(subject.trim())) return;

    var labels = th.getLabels().map(function (l) {
      return l.getName();
    });

    var tz = (win && win.timeZone) || (cfg && cfg.timeZone) || "UTC";
    var recentMsgs = msgs.slice(Math.max(0, msgs.length - 4)).map(function (m) {
      var plain = redactPasscodes_(m.getPlainBody() || "");
      return {
        from: m.getFrom(),
        to: (m.getTo() || "").slice(0, 200),
        dateLocal: Utilities.formatDate(m.getDate(), tz, "yyyy-MM-dd HH:mm"),
        snippet: plain.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").slice(0, 1800)
      };
    });

    var lastFrom = (lastMsg.getFrom() || "").toLowerCase();
    var iRepliedLast = myEmail && lastFrom.indexOf(myEmail) !== -1;
    var matchesProtectedDomain = threadMatchesProtectedDomain_(msgs, cfg.protectedDomains);
    if (matchesProtectedDomain && entry.categories.indexOf("customers") === -1) {
      entry.categories.push("customers");
    }

    if (
      isEligibleForAutoArchive_(
        th,
        msgs,
        labels,
        entry.autoArchiveCandidate,
        matchesProtectedDomain,
        myEmail
      )
    ) {
      archivableThreadIds.push(id);
    }

    var isRecent = lastDate.getTime() >= win.prevBizStart.getTime();
    var isActionCandidate =
      !iRepliedLast &&
      (entry.includeOlderIfUnreplied ||
        th.hasStarredMessages() ||
        labels.some(function (l) {
          return l.toLowerCase() === "action-required";
        }));
    if (!isRecent && !isActionCandidate) return;

    outThreads.push({
      threadId: id,
      url: "https://mail.google.com/mail/u/0/#all/" + id,
      categories: entry.categories,
      queryLabels: entry.queryLabels,
      subject: subject,
      messageCount: msgs.length,
      isUnread: th.isUnread(),
      inInbox: th.isInInbox(),
      iRepliedLast: iRepliedLast,
      labels: labels,
      lastDateLocal: Utilities.formatDate(lastDate, tz, "yyyy-MM-dd HH:mm"),
      recentMessages: recentMsgs
    });
  });

  outThreads.sort(function (a, b) {
    return a.lastDateLocal < b.lastDateLocal ? 1 : -1;
  });

  var cappedThreads = outThreads.slice(0, 65);
  cappedThreads.forEach(function (rec) {
    if (rec.categories.indexOf("team") !== -1) byCategory.team.push(rec);
    if (rec.categories.indexOf("product") !== -1) byCategory.product.push(rec);
    if (rec.categories.indexOf("customers") !== -1) byCategory.customers.push(rec);
    if (!rec.iRepliedLast && (rec.inInbox || rec.isUnread)) {
      byCategory.actionItems.push(rec);
    }
  });

  return {
    threads: cappedThreads,
    byCategory: byCategory,
    counts: {
      totalInspected: Object.keys(threadMap).length,
      includedForBrief: cappedThreads.length,
      archivableCandidates: archivableThreadIds.length
    },
    archivableThreadIds: archivableThreadIds
  };
}

function threadMatchesProtectedDomain_(msgs, protectedDomains) {
  if (!protectedDomains || !protectedDomains.length) return false;
  for (var i = 0; i < msgs.length; i++) {
    var participants = [msgs[i].getFrom(), msgs[i].getTo(), msgs[i].getCc()].join(" ").toLowerCase();
    for (var d = 0; d < protectedDomains.length; d++) {
      var dom = protectedDomains[d];
      if (dom && (participants.indexOf("@" + dom) !== -1 || participants.indexOf("." + dom) !== -1)) {
        return true;
      }
    }
  }
  return false;
}

function isEligibleForAutoArchive_(
  thread,
  msgs,
  labelNames,
  isForumArchiveCandidate,
  matchesProtectedDomain,
  myEmail
) {
  if (thread.hasStarredMessages()) return false;
  if (matchesProtectedDomain) return false;
  var lowerLabels = labelNames.map(function (l) {
    return l.toLowerCase();
  });
  if (lowerLabels.indexOf("action-required") !== -1) return false;

  var lastMsg = msgs[msgs.length - 1];
  var listId = safeGetHeader_(lastMsg, "List-Id");
  var precedence = safeGetHeader_(lastMsg, "Precedence").toLowerCase();
  var autoSubmitted = safeGetHeader_(lastMsg, "Auto-Submitted").toLowerCase();
  var isMailingList =
    Boolean(listId) ||
    precedence === "bulk" ||
    precedence === "list" ||
    (autoSubmitted && autoSubmitted !== "no");

  if (!isMailingList && !isForumArchiveCandidate) {
    return false;
  }

  var toField = (lastMsg.getTo() || "").toLowerCase();
  if (!isMailingList && myEmail && toField.indexOf(myEmail) !== -1 && toField.indexOf(",") === -1) {
    return false;
  }

  return thread.isUnread() || thread.isInInbox();
}

function safeGetHeader_(msg, name) {
  try {
    return msg.getHeader(name) || "";
  } catch (_) {
    return "";
  }
}

function autoArchiveRoutineGmail_(threadIds, cfg) {
  var i18n = getI18nLabels_(cfg);
  if (!threadIds || !threadIds.length) {
    return i18n.gmailArchiveZero;
  }
  var archivedCount = 0;
  threadIds.forEach(function (id) {
    try {
      var th = GmailApp.getThreadById(id);
      if (th) {
        th.markRead();
        th.moveToArchive();
        archivedCount++;
      }
    } catch (e) {
      Logger.log("Auto-archive skipped for " + id + ": " + e);
    }
  });
  return (i18n.gmailArchiveCountPrefix || "") + archivedCount + (i18n.gmailArchiveCountSuffix || "");
}

function collectEahTranscript_(cfg) {
  var eahCfg = (cfg && cfg.product && cfg.product.eah) || {};
  var label = eahCfg.label || "All Hands Recording";
  if (eahCfg.enabled === false || !eahCfg.gmailQuery) {
    return { hasNew: false, statusLine: label + ": disabled" };
  }
  var threads = GmailApp.search(eahCfg.gmailQuery, 0, 5);
  if (!threads.length) {
    return { hasNew: false, statusLine: label + ": no new recordings" };
  }

  var results = [];
  threads.forEach(function (th) {
    var msgs = th.getMessages();
    var body = msgs
      .map(function (m) {
        return (m.getPlainBody() || "") + "\n" + (m.getBody() || "");
      })
      .join("\n");

    var folderMatch = body.match(/drive\.google\.com\/drive\/folders\/([A-Za-z0-9_-]+)/);
    if (!folderMatch) {
      results.push({
        subject: th.getFirstMessageSubject(),
        threadUrl: "https://mail.google.com/mail/u/0/#all/" + th.getId(),
        note: "Drive folder URL not found in notification body"
      });
      return;
    }

    var folderId = folderMatch[1];
    var folder = DriveApp.getFolderById(folderId);
    var files = folder.getFiles();
    var vttText = "";
    var vttName = "";
    var vttUrl = "";

    while (files.hasNext()) {
      var f = files.next();
      var fname = f.getName();
      if (/transcript/i.test(fname) && /\.vtt$/i.test(fname)) {
        vttName = fname;
        vttUrl = f.getUrl();
        vttText = cleanVttTranscript_(f.getBlob().getDataAsString("UTF-8"));
        break;
      }
    }

    results.push({
      subject: th.getFirstMessageSubject(),
      threadUrl: "https://mail.google.com/mail/u/0/#all/" + th.getId(),
      folderUrl: "https://drive.google.com/drive/folders/" + folderId,
      transcriptFile: vttName || "not_found",
      transcriptUrl: vttUrl,
      transcriptText: vttText ? vttText.slice(0, 140000) : ""
    });
  });

  return { hasNew: true, recordings: results };
}

function cleanVttTranscript_(rawVtt) {
  var lines = rawVtt.replace(/\r\n/g, "\n").split("\n");
  var cleaned = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    if (line === "WEBVTT") continue;
    if (/^\d+$/.test(line)) continue;
    if (/^\d{2}:\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}\.\d{3}/.test(line)) continue;
    if (/^\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}\.\d{3}/.test(line)) continue;
    cleaned.push(redactPasscodes_(line));
  }
  return cleaned.join("\n");
}

function redactPasscodes_(text) {
  if (!text) return "";
  return text.replace(
    /((?:passcode|password|パスコード|パスワード|pw)\s*[:：=]\s*)([^\s\n]+)/gi,
    "$1[REDACTED]"
  );
}

function collectSlack_(win, cfg) {
  if (cfg.slackUserToken) {
    try {
      return collectSlackViaUserToken_(win, cfg);
    } catch (tokenErr) {
      var errMsg = String(tokenErr && tokenErr.message ? tokenErr.message : tokenErr);
      Logger.log("Slack User Token fetch failed (checking Drive fallback): " + errMsg);
      var fallback = collectSlackFromDrive_(cfg.intelFolderId, win.todayStr);
      if (fallback && fallback.available) {
        fallback.userTokenError = errMsg;
        return fallback;
      }
      throw tokenErr;
    }
  }
  return collectSlackFromDrive_(cfg.intelFolderId, win.todayStr);
}

function collectSlackViaUserToken_(win, cfg) {
  var startMs = new Date().getTime();
  var token = cfg.slackUserToken;

  var authResp = callSlackWebApi_(token, "auth.test", {});
  if (!authResp.data || !authResp.data.ok) {
    throw new Error(
      "Slack auth.test failed: " +
        ((authResp.data && authResp.data.error) || "HTTP " + authResp.httpStatus)
    );
  }

  var auth = {
    token: token,
    userId: authResp.data.user_id || "",
    teamId: authResp.data.team_id || "",
    teamUrl: String(authResp.data.url || "https://slack.com").replace(/\/+$/, ""),
    timeZone: (win && win.timeZone) || (cfg && cfg.timeZone) || "UTC",
    tzAbbr: (win && win.tzAbbr) || "UTC",
    threadReplyPrefix: getI18nLabels_(cfg).threadReplyPrefix
  };

  var grantedScopes = authResp.scopes || [];
  var hasScopeInfo = grantedScopes.length > 0;
  var hasScope = function (scopeName) {
    return !hasScopeInfo || grantedScopes.indexOf(scopeName) !== -1;
  };
  var hasGroupsRead = hasScope("groups:read");
  var hasGroupsHistory = hasScope("groups:history");
  var hasUsersRead = hasScope("users:read");
  var includePrivate = Boolean(cfg.slackAllowPrivateChannels && hasGroupsRead);

  var cache = loadSlackCache_(cfg.intelFolderId);
  var channelIdMap = {};
  var preseeded = cfg.slackPreseededChannelIds || {};
  if (!cfg.slackWorkspaceId || auth.teamId === cfg.slackWorkspaceId) {
    Object.keys(preseeded).forEach(function (k) {
      if (preseeded[k]) channelIdMap[cleanSlackChannelName_(k)] = String(preseeded[k]);
    });
  }
  Object.keys(cache.channelIdMap || {}).forEach(function (k) {
    channelIdMap[k] = cache.channelIdMap[k];
  });
  var userNameMap = {};
  Object.keys(cache.userNameMap || {}).forEach(function (k) {
    userNameMap[k] = cache.userNameMap[k];
  });

  var slackCfg = cfg.slackByCategory;
  var privateChannelNames = {};
  var joinedDiscovery = loadSlackJoinedChannels_(
    token,
    channelIdMap,
    privateChannelNames,
    includePrivate,
    slackCfg.customerWildcardPrefix,
    slackCfg.domainWildcardPrefix
  );
  includePrivate = joinedDiscovery.privateChannelsEnabled;

  var dailyOldestSec = Math.floor(win.prevBizStart.getTime() / 1000);
  var weeklyOldestSec = Math.floor((win.todayMidnight.getTime() - 7 * 86400000) / 1000);
  var domainOldestSec = win.isMonday ? weeklyOldestSec : dailyOldestSec;

  var allCustomerChannels = uniqueStrings_(
    (slackCfg.customerExtraChannels || []).concat(joinedDiscovery.cust || [])
  ).sort();
  var teamChannels = uniqueStrings_(slackCfg.teamChannels || []);
  var productChannels = uniqueStrings_(slackCfg.productChannels || []);

  var productChannelMap = {};
  productChannels.forEach(function (c) {
    productChannelMap[c] = true;
  });
  var domainChannels = uniqueStrings_(
    (slackCfg.domainChannels || []).concat(
      (joinedDiscovery.intel || []).filter(function (c) {
        return !productChannelMap[c];
      })
    )
  );

  var channelSpecs = [];
  teamChannels.forEach(function (ch) {
    channelSpecs.push({ category: "team", name: ch, oldestSec: dailyOldestSec });
  });
  allCustomerChannels.forEach(function (ch) {
    channelSpecs.push({ category: "customers", name: ch, oldestSec: dailyOldestSec });
  });
  productChannels.forEach(function (ch) {
    channelSpecs.push({ category: "product", name: ch, oldestSec: dailyOldestSec });
  });
  domainChannels.forEach(function (ch) {
    channelSpecs.push({ category: "domains", name: ch, oldestSec: domainOldestSec });
  });

  var unresolvedNames = channelSpecs
    .map(function (s) {
      return s.name;
    })
    .filter(function (name) {
      return !channelIdMap[name];
    });
  if (unresolvedNames.length) {
    resolveSlackPublicChannels_(token, unresolvedNames, channelIdMap);
  }

  var categories = { team: [], customers: [], product: [], domains: [], mentions: [] };
  var allRecordsForNameResolution = [];
  var queryErrors = [];

  channelSpecs.forEach(function (spec) {
    var chId = channelIdMap[spec.name];
    if (!chId) {
      queryErrors.push("#" + spec.name + ": channel_not_found");
      return;
    }
    if (privateChannelNames[spec.name] && !hasGroupsHistory) {
      queryErrors.push("#" + spec.name + ": skipped (groups:history not granted)");
      return;
    }
    try {
      var fetched = fetchSlackChannelWindowMessages_(auth, spec.name, chId, spec.oldestSec);
      if (fetched.results.length) {
        Array.prototype.push.apply(categories[spec.category], fetched.results);
        Array.prototype.push.apply(allRecordsForNameResolution, fetched.results);
      }
      if (fetched.mentions.length) {
        Array.prototype.push.apply(categories.mentions, fetched.mentions);
        Array.prototype.push.apply(allRecordsForNameResolution, fetched.mentions);
      }
    } catch (chErr) {
      var chErrMsg = String(chErr && chErr.message ? chErr.message : chErr);
      if (chErrMsg === "channel_not_found") {
        delete channelIdMap[spec.name];
      }
      queryErrors.push("#" + spec.name + ": " + chErrMsg);
    }
  });

  if (hasUsersRead) {
    resolveSlackUserNames_(token, allRecordsForNameResolution, userNameMap);
  } else {
    allRecordsForNameResolution.forEach(function (r) {
      delete r.userId;
      delete r.tsNum;
    });
  }

  var totalMessages = 0;
  Object.keys(categories).forEach(function (k) {
    categories[k] = dedupeSlackRecords_(categories[k]);
    totalMessages += categories[k].length;
  });

  var elapsedSec = Number(((new Date().getTime() - startMs) / 1000).toFixed(1));
  var payload = {
    dateLocal: win.todayStr,
    dateJst: win.todayStr,
    collectedAt: new Date().toISOString(),
    source: "slack_user_token",
    teamUrl: auth.teamUrl,
    userId: auth.userId,
    window: {
      dailyOldestSec: dailyOldestSec,
      weeklyOldestSec: weeklyOldestSec,
      isMonday: win.isMonday
    },
    discoveredCustChannels: allCustomerChannels,
    categories: categories,
    stats: {
      queriesExecuted: channelSpecs.length,
      totalMessages: totalMessages,
      discoveredCustCount: allCustomerChannels.length,
      queryErrors: queryErrors,
      elapsedSeconds: elapsedSec,
      privateChannelsEnabled: Boolean(includePrivate && hasGroupsHistory),
      grantedScopes: grantedScopes
    }
  };

  try {
    upsertJsonFileInFolder_(cfg.intelFolderId, "slack-cache.json", {
      updatedAt: new Date().toISOString(),
      teamId: auth.teamId,
      channelIdMap: channelIdMap,
      userNameMap: userNameMap
    });
  } catch (cacheErr) {
    Logger.log("slack-cache.json save skipped: " + cacheErr);
  }

  try {
    upsertJsonFileInFolder_(cfg.intelFolderId, "slack-raw-" + win.todayStr + ".json", payload);
  } catch (rawErr) {
    Logger.log("slack-raw JSON save skipped: " + rawErr);
  }

  return {
    available: true,
    source: "slack_user_token",
    collectedAt: payload.collectedAt,
    payload: payload
  };
}

function callSlackWebApi_(token, method, params) {
  var queryParts = [];
  Object.keys(params || {}).forEach(function (k) {
    var v = params[k];
    if (v !== undefined && v !== null && v !== "") {
      queryParts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
    }
  });
  var url = "https://slack.com/api/" + method + (queryParts.length ? "?" + queryParts.join("&") : "");

  for (var attempt = 0; attempt < 3; attempt++) {
    var resp = UrlFetchApp.fetch(url, {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        Authorization: "Bearer " + token
      }
    });
    var status = resp.getResponseCode();
    var headers = resp.getAllHeaders ? resp.getAllHeaders() : resp.getHeaders();
    if (status === 429 && attempt < 2) {
      var retryAfter = Number(getHeaderCaseInsensitive_(headers, "retry-after") || "2");
      var sleepSec = Math.min(Math.max(isNaN(retryAfter) ? 2 : retryAfter, 1), 15);
      Logger.log("Slack API 429 on " + method + "; retrying after " + sleepSec + "s");
      Utilities.sleep(sleepSec * 1000);
      continue;
    }
    if (status < 200 || status >= 300) {
      throw new Error("Slack API HTTP " + status + " on " + method);
    }
    var scopesHeader = getHeaderCaseInsensitive_(headers, "x-oauth-scopes");
    var scopes = scopesHeader
      ? String(scopesHeader)
          .split(",")
          .map(function (s) {
            return s.trim();
          })
          .filter(Boolean)
      : [];
    var parsed = JSON.parse(resp.getContentText("UTF-8"));
    return { data: parsed, scopes: scopes, httpStatus: status };
  }
  throw new Error("Slack API retry exhausted on " + method);
}

function getHeaderCaseInsensitive_(headers, targetLower) {
  if (!headers) return "";
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i]).toLowerCase() === targetLower) {
      var val = headers[keys[i]];
      return Array.isArray(val) ? String(val[0] || "") : String(val || "");
    }
  }
  return "";
}

function loadSlackCache_(folderId) {
  try {
    var file = findFileInFolderByName_(folderId, "slack-cache.json", null);
    if (!file) return { channelIdMap: {}, userNameMap: {} };
    var parsed = JSON.parse(file.getBlob().getDataAsString("UTF-8"));
    return {
      channelIdMap: (parsed && parsed.channelIdMap) || {},
      userNameMap: (parsed && parsed.userNameMap) || {}
    };
  } catch (_) {
    return { channelIdMap: {}, userNameMap: {} };
  }
}

function loadSlackJoinedChannels_(
  token,
  channelIdMap,
  privateChannelNames,
  includePrivate,
  custPrefix,
  intelPrefix
) {
  var discoveredCust = {};
  var discoveredIntel = {};
  var privateEnabled = Boolean(includePrivate);

  var fetchAllPages = function (typesStr) {
    var cursor = "";
    for (var page = 0; page < 5; page++) {
      var params = {
        types: typesStr,
        exclude_archived: "true",
        limit: "500"
      };
      if (cursor) params.cursor = cursor;
      var resp = callSlackWebApi_(token, "users.conversations", params);
      if (!resp.data || !resp.data.ok) {
        return { ok: false, error: (resp.data && resp.data.error) || "users_conversations_failed" };
      }
      (resp.data.channels || []).forEach(function (ch) {
        if (!ch || !ch.name || !ch.id) return;
        channelIdMap[ch.name] = ch.id;
        if (ch.is_private) {
          privateChannelNames[ch.name] = true;
        }
        if (custPrefix && ch.name.indexOf(custPrefix) === 0) {
          discoveredCust[ch.name] = true;
        }
        if (intelPrefix && ch.name.indexOf(intelPrefix) === 0) {
          discoveredIntel[ch.name] = true;
        }
      });
      cursor =
        resp.data.response_metadata && resp.data.response_metadata.next_cursor
          ? String(resp.data.response_metadata.next_cursor).trim()
          : "";
      if (!cursor) break;
    }
    return { ok: true };
  };

  var res = fetchAllPages(privateEnabled ? "public_channel,private_channel" : "public_channel");
  if (!res.ok && privateEnabled && res.error === "missing_scope") {
    Logger.log("groups:read not granted; falling back to public_channel only.");
    privateEnabled = false;
    res = fetchAllPages("public_channel");
  }
  if (!res.ok) {
    Logger.log("users.conversations error: " + res.error);
  }

  return {
    cust: Object.keys(discoveredCust).sort(),
    intel: Object.keys(discoveredIntel).sort(),
    privateChannelsEnabled: privateEnabled
  };
}

function resolveSlackPublicChannels_(token, missingNames, channelIdMap) {
  var remaining = {};
  var remainingCount = 0;
  missingNames.forEach(function (n) {
    if (n && !channelIdMap[n] && !remaining[n]) {
      remaining[n] = true;
      remainingCount++;
    }
  });
  if (!remainingCount) return;

  var cursor = "";
  for (var page = 0; page < 10 && remainingCount > 0; page++) {
    var params = {
      types: "public_channel",
      exclude_archived: "true",
      limit: "1000"
    };
    if (cursor) params.cursor = cursor;
    var resp = callSlackWebApi_(token, "conversations.list", params);
    if (!resp.data || !resp.data.ok) break;
    (resp.data.channels || []).forEach(function (ch) {
      if (ch && ch.name && ch.id && remaining[ch.name]) {
        channelIdMap[ch.name] = ch.id;
        delete remaining[ch.name];
        remainingCount--;
      }
    });
    cursor =
      resp.data.response_metadata && resp.data.response_metadata.next_cursor
        ? String(resp.data.response_metadata.next_cursor).trim()
        : "";
    if (!cursor) break;
  }
}

function fetchSlackChannelWindowMessages_(auth, chName, chId, oldestSec) {
  var histResp = callSlackWebApi_(auth.token, "conversations.history", {
    channel: chId,
    limit: "35"
  });
  if (!histResp.data || !histResp.data.ok) {
    throw new Error((histResp.data && histResp.data.error) || "conversations_history_failed");
  }

  var rawTop = histResp.data.messages || [];
  var results = [];
  var mentions = [];
  var activeThreadParents = [];

  for (var i = 0; i < rawTop.length; i++) {
    var m = rawTop[i];
    if (!m || !m.ts) continue;
    if (m.subtype && /^channel_(join|leave|archive|unarchive|purpose|topic)$/.test(m.subtype)) {
      continue;
    }

    var tsNum = Number(m.ts);
    var latestReplyNum = Number(m.latest_reply || 0);

    if (tsNum >= oldestSec) {
      var rec = toSlackRawRecord_(auth, chName, chId, m, false, "");
      if (rec) {
        results.push(rec);
        if (isSlackMentionForMe_(m, auth.userId)) {
          mentions.push(rec);
        }
      }
    }

    if (m.reply_count > 0 && latestReplyNum >= oldestSec) {
      activeThreadParents.push(m);
    }
  }

  var maxParents = Math.min(activeThreadParents.length, 4);
  for (var p = 0; p < maxParents; p++) {
    var parent = activeThreadParents[p];
    try {
      var repResp = callSlackWebApi_(auth.token, "conversations.replies", {
        channel: chId,
        ts: parent.ts,
        oldest: String(oldestSec),
        limit: "25",
        inclusive: "true"
      });
      if (!repResp.data || !repResp.data.ok) continue;

      var parentSnippet = extractSlackMessageText_(parent)
        .slice(0, 140)
        .replace(/\s+/g, " ");
      var iParticipated =
        Boolean(auth.userId) &&
        (parent.user === auth.userId ||
          (Array.isArray(parent.reply_users) && parent.reply_users.indexOf(auth.userId) !== -1));

      var replies = repResp.data.messages || [];
      for (var rIdx = 0; rIdx < replies.length; rIdx++) {
        var r = replies[rIdx];
        if (!r || !r.ts || r.ts === parent.ts) continue;
        if (Number(r.ts) < oldestSec) continue;
        var replyRec = toSlackRawRecord_(auth, chName, chId, r, true, parentSnippet);
        if (replyRec) {
          results.push(replyRec);
          if (isSlackMentionForMe_(r, auth.userId) || (iParticipated && r.user !== auth.userId)) {
            mentions.push(replyRec);
          }
        }
      }
    } catch (_) {}
  }

  return { results: results, mentions: mentions };
}

function isSlackMentionForMe_(m, myUserId) {
  if (!myUserId) return false;
  var txt = (m.text || "") + " " + JSON.stringify(m.attachments || []);
  return txt.indexOf("<@" + myUserId + ">") !== -1;
}

function toSlackRawRecord_(auth, chName, chId, m, isReply, parentSnippet) {
  var fullText = redactPasscodes_(extractSlackMessageText_(m));
  if (!fullText) return null;

  var permalinkHost = auth.teamUrl;
  var pTs = String(m.ts).replace(".", "");
  var permalink =
    isReply && m.thread_ts && m.thread_ts !== m.ts
      ? permalinkHost + "/archives/" + chId + "/p" + pTs + "?thread_ts=" + m.thread_ts + "&cid=" + chId
      : permalinkHost + "/archives/" + chId + "/p" + pTs;

  var replyPrefix = auth.threadReplyPrefix || "Thread reply / Parent: ";
  var decoratedText =
    isReply && parentSnippet ? "[" + replyPrefix + parentSnippet + "]\n" + fullText : fullText;

  return {
    channel: "#" + chName,
    userId: m.user || "",
    sender: m.username || (m.bot_profile && m.bot_profile.name) || m.user || "bot",
    timestamp: formatSlackTs_(m.ts, auth.timeZone, auth.tzAbbr),
    tsNum: Number(m.ts),
    permalink: permalink,
    text: decoratedText.slice(0, 3000)
  };
}

function extractSlackMessageText_(m) {
  var parts = [];
  if (m.text && String(m.text).trim()) {
    parts.push(String(m.text).trim());
  }
  if (Array.isArray(m.attachments)) {
    m.attachments.forEach(function (att) {
      var attText = [att.pretext, att.title, att.text, att.fallback]
        .filter(function (x) {
          return x && String(x).trim();
        })
        .join("\n")
        .trim();
      if (attText && parts.indexOf(attText) === -1) {
        parts.push(attText);
      }
    });
  }
  if (!parts.length && Array.isArray(m.blocks)) {
    var extracted = extractSlackBlocksText_(m.blocks);
    if (extracted) parts.push(extracted);
  }
  return parts.join("\n").slice(0, 3000);
}

function extractSlackBlocksText_(blocks) {
  var out = [];
  var walk = function (node) {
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

function formatSlackTs_(ts, timeZone, tzAbbr) {
  var sec = Number(String(ts || "").split(".")[0]);
  if (!sec || isNaN(sec)) return "";
  var tz = timeZone || "UTC";
  var abbr = tzAbbr || Utilities.formatDate(new Date(sec * 1000), tz, "z") || tz;
  return Utilities.formatDate(new Date(sec * 1000), tz, "yyyy-MM-dd HH:mm") + " " + abbr;
}

function formatSlackTsJst_(ts) {
  return formatSlackTs_(ts, "Asia/Tokyo", "JST");
}

function resolveSlackUserNames_(token, records, userNameMap) {
  var missing = {};
  records.forEach(function (r) {
    if (r.userId && /^[UW][A-Z0-9]+$/.test(r.userId) && !userNameMap[r.userId]) {
      missing[r.userId] = true;
    }
    var inlineMatches = (r.text || "").match(/<@([UW][A-Z0-9]+)>/g) || [];
    inlineMatches.forEach(function (tag) {
      var uid = tag.slice(2, -1);
      if (!userNameMap[uid]) missing[uid] = true;
    });
  });

  var toFetch = Object.keys(missing).slice(0, 40);
  for (var i = 0; i < toFetch.length; i++) {
    var uid = toFetch[i];
    try {
      var infoResp = callSlackWebApi_(token, "users.info", { user: uid });
      if (infoResp.data && !infoResp.data.ok && infoResp.data.error === "missing_scope") {
        break;
      }
      if (infoResp.data && infoResp.data.ok && infoResp.data.user) {
        var u = infoResp.data.user;
        var p = u.profile || {};
        userNameMap[uid] = p.display_name || p.real_name || u.real_name || u.name || uid;
      }
    } catch (_) {}
  }

  records.forEach(function (r) {
    if (r.userId && userNameMap[r.userId]) {
      r.sender = userNameMap[r.userId];
    }
    if (r.text) {
      r.text = r.text.replace(/<@([UW][A-Z0-9]+)>/g, function (_m, id) {
        return userNameMap[id] ? "@" + userNameMap[id] : "<@" + id + ">";
      });
    }
    delete r.userId;
    delete r.tsNum;
  });
}

function dedupeSlackRecords_(list) {
  var seen = {};
  var out = [];
  (list || []).forEach(function (r) {
    var k = r.permalink || r.channel + "|" + r.timestamp + "|" + String(r.text || "").slice(0, 60);
    if (!seen[k]) {
      seen[k] = true;
      out.push(r);
    }
  });
  return out;
}

/**
 * @deprecated Fallback for legacy Chrome extension JSON uploaded to Drive
 */
function collectSlackFromDrive_(folderId, todayStr) {
  var fileName = "slack-raw-" + todayStr + ".json";
  var file = findFileInFolderByName_(folderId, fileName, null);
  if (!file) {
    return {
      available: false,
      source: "none",
      note:
        "Unavailable: SLACK_USER_TOKEN is unset and fallback Drive file (" +
        fileName +
        ") was not found."
    };
  }
  var content = file.getBlob().getDataAsString("UTF-8");
  return {
    available: true,
    source: "chrome_extension_drive_fallback",
    collectedAt: file.getLastUpdated().toISOString(),
    payload: JSON.parse(content)
  };
}

function fetchText_(url) {
  var resp = UrlFetchApp.fetch(url, {
    muteHttpExceptions: false,
    followRedirects: true,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; MorningBriefGAS/1.0)" }
  });
  return resp.getContentText("UTF-8");
}

function extractBestItemBody_(it, maxLen) {
  var best = "";
  var children = it.getChildren();
  for (var i = 0; i < children.length; i++) {
    var ch = children[i];
    var nm = ch.getName();
    if (nm === "encoded" || nm === "description" || nm === "content" || nm === "summary") {
      var txt = stripHtml_(ch.getText() || "");
      if (txt.length > best.length) {
        best = txt;
      }
    }
  }
  return best.slice(0, maxLen || 1500);
}

function parseRss2Items_(xmlText, maxDescLen, timeZone) {
  var tz = timeZone || "UTC";
  var doc = XmlService.parse(xmlText);
  var root = doc.getRootElement();
  var channel = root.getChild("channel");
  if (!channel) return [];
  var items = channel.getChildren("item");
  return items.map(function (it) {
    var title = (it.getChildText("title") || "").trim();
    var link = (it.getChildText("link") || "").trim();
    var pubDateStr = (it.getChildText("pubDate") || "").trim();
    var desc = extractBestItemBody_(it, maxDescLen || 1500);
    var d = pubDateStr ? new Date(pubDateStr) : null;
    var validDate = d && !isNaN(d.getTime()) ? d : null;
    var dateLocal = validDate ? Utilities.formatDate(validDate, tz, "yyyy-MM-dd") : "";
    return {
      title: title,
      link: link,
      date: validDate,
      dateJst: dateLocal,
      dateLocal: dateLocal,
      summary: desc
    };
  });
}

function parseRdfItems_(xmlText, maxDescLen, timeZone) {
  var tz = timeZone || "UTC";
  var doc = XmlService.parse(xmlText);
  var root = doc.getRootElement();
  var rssNs = XmlService.getNamespace("http://purl.org/rss/1.0/");
  var dcNs = XmlService.getNamespace("dc", "http://purl.org/dc/elements/1.1/");
  var items = root.getChildren("item", rssNs);
  if (!items || !items.length) {
    items = root.getChildren("item");
  }
  return items.map(function (it) {
    var title = (it.getChildText("title", rssNs) || it.getChildText("title") || "").trim();
    var link = (it.getChildText("link", rssNs) || it.getChildText("link") || "").trim();
    var dcDate = (it.getChildText("date", dcNs) || "").trim();
    var subjects = it.getChildren("subject", dcNs).map(function (s) {
      return s.getText().trim();
    });
    var desc = extractBestItemBody_(it, maxDescLen || 1500);
    var d = dcDate ? new Date(dcDate) : null;
    var validDate = d && !isNaN(d.getTime()) ? d : null;
    var dateLocal = validDate ? Utilities.formatDate(validDate, tz, "yyyy-MM-dd") : "";
    return {
      title: title,
      link: link,
      date: validDate,
      dateJst: dateLocal,
      dateLocal: dateLocal,
      subjects: subjects,
      summary: desc
    };
  });
}

function stripHtml_(html) {
  return (html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function collectDailyWorldTrends_(win, cfg) {
  var trendCfg = (cfg.domains && cfg.domains.dailyWorldTrends) || {};
  if (trendCfg.enabled === false) {
    return { groundedResearch: "", skipped: true };
  }
  var topics = trendCfg.topics || [];
  if (!topics.length) {
    return { groundedResearch: "" };
  }
  var customerSearchHint =
    (cfg.customers && cfg.customers.web && cfg.customers.web.searchHint) || "";
  var lookbackLabel = win.isMonday ? "the past 7 days" : "the past 48-72 hours";
  var tzAbbr = (win && win.tzAbbr) || (cfg && cfg.timeZone) || "UTC";
  var targetLang = (cfg && cfg.language) || "en";
  var out = { groundedResearch: "" };
  try {
    var topicLines = topics.map(function (t, idx) {
      var label = t.label || "Topic";
      var line = idx + 1 + ". " + label + ": " + (t.prompt || "");
      if (
        customerSearchHint &&
        /customer|industry|regulat|顧客|業界|規制/i.test(label) &&
        line.indexOf(customerSearchHint) === -1
      ) {
        line += " (Additional focus: " + customerSearchHint + ")";
      }
      return line;
    });
    var searchPrompt =
      "Today is " +
      win.todayStr +
      " (" +
      tzAbbr +
      "). Search authoritative primary sources for developments over " +
      lookbackLabel +
      " and list verified facts with source URLs concisely by topic. Write your response in language code `" +
      targetLang +
      "`.\n" +
      topicLines.join("\n");
    var url =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(cfg.geminiModel) +
      ":generateContent?key=" +
      encodeURIComponent(cfg.geminiApiKey);
    var resp = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      payload: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: searchPrompt }] }],
        tools: [{ google_search: {} }]
      })
    });
    if (resp.getResponseCode() === 200) {
      var parsed = JSON.parse(resp.getContentText());
      out.groundedResearch = extractGeminiText_(parsed);
    }
  } catch (e) {
    Logger.log("Daily world trend search skipped: " + e.message);
  }
  return out;
}
