/**
 * Morning Brief — Externalized Configuration Template (Public Sample)
 *
 * How to use:
 * 1. Copy this file to `gas/Config.local.gs` (gitignored) and tailor it to your team,
 *    customers, feeds, language, and timezone.
 * 2. Add it to your personal Google Apps Script project as `Config.gs`.
 * 3. Never put secrets (GEMINI_API_KEY, SLACK_USER_TOKEN, WEBHOOK_TOKEN) in this file —
 *    store all secrets exclusively in Apps Script > Project Settings > Script Properties.
 */
var USER_CONFIG = {
  // General & Localization
  general: {
    language: "en", // Built-in presets: "en", "ja". Any BCP 47 code (e.g., "fr", "de", "ko", "es") is supported.
    labels: {}, // Optional: override section headers / UI labels for custom languages
    authorLine: "Your Name  •  Security Consulting",
    personaDescription:
      "Personal daily Morning Brief summarization engine for security and engineering professionals",
    timeZone: "America/Los_Angeles", // Any IANA timezone (e.g., "UTC", "Asia/Tokyo", "Europe/London")
    frameworkDocId: "", // Optional: Google Doc ID with custom brief guidelines (leave empty to use built-in defaults)
    briefFolderId: "", // Required: target Google Drive folder ID (or set BRIEF_FOLDER_ID in Script Properties)
    geminiModel: "gemini-2.5-pro",
    enableEmailDelivery: true,
    emailRecipient: "" // Leave empty to send to the GAS executing user's own email address
  },

  // 1. Today's Schedule (Google Calendar)
  scheduleToday: {
    enabled: true,
    calendarId: "primary", // "primary" for your default calendar, or a specific calendar ID
    excludeDeclined: true
  },

  // 2. Team sources (Email & Slack)
  team: {
    slack: {
      channels: ["team-general", "team-announcements"]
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

  // 3. Product sources (Slack, All-Hands Recordings, Email, Web)
  product: {
    slack: {
      channels: [
        "product-releases",
        "intel-security-updates",
        "intel-releases",
        "project-roadmap"
      ]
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

  // 4. Web Updates sources (RSS / RDF)
  webUpdates: {
    feeds: [
      {
        id: "security_labs",
        label: "Elastic Security Labs",
        url: "https://www.elastic.co/security-labs/rss/feed.xml",
        type: "rss2",
        maxDescLen: 2200,
        filterRule: "Include all new posts with a concise ~2-line summary."
      },
      {
        id: "cisa_kev",
        label: "CISA KEV (Known Exploited Vulnerabilities)",
        url: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
        fallbackUrls: [
          "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json"
        ],
        type: "cisa_kev_json",
        maxDescLen: 2200,
        filterRule: "Include newly added KEV vulnerabilities with a concise ~2-line summary."
      }
    ]
  },

  // 5. Customer sources (Private/Public Customer Slack Channels, Email, Web)
  customers: {
    slack: {
      wildcardPrefix: "cust-", // Auto-discovers joined #cust-* channels (including private channels)
      extraChannels: [] // Optional explicit customer channel names without '#'
    },
    gmail: {
      // Threads involving any of these domains are strictly protected from auto-archiving
      protectedDomains: ["example-customer.com", "gov", "go.jp"],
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
      searchHint: "Key developments across assigned customer industries"
    }
  },

  // 6. Domain & Industry Trends sources (Slack, External RSS/RDF, Daily Web Grounding)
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
      channels: ["security-news"]
    },
    feeds: [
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

  // Optional Slack advanced settings
  slackAdvanced: {
    allowPrivateChannels: true,
    workspaceId: "",
    preseededChannelIds: {}
  }
};
