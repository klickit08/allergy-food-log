// ============================================================
// Google Apps Script — Allergy Food Log Backend
// ============================================================
//
// SETUP (one time, ~5 minutes):
//
// 1. Go to https://script.google.com → New project
// 2. Name it "Allergy Food Log"
// 3. Delete the default code and paste this ENTIRE file
// 4. Set your SECRET_KEY below
// 5. Save (Ctrl+S)
// 6. Deploy → New deployment → Gear icon → Web app
//    - Execute as: "Me"
//    - Who has access: "Anyone"
// 7. Deploy, authorize when prompted
// 8. Copy the Web App URL → paste into the app
//
// TO UPDATE after code changes:
//   Deploy → Manage deployments → Edit (pencil) →
//   Version: "New version" → Deploy
//
// ============================================================

var SCRIPT_VERSION = 5;
var SECRET_KEY = "CHANGE_ME";

// ---- Helpers ----

function checkKey(key) { return key === SECRET_KEY; }

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// Convert any date value (Date object or "MM/DD/YYYY" string) to "YYYY-MM-DD"
function toISO(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    var y = val.getFullYear();
    var m = val.getMonth() + 1;
    var d = val.getDate();
    return y + "-" + (m < 10 ? "0" : "") + m + "-" + (d < 10 ? "0" : "") + d;
  }
  var str = String(val).trim();
  // Try MM/DD/YYYY or M/D/YYYY
  var parts = str.split("/");
  if (parts.length === 3) {
    var mm = parseInt(parts[0], 10);
    var dd = parseInt(parts[1], 10);
    var yy = parseInt(parts[2], 10);
    if (mm > 0 && dd > 0 && yy > 2000) {
      return yy + "-" + (mm < 10 ? "0" : "") + mm + "-" + (dd < 10 ? "0" : "") + dd;
    }
  }
  return str;
}

// ---- GET handler ----

function doGet(e) {
  var key = e.parameter.key || "";
  if (!checkKey(key)) return json({ error: "Invalid key" });

  var action = e.parameter.action;

  if (action === "check") {
    return json({ ok: true, version: SCRIPT_VERSION });
  }

  if (action === "load") {
    var userId = e.parameter.userId || "default";
    var sheetId = getUserProp(userId, "sheetId");
    if (!sheetId) return json({ schedule: null, guidelines: null, sheetId: null });
    var data = loadAppData(sheetId);
    return json({ sheetId: sheetId, schedule: data.schedule, guidelines: data.guidelines });
  }

  return json({ error: "Unknown GET action: " + action });
}

// ---- POST handler ----

