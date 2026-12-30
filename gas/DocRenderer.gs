/**
 * Morning Brief — Google Docs Renderer (Elastic Internal Template via Docs REST API)
 */

var BRAND_COLORS = {
  DEVELOPER_BLUE: "#101C3F",
  MIDNIGHT_BLUE: "#153385",
  ELASTIC_BLUE: "#0B64DD",
  DARK_BLUE: "#0A52B3",
  LIGHT_BLUE: "#1893FF",
  TEAL: "#02BCB7",
  DARK_TEAL: "#128D91",
  DARK_POPPY: "#E55940",
  GOLD_BAR: "#FFAD18",
  GOLD_TEXT: "#8A5300",
  DARK_INK: "#1C1E23",
  INK: "#343741",
  MUTED: "#69707D",
  DARK_GRAY: "#ABB4C4",
  BORDER: "#DCE2EA",
  BG_LIGHT: "#F5F7FA",
  BG_BLUE_TINT: "#E8F1FD",
  BG_TEAL_TINT: "#ECFBF9",
  BG_GOLD_TINT: "#FFF6D6",
  MASTHEAD_SUB: "#DCEBFC",
  WHITE: "#FFFFFF"
};

var LINK_ICON = "\u00A0↗";

// Masthead PNG assets stored in the Morning Brief Google Drive folder
var MASTHEAD_ASSETS = {
  LOGO_FILE_ID: "1virplGTMi6JVPb76GT5cQbs0aRSyk6D1",
  LOGO_FILE_NAME: "asset-elastic-logo-white-on-blue.png",
  PATTERN_FILE_ID: "15jBDhWQTIYbq9Y4xDFwqqMQZF-az2Ck-",
  PATTERN_FILE_NAME: "asset-elastic-masthead-pattern.png"
};

function loadMastheadAssetBlob_(fileId, fileName) {
  try {
    return DriveApp.getFileById(fileId).getBlob().setName(fileName);
  } catch (_) {
    var cfg = getConfig_();
    var f = findFileInFolderByName_(cfg.briefFolderId, fileName, null);
    if (!f) {
      throw new Error("Masthead asset not found in Drive: " + fileName);
    }
    return f.getBlob().setName(fileName);
  }
}

/**
 * GAS DocumentApp の末尾 ListItem/Table クリア例外を回避する安全な初期化
 */
function resetDocBodyWithEyebrow_(body, eyebrowText) {
  var fresh = body.appendParagraph(eyebrowText);
  fresh.setHeading(DocumentApp.ParagraphHeading.NORMAL);
  while (body.getNumChildren() > 1) {
    body.removeChild(body.getChild(0));
  }
  return fresh;
}

/**
 * 出力 Google Docs ("Morning Brief YYYY-MM-DD") のレンダリング
 * (Elastic Internal テンプレート準拠: マストヘッド + 余白を取った平文見出し + グレー表)
 */
function renderBriefGoogleDoc_(
  folderId,
  existingFile,
  docTitle,
  win,
  brief,
  archiveSummary,
  slackMsgCount,
  cfg
) {
  var docId;
  var docUrl;
  if (existingFile) {
    docId = existingFile.getId();
    docUrl = existingFile.getUrl();
  } else {
    var created = DocumentApp.create(docTitle);
    created.saveAndClose();
    docId = created.getId();
    var file = DriveApp.getFileById(docId);
    DriveApp.getFolderById(folderId).addFile(file);
    DriveApp.getRootFolder().removeFile(file);
    docUrl = file.getUrl();
  }

  renderBriefViaDocsRestApi_(docId, docTitle, win, brief, archiveSummary, slackMsgCount, cfg);
  insertMastheadImagesViaDocApp_(docId);
  return docUrl;
}



function hexToDocsColor_(hex) {
  var h = String(hex || "#000000").replace(/^#/, "");
  return {
    color: {
      rgbColor: {
        red: parseInt(h.substring(0, 2), 16) / 255,
        green: parseInt(h.substring(2, 4), 16) / 255,
        blue: parseInt(h.substring(4, 6), 16) / 255
      }
    }
  };
}

function docsApiGet_(docId) {
  if (typeof Docs !== "undefined" && Docs.Documents) {
    return Docs.Documents.get(docId);
  }
  var resp = UrlFetchApp.fetch("https://docs.googleapis.com/v1/documents/" + docId, {
    method: "get",
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }
  });
  return JSON.parse(resp.getContentText());
}

function docsApiBatchUpdate_(docId, requests) {
  if (!requests || !requests.length) return {};
  if (typeof Docs !== "undefined" && Docs.Documents) {
    return Docs.Documents.batchUpdate({ requests: requests }, docId);
  }
  var resp = UrlFetchApp.fetch(
    "https://docs.googleapis.com/v1/documents/" + docId + ":batchUpdate",
    {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ requests: requests })
    }
  );
  return JSON.parse(resp.getContentText());
}


function insertMastheadImagesViaDocApp_(docId) {
  var doc = DocumentApp.openById(docId);
  var body = doc.getBody();
  var mastheadTable = null;
  for (var i = 0; i < body.getNumChildren(); i++) {
    var ch = body.getChild(i);
    if (ch.getType() === DocumentApp.ElementType.TABLE) {
      mastheadTable = ch.asTable();
      break;
    }
  }
  if (!mastheadTable || mastheadTable.getNumRows() < 1) {
    doc.saveAndClose();
    return;
  }
  var row0 = mastheadTable.getRow(0);
  if (row0.getNumCells() >= 2) {
    var logoBlob = loadMastheadAssetBlob_(MASTHEAD_ASSETS.LOGO_FILE_ID, MASTHEAD_ASSETS.LOGO_FILE_NAME);
    var pLogo = row0.getCell(0).getChild(0).asParagraph();
    var imgLogo = pLogo.insertInlineImage(0, logoBlob);
    // 100px x 35px @ 96 DPI = 75.0pt x 26.25pt (exact 2.857:1 aspect ratio)
    imgLogo.setWidth(100);
    imgLogo.setHeight(35);

    var patBlob = loadMastheadAssetBlob_(MASTHEAD_ASSETS.PATTERN_FILE_ID, MASTHEAD_ASSETS.PATTERN_FILE_NAME);
    var pPat = row0.getCell(1).getChild(0).asParagraph();
    var imgPat = pPat.insertInlineImage(0, patBlob);
    // 226px x 255px @ 96 DPI = 169.5pt x 191.25pt (exact 368:416 aspect ratio)
    imgPat.setWidth(226);
    imgPat.setHeight(255);
  }
  doc.saveAndClose();
}


