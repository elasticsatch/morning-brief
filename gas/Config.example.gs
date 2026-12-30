/**
 * Morning Brief — 外部設定テンプレート（公開用サンプル）
 *
 * 使い方:
 * 1. このファイルを `gas/Config.local.gs` にコピーして自分の環境に合わせて編集します
 *    （`gas/Config.local.gs` は `.gitignore` 対象のため Git にはコミットされません）。
 * 2. Google Apps Script エディタに `Config.local.gs`（または `Config.gs`）として追加します。
 * 3. API キーやトークンなどの秘密情報（GEMINI_API_KEY / SLACK_USER_TOKEN / WEBHOOK_TOKEN）は
 *    このファイルに書かず、必ず GAS の「スクリプト プロパティ」へ登録してください。
 */
var USER_CONFIG = {
  // 基本設定
  general: {
    authorLine: "Your Name  •  Your Team",
    personaDescription: "セキュリティコンサルタント専属の情報収集・ブリーフ作成エンジン",
    timeZone: "Asia/Tokyo",
    frameworkDocId: "", // 正本フレームワーク Google Doc の ID（またはスクリプトプロパティ FRAMEWORK_DOC_ID）
    briefFolderId: "", // 出力先 Google Drive フォルダ ID（またはスクリプトプロパティ BRIEF_FOLDER_ID）
    geminiModel: "gemini-2.5-pro",
    enableEmailDelivery: true,
    emailRecipient: "" // 空欄なら GAS 実行ユーザー自身のメールアドレスへ配信
  },

  // 1. 「今日の予定」（Google カレンダー）
  scheduleToday: {
    enabled: true,
    calendarId: "primary", // 既定カレンダーを使う場合は "primary"、特定カレンダーならその ID
    excludeDeclined: true
  },

  // 2. 「チーム」のソース（Email・Slack）
  team: {
    slack: {
      channels: ["team-general", "team-announcements"]
    },
    gmail: {
      queries: [
        {
          bucket: "G1",
          q: 'newer_than:3d -from:notifications@github.com -filename:ics -subject:"Invitation:" -subject:"Accepted:" -subject:"Updated invitation:" -subject:"Morning Brief 20"',
          max: 50
        },
        {
          bucket: "G1_DOCUSIGN",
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

  // 3. 「プロダクト」のソース（Slack・録画トランスクリプト・Email・Web サイト）
  product: {
    slack: {
      releaseChannels: ["product-releases"],
      securityUpdateChannels: ["intel-security-updates"],
      intelReleaseChannels: ["intel-releases"],
      projectChannels: ["project-alpha"]
    },
    eah: {
      enabled: true,
      label: "All Hands 録画",
      gmailQuery: 'subject:"[RECORDING]" newer_than:14d -from:notifications@github.com'
    },
    gmail: {
      queries: [
        {
          bucket: "G2_FORUMS",
          q: '(category:forums OR label:leadership OR label:must-read OR from:release-team) newer_than:4d -from:notifications@github.com -subject:"Morning Brief 20"',
          max: 40
        }
      ]
    },
    web: {
      // プロダクト公式リリースノートや開発ブログの RSS/RDF（任意）
      feeds: []
    },
    promptNote:
      "現行版・次期版の公式リリース・アドバイザリ変更点を [GA] [不具合] [脆弱性] [破壊的変更] [Preview] のタグで要約すること。"
  },

  // 4. 「Web 更新」のソース（RSS / RDF）
  webUpdates: {
    feeds: [
      {
        id: "security_labs",
        label: "Elastic Security Labs",
        url: "https://www.elastic.co/security-labs/rss/feed.xml",
        type: "rss2",
        maxDescLen: 2200,
        filterRule: "新着全件を約 2 行で要約"
      },
      {
        id: "piyolog",
        label: "piyolog",
        url: "https://piyolog.hatenadiary.jp/rss",
        type: "rss2",
        maxDescLen: 2200,
        dateFromUrlRegex: "/entry/(\\d{4})/(\\d{2})/(\\d{2})/",
        filterRule: "新着全件を約 2 行で要約"
      },
      {
        id: "maruyama",
        label: "丸山ブログ",
        url: "https://maruyama-mitsuhiko2.cocolog-nifty.com/blog/index.rdf",
        type: "rdf",
        maxDescLen: 2200,
        dateFromTitleRegex: "\\((\\d{4})\\.(\\d{2})\\.(\\d{2})\\)\\s*$",
        filterRule:
          "政府・公的機関の制度／ガイダンス、AI 安全性、暗号／PQC 標準に該当する記事のみ約 2 行で要約"
      }
    ]
  },

  // 5. 「顧客」のソース（顧客 Slack チャネル・顧客 Email・Web サイト）
  customers: {
    slack: {
      wildcardPrefix: "cust-", // 参加中の #cust-* チャネルを自動検出
      extraChannels: [] // 自動検出を補完したい顧客チャネル名（# なし）
    },
    gmail: {
      // これらのドメインが 1 通でも含まれるスレッドは自動既読・アーカイブから保護
      protectedDomains: [
        "example-customer.com",
        "cyber.go.jp",
        "cas.go.jp",
        "cao.go.jp",
        "ipa.go.jp",
        "digital.go.jp",
        "meti.go.jp"
      ],
      queries: [
        {
          bucket: "G3_ACTION",
          q: '(label:action-required OR is:starred OR (in:inbox newer_than:14d -category:promotions -category:social -category:forums)) -from:notifications@github.com -subject:"Morning Brief 20"',
          max: 35
        }
      ]
    },
    web: {
      // 担当顧客・業界ニュースの RSS/RDF（任意）
      feeds: [],
      // 日次 Google Search Grounding の「顧客業界・規制」トピックへ渡す補足キーワード
      searchHint: "担当顧客および関連業界の主要動向"
    }
  },

  // 6. 「領域別」のソース（Slack・外部 RSS/RDF・日次 Web 検索補完）
  domains: {
    priorityOrder: [
      "製品",
      "方向性",
      "脅威",
      "AI・LLM",
      "競合・市場",
      "顧客業界・規制",
      "価格・ライセンス"
    ],
    slack: {
      wildcardPrefix: "intel-",
      channels: ["security-news"]
    },
    feeds: [
      {
        id: "cisa_advisories",
        domain: "脅威・規制",
        label: "CISA Advisories & KEV",
        url: "https://www.cisa.gov/cybersecurity-advisories/all.xml",
        type: "rss2"
      },
      {
        id: "jpcert",
        domain: "脅威・規制",
        label: "JPCERT/CC",
        url: "https://www.jpcert.or.jp/rss/jpcert.rdf",
        type: "rdf"
      },
      {
        id: "ipa_alert",
        domain: "脅威・規制",
        label: "IPA 重要なセキュリティ情報",
        url: "https://www.ipa.go.jp/security/rss/alert.rdf",
        type: "rdf"
      },
      {
        id: "the_hacker_news",
        domain: "脅威・AI",
        label: "The Hacker News",
        url: "https://feeds.feedburner.com/TheHackersNews",
        type: "rss2"
      },
      {
        id: "bleeping_computer",
        domain: "脅威・AI",
        label: "BleepingComputer",
        url: "https://www.bleepingcomputer.com/feed/",
        type: "rss2"
      },
      {
        id: "google_cloud_sec",
        domain: "競合・市場",
        label: "Google Cloud Security",
        url: "https://cloudblog.withgoogle.com/products/identity-security/rss/",
        type: "rss2"
      },
      {
        id: "microsoft_sec",
        domain: "競合・脅威・AI",
        label: "Microsoft Security Blog",
        url: "https://www.microsoft.com/en-us/security/blog/feed/",
        type: "rss2"
      },
      {
        id: "crowdstrike_blog",
        domain: "競合・市場",
        label: "CrowdStrike Blog",
        url: "https://www.crowdstrike.com/en-us/blog/feed/",
        type: "rss2"
      }
    ],
    dailyWorldTrends: {
      enabled: true,
      topics: [
        {
          label: "脅威トレンド",
          prompt:
            "世界および国内で顕在化している攻撃キャンペーン、ゼロデイ実悪用、SaaS／サプライチェーン侵害の潮流"
        },
        {
          label: "AI・LLM セキュリティ",
          prompt:
            "AI エージェント悪用・防御、LLM／AI 開発基盤のセキュリティ事案や主要モデルの変更"
        },
        {
          label: "競合・市場（SIEM／XDR）",
          prompt:
            "Google SecOps、Splunk／Cisco、Microsoft Sentinel／Defender、CrowdStrike の主要な新機能や発表"
        },
        {
          label: "顧客業界・規制",
          prompt:
            "国家サイバー統括室（NCO）、IPA、デジタル庁、経産省、総務省、金融庁、米 CISA／豪 ASD の主要発表"
        }
      ]
    }
  },

  // Slack 詳細設定（任意）
  slackAdvanced: {
    allowPrivateChannels: true,
    workspaceId: "",
    preseededChannelIds: {}
  }
};
