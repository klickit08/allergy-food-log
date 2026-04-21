# Allergy Food Log — Project Instructions for Claude Code

## Project Overview
This is a **cloud-connected Progressive Web App (PWA)** for tracking daily food allergy oral immunotherapy intake for a child undergoing treatment at the Food Allergy Institute. The app helps caregivers (mom and dad) manage, schedule, check off, and flexibly reschedule food doses across a 10-12 week session cycle.

Currently in **Session 11 of a 24-session program**. Each session lasts 10-12 weeks.

No third-party paid services. All infrastructure is free (GitHub Pages + Google Apps Script + Google Sheets).

---

## Who This Is For
- **Users:** Mom and Dad (both caregivers, separate app instances)
- **Patient:** Son undergoing food allergy oral immunotherapy
- **Session cycle:** Every 10-12 weeks, the son has a food challenge appointment. Between appointments, daily doses must be tracked.
- **Guideline updates:** After each food challenge, new food names, dosage amounts, and frequencies are provided by the Food Allergy Institute.
- **User skill level:** Self-described "noob" — keep setup simple, code readable, instructions clear.

---

## Architecture & Deployment

### How It Works
```
Browser (PWA) ──> GitHub Pages (static hosting, free)
       │
       └──> Google Apps Script (backend, free)
                    │
                    └──> Google Sheets (wife's existing spreadsheet)
```

### Running Locally (Development)
```
node scripts/server.js
```
Open http://localhost:3000 in browser. Server handles GET (static files) and PUT (save local JSON files).

### Production Deployment (Planned)
- **Static hosting:** GitHub Pages (auto-deploys on git push)
- **Backend:** Google Apps Script (deployed once, shared URL for both users)
- **Database:** Google Sheets (hidden AppData sheet stores schedule + guidelines JSON)
- **Visible sheet:** Wife's existing paper-style weekly grid — app writes ✓ checkmarks directly to it
- **PWA:** Installable on phone home screen, works offline via service worker cache

### Deploying Code Updates
1. Fix code locally (or via Claude Code)
2. `git add . && git commit -m "fix" && git push`
3. GitHub Pages auto-deploys — both phones get update on next app open

---

## Google Sheets Integration

### Overview
The app connects to **wife's existing Google Sheet** (not a new auto-created one). The sheet has a paper-spreadsheet layout with food rows and M/T/W/T/F/S/S day columns. When a dose is confirmed in the app, a ✓ checkmark is written to the correct cell.

### How Security Works
1. **Secret key** — shared password set in the Apps Script (`SECRET_KEY`), required for all API calls
2. **HTTPS everywhere** — GitHub Pages + Apps Script both enforce it
3. **Data isolation** — each user identified by name (e.g. "dad", "mom")
4. **No Google OAuth complexity** — script deployed as "Execute as: Me" with "Anyone" access, protected by secret key

### Wife's Google Sheet Structure (Existing)
**Sheet ID:** `1I0u-M2U3hGUdpFMsY029UQjq-bRtak2f`
**Sheet name:** "Allergy Food Log - Apr-Aug 2026"

All weeks on **one tab**, stacked vertically in **side-by-side pairs**:

```
     A              B  C  D  E  F  G  H     I              J  K  L  M  N  O  P
  ┌──────────────┬──┬──┬──┬──┬──┬──┬──┬──────────────┬──┬──┬──┬──┬──┬──┬──┐
1 │ 03/16/2026   │ M│ T│ W│ T│ F│ S│ S│ 03/23/2026   │ M│ T│ W│ T│ F│ S│ S│
2 │ Flonase 1spr │  │  │  │  │  │  │  │ Flonase 1spr │  │  │  │  │  │  │  │
3 │ SLIT         │  │  │  │  │  │  │  │ SLIT         │  │  │  │  │  │  │  │
4 │ DAILY (green)│  │  │  │  │  │  │  │ DAILY (green)│  │  │  │  │  │  │  │
5 │ Peanut (2)   │  │  │  │  │  │  │  │ Peanut (2)   │  │  │  │  │  │  │  │
6 │ Rye Flour    │  │  │  │  │  │  │  │ Rye Flour    │  │  │  │  │  │  │  │
7 │ 3xweek...    │  │  │  │  │  │  │  │ 3xweek...    │  │  │  │  │  │  │  │
  │ ...~14 rows  │  │  │  │  │  │  │  │ ...~14 rows  │  │  │  │  │  │  │  │
15│ White Fish   │  │  │  │  │  │  │  │ White Fish   │  │  │  │  │  │  │  │
16│ (blank)      │  │  │  │  │  │  │  │ (blank)      │  │  │  │  │  │  │  │
17│ 03/30/2026   │ M│ T│ W│ T│ F│ S│ S│ 04/06/2026   │ M│ T│ W│ T│ F│ S│ S│
  │ ...next pair │  │  │  │  │  │  │  │ ...          │  │  │  │  │  │  │  │
  └──────────────┴──┴──┴──┴──┴──┴──┴──┴──────────────┴──┴──┴──┴──┴──┴──┴──┘
```