function doPost(e) {
  var body = JSON.parse(e.postData.contents);
  var key = body.key || "";
  if (!checkKey(key)) return json({ error: "Invalid key" });

  var action = body.action;
  var userId = body.userId || "default";

  // ---- Connect to an existing Google Sheet ----
  if (action === "connect-sheet") {
    var sheetId = body.sheetId;
    if (!sheetId) return json({ error: "No sheet ID provided" });

    try {
      var ss = SpreadsheetApp.openById(sheetId);

      // Create hidden AppData sheet if needed
      var dataSheet = ss.getSheetByName("AppData");
      if (!dataSheet) {
        dataSheet = ss.insertSheet("AppData");
        dataSheet.getRange("A1").setValue("schedule");
        dataSheet.getRange("B1").setValue("{}");
        dataSheet.getRange("A2").setValue("guidelines");
        dataSheet.getRange("B2").setValue("{}");
        dataSheet.hideSheet();
      }

      saveUserProp(userId, "sheetId", sheetId);

      // Return tab names so user can pick the right one
      var sheets = ss.getSheets();
      var tabs = [];
      for (var i = 0; i < sheets.length; i++) {
        var name = sheets[i].getName();
        if (name !== "AppData") tabs.push(name);
      }

      return json({ success: true, sheetId: sheetId, url: ss.getUrl(), tabs: tabs, version: SCRIPT_VERSION });
    } catch (err) {
      return json({ error: "Cannot open sheet: " + err.message });
    }
  }

  // ---- Save schedule/guidelines JSON to hidden AppData ----
  if (action === "save") {
    var sheetId = body.sheetId || getUserProp(userId, "sheetId");
    if (!sheetId) return json({ error: "No spreadsheet connected" });

    try {
      var ss = SpreadsheetApp.openById(sheetId);
      var dataSheet = ss.getSheetByName("AppData");
      if (!dataSheet) {
        dataSheet = ss.insertSheet("AppData");
        dataSheet.getRange("A1").setValue("schedule");
        dataSheet.getRange("B1").setValue("{}");
        dataSheet.getRange("A2").setValue("guidelines");
        dataSheet.getRange("B2").setValue("{}");
        dataSheet.hideSheet();
      }
      if (body.schedule !== undefined) writeChunked(dataSheet, 1, JSON.stringify(body.schedule));
      if (body.guidelines !== undefined) writeChunked(dataSheet, 2, JSON.stringify(body.guidelines));
      return json({ success: true });
    } catch (err) {
      return json({ error: "Save failed: " + err.message });
    }
  }

  // ---- Mark cells in the weekly grid ----
  //
  // Your sheet layout (all on one tab):
  //   Two weeks side-by-side per block of ~16 rows.
  //   Left week:  col A = food/date, cols B-H = M T W T F S S
  //   Right week: col I = food/date, cols J-P = M T W T F S S
  //   Date header row has the Monday date (e.g. "03/16/2026").
  //
  // Input: body.tabName, body.marks = [{mondayDate, foodName, dayOfWeek, value, note}]
  //   mondayDate: "2026-04-06" (ISO format, the Monday that starts the sheet week)
  //   foodName:   "Peanut" (app food name — we fuzzy-match against sheet cells)
  //   dayOfWeek:  0=Mon, 1=Tue, 2=Wed, 3=Thu, 4=Fri, 5=Sat, 6=Sun
  //   value:      "✓" or "→" or ""
  //   note:       optional cell comment text (null to clear)
  //
  if (action === "mark-cells") {
    var sheetId = body.sheetId || getUserProp(userId, "sheetId");
    if (!sheetId) return json({ error: "No spreadsheet connected" });
    var tabName = body.tabName;
    var marks = body.marks || [];
    if (marks.length === 0) return json({ success: true, marked: 0 });

    try {
      var ss = SpreadsheetApp.openById(sheetId);
      var sheet = ss.getSheetByName(tabName);
      if (!sheet) return json({ error: "Tab '" + tabName + "' not found" });

      var lastRow = sheet.getLastRow();
      if (lastRow < 1) return json({ success: true, marked: 0 });

      // Read columns A and I to find date header rows
      // (read up to col P = 16 to have food names + day columns)
      var maxCol = Math.min(sheet.getMaxColumns(), 16);
      var allData = sheet.getRange(1, 1, lastRow, maxCol).getValues();

      // Build lookup: mondayISO → [{row (0-based), side: "left"|"right"}]
      var dateLookup = {};
      for (var r = 0; r < allData.length; r++) {
        // Check column A (index 0)
        var isoA = toISO(allData[r][0]);
        if (isoA.match(/^\d{4}-\d{2}-\d{2}$/)) {
          if (!dateLookup[isoA]) dateLookup[isoA] = [];
          dateLookup[isoA].push({ row: r, side: "left" });
        }
        // Check column I (index 8)
        if (maxCol > 8) {
          var isoI = toISO(allData[r][8]);
          if (isoI.match(/^\d{4}-\d{2}-\d{2}$/)) {
            if (!dateLookup[isoI]) dateLookup[isoI] = [];
            dateLookup[isoI].push({ row: r, side: "right" });
          }
        }
      }

      var marked = 0;
      var errors = [];

      // --- Phase 1: Match each mark to a sheet row ---
      // Multiple foods may match the same row (e.g. DAILY group cell).
      // We collect all marks per cell, then aggregate.
      var cellGroups = {}; // key = "row_col" → { confirmed: [], pending: [], moved: [], notes: [] }

      for (var m = 0; m < marks.length; m++) {
        var mk = marks[m];
        var monday = mk.mondayDate;

        var locations = dateLookup[monday];
        if (!locations || locations.length === 0) {
          errors.push("Week " + monday + " not found in sheet");
          continue;
        }
        var loc = locations[0];
        var dateRow = loc.row;
        var side = loc.side;

        var foodColIdx = (side === "left") ? 0 : 8;
        var dayColBase = (side === "left") ? 1 : 9;
        var targetDayColIdx = dayColBase + mk.dayOfWeek;

        // Search for food name in the week block
        var searchEnd = Math.min(dateRow + 16, allData.length);
        var foodRow = -1;
        var needle = String(mk.foodName).trim().toLowerCase();

        for (var fr = dateRow + 1; fr < searchEnd; fr++) {
          var cellVal = String(allData[fr][foodColIdx]).toLowerCase();
          if (cellVal.indexOf(needle) !== -1) { foodRow = fr; break; }
        }

        // Fallback: first word
        if (foodRow === -1) {
          var firstWord = needle.replace(/[^a-z0-9]/g, " ").trim().split(/\s+/)[0];
          if (firstWord && firstWord.length >= 3) {
            for (var fr2 = dateRow + 1; fr2 < searchEnd; fr2++) {
              var cellVal2 = String(allData[fr2][foodColIdx]).toLowerCase();
              if (cellVal2.indexOf(firstWord) !== -1) { foodRow = fr2; break; }
            }
          }
        }

        if (foodRow === -1) {
          errors.push("'" + mk.foodName + "' not found in week " + monday);
          continue;
        }

        // Group by cell (row + column)
        var cellKey = foodRow + "_" + targetDayColIdx;
        if (!cellGroups[cellKey]) {
          cellGroups[cellKey] = { row: foodRow, col: targetDayColIdx, confirmed: [], pending: [], moved: [], notes: [] };
        }
        var grp = cellGroups[cellKey];
        if (mk.value === "\u2713" || mk.value === "✓" || (mk.value && mk.value.indexOf("✓") !== -1)) {
          grp.confirmed.push(mk.foodName);
        } else if (mk.value === "\u2192" || mk.value === "→") {
          grp.moved.push(mk.foodName);
        } else {
          grp.pending.push(mk.foodName);
        }
        if (mk.note) grp.notes.push(mk.foodName + ": " + mk.note);
      }

      // --- Phase 2: Write aggregated values to cells ---
      for (var key in cellGroups) {
        var grp = cellGroups[key];
        var cell = sheet.getRange(grp.row + 1, grp.col + 1);
        var total = grp.confirmed.length + grp.pending.length + grp.moved.length;
        var value = "";
        var noteText = "";

        if (grp.confirmed.length === total && total > 0) {
          // All confirmed
          value = "✓";
        } else if (grp.confirmed.length > 0) {
          // Partial — some confirmed, some not
          value = "✓";
          var incomplete = grp.pending.concat(grp.moved);
          if (incomplete.length > 0) {
            noteText = "Incomplete: " + incomplete.join(", ");
          }
        } else if (grp.moved.length > 0) {
          value = "→";
        } else {
          value = "";
        }

        // Add any individual notes
        if (grp.notes.length > 0) {
          noteText = noteText ? noteText + "\n" + grp.notes.join("\n") : grp.notes.join("\n");
        }

        cell.setValue(value);

        if (value === "✓") {
          cell.setBackground("#d4edda");
          cell.setFontColor("#2d6b3f");
        } else if (value === "→") {
          cell.setBackground("#fff3cd");
          cell.setFontColor("#856404");
        } else {
          cell.setBackground(null);
          cell.setFontColor(null);
        }

        if (noteText) {
          cell.setNote(noteText);
        } else {
          cell.clearNote();
        }

        marked++;
      }

      var result = { success: true, marked: marked, version: SCRIPT_VERSION };
      if (errors.length > 0) result.errors = errors;
      return json(result);
    } catch (err) {
      return json({ error: "Mark failed: " + err.message });
    }
  }

  return json({ error: "Unknown POST action: " + action, version: SCRIPT_VERSION });
}