function renderBriefViaDocsRestApi_(docId, docTitle, win, brief, archiveSummary, slackMsgCount, cfg) {
  var C = BRAND_COLORS;
  var PAGE_W = 612.0;
  var MARGIN_X = 57.6;

  var doc0 = docsApiGet_(docId);
  var initReqs = [];

  var existingHeaders = doc0.headers || {};
  Object.keys(existingHeaders).forEach(function (hid) {
    initReqs.push({ deleteHeader: { headerId: hid } });
  });
  var existingFooters = doc0.footers || {};
  Object.keys(existingFooters).forEach(function (fid) {
    initReqs.push({ deleteFooter: { footerId: fid } });
  });

  var bodyContent = doc0.body.content;
  var endIdx = bodyContent[bodyContent.length - 1].endIndex;
  if (endIdx > 2) {
    initReqs.push({ deleteContentRange: { range: { startIndex: 1, endIndex: endIdx - 1 } } });
  }

  var noRule = {
    color: hexToDocsColor_(C.WHITE),
    width: { magnitude: 0, unit: "PT" },
    padding: { magnitude: 0, unit: "PT" },
    dashStyle: "SOLID"
  };

  initReqs.push(
    { deleteParagraphBullets: { range: { startIndex: 1, endIndex: 2 } } },
    {
      updateParagraphStyle: {
        range: { startIndex: 1, endIndex: 2 },
        paragraphStyle: {
          namedStyleType: "NORMAL_TEXT",
          indentStart: { magnitude: 0, unit: "PT" },
          indentFirstLine: { magnitude: 0, unit: "PT" },
          indentEnd: { magnitude: 0, unit: "PT" },
          spaceAbove: { magnitude: 0, unit: "PT" },
          spaceBelow: { magnitude: 0, unit: "PT" },
          lineSpacing: 50,
          shading: { backgroundColor: {} },
          borderBottom: noRule
        },
        fields:
          "namedStyleType,indentStart,indentFirstLine,indentEnd,spaceAbove,spaceBelow,lineSpacing,shading,borderBottom"
      }
    },
    {
      updateDocumentStyle: {
        documentStyle: {
          pageSize: {
            width: { magnitude: PAGE_W, unit: "PT" },
            height: { magnitude: 792, unit: "PT" }
          },
          marginTop: { magnitude: 0, unit: "PT" },
          marginBottom: { magnitude: 42, unit: "PT" },
          marginLeft: { magnitude: 0, unit: "PT" },
          marginRight: { magnitude: 0, unit: "PT" },
          marginHeader: { magnitude: 24, unit: "PT" },
          marginFooter: { magnitude: 24, unit: "PT" },
          useFirstPageHeaderFooter: true
        },
        fields:
          "pageSize,marginTop,marginBottom,marginLeft,marginRight,marginHeader,marginFooter,useFirstPageHeaderFooter"
      }
    }
  );
  docsApiBatchUpdate_(docId, initReqs);

  // Page 2+ Default Header
  var hResp = docsApiBatchUpdate_(docId, [{ createHeader: { type: "DEFAULT" } }]);
  if (hResp && hResp.replies && hResp.replies[0] && hResp.replies[0].createHeader) {
    var hdrId = hResp.replies[0].createHeader.headerId;
    docsApiBatchUpdate_(docId, [
      { insertText: { location: { segmentId: hdrId, index: 0 }, text: docTitle } },
      {
        updateParagraphStyle: {
          range: { segmentId: hdrId, startIndex: 0, endIndex: docTitle.length + 1 },
          paragraphStyle: {
            alignment: "END",
            indentStart: { magnitude: MARGIN_X, unit: "PT" },
            indentEnd: { magnitude: MARGIN_X, unit: "PT" },
            spaceAbove: { magnitude: 0, unit: "PT" },
            spaceBelow: { magnitude: 10, unit: "PT" },
            lineSpacing: 100
          },
          fields: "alignment,indentStart,indentEnd,spaceAbove,spaceBelow,lineSpacing"
        }
      },
      {
        updateTextStyle: {
          range: { segmentId: hdrId, startIndex: 0, endIndex: docTitle.length },
          textStyle: {
            weightedFontFamily: { fontFamily: "Inter", weight: 400 },
            fontSize: { magnitude: 8, unit: "PT" },
            foregroundColor: hexToDocsColor_(C.DARK_GRAY)
          },
          fields: "weightedFontFamily,fontSize,foregroundColor"
        }
      }
    ]);
  }

  var paraQueue = [];

  function queuePara(runs, opts) {
    opts = opts || {};
    paraQueue.push({
      runs: runs,
      namedStyle: opts.namedStyle || "NORMAL_TEXT",
      before: opts.before !== undefined ? opts.before : 0,
      after: opts.after !== undefined ? opts.after : 8,
      ls: opts.ls || 150,
      isBullet: Boolean(opts.isBullet),
      keepNext: Boolean(opts.keepNext)
    });
  }

  function buildTextStyleReqs(startPos, runs) {
    var reqs = [];
    var pos = startPos;
    runs.forEach(function (pair) {
      var txt = pair[0] || "";
      var st = pair[1] || {};
      var ln = txt.length;
      if (ln > 0) {
        var weight = st.weight || (st.bold ? 600 : 400);
        var ts = {
          weightedFontFamily: { fontFamily: st.font || "Inter", weight: weight },
          fontSize: { magnitude: st.size || 10, unit: "PT" },
          bold: Boolean(st.bold),
          foregroundColor: hexToDocsColor_(st.color || C.INK),
          underline: false
        };
        var tf = ["weightedFontFamily", "fontSize", "bold", "foregroundColor", "underline"];
        if (st.url && /^https?:\/\//i.test(st.url)) {
          ts.link = { url: st.url };
          tf.push("link");
        }
        reqs.push({
          updateTextStyle: {
            range: { startIndex: pos, endIndex: pos + ln },
            textStyle: ts,
            fields: tf.join(",")
          }
        });
        if (ts.link) {
          reqs.push({
            updateTextStyle: {
              range: { startIndex: pos, endIndex: pos + ln },
              textStyle: {
                foregroundColor: hexToDocsColor_(st.color || C.ELASTIC_BLUE),
                bold: true,
                underline: false
              },
              fields: "foregroundColor,bold,underline"
            }
          });
        }
      }
      pos += ln;
    });
    return reqs;
  }

  function flushParas() {
    if (!paraQueue.length) return;
    var d = docsApiGet_(docId);
    var bc = d.body.content;
    var at = bc[bc.length - 1].endIndex - 1;
    var combined = "";
    var meta = [];
    var cursor = at;

    paraQueue.forEach(function (item) {
      var pStart = cursor;
      var lineStr = item.runs
        .map(function (r) {
          return r[0] || "";
        })
        .join("");
      combined += lineStr + "\n";
      cursor += lineStr.length + 1;
      meta.push({ pStart: pStart, pEnd: cursor, item: item });
    });
    paraQueue = [];

    var reqs = [{ insertText: { location: { index: at }, text: combined } }];

    meta.forEach(function (m) {
      reqs.push({
        updateParagraphStyle: {
          range: { startIndex: m.pStart, endIndex: m.pEnd },
          paragraphStyle: {
            namedStyleType: m.item.namedStyle,
            lineSpacing: m.item.ls,
            spacingMode: "NEVER_COLLAPSE",
            spaceAbove: { magnitude: m.item.before, unit: "PT" },
            spaceBelow: { magnitude: m.item.after, unit: "PT" },
            indentStart: { magnitude: MARGIN_X, unit: "PT" },
            indentFirstLine: { magnitude: MARGIN_X, unit: "PT" },
            indentEnd: { magnitude: MARGIN_X, unit: "PT" },
            keepWithNext: m.item.keepNext,
            borderBottom: noRule
          },
          fields:
            "namedStyleType,lineSpacing,spacingMode,spaceAbove,spaceBelow,indentStart,indentFirstLine,indentEnd,keepWithNext,borderBottom"
        }
      });
    });

    var i = 0;
    while (i < meta.length) {
      if (meta[i].item.isBullet) {
        var b0 = meta[i].pStart;
        var j = i;
        while (j + 1 < meta.length && meta[j + 1].item.isBullet) j++;
        var b1 = meta[j].pEnd;
        reqs.push(
          {
            createParagraphBullets: {
              range: { startIndex: b0, endIndex: b1 },
              bulletPreset: "BULLET_DISC_CIRCLE_SQUARE"
            }
          },
          {
            updateParagraphStyle: {
              range: { startIndex: b0, endIndex: b1 },
              paragraphStyle: {
                indentFirstLine: { magnitude: MARGIN_X, unit: "PT" },
                indentStart: { magnitude: 72.0, unit: "PT" },
                indentEnd: { magnitude: MARGIN_X, unit: "PT" },
                spacingMode: "NEVER_COLLAPSE"
              },
              fields: "indentFirstLine,indentStart,indentEnd,spacingMode"
            }
          }
        );
        i = j + 1;
      } else {
        i++;
      }
    }

    meta.forEach(function (m) {
      reqs = reqs.concat(buildTextStyleReqs(m.pStart, m.item.runs));
    });
    docsApiBatchUpdate_(docId, reqs);
  }

  function makeItemRuns(spec) {
    var runs = [];
    if (spec.dateBadge) {
      runs.push([
        spec.dateBadge,
        { font: "Geist Mono", size: 9, weight: 500, bold: false, color: C.MUTED }
      ]);
    }
    if (spec.tagBadge) {
      runs.push([
        normalizeTextForLocale_(spec.tagBadge, cfg) + " ",
        { font: "Inter", size: 9.5, bold: true, color: C.DARK_INK }
      ]);
    }
    if (spec.lead) {
      runs.push([
        spec.rawLead ? spec.lead : normalizeTextForLocale_(spec.lead, cfg),
        { font: "Inter", size: 10, bold: true, color: C.DARK_INK }
      ]);
    }
    if (spec.sep) {
      runs.push([spec.sep, { font: "Inter", size: 10, bold: false, color: C.INK }]);
    }
    if (spec.text) {
      runs.push([
        normalizeTextForLocale_(spec.text, cfg),
        { font: "Inter", size: 10, bold: false, color: C.INK }
      ]);
    }
    if (spec.url && /^https?:\/\//i.test(spec.url)) {
      runs.push(["\u00A0", { font: "Inter", size: 10, bold: false, color: C.INK }]);
      runs.push([
        "↗",
        { font: "Inter", size: 10.5, bold: true, color: C.ELASTIC_BLUE, url: spec.url }
      ]);
    }
    if (!runs.length) runs.push([" ", { font: "Inter", size: 10, color: C.INK }]);
    return runs;
  }

  function makeWebArticleRuns(it) {
    var runs = [];
    if (it.date) {
      runs.push([
        "[" + it.date + "] ",
        { font: "Geist Mono", size: 9, weight: 500, bold: false, color: C.MUTED }
      ]);
    }
    var titleText = normalizeTextForLocale_(it.title || "", cfg);
    runs.push([titleText, { font: "Inter", size: 10, bold: true, color: C.DARK_INK }]);
    if (it.url && /^https?:\/\//i.test(it.url)) {
      runs.push(["\u00A0", { font: "Inter", size: 10, bold: false, color: C.INK }]);
      runs.push([
        "↗",
        { font: "Inter", size: 10.5, bold: true, color: C.ELASTIC_BLUE, url: it.url }
      ]);
    }
    if (it.summary) {
      runs.push([
        "\u000B" + normalizeTextForLocale_(it.summary, cfg),
        { font: "Inter", size: 9.5, bold: false, color: C.INK }
      ]);
    }
    return runs;
  }

  function findLastTable() {
    var d2 = docsApiGet_(docId);
    var tables = d2.body.content.filter(function (el) {
      return Boolean(el.table);
    });
    return tables[tables.length - 1];
  }

  function appendMasthead(titleStr, dateAuthorLine, scopeLine) {
    flushParas();
    var d = docsApiGet_(docId);
    var at = d.body.content[d.body.content.length - 1].endIndex - 1;
    docsApiBatchUpdate_(docId, [
      { insertTable: { rows: 1, columns: 2, location: { index: at } } }
    ]);

    var tEl = findLastTable();
    if (tEl.startIndex === 2) {
      docsApiBatchUpdate_(docId, [
        {
          updateTextStyle: {
            range: { startIndex: 1, endIndex: 2 },
            textStyle: { fontSize: { magnitude: 1, unit: "PT" } },
            fields: "fontSize"
          }
        }
      ]);
      tEl = findLastTable();
    }

    var tStart = tEl.startIndex;
    var tbl = tEl.table;
    var rightW = 169.5;
    var leftW = PAGE_W - rightW;
    var seamB = {
      color: hexToDocsColor_(C.ELASTIC_BLUE),
      width: { magnitude: 1, unit: "PT" },
      dashStyle: "SOLID"
    };
    var noB = {
      color: hexToDocsColor_(C.ELASTIC_BLUE),
      width: { magnitude: 0, unit: "PT" },
      dashStyle: "SOLID"
    };

    var reqs = [
      {
        updateTableColumnProperties: {
          tableStartLocation: { index: tStart },
          columnIndices: [0],
          tableColumnProperties: {
            widthType: "FIXED_WIDTH",
            width: { magnitude: leftW, unit: "PT" }
          },
          fields: "widthType,width"
        }
      },
      {
        updateTableColumnProperties: {
          tableStartLocation: { index: tStart },
          columnIndices: [1],
          tableColumnProperties: {
            widthType: "FIXED_WIDTH",
            width: { magnitude: rightW, unit: "PT" }
          },
          fields: "widthType,width"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 0,
              columnIndex: 0
            },
            rowSpan: 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.ELASTIC_BLUE),
            paddingTop: { magnitude: 18, unit: "PT" },
            paddingBottom: { magnitude: 18, unit: "PT" },
            paddingLeft: { magnitude: MARGIN_X, unit: "PT" },
            paddingRight: { magnitude: 12, unit: "PT" },
            contentAlignment: "MIDDLE",
            borderTop: seamB,
            borderBottom: seamB,
            borderLeft: noB,
            borderRight: seamB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 0,
              columnIndex: 1
            },
            rowSpan: 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.ELASTIC_BLUE),
            paddingTop: { magnitude: 0, unit: "PT" },
            paddingBottom: { magnitude: 0, unit: "PT" },
            paddingLeft: { magnitude: 0, unit: "PT" },
            paddingRight: { magnitude: 0, unit: "PT" },
            contentAlignment: "TOP",
            borderTop: seamB,
            borderBottom: seamB,
            borderLeft: seamB,
            borderRight: noB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      }
    ];

    var c1Idx = tbl.tableRows[0].tableCells[1].content[0].paragraph.elements[0].startIndex;
    reqs.push(
      {
        updateParagraphStyle: {
          range: { startIndex: c1Idx, endIndex: c1Idx + 1 },
          paragraphStyle: {
            lineSpacing: 50,
            spaceAbove: { magnitude: 0, unit: "PT" },
            spaceBelow: { magnitude: 0, unit: "PT" }
          },
          fields: "lineSpacing,spaceAbove,spaceBelow"
        }
      },
      {
        updateTextStyle: {
          range: { startIndex: c1Idx, endIndex: c1Idx + 1 },
          textStyle: { fontSize: { magnitude: 1, unit: "PT" } },
          fields: "fontSize"
        }
      }
    );

    var c0Idx = tbl.tableRows[0].tableCells[0].content[0].paragraph.elements[0].startIndex;
    var textBlock = "\n" + titleStr + "\n" + dateAuthorLine + "\n" + scopeLine;
    reqs.push({ insertText: { location: { index: c0Idx }, text: textBlock } });

    var p0Start = c0Idx;
    var p1Start = p0Start + 1;
    var p2Start = p1Start + titleStr.length + 1;
    var p3Start = p2Start + dateAuthorLine.length + 1;
    var p3End = p3Start + scopeLine.length + 1;

    var pSpecs = [
      { s: p0Start, e: p1Start, nst: "NORMAL_TEXT", sb: 0, sa: 16, ls: 100 },
      { s: p1Start, e: p2Start, nst: "TITLE", sb: 0, sa: 8, ls: 115 },
      { s: p2Start, e: p3Start, nst: "NORMAL_TEXT", sb: 0, sa: 3, ls: 130 },
      { s: p3Start, e: p3End, nst: "NORMAL_TEXT", sb: 0, sa: 0, ls: 130 }
    ];
    pSpecs.forEach(function (sp) {
      reqs.push({
        updateParagraphStyle: {
          range: { startIndex: sp.s, endIndex: sp.e },
          paragraphStyle: {
            namedStyleType: sp.nst,
            lineSpacing: sp.ls,
            spacingMode: "NEVER_COLLAPSE",
            spaceAbove: { magnitude: sp.sb, unit: "PT" },
            spaceBelow: { magnitude: sp.sa, unit: "PT" }
          },
          fields: "namedStyleType,lineSpacing,spacingMode,spaceAbove,spaceBelow"
        }
      });
    });

    reqs = reqs.concat(
      buildTextStyleReqs(p1Start, [
        [titleStr, { font: "Geist", size: 24, weight: 700, bold: true, color: C.WHITE }]
      ]),
      buildTextStyleReqs(p2Start, [
        [dateAuthorLine, { font: "Inter", size: 10, weight: 500, bold: false, color: C.WHITE }]
      ]),
      buildTextStyleReqs(p3Start, [
        [scopeLine, { font: "Inter", size: 8.5, weight: 400, bold: false, color: C.MASTHEAD_SUB }]
      ])
    );

    docsApiBatchUpdate_(docId, reqs);
  }

  // Elastic Internal Caution strip — reserved strictly for genuine source fetch failures
  function appendCautionCallout(lines) {
    flushParas();
    var d = docsApiGet_(docId);
    var at = d.body.content[d.body.content.length - 1].endIndex - 1;
    docsApiBatchUpdate_(docId, [
      { insertTable: { rows: 1, columns: 1, location: { index: at } } }
    ]);
    var tEl = findLastTable();
    var tStart = tEl.startIndex;
    var cIdx = tEl.table.tableRows[0].tableCells[0].content[0].paragraph.elements[0].startIndex;
    var noB = {
      color: hexToDocsColor_(C.BG_GOLD_TINT),
      width: { magnitude: 0, unit: "PT" },
      dashStyle: "SOLID"
    };

    var reqs = [
      {
        updateTableColumnProperties: {
          tableStartLocation: { index: tStart },
          columnIndices: [0],
          tableColumnProperties: {
            widthType: "FIXED_WIDTH",
            width: { magnitude: PAGE_W, unit: "PT" }
          },
          fields: "widthType,width"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 0,
              columnIndex: 0
            },
            rowSpan: 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.BG_GOLD_TINT),
            paddingTop: { magnitude: 9, unit: "PT" },
            paddingBottom: { magnitude: 9, unit: "PT" },
            paddingLeft: { magnitude: MARGIN_X, unit: "PT" },
            paddingRight: { magnitude: MARGIN_X, unit: "PT" },
            borderLeft: noB,
            borderTop: noB,
            borderRight: noB,
            borderBottom: noB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,borderLeft,borderTop,borderRight,borderBottom"
        }
      }
    ];

    var combined = "Please Note: " + lines.join(" / ");
    reqs.push(
      { insertText: { location: { index: cIdx }, text: combined } },
      {
        updateParagraphStyle: {
          range: { startIndex: cIdx, endIndex: cIdx + combined.length + 1 },
          paragraphStyle: {
            lineSpacing: 140,
            spacingMode: "NEVER_COLLAPSE",
            spaceAbove: { magnitude: 0, unit: "PT" },
            spaceBelow: { magnitude: 0, unit: "PT" }
          },
          fields: "lineSpacing,spacingMode,spaceAbove,spaceBelow"
        }
      }
    );
    reqs = reqs.concat(
      buildTextStyleReqs(cIdx, [
        ["Please Note: ", { font: "Inter", size: 9.5, bold: true, color: C.GOLD_TEXT }],
        [lines.join(" / "), { font: "Inter", size: 9.5, bold: false, color: C.GOLD_TEXT }]
      ])
    );
    docsApiBatchUpdate_(docId, reqs);
  }

  function appendFullBleedTable(h1, h2, innerCol1W, rows) {
    flushParas();
    var numRows = rows.length + 1;
    var d = docsApiGet_(docId);
    var at = d.body.content[d.body.content.length - 1].endIndex - 1;
    docsApiBatchUpdate_(docId, [
      { insertTable: { rows: numRows, columns: 2, location: { index: at } } }
    ]);
    var tEl = findLastTable();
    var tStart = tEl.startIndex;
    var tbl = tEl.table;

    var col0W = MARGIN_X + innerCol1W + 10.0;
    var col1W = PAGE_W - col0W;
    var noB = {
      color: hexToDocsColor_(C.WHITE),
      width: { magnitude: 0, unit: "PT" },
      dashStyle: "SOLID"
    };
    var seamGray = {
      color: hexToDocsColor_(C.BG_LIGHT),
      width: { magnitude: 1, unit: "PT" },
      dashStyle: "SOLID"
    };
    var rowDiv = {
      color: hexToDocsColor_(C.WHITE),
      width: { magnitude: 2, unit: "PT" },
      dashStyle: "SOLID"
    };

    var reqs = [
      {
        updateTableColumnProperties: {
          tableStartLocation: { index: tStart },
          columnIndices: [0],
          tableColumnProperties: {
            widthType: "FIXED_WIDTH",
            width: { magnitude: col0W, unit: "PT" }
          },
          fields: "widthType,width"
        }
      },
      {
        updateTableColumnProperties: {
          tableStartLocation: { index: tStart },
          columnIndices: [1],
          tableColumnProperties: {
            widthType: "FIXED_WIDTH",
            width: { magnitude: col1W, unit: "PT" }
          },
          fields: "widthType,width"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 0,
              columnIndex: 0
            },
            rowSpan: 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.WHITE),
            paddingTop: { magnitude: 4, unit: "PT" },
            paddingBottom: { magnitude: 6, unit: "PT" },
            paddingLeft: { magnitude: MARGIN_X, unit: "PT" },
            paddingRight: { magnitude: 10, unit: "PT" },
            contentAlignment: "TOP",
            borderTop: noB,
            borderBottom: noB,
            borderLeft: noB,
            borderRight: noB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 0,
              columnIndex: 1
            },
            rowSpan: 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.WHITE),
            paddingTop: { magnitude: 4, unit: "PT" },
            paddingBottom: { magnitude: 6, unit: "PT" },
            paddingLeft: { magnitude: 10, unit: "PT" },
            paddingRight: { magnitude: MARGIN_X, unit: "PT" },
            contentAlignment: "TOP",
            borderTop: noB,
            borderBottom: noB,
            borderLeft: noB,
            borderRight: noB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 1,
              columnIndex: 0
            },
            rowSpan: numRows - 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.BG_LIGHT),
            paddingTop: { magnitude: 9, unit: "PT" },
            paddingBottom: { magnitude: 9, unit: "PT" },
            paddingLeft: { magnitude: MARGIN_X, unit: "PT" },
            paddingRight: { magnitude: 10, unit: "PT" },
            contentAlignment: "TOP",
            borderTop: noB,
            borderBottom: rowDiv,
            borderLeft: noB,
            borderRight: seamGray
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      },
      {
        updateTableCellStyle: {
          tableRange: {
            tableCellLocation: {
              tableStartLocation: { index: tStart },
              rowIndex: 1,
              columnIndex: 1
            },
            rowSpan: numRows - 1,
            columnSpan: 1
          },
          tableCellStyle: {
            backgroundColor: hexToDocsColor_(C.BG_LIGHT),
            paddingTop: { magnitude: 9, unit: "PT" },
            paddingBottom: { magnitude: 9, unit: "PT" },
            paddingLeft: { magnitude: 10, unit: "PT" },
            paddingRight: { magnitude: MARGIN_X, unit: "PT" },
            contentAlignment: "TOP",
            borderTop: noB,
            borderBottom: rowDiv,
            borderLeft: seamGray,
            borderRight: noB
          },
          fields:
            "backgroundColor,paddingTop,paddingBottom,paddingLeft,paddingRight,contentAlignment,borderTop,borderBottom,borderLeft,borderRight"
        }
      }
    ];

    var ops = [];
    [h1, h2].forEach(function (htxt, cI) {
      var idx = tbl.tableRows[0].tableCells[cI].content[0].paragraph.elements[0].startIndex;
      ops.push({
        idx: idx,
        runs: [[htxt, { font: "Geist", size: 9, weight: 600, bold: true, color: C.MUTED }]],
        ls: 125
      });
    });
    rows.forEach(function (r, rIdx) {
      var tr = tbl.tableRows[rIdx + 1];
      var idx0 = tr.tableCells[0].content[0].paragraph.elements[0].startIndex;
      var idx1 = tr.tableCells[1].content[0].paragraph.elements[0].startIndex;
      ops.push({
        idx: idx0,
        runs: [
          ["➤  ", { font: "Inter", size: 9, bold: true, color: C.DARK_INK }],
          [
            normalizeTextForLocale_(r.col1 || "-", cfg),
            { font: "Inter", size: 9.5, bold: true, color: C.DARK_INK }
          ]
        ],
        ls: 145
      });
      ops.push({
        idx: idx1,
        runs: makeItemRuns({ text: r.text || "", url: r.url || "" }),
        ls: 150
      });
    });

    ops
      .sort(function (a, b) {
        return b.idx - a.idx;
      })
      .forEach(function (op) {
        var plain = op.runs
          .map(function (r) {
            return r[0] || "";
          })
          .join("");
        if (!plain) return;
        reqs.push(
          { insertText: { location: { index: op.idx }, text: plain } },
          {
            updateParagraphStyle: {
              range: { startIndex: op.idx, endIndex: op.idx + plain.length + 1 },
              paragraphStyle: {
                lineSpacing: op.ls,
                spacingMode: "NEVER_COLLAPSE",
                spaceAbove: { magnitude: 0, unit: "PT" },
                spaceBelow: { magnitude: 0, unit: "PT" }
              },
              fields: "lineSpacing,spacingMode,spaceAbove,spaceBelow"
            }
          }
        );
        reqs = reqs.concat(buildTextStyleReqs(op.idx, op.runs));
      });
    docsApiBatchUpdate_(docId, reqs);
  }

  var hasAnyBodySection = false;

  function sectionHeader(titleStr) {
    var first = !hasAnyBodySection;
    hasAnyBodySection = true;
    queuePara(
      [
        [
          normalizeTextForLocale_(titleStr, cfg),
          { font: "Geist", size: 16.5, weight: 700, bold: true, color: C.DARK_INK }
        ]
      ],
      { namedStyle: "HEADING_2", before: first ? 18 : 28, after: 10, ls: 125, keepNext: true }
    );
  }

  function subHeader(titleStr) {
    var cleanTitle = normalizeTextForLocale_(
      String(titleStr || "").replace(/^\[\d+\]\s*/, ""),
      cfg
    );
    queuePara(
      [[cleanTitle, { font: "Geist", size: 12, weight: 600, bold: true, color: C.INK }]],
      { namedStyle: "HEADING_3", before: 16, after: 6, ls: 130, keepNext: true }
    );
  }

  function queueBulletItems(arr, runBuilder, isLastSection) {
    arr.forEach(function (raw, idx) {
      var last = idx === arr.length - 1;
      queuePara(runBuilder(raw), {
        before: 2,
        after: last ? (isLastSection ? 0 : 12) : 9,
        ls: 150,
        isBullet: true
      });
    });
  }

  // ===== BUILD FULL DOCUMENT (ないセクション・小見出しは一切表示しない) =====
  var i18n = getI18nLabels_(cfg);
  var norm = function (s) {
    return normalizeTextForLocale_(s, cfg);
  };
  var tzAbbr = (win && win.tzAbbr) || (cfg && cfg.timeZone) || "UTC";
  var prevSinceStr = (win && (win.prevBizStartLocalStr || win.prevBizStartJstStr)) || "";
  var authorSuffix = cfg && cfg.authorLine ? " — " + cfg.authorLine : "";
  var dateAuthorLine =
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
    archiveSummary;

  appendMasthead(docTitle, dateAuthorLine, scopeLine);

  if (brief.sourceErrors && brief.sourceErrors.length) {
    appendCautionCallout(brief.sourceErrors.map(norm));
  }

  // 1. Today's Schedule
  var schedToday = brief.scheduleToday || [];
  if (schedToday.length) {
    sectionHeader(i18n.sections.scheduleToday);
    appendFullBleedTable(
      i18n.tableHeaders.time,
      i18n.tableHeaders.event,
      106,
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
    sectionHeader(i18n.sections.actionItems);
    queueBulletItems(actionList, function (it) {
      var lead = it.lead || it.text || "";
      var detail = it.lead ? it.reason || it.text || "" : it.reason || "";
      return makeItemRuns({
        lead: lead,
        sep: lead && detail ? " — " : "",
        text: detail,
        url: it.url || ""
      });
    });
  }

  // 3. Customers
  var custs = brief.customers || [];
  if (custs.length) {
    sectionHeader(i18n.sections.customers);
    appendFullBleedTable(
      i18n.tableHeaders.customer,
      i18n.tableHeaders.customerContext,
      106,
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
    sectionHeader(i18n.sections.team);
    queueBulletItems(teamList, function (it) {
      return makeItemRuns({
        lead: it.lead || "",
        sep: it.lead && it.text ? " — " : "",
        text: it.text || "",
        url: it.url || ""
      });
    });
  }

  // 5. Product Updates
  var prods = brief.productChanges || [];
  if (prods.length) {
    sectionHeader(i18n.sections.product);
    appendFullBleedTable(
      i18n.tableHeaders.categoryVersion,
      i18n.tableHeaders.changes,
      106,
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
  if (webGroups.length) {
    sectionHeader(i18n.sections.webUpdates);
    webGroups.forEach(function (wg) {
      subHeader(wg.source);
      queueBulletItems(wg.items, makeWebArticleRuns);
    });
  }

  // 7. Events
  var evList = brief.events || [];
  if (evList.length) {
    sectionHeader(i18n.sections.events);
    queueBulletItems(evList, function (it) {
      return makeItemRuns({ text: it.text || "", url: it.url || "" });
    });
  }

  // 8. Domain & Industry Trends
  var domainGroups = (brief.domainUpdates || []).filter(function (du) {
    return du && du.items && du.items.length > 0;
  });
  if (domainGroups.length) {
    sectionHeader(i18n.sections.domainUpdates);
    domainGroups.forEach(function (du) {
      subHeader(du.domain || "");
      queueBulletItems(du.items, function (item) {
        return makeItemRuns({
          lead: item.lead || "",
          sep: item.lead && item.text ? " — " : "",
          text: item.text || "",
          url: item.url || ""
        });
      });
    });
  }

  // 9. Source Links
  var rawLinks = brief.rawLinks || [];
  if (rawLinks.length) {
    sectionHeader(i18n.sections.rawLinks);
    queueBulletItems(
      rawLinks,
      function (it) {
        return makeItemRuns({ text: it.label || it.url || "", url: it.url || "" });
      },
      true
    );
  }

  flushParas();
}

function styleParagraph_(p, opts) {
  p.setLineSpacing(opts.lineSpacing || 1.45);
  p.setSpacingBefore(opts.before !== undefined ? opts.before : 0);
  p.setSpacingAfter(opts.after !== undefined ? opts.after : 6);
  var t = p.editAsText();
  if (t.getText().length > 0) {
    t.setFontFamily(opts.font || "Inter");
    t.setFontSize(opts.size || 10);
    t.setBold(Boolean(opts.bold));
    t.setForegroundColor(opts.color || BRAND_COLORS.INK);
  }
}

function writeFailureOnlyDoc_(folderId, existingFile, docTitle, singleLine) {
  var doc;
  if (existingFile) {
    doc = DocumentApp.openById(existingFile.getId());
  } else {
    doc = DocumentApp.create(docTitle);
    var file = DriveApp.getFileById(doc.getId());
    DriveApp.getFolderById(folderId).addFile(file);
    DriveApp.getRootFolder().removeFile(file);
  }
  var body = doc.getBody();
  var p = body.appendParagraph(singleLine);
  p.setHeading(DocumentApp.ParagraphHeading.NORMAL);
  while (body.getNumChildren() > 1) {
    body.removeChild(body.getChild(0));
  }
  doc.saveAndClose();
}

/**
 * 既出 Act/Know の履歴管理（翌日以降の二重表示防止）
 */

/**
 * Generates an English sample Google Doc ("Morning Brief Sample (English)") using
 * strictly fictional data — useful for sharing with internal reviewers during Slack App approval.
 */
function createEnglishSampleBriefDoc() {
  var cfg = getConfig_();
  if (!cfg.briefFolderId) {
    throw new Error(
      "Output Google Drive folder ID is not configured. Set general.briefFolderId or BRIEF_FOLDER_ID."
    );
  }
  var docTitle = "Morning Brief Sample (English)";
  var existingDocFile = findFileInFolderByName_(
    cfg.briefFolderId,
    docTitle,
    MimeType.GOOGLE_DOCS
  );
  var sampleCfg = deepMergeConfig_(cfg, {
    language: "en",
    labels: {},
    timeZone: "America/Los_Angeles",
    authorLine: "Alex Rivera  •  Security Consulting (Fictional Sample Data)"
  });
  var sampleWin = {
    todayStr: "2026-12-30",
    dayName: "Wed",
    timeZone: "America/Los_Angeles",
    tzAbbr: "PST",
    prevBizStartLocalStr: "2026-12-29 00:00",
    prevBizStartJstStr: "2026-12-29 00:00"
  };
  var sampleBrief = {
    scheduleToday: [
      { time: "09:30-10:00", text: "Weekly Security Consulting Stand-up", url: "" },
      { time: "13:00-14:00", text: "Acme Financial — SIEM Sizing & Ingestion Architecture Review", url: "" },
      { time: "16:00-16:30", text: "Northwind Energy — Detection Rule Tuning Workshop Prep", url: "" }
    ],
    actionItems: [
      {
        lead: "Confirm ingestion tier estimate for Acme Financial",
        reason:
          "Account team requested updated hot/warm retention sizing ahead of Thursday steering committee (#cust-acme-financial).",
        url: "https://example.slack.com/archives/C01SAMPLE01/p1767050000000100"
      },
      {
        lead: "Review draft migration checklist for Northwind Energy",
        reason:
          "Customer architect shared two open questions on agent fleet proxy configuration via email.",
        url: "https://mail.google.com/mail/u/0/#all/sample-thread-001"
      }
    ],
    customers: [
      {
        customer: "Acme Financial",
        text:
          "Private channel #cust-acme-financial: Confirmed 4 TB/day peak log volume for cloud audit logs; requested updated sizing sheet and phased rollout milestones.",
        url: "https://example.slack.com/archives/C01SAMPLE01/p1767050000000100"
      },
      {
        customer: "Northwind Energy",
        text:
          "Private channel #cust-northwind-energy: Pilot cluster upgrade completed cleanly; next milestone is migrating 35 legacy correlation rules to ES|QL detection rules.",
        url: "https://example.slack.com/archives/C01SAMPLE02/p1767051200000200"
      }
    ],
    team: [
      {
        lead: "Q1 Consulting Enablement Schedule",
        text:
          "Updated workshop deck templates and demo sandbox reservation guidelines were posted in #team-general.",
        url: "https://example.slack.com/archives/C01SAMPLE03/p1767048000000300"
      }
    ],
    productChanges: [
      {
        tag: "[GA]",
        version: "9.x",
        text:
          "ES|QL lookup join improvements and faster alert triage workflows are now generally available across Elastic Cloud deployments.",
        url: "https://www.elastic.co/docs/release-notes"
      },
      {
        tag: "[Preview]",
        version: "9.x",
        text:
          "Automated investigation timeline summaries are available in technical preview for Elastic Security environments.",
        url: "https://www.elastic.co/docs/release-notes"
      }
    ],
    webUpdates: [
      {
        source: "Elastic Security Labs",
        items: [
          {
            date: "2026-12-29",
            title: "Detecting Living-off-the-Cloud Credential Abuse at Scale",
            summary:
              "Analyzes recent OAuth token theft and identity-provider persistence techniques targeting enterprise SaaS tenants. Provides practical telemetry requirements and ES|QL hunting queries for SOC teams.",
            url: "https://www.elastic.co/security-labs"
          }
        ]
      },
      {
        source: "CISA Cybersecurity Advisories",
        items: [
          {
            date: "2026-12-29",
            title: "CISA Adds Two Edge Appliance Vulnerabilities to KEV Catalog",
            summary:
              "Highlights active exploitation of authentication bypass flaws in internet-facing edge gateways and urges immediate patching and log review for anomalous admin sessions.",
            url: "https://www.cisa.gov/known-exploited-vulnerabilities-catalog"
          }
        ]
      }
    ],
    domainUpdates: [
      {
        domain: "Threats",
        items: [
          {
            lead: "Continued surge in SaaS token replay campaigns",
            text:
              "Multiple threat intelligence feeds report adversaries shifting from password spraying to session-cookie and OAuth consent phishing, reinforcing the need for least-privilege read-only app scopes.",
            url: "https://www.cisa.gov/cybersecurity-advisories"
          }
        ]
      },
      {
        domain: "AI & LLM Security",
        items: [
          {
            lead: "Prompt injection hardening in enterprise summarization workflows",
            text:
              "Industry guidance emphasizes strict separation between untrusted message content and system instructions, plus automated redaction of passcodes and credentials prior to summarization.",
            url: "https://owasp.org/www-project-top-10-for-large-language-model-applications/"
          }
        ]
      }
    ],
    rawLinks: [
      {
        label: "Slack (#cust-acme-financial): Ingestion sizing confirmation",
        url: "https://example.slack.com/archives/C01SAMPLE01/p1767050000000100"
      },
      {
        label: "Slack (#cust-northwind-energy): Pilot upgrade completion",
        url: "https://example.slack.com/archives/C01SAMPLE02/p1767051200000200"
      },
      { label: "Web: Elastic Security Labs", url: "https://www.elastic.co/security-labs" }
    ]
  };

  var docUrl = renderBriefGoogleDoc_(
    cfg.briefFolderId,
    existingDocFile,
    docTitle,
    sampleWin,
    sampleBrief,
    "6 routine/forum threads marked read & archived",
    2,
    sampleCfg
  );
  Logger.log("createEnglishSampleBriefDoc result: " + JSON.stringify({ ok: true, docTitle: docTitle, docUrl: docUrl }));
  return { ok: true, docTitle: docTitle, docUrl: docUrl };
}