**Key layout details:**
- Row 1 of each block: **Monday date** (e.g., "03/16/2026" or Date object) + M T W T F S S headers
- Left week: cols A-H (A=food, B-H = Mon-Sun)
- Right week: cols I-P (I=food, J-P = Mon-Sun)
- ~16 rows per block (date header + ~14 food rows + 1 blank separator)
- Food name and dose in **one cell** (e.g., "Peanut (2)", "Soy (65ml)")
- Some cells contain **multiple foods** (the DAILY group cell, the 1/week group cell)
- **Color coding:** Medications at top (no special bg), DAILY foods in green, 3x/week in default, 1x/week in default, Peanut in red text

**Hidden sheet:** "AppData" — auto-created by the script, stores schedule + guidelines JSON (chunked across columns for >50K data)

### Connection Flow
1. Dad deploys Google Apps Script (sets secret key, deploys as Web App)
2. User opens app → taps Append button → enters: Web App URL, secret key, name, **Sheet ID**, **tab name**
3. Script validates the sheet, creates hidden AppData tab, starts syncing
4. Subsequent visits auto-load data from Google Sheets

### Sync Flow (Checkmarks)
When user taps "Sync this week" or "Sync all weeks":

1. App scans all food items in the week(s)
2. For each item, computes:
   - **mondayDate** — the Monday of that item's week (e.g., April 8 Wed → April 6 Mon)
   - **foodName** — the ingredient name from `foodLookup` (e.g., "Peanut")
   - **dayOfWeek** — 0=Mon, 1=Tue, ..., 6=Sun
   - **value** — "✓" (confirmed), "→" (moved), or "" (pending)
   - **note** — optional cell comment text
3. Sends batch to Apps Script via `mark-cells` action
4. Script finds the date header row in the sheet, determines left/right side, searches food rows, writes value with formatting

### Fuzzy Food Name Matching
The Apps Script matches food names from the app to the sheet using:
1. **Full substring match** — "Peanut" finds "Peanut (2)" ✓
2. **First word fallback** — "Brazil Nut" → tries "Brazil" → finds "Brazil (1/8), Sesame (1/4)..." ✓
3. Case-insensitive, checks both column A and B (or I and J for right-side weeks)
4. Only searches within the ~16 rows below the matching date header row

### Apps Script Actions (v5)
| Action | Method | Description |
|--------|--------|-------------|
| `check` | GET | Verify connection + return script version |
| `load` | GET | Load schedule/guidelines JSON from hidden AppData |
| `connect-sheet` | POST | Connect to existing sheet by ID, create AppData tab, return tab list |
| `save` | POST | Save schedule/guidelines JSON to hidden AppData (debounced, 1.5s) |
| `mark-cells` | POST | Batch write ✓/→/blank to cells by food name + Monday date + day-of-week |

### Data Saving
- **Cloud mode:** Every check-off/change triggers a debounced save (1.5s) to Google Sheets via Apps Script (`save` action → hidden AppData sheet)
- **Offline resilience:** Data cached in localStorage; syncs when connection returns
- **Local mode fallback:** If no Google Sheets connected, saves to local JSON via Node server
- **Checkmark sync:** Manual via "Sync this week" / "Sync all weeks" button (not automatic on every check-off)

### Apps Script Setup
- Script file: `google-apps-script.js` (paste into script.google.com)
- Deployed as: Web App, "Execute as: Me", "Anyone" access
- Secret key protects access
- **To update:** Deploy → Manage deployments → Edit → Version: "New version" → Deploy
- Wife needs: Web App URL + secret key + "mom" + Sheet ID + tab name

---

## Features Built