// ---- User properties ----

function getUserProp(userId, prop) {
  return PropertiesService.getScriptProperties().getProperty(userId + "_" + prop) || null;
}

function saveUserProp(userId, prop, value) {
  PropertiesService.getScriptProperties().setProperty(userId + "_" + prop, value);
}

// ---- AppData load/save ----

function loadAppData(sheetId) {
  try {
    var ss = SpreadsheetApp.openById(sheetId);
    var ds = ss.getSheetByName("AppData");
    if (!ds) return { schedule: null, guidelines: null };
    return {
      schedule: safeParseChunked(ds, 1),
      guidelines: safeParseChunked(ds, 2)
    };
  } catch (err) {
    return { schedule: null, guidelines: null };
  }
}

function safeParseChunked(sheet, row) {
  var raw = readChunked(sheet, row);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function writeChunked(sheet, row, str) {
  var CHUNK = 49000;
  var chunks = [];
  for (var i = 0; i < str.length; i += CHUNK) {
    chunks.push(str.substring(i, i + CHUNK));
  }
  sheet.getRange(row, 2, 1, 20).clearContent();
  for (var i = 0; i < chunks.length; i++) {
    sheet.getRange(row, 2 + i).setValue(chunks[i]);
  }
}

function readChunked(sheet, row) {
  var vals = sheet.getRange(row, 2, 1, 20).getValues()[0];
  var out = "";
  for (var i = 0; i < vals.length; i++) {
    if (vals[i] === "" || vals[i] === null) break;
    out += vals[i];
  }
  return out || null;
}