### 1. Weekly Dose Schedule View
- Displays all foods/ingredients per day, split by time of day (**morning, afternoon, evening**)
- Day tabs at top show day name, date (Mon D, YYYY format), and completion count
- Week navigator with big **"Week X"** label and **prev/next arrow buttons** (56px circular tap targets)
- Scrolling forward auto-generates the next week from previous week's layout
- Scrolling backward navigates through archived weeks

### 2. Check-off System
- **Single-tap confirmation** — tap circle to confirm (green checkmark), tap again to undo
- **Confirmed timestamp** — shows "Confirmed at 7:32 AM" below each confirmed item
- **Select All / Undo All** button per session (skips items with <100% dose that lack a note)
- **Confetti animation** at 100% daily completion (suppressed on page load)

### 3. Dose Slider
- Each item has a 0-100% slider (25% increments) defaulting to full dose
- Moving slider on a confirmed item **auto-unchecks** it
- Reducing below 100% **requires a note** explaining why
- Canceling the note reverts the slider

### 4. Dose Display & Editing
- Shows **"1 dose = 2 peanuts"** format (structured dose_amount + dose_unit)
- **Tap dose label** to edit amount and unit inline — saves to guidelines.json
- **Dose decrease warning** — yellow banner if dose is lowered from previous value

### 5. Frequency Badge
- Each ingredient shows a badge like **"Daily · 3/7"** or **"3x/wk · 1/3"**
- Displays frequency label plus weekly completion count
- Updates live as items are checked off

### 6. Moving Items
- **Move button** (arrow icon) opens modal showing same-day and future-day sessions only (no past days)
- **One-time move** — original grayed out, copy in target session
- **Permanent move** — removed from original, added to target, **mirrors to all future days** in the week
- Moved items count correctly toward daily total (moved-away items excluded from count, copy counts)
- **Moved ingredients persist to next week** — when generating a new week, the layout mirrors where items actually ended up (not original positions)

### 7. Cross-Batch Drag and Drop
- **Drag handle** (⁞⁞) on every ingredient row
- Drag between morning/afternoon/evening sessions on the same day
- Reorder within a session
- Touch: long-press 300ms to start, drag, release
- Mouse: click and hold handle, drag, release
- Blue line indicator shows insertion point, blue dashed outline highlights target batch

### 8. Removing Items
- **Remove button** (X icon) opens modal with note field (optional) and scope choice:
  - This session only
  - All sessions today
  - All days & sessions this week (red/danger option)
- Soft-delete only — data preserved, never hard-deleted

### 9. Ingredient Grouping
- **Group button** (☰) in each session header
- Name the group (e.g. "Morning Shake"), select 2+ ingredients
- **Scope options:** this session only, same session every day this week, or until next visit (persistent)
- Groups render as a single purple card with one checkmark — individual members shown as tags
- Groups carry **note and move** capability
- **Ungroup** button dissolves back to individual items
- Persistent groups auto-apply to new weeks
- Case-insensitive duplicate prevention

### 10. Notes System
- **Note button** (clipboard icon) on every ingredient and group
- Notes display in **teal chips** (#2d7d6e on #e6f5f0 background) — distinct from purple group cards
- Note button highlights teal when a note exists
- Notes carry over when items are moved
- Remove modal includes optional note field

### 11. Session & Week Management (in gear/settings menu)
- **New Session** — enter session number (e.g. 11), total sessions (e.g. 24), start date, food challenge appointment date; auto-calculates weeks, resets archive, updates progress bar
- **Add Week** — for appointment reschedules, adds extra week
- New weeks **import layout from previous week's same day-of-week** (preserves rearrangements, groups, item order)
- Off-day selection shows actual dates based on chosen start date
- **Google Sheets section** — connect/disconnect, open sheet link, change connection settings

### 12. Session Progress Bar
- **"Session 11 of 24"** displayed large and bold on its own line
- **"Week X of Y"** updates dynamically when scrolling between weeks (reflects viewed week, not just calendar)
- **Completion percentage** — calculated from actual dose completions across all weeks (archive + current), not calendar time
- **Visit countdown** — "Visit in X days"
- Week markers with gold indicators for visit weeks
- Progress bar and label update live when doses are checked off

### 13. Guidelines Editor (gear icon)
- Full-screen overlay panel with **"Editing: Week X"** context banner
- **Manual form** — add/edit/remove items with name, dose amount, dose unit
- **Day picker** — 7 checkboxes (M T W Th F Sa Su) per item instead of dropdown, with auto-derived frequency label
- **Add Category** button
- **OCR via Tesseract.js** (CDN, async) — upload/drop photo of doctor's plan, extract text, review/correct, apply
- **Save & Close** button at bottom
- **Session & Schedule** section with New Session and Add Week options
- **Google Sheets** section with Connect/Disconnect/Open Sheet options

### 14. Google Sheets Sync
- **"Append" button** in header (acts as the Sync button)
- First use prompts Google Sheets connection setup (URL + secret key + name + Sheet ID + tab name)
- Two sync options:
  - **Sync this week** — writes ✓/→/blank for all food items in the currently viewed week
  - **Sync all weeks** — batch syncs every week (archive + current) in one operation
- Writes directly to wife's existing paper-style spreadsheet
- Shows progress ("Syncing... Writing X cells") then result with success count + any warnings
- **Settings** button to change Google Sheet connection
- Sends marks in batches of 50 to avoid Apps Script timeouts

### 15. PWA (Progressive Web App)
- **manifest.json** — installable on phone home screen ("Add to Home Screen")
- **Service worker (sw.js)** — caches app assets for offline use, network-first for data
- **Apple meta tags** — proper iOS home screen support
- **SVG app icon** — blue rounded square with "AFL" text and checkmark

### 16. Visual Design (Bold & Modern Blue Theme)
- Blue color palette (#3b6b8a primary, #2d5570 dark)
- **Green checkmarks** (#4a9e3f) for confirmed items
- **Teal notes** (#2d7d6e on #e6f5f0) — distinct from purple groups
- **Color-coded category accents** — blue (medications), green (daily foods), amber (3x/week), coral (1x/week), purple (moved-in)
- **Progress ring** (SVG circular) in footer with big "X of Y doses completed" text
- **Check pop animation** on confirmation
- **Confetti** at 100% completion
- Stronger card shadows, tap feedback animations
- Mobile-first responsive design with 44px+ tap targets
- **Save failure warning** — red banner if connection issues

---

## Tech Stack
- **Frontend:** Vanilla HTML, CSS, JavaScript (no frameworks)
- **Data Storage:** Google Sheets (cloud, via Apps Script) + localStorage (offline cache) + local JSON files (dev mode)
- **Backend:** Google Apps Script (production) / Node.js server (development)
- **Static Hosting:** GitHub Pages (planned) / local Node.js server (current)
- **OCR:** Tesseract.js v5 via CDN (async loaded)
- **PWA:** Service worker + manifest for offline support and home screen install

---

## Project File Structure
```
allergy-food-log/
├── CLAUDE.md                ← This file
├── index.html               ← Main app UI (minimal shell, PWA meta tags)
├── style.css                ← All styling (~950 lines)
├── app.js                   ← All app logic (~2900 lines)
├── manifest.json            ← PWA manifest (installable web app)
├── sw.js                    ← Service worker (offline caching)
├── google-apps-script.js    ← Google Apps Script backend v5 (paste into script.google.com)
├── icons/
│   └── icon.svg             ← App icon (SVG, blue with checkmark)
├── data/
│   ├── guidelines.json      ← Food list, dosages, session dates, categories (local dev)
│   └── schedule.json        ← Weekly schedule, check-offs, archive, groups (local dev)
├── scripts/
│   └── server.js            ← Local Node.js server (GET static + PUT saves, dev only)
├── screenshots/             ← Reference screenshots of wife's Google Sheet layout
└── README.md                ← Setup instructions (empty — needs writing)
```

---

## Data Format (Current)

### guidelines.json
```json
{
  "period": "April–June 2026",
  "last_updated": "2026-04-08",
  "session": {
    "start_date": "2026-04-08",
    "end_date": "2026-06-17",
    "visit_dates": ["2026-06-16", "2026-06-17"],
    "session_number": 11,
    "total_sessions": 24
  },
  "categories": [
    {
      "category": "Daily Foods",
      "frequency": "daily",
      "items": [
        {
          "id": "food_07",
          "name": "Peanut",
          "dose": "2 peanuts",
          "dose_amount": 2,
          "dose_unit": "peanuts",
          "frequency": "daily",
          "days": [0,1,2,3,4,5,6]
        }
      ]
    }
  ]
}
```

### schedule.json
```json
{
  "week_start": "2026-04-08",
  "week_number": 1,
  "archive": [],
  "persistent_groups": [],
  "days": [
    {
      "date": "2026-04-08",
      "day": "Wednesday",
      "batches": [
        {
          "batch_id": "wed_morning",
          "time_of_day": "morning",
          "foods": [
            {
              "food_id": "food_07",
              "status": "pending",
              "confirmed_at": null,
              "rescheduled_from": null,
              "dose_pct": 100,
              "note": null,
              "moved_to": null,
              "removed": false
            }
          ],
          "groups": [
            {
              "name": "Morning Shake",
              "food_ids": ["food_01", "food_02", "food_03"],
              "status": "pending",
              "confirmed_at": null
            }
          ]
        }
      ]
    }
  ]
}
```

### Frequency values
- `"daily"` — all 7 days
- `"weekdays"` — Mon-Fri only (e.g. Rye Flour)
- `"3x_week"` — Mon/Wed/Fri
- `"3_5x_week"` — Mon-Fri
- `"1x_week"` — one assigned weekday
- `"custom"` — user-defined via day picker

### Item `days` array
- `[0,1,2,3,4,5,6]` where 0=Mon, 1=Tue... 6=Sun
- Set via day picker checkboxes in the guidelines editor
- Used by `generateNewWeek` to determine which items appear on which days

---

## Key Rules for Claude Code
- **No paid services** — everything must be free (GitHub Pages, Google Apps Script, Google Sheets)
- **Write clean, readable code** — this is a learning project for a noob, comment clearly
- **Mobile-friendly UI** — both parents use this on phones, 44px+ tap targets
- **Never delete schedule history** — only mark as removed/moved, never hard delete
- **When updating guidelines**, only update guidelines.json — do not overwrite schedule data
- **Ask before making large structural changes** to the data format
- **Use `toLocalDateStr()` helper** for all date-to-string conversion (avoids timezone bugs)
- **Blue theme** (#3b6b8a primary) — green only for confirmed checkmarks (#4a9e3f), teal for notes (#2d7d6e)
- **Session batches always visible** — morning/afternoon/evening headers show even when empty (for drag targets)
- **Moved ingredients carry forward** — when generating a new week, mirror where items actually ended up after moves, not original positions
- **Keep setup simple** — user is a noob; minimize steps, maximize clarity
- **Dual-mode data** — app works with local JSON (dev) or Google Sheets (production); check `sheetsConfig` to determine mode
- **Don't create new sheets** — connect to wife's existing Google Sheet, don't auto-create new ones
- **Fuzzy food name matching** — when syncing to sheet, match by substring (app says "Peanut", sheet has "Peanut (2)")

---

## Known Issues / Bugs to Investigate
- Viewing archived weeks allows editing (should consider read-only mode)
- `initNewWeekButton()` is dead code (buttons moved to gear editor)
- README.md is empty — needs setup instructions
- Google Sheets cloud save error handling could show more user-friendly messages
- PWA icons: using SVG only; some older Android devices may need PNG fallbacks (192x192, 512x512)
- **Sheet sync matching:** Multi-food cells (DAILY group, 1/week group) may match wrong food — the fuzzy first-word match could hit the wrong row if multiple cells contain the same word
- **Auto-sync not implemented** — checkmarks only update in the sheet when user manually taps "Sync"; not on every confirm tap

---

## What Still Needs To Be Done

### Deployment (Next Steps)
1. **Create GitHub repository** and push code
2. **Enable GitHub Pages** in repo settings (Settings > Pages > Source: main branch)
3. **Test wife's connection** — she opens the GitHub Pages URL, taps Append, enters URL + key + "mom" + sheet ID + tab name
4. **Write README.md** — setup instructions for both dev and production use

### Google Sheets Sync (Next Steps)
1. **Deploy Apps Script v5** — paste `google-apps-script.js` into script.google.com, set SECRET_KEY, deploy as new version
2. **Test single-cell marking** — confirm one food, tap Sync this week, verify ✓ appears in correct cell
3. **Test edge cases** — multi-food cells (DAILY group), 1x/week foods, moved items
4. **Handle partial dose** — currently writes "✓ 75%" for partial doses; may need different display
5. **Consider auto-sync** — optionally trigger sheet sync on every confirm (with debounce), not just manual
6. **Handle multi-food cells** — the DAILY group and 1/week group cells contain multiple food names; currently matches the first one found, which may mark all group members on the same row

### Feature Work (Future)
- Notification reminders (browser push notifications)
- Multi-child support
- Read-only mode for archived weeks
- Undo/redo system for accidental changes
- Dark mode toggle
- Proper PNG app icons (192x192 and 512x512) for broader device support
