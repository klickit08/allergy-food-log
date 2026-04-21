// ===== State =====
let guidelines = null;
let schedule = null;
let foodLookup = {};
let selectedDayIndex = 0;
let moveTarget = null;
let viewingArchiveIndex = -1; // -1 = current week, 0+ = archive index

// Google Sheets integration
let sheetsConfig = JSON.parse(localStorage.getItem("sheetsConfig") || "null");
// sheetsConfig = { scriptUrl, sheetId, sheetUrl, email }

// ===== Bootstrap =====
document.addEventListener("DOMContentLoaded", async () => {
  await loadData();
  migrateData();
  buildFoodLookup();
  autoSelectToday();
  renderSessionProgress();
  renderWeekNav();
  renderDayTabs();
  renderDayView();
  renderProgress();
  initWeekNav();
  initNewWeekButton();
  initExport();
  initGuidelinesEditor();
});

// ===== Data Loading =====

async function loadData() {
  // If connected to Google Sheets, load from there
  if (sheetsConfig && sheetsConfig.scriptUrl && sheetsConfig.key) {
    try {
      const loadUrl = sheetsConfig.scriptUrl + "?action=load&key=" + encodeURIComponent(sheetsConfig.key) + "&userId=" + encodeURIComponent(sheetsConfig.userId || "default");
      const resp = await fetch(loadUrl, { redirect: "follow" });
      const result = JSON.parse(await resp.text());
      if (result.error) throw new Error(result.error);
      if (result.schedule && result.guidelines) {
        schedule = result.schedule;
        guidelines = result.guidelines;
        // Cache locally for offline use
        localStorage.setItem("cache_schedule", JSON.stringify(schedule));
        localStorage.setItem("cache_guidelines", JSON.stringify(guidelines));
        return;
      }
      // If cloud has no data yet, fall through to local/cache
    } catch (e) {
      console.warn("Cloud load failed, trying cache:", e.message);
      // Try offline cache
      const cachedS = localStorage.getItem("cache_schedule");
      const cachedG = localStorage.getItem("cache_guidelines");
      if (cachedS && cachedG) {
        schedule = JSON.parse(cachedS);
        guidelines = JSON.parse(cachedG);
        showSaveWarning("Offline mode — changes will sync when connection returns");
        return;
      }
    }
  }

  // Fallback: load from local server (development mode)
  const [gRes, sRes] = await Promise.all([
    fetch("data/guidelines.json"),
    fetch("data/schedule.json")
  ]);
  guidelines = await gRes.json();
  schedule = await sRes.json();
}

// Migrate old data formats
function migrateData() {
  let changed = false;
  schedule.days.forEach(day => {
    day.batches.forEach(batch => {
      batch.foods.forEach(food => {
        if (food.status === undefined) {
          food.status = food.taken ? "confirmed" : "pending";
          food.confirmed_at = null;
          delete food.taken;
          changed = true;
        }
        if (food.status === "checked") {
          food.status = "pending";
          delete food.checked_at;
          changed = true;
        }
      });
    });
  });
  if (changed) saveSchedule();
}

function buildFoodLookup() {
  foodLookup = {};
  guidelines.categories.forEach(cat => {
    cat.items.forEach(item => {
      foodLookup[item.id] = {
        name: item.name,
        dose: item.dose,
        dose_amount: item.dose_amount,
        dose_unit: item.dose_unit,
        category: cat.category,
        frequency: item.frequency
      };
    });
  });
}

function autoSelectToday() {
  const today = toLocalDateStr(new Date());
  const idx = schedule.days.findIndex(d => d.date === today);
  if (idx !== -1) selectedDayIndex = idx;
}

// ===== Dose Formatting Helpers =====

// Format a numeric amount back to a human-friendly string (fractions where appropriate)
function formatAmount(num) {
  if (num === 0) return "0";
  const fractions = { 0.125: "1/8", 0.25: "1/4", 0.5: "1/2", 0.75: "3/4", 0.333: "1/3", 0.667: "2/3" };
  if (fractions[num]) return fractions[num];
  if (Number.isInteger(num)) return String(num);
  // Check for mixed numbers like 1.5
  const whole = Math.floor(num);
  const frac = num - whole;
  if (whole > 0 && fractions[+frac.toFixed(3)]) return `${whole} ${fractions[+frac.toFixed(3)]}`;
  return String(num);
}

// Build the dose label: "1 dose = 2 peanuts"
function formatDoseLabel(info, dosePct) {
  let label;
  if (info.dose_amount != null && info.dose_unit) {
    label = `1 dose = ${formatAmount(info.dose_amount)} ${info.dose_unit}`;
  } else {
    label = info.dose || "";
  }
  if (dosePct < 100) label += ` (${dosePct}%)`;
  return label;
}

// ===== Session Progress Bar =====

function renderSessionProgress() {
  const container = document.getElementById("session-progress");
  if (!guidelines.session) {
    container.innerHTML = "";
    return;
  }

  const s = guidelines.session;
  const start = new Date(s.start_date + "T00:00:00");
  const end = new Date(s.end_date + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const totalDays = Math.round((end - start) / 86400000);
  const elapsedDays = Math.max(0, Math.min(totalDays, Math.round((today - start) / 86400000)));
  const totalWeeks = Math.round(totalDays / 7);
  const currentWeek = Math.max(1, Math.min(totalWeeks, Math.ceil(elapsedDays / 7)));

  // Calculate completion-based progress across all weeks
  const allWeeks = [...(schedule.archive || []), { week_start: schedule.week_start, week_number: schedule.week_number, days: schedule.days }];
  let totalDoses = 0, completedDoses = 0;
  allWeeks.forEach(w => {
    (w.days || []).forEach(day => {
      const c = countDay(day);
      totalDoses += c.total;
      completedDoses += c.done;
    });
  });
  const pct = totalDoses > 0 ? Math.round((completedDoses / totalDoses) * 100) : 0;

  // Visit countdown
  let visitLabel = "";
  if (s.visit_dates && s.visit_dates.length > 0) {
    const nextVisit = new Date(s.visit_dates[0] + "T00:00:00");
    const daysUntil = Math.round((nextVisit - today) / 86400000);
    if (daysUntil > 0) visitLabel = ` &middot; Visit in ${daysUntil} day${daysUntil !== 1 ? "s" : ""}`;
    else if (daysUntil === 0) visitLabel = " &middot; Visit today!";
    else visitLabel = " &middot; Visit completed";
  }

  // Week markers
  let markers = "";
  for (let w = 1; w <= totalWeeks; w++) {
    const pos = (w / totalWeeks) * 100;
    const isVisitWeek = s.visit_dates && s.visit_dates.some(vd => {
      const vDate = new Date(vd + "T00:00:00");
      const weekStart = new Date(start.getTime() + (w - 1) * 7 * 86400000);
      const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
      return vDate >= weekStart && vDate < weekEnd;
    });
    markers += `<div class="session-marker ${isVisitWeek ? "visit-week" : ""}" style="left:${pos}%"></div>`;
  }

  const viewed = getViewedWeek();
  const viewedWeekNum = viewed.week_number || currentWeek;

  container.innerHTML = `
    ${s.session_number ? `<div class="session-title">Session ${s.session_number}${s.total_sessions ? ` of ${s.total_sessions}` : ""}</div>` : ""}
    <div class="session-label">Week ${viewedWeekNum} of ${totalWeeks} &middot; ${pct}% completed${visitLabel}</div>
    <div class="session-track">
      <div class="session-fill" style="width:${pct}%"></div>
      ${markers}
    </div>
  `;
}

// ===== Week Navigator =====

// Get the currently viewed week data (current or archived)
function getViewedWeek() {
  if (viewingArchiveIndex === -1) {
    return { week_start: schedule.week_start, week_number: schedule.week_number, days: schedule.days };
  }
  const arch = schedule.archive || [];
  return arch[viewingArchiveIndex] || { week_start: "", week_number: null, days: [] };
}

function renderWeekNav() {
  const viewed = getViewedWeek();
  const weekNum = viewed.week_number || "?";
  document.getElementById("week-label").textContent = `Week ${weekNum}`;

  // Date range label
  if (viewed.days && viewed.days.length > 0) {
    const first = new Date(viewed.days[0].date + "T00:00:00");
    const last = new Date(viewed.days[viewed.days.length - 1].date + "T00:00:00");
    const fmt = { month: "short", day: "numeric" };
    document.getElementById("week-dates").textContent =
      first.toLocaleDateString("en-US", fmt) + " – " + last.toLocaleDateString("en-US", fmt) + ", " + first.getFullYear();
  } else {
    document.getElementById("week-dates").textContent = "";
  }

  // Enable/disable arrows
  const archiveLen = (schedule.archive || []).length;
  const prevBtn = document.getElementById("prev-week-btn");
  const nextBtn = document.getElementById("next-week-btn");

  // Prev: disabled at oldest archive (index 0) or no archive
  prevBtn.disabled = archiveLen === 0 || viewingArchiveIndex === 0;
  // Next: always enabled (generates next week if on current)
  nextBtn.disabled = false;
}

function initWeekNav() {
  // Prev = go to older week (lower index in archive)
  document.getElementById("prev-week-btn").addEventListener("click", () => {
    const archiveLen = (schedule.archive || []).length;
    if (viewingArchiveIndex === -1) {
      // Currently viewing current week → go to newest archive (highest index)
      viewingArchiveIndex = archiveLen - 1;
    } else if (viewingArchiveIndex > 0) {
      viewingArchiveIndex--;
    }
    selectedDayIndex = 0;
    rerender();
  });

  // Next = go to newer week, or auto-generate next week if on current
  document.getElementById("next-week-btn").addEventListener("click", () => {
    const archiveLen = (schedule.archive || []).length;
    if (viewingArchiveIndex >= 0 && viewingArchiveIndex < archiveLen - 1) {
      viewingArchiveIndex++;
    } else if (viewingArchiveIndex >= 0) {
      viewingArchiveIndex = -1; // back to current week
    } else {
      // On current week → auto-generate next week (always start on Monday)
      const lastDay = schedule.days[schedule.days.length - 1];
      const nextStart = new Date(lastDay.date + "T00:00:00");
      nextStart.setDate(nextStart.getDate() + 1);
      // Align to Monday if not already
      const dow = nextStart.getDay(); // 0=Sun
      if (dow !== 1) {
        const daysToMon = dow === 0 ? 1 : (8 - dow); // days forward to next Monday
        nextStart.setDate(nextStart.getDate() + daysToMon);
      }
      const nextWeekNum = (schedule.week_number || 0) + 1;
      generateNewWeek(toLocalDateStr(nextStart), [], nextWeekNum);
      return; // generateNewWeek already rerenders
    }
    selectedDayIndex = 0;
    rerender();
  });
}

// ===== Day Tabs =====

function renderDayTabs() {
  const nav = document.getElementById("day-tabs");
  nav.innerHTML = "";
  document.getElementById("period-label").textContent = guidelines.period;

  const viewed = getViewedWeek();
  viewed.days.forEach((day, i) => {
    const btn = document.createElement("button");
    const isOffDay = day.off_day;
    btn.className = "day-tab" + (i === selectedDayIndex ? " active" : "") + (isOffDay ? " off-day" : "");

    const dateObj = new Date(day.date + "T00:00:00");
    const dayName = dateObj.toLocaleDateString("en-US", { weekday: "short" });
    const dateFormatted = dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const { done, total } = countDay(day);

    btn.innerHTML = isOffDay
      ? `${dayName}<span class="tab-date">${dateFormatted}</span><span class="tab-progress">off</span>`
      : `${dayName}<span class="tab-date">${dateFormatted}</span><span class="tab-progress">${done}/${total}</span>`;

    btn.addEventListener("click", () => { selectedDayIndex = i; rerender(); });
    nav.appendChild(btn);
  });
}

// ===== Day View =====

function renderDayView() {
  const container = document.getElementById("day-view");
  const viewed = getViewedWeek();
  const day = viewed.days[selectedDayIndex];
  container.innerHTML = "";

  if (!day) {
    container.innerHTML = '<div class="empty-day">No schedule data for this week.</div>';
    return;
  }

  if (day.off_day) {
    container.innerHTML = `<div class="empty-day">Off day — ${day.off_reason || "no doses scheduled"}</div>`;
    return;
  }

  if (!day.batches || day.batches.length === 0) {
    container.innerHTML = '<div class="empty-day">No doses scheduled for this day.</div>';
    return;
  }

  // Always show all session batches (morning/afternoon/evening) so items can be dragged into them
  const visibleBatches = day.batches;

  visibleBatches.forEach(batch => {
    const batchIdx = day.batches.indexOf(batch);
    const card = document.createElement("div");
    card.className = "batch-card";
    card.setAttribute("data-batch-idx", batchIdx);

    const activeFoods = batch.foods.filter(f => !f.removed && !f.moved_to);
    const confirmedCount = activeFoods.filter(f => f.status === "confirmed").length;
    const allConfirmed = activeFoods.length > 0 && confirmedCount === activeFoods.length;

    // Batch header
    const header = document.createElement("div");
    header.className = "batch-header";
    // Count groups as single items for progress
    const groups = batch.groups || [];
    const groupedIds = new Set();
    groups.forEach(g => g.food_ids.forEach(id => groupedIds.add(id)));
    const ungroupedActive = activeFoods.filter(f => !groupedIds.has(f.food_id));
    const totalItems = ungroupedActive.length + groups.length;
    const doneItems = ungroupedActive.filter(f => f.status === "confirmed").length + groups.filter(g => g.status === "confirmed").length;
    const allDone = totalItems > 0 && doneItems === totalItems;

    header.innerHTML = `
      <span class="batch-time">${batch.time_of_day}</span>
      <div class="batch-header-right">
        <span class="batch-count">${doneItems}/${totalItems} done</span>
        <button class="select-all-btn ${allDone ? "all-confirmed" : ""}">${allDone ? "Undo All" : "Select All"}</button>
        <button class="group-btn" title="Group ingredients">&#9776;</button>
        <button class="add-ingredient-btn" title="Add ingredient">+</button>
      </div>
    `;

    header.querySelector(".select-all-btn").addEventListener("click", () => {
      const now = new Date().toISOString();
      if (allDone) {
        ungroupedActive.forEach(f => { f.status = "pending"; f.confirmed_at = null; });
        groups.forEach(g => { g.status = "pending"; g.confirmed_at = null; });
      } else {
        ungroupedActive.forEach(f => {
          if (f.status !== "confirmed") {
            // Skip items with reduced dose that have no note (require individual confirmation)
            const pct = f.dose_pct != null ? f.dose_pct : 100;
            if (pct < 100 && !f.note) return;
            f.status = "confirmed";
            f.confirmed_at = now;
          }
        });
        groups.forEach(g => {
          if (g.status !== "confirmed") { g.status = "confirmed"; g.confirmed_at = now; }
        });
      }
      saveSchedule();
      rerender();
    });

    // Add ingredient button
    header.querySelector(".add-ingredient-btn").addEventListener("click", () => {
      showAddIngredientModal(batch, batchIdx);
    });

    // Group button
    header.querySelector(".group-btn").addEventListener("click", () => {
      showCreateGroupModal(batch, batchIdx, day);
    });

    card.appendChild(header);

    // Render groups first
    groups.forEach((group, groupIdx) => {
      const groupRow = document.createElement("div");
      const isConfirmed = group.status === "confirmed";
      const isGroupMoved = !!group.moved_to;
      groupRow.className = `group-card ${isConfirmed ? "group-confirmed" : ""}${isGroupMoved ? " group-moved-away" : ""}`;

      const memberNames = group.food_ids.map(id => {
        const info = foodLookup[id] || { name: id };
        return `<span class="group-member">${escapeHtml(info.name)}</span>`;
      }).join("");

      let groupTimestamp = "";
      if (isConfirmed && group.confirmed_at) {
        const time = new Date(group.confirmed_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        groupTimestamp = `<div class="food-timestamp">Confirmed at ${time}</div>`;
      }

      let groupNote = "";
      if (group.note) {
        groupNote = `<div class="food-note">${escapeHtml(group.note)}</div>`;
      }

      let movedLabel = "";
      if (isGroupMoved) {
        movedLabel = `<div class="food-moved-label">Moved to ${group.moved_to}</div>`;
      }

      let rescheduledLabel = "";
      if (group.rescheduled_from) {
        rescheduledLabel = `<div class="food-rescheduled-note">Moved from ${group.rescheduled_from}</div>`;
      }

      groupRow.innerHTML = `
        <button class="check-btn group-check" aria-label="Toggle ${group.name}">${isConfirmed ? "&#10003;" : ""}</button>
        <div class="group-info">
          <div class="group-name">${escapeHtml(group.name)}</div>
          <div class="group-members">${memberNames}</div>
          ${groupTimestamp}
          ${rescheduledLabel}
          ${groupNote}
          ${movedLabel}
        </div>
        <div class="food-actions">
          <button class="action-btn note-btn ${group.note ? "has-note" : ""}" title="Add/edit note">&#128221;</button>
          <button class="action-btn move-btn" title="Move group">&#8594;</button>
          <button class="action-btn ungroup-btn" title="Ungroup">&#10005;</button>
        </div>
      `;

      if (isGroupMoved) {
        // Moved groups are non-interactive except visually
        card.appendChild(groupRow);
        return;
      }

      // Toggle group confirmed
      groupRow.querySelector(".group-check").addEventListener("click", () => {
        if (group.status === "confirmed") {
          group.status = "pending";
          group.confirmed_at = null;
        } else {
          group.status = "confirmed";
          group.confirmed_at = new Date().toISOString();
        }
        saveSchedule();
        rerender();
      });

      // Group note
      groupRow.querySelector(".note-btn").addEventListener("click", () => {
        showGroupNoteModal(group);
      });

      // Move group
      groupRow.querySelector(".move-btn").addEventListener("click", () => {
        showMoveGroupModal(group, groupIdx, batch, batchIdx);
      });

      // Ungroup
      groupRow.querySelector(".ungroup-btn").addEventListener("click", () => {
        if (confirm(`Ungroup "${group.name}"? Items will return to the individual list.`)) {
          batch.groups.splice(groupIdx, 1);
          saveSchedule();
          rerender();
        }
      });

      card.appendChild(groupRow);
    });

    // Food items (skip grouped ones)
    batch.foods.forEach((food, foodIdx) => {
      if (food.removed) return;
      if (groupedIds.has(food.food_id)) return; // skip grouped items

      const info = foodLookup[food.food_id] || { name: food.food_id, dose: "" };
      const isMovedAway = !!food.moved_to;

      // Grayed-out moved-away row
      if (isMovedAway) {
        const row = document.createElement("div");
        row.className = "food-item status-moved-away";
        row.innerHTML = `
          <div class="check-btn moved-away-icon">&#8594;</div>
          <div class="food-info">
            <div class="food-name">${info.name}</div>
            <div class="food-moved-label">Moved to ${food.moved_to}</div>
            ${food.note ? `<div class="food-note">${escapeHtml(food.note)}</div>` : ""}
          </div>
        `;
        card.appendChild(row);
        return;
      }

      // Normal active row
      const dosePct = food.dose_pct != null ? food.dose_pct : 100;
      const isMovedIn = !!food.rescheduled_from;
      const baseStatus = food.status || "pending";
      const displayStatus = (baseStatus === "pending" && isMovedIn) ? "rescheduled" : baseStatus;

      // Category color class
      const catClass = info.category === "Medications" ? "cat-med"
        : (info.frequency === "daily" || info.frequency === "weekdays") ? "cat-daily"
        : info.frequency === "1x_week" ? "cat-weekly" : "cat-multi";

      const row = document.createElement("div");
      row.className = `food-item status-${displayStatus} ${catClass}` + (isMovedIn ? " moved-in" : "");

      let icon = "";
      if (displayStatus === "confirmed") icon = "&#10003;";
      else if (displayStatus === "rescheduled") icon = "&#8635;";

      let rescheduledNote = "";
      if (isMovedIn) rescheduledNote = `<div class="food-rescheduled-note">Moved from ${food.rescheduled_from}</div>`;

      let noteBadge = "", noteDisplay = "";
      if (food.note) {
        noteBadge = `<span class="note-badge" title="${escapeAttr(food.note)}">&#128221;</span>`;
        noteDisplay = `<div class="food-note">${escapeHtml(food.note)}</div>`;
      }

      let timestampDisplay = "";
      if (baseStatus === "confirmed" && food.confirmed_at) {
        const time = new Date(food.confirmed_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        timestampDisplay = `<div class="food-timestamp">Confirmed at ${time}</div>`;
      }

      const doseLabel = formatDoseLabel(info, dosePct);

      row.setAttribute("data-food-idx", foodIdx);
      row.innerHTML = `
        <div class="drag-handle" title="Hold to reorder">&#8942;&#8942;</div>
        <button class="check-btn" aria-label="Toggle ${info.name}">${icon}</button>
        <div class="food-info">
          <div class="food-name-row">
            <span class="food-name">${info.name}</span>
            <span class="freq-badge">${getFreqBadge(food.food_id)}</span>
            ${noteBadge}
          </div>
          <div class="food-dose food-dose-editable" tabindex="0" title="Tap to edit dose">
            <span class="dose-display">${doseLabel}</span>
            <span class="dose-edit-hint">tap to edit</span>
          </div>
          ${timestampDisplay}
          ${rescheduledNote}
          ${noteDisplay}
          <div class="slider-row">
            <input type="range" class="dose-slider" min="0" max="100" step="25" value="${dosePct}"
              aria-label="Dose amount for ${info.name}">
            <span class="slider-value">${dosePct}%</span>
          </div>
        </div>
        <div class="food-actions">
          <button class="action-btn note-btn ${food.note ? "has-note" : ""}" title="Add/edit note">&#128221;</button>
          <button class="action-btn move-btn" title="Move to future day">&#8594;</button>
          <button class="action-btn remove-btn" title="Remove">&#10005;</button>
        </div>
      `;

      // --- Confirm/undo ---
      row.querySelector(".check-btn").addEventListener("click", () => {
        if (food.status === "confirmed") {
          food.status = "pending";
          food.confirmed_at = null;
        } else {
          food.status = "confirmed";
          food.confirmed_at = new Date().toISOString();
        }
        saveSchedule();
        rerender();
      });

      // --- Dose slider (unchecks confirmed, requires note for <100%) ---
      const slider = row.querySelector(".dose-slider");
      const sliderLabel = row.querySelector(".slider-value");
      slider.addEventListener("input", () => { sliderLabel.textContent = slider.value + "%"; });
      slider.addEventListener("change", () => {
        const newPct = parseInt(slider.value);
        // Uncheck if confirmed
        if (food.status === "confirmed") {
          food.status = "pending";
          food.confirmed_at = null;
        }
        if (newPct < 100 && !food.note) {
          showDoseNoteModal(food, info, newPct);
        } else {
          food.dose_pct = newPct;
          saveSchedule();
          rerender();
        }
      });

      // --- Inline dose editing ---
      row.querySelector(".food-dose-editable").addEventListener("click", () => {
        showDoseEditModal(food.food_id, info);
      });

      // --- Note/Move/Remove ---
      row.querySelector(".note-btn").addEventListener("click", () => showNoteModal(food, info));
      row.querySelector(".move-btn").addEventListener("click", () => {
        moveTarget = { dayIdx: selectedDayIndex, batchIdx, foodIdx };
        showMoveModal(food, info);
      });
      row.querySelector(".remove-btn").addEventListener("click", () => showRemoveModal(food, info));

      card.appendChild(row);
    });

    container.appendChild(card);
  });

  // Initialize cross-batch drag-and-drop for the entire day view
  initCrossBatchDrag(container);
}

// ===== Propagate Ingredient Order to Future Days =====
// When the user reorders or moves items on one day, apply the same order
// to all following days in the week so they stay consistent.
function propagateOrderToFutureDays(sourceDay, sourceDayIndex) {
  const viewed = getViewedWeek();

  // Build the order map from the source day: for each batch time_of_day,
  // record the food_id order
  const orderByBatch = {};
  sourceDay.batches.forEach(b => {
    orderByBatch[b.time_of_day] = b.foods
      .filter(f => !f.removed && !f.moved_to)
      .map(f => f.food_id);
  });

  // Apply to all days AFTER the source day
  for (let i = sourceDayIndex + 1; i < viewed.days.length; i++) {
    const futureDay = viewed.days[i];
    if (futureDay.off_day) continue;

    futureDay.batches.forEach(batch => {
      const desiredOrder = orderByBatch[batch.time_of_day];
      if (!desiredOrder || desiredOrder.length === 0) return;

      // Sort the batch's foods to match the desired order
      // Foods not in the desired order stay at the end
      const activeFoods = batch.foods.filter(f => !f.removed && !f.moved_to);
      const inactiveFoods = batch.foods.filter(f => f.removed || f.moved_to);

      activeFoods.sort((a, b) => {
        const idxA = desiredOrder.indexOf(a.food_id);
        const idxB = desiredOrder.indexOf(b.food_id);
        // Items in the order come first, in order; items not in the order go to end
        if (idxA === -1 && idxB === -1) return 0;
        if (idxA === -1) return 1;
        if (idxB === -1) return -1;
        return idxA - idxB;
      });

      // Rebuild the foods array: sorted active + inactive
      batch.foods = [...activeFoods, ...inactiveFoods];
    });
  }
}

// ===== Cross-Batch Drag and Drop =====
// Allows dragging items between morning/afternoon/evening sessions and reordering within

function initCrossBatchDrag(container) {
  const viewed = getViewedWeek();
  const day = viewed.days[selectedDayIndex];
  if (!day || day.off_day) return;

  // All draggable rows and all batch cards (drop zones)
  const allRows = container.querySelectorAll(".food-item[data-food-idx]:not(.status-moved-away)");
  const allBatchCards = container.querySelectorAll(".batch-card");

  // Batch cards already have data-batch-idx from render

  let dragSrc = null; // { batchIdx, foodIdx, row }

  allRows.forEach(row => {
    const handle = row.querySelector(".drag-handle");
    if (!handle) return;

    const foodIdx = parseInt(row.getAttribute("data-food-idx"));
    const batchCard = row.closest(".batch-card");
    const batchIdx = parseInt(batchCard.getAttribute("data-batch-idx"));

    function startDrag(row, batchIdx, foodIdx) {
      dragSrc = { batchIdx, foodIdx, row };
      row.classList.add("dragging");
    }

    function updateDropIndicators(y) {
      // Clear all
      allRows.forEach(r => r.classList.remove("drag-over-top", "drag-over-bottom"));
      allBatchCards.forEach(c => c.classList.remove("batch-drop-target"));

      let found = false;
      allRows.forEach(r => {
        const rect = r.getBoundingClientRect();
        if (y >= rect.top && y <= rect.bottom) {
          const mid = rect.top + rect.height / 2;
          if (y < mid) r.classList.add("drag-over-top");
          else r.classList.add("drag-over-bottom");
          found = true;
        }
      });

      // If not over a row, highlight the batch card we're over (for dropping into empty batches)
      if (!found) {
        allBatchCards.forEach(c => {
          const rect = c.getBoundingClientRect();
          if (y >= rect.top && y <= rect.bottom) {
            c.classList.add("batch-drop-target");
          }
        });
      }
    }

    function executeDrop(y) {
      allRows.forEach(r => r.classList.remove("drag-over-top", "drag-over-bottom"));
      allBatchCards.forEach(c => c.classList.remove("batch-drop-target"));
      if (!dragSrc) return;
      dragSrc.row.classList.remove("dragging");

      const srcBatch = day.batches[dragSrc.batchIdx];
      const food = srcBatch.foods[dragSrc.foodIdx];

      // Check if dropped on a specific row
      let targetRow = null;
      allRows.forEach(r => {
        const rect = r.getBoundingClientRect();
        if (y >= rect.top && y <= rect.bottom) targetRow = r;
      });

      if (targetRow) {
        const tgtBatchCard = targetRow.closest(".batch-card");
        const tgtBatchIdx = parseInt(tgtBatchCard.getAttribute("data-batch-idx"));
        const tgtFoodIdx = parseInt(targetRow.getAttribute("data-food-idx"));
        const tgtBatch = day.batches[tgtBatchIdx];
        const rect = targetRow.getBoundingClientRect();
        const insertBefore = y < rect.top + rect.height / 2;

        if (tgtBatchIdx === dragSrc.batchIdx) {
          // Same batch: reorder
          const item = srcBatch.foods.splice(dragSrc.foodIdx, 1)[0];
          let insertIdx = tgtFoodIdx;
          if (dragSrc.foodIdx < tgtFoodIdx) insertIdx--;
          if (!insertBefore) insertIdx++;
          srcBatch.foods.splice(insertIdx, 0, item);
        } else {
          // Cross-batch: move item
          const item = srcBatch.foods.splice(dragSrc.foodIdx, 1)[0];
          let insertIdx = tgtFoodIdx;
          if (!insertBefore) insertIdx++;
          tgtBatch.foods.splice(insertIdx, 0, item);
        }
      } else {
        // Check if dropped on an empty batch card
        let tgtBatchIdx = null;
        allBatchCards.forEach(c => {
          const rect = c.getBoundingClientRect();
          if (y >= rect.top && y <= rect.bottom) tgtBatchIdx = parseInt(c.getAttribute("data-batch-idx"));
        });

        if (tgtBatchIdx !== null && tgtBatchIdx !== dragSrc.batchIdx) {
          const item = srcBatch.foods.splice(dragSrc.foodIdx, 1)[0];
          day.batches[tgtBatchIdx].foods.push(item);
        }
      }

      dragSrc = null;
      // Propagate the new order to all following days in the week
      propagateOrderToFutureDays(day, selectedDayIndex);
      saveSchedule();
      rerender();
    }

    // --- Touch ---
    let touchStartY = 0, isDragging = false, holdTimer = null;

    handle.addEventListener("touchstart", (e) => {
      touchStartY = e.touches[0].clientY;
      holdTimer = setTimeout(() => {
        isDragging = true;
        startDrag(row, batchIdx, foodIdx);
        e.preventDefault();
      }, 300);
    }, { passive: false });

    handle.addEventListener("touchmove", (e) => {
      if (!isDragging) {
        if (Math.abs(e.touches[0].clientY - touchStartY) > 10) clearTimeout(holdTimer);
        return;
      }
      e.preventDefault();
      updateDropIndicators(e.touches[0].clientY);
    }, { passive: false });

    handle.addEventListener("touchend", (e) => {
      clearTimeout(holdTimer);
      if (!isDragging) return;
      isDragging = false;
      executeDrop(e.changedTouches[0].clientY);
    });

    // --- Mouse ---
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      startDrag(row, batchIdx, foodIdx);

      function onMouseMove(ev) { updateDropIndicators(ev.clientY); }
      function onMouseUp(ev) {
        document.removeEventListener("mousemove", onMouseMove);
        document.removeEventListener("mouseup", onMouseUp);
        executeDrop(ev.clientY);
      }
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    });
  });
}

// ===== Group Note Modal =====

function showGroupNoteModal(group) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Note for "${escapeHtml(group.name)}"</div>
      <div class="modal-note-section">
        <textarea id="group-note" class="modal-textarea" rows="3" placeholder="e.g. Blended with banana">${group.note ? escapeHtml(group.note) : ""}</textarea>
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn">Save Note</button>
        ${group.note ? '<button class="modal-delete-note-btn">Remove Note</button>' : ""}
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector("#group-note").focus();
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelector(".modal-save-btn").addEventListener("click", () => {
    group.note = overlay.querySelector("#group-note").value.trim() || null;
    saveSchedule();
    rerender();
    removeModal();
  });

  const delBtn = overlay.querySelector(".modal-delete-note-btn");
  if (delBtn) delBtn.addEventListener("click", () => {
    group.note = null;
    saveSchedule();
    rerender();
    removeModal();
  });
}

// ===== Move Group Modal =====

function showMoveGroupModal(group, groupIdx, sourceBatch, sourceBatchIdx) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  const viewed = getViewedWeek();
  let optionsHtml = "";
  viewed.days.forEach((day, dayIdx) => {
    if (day.off_day || dayIdx < selectedDayIndex) return; // no past days
    const dateObj = new Date(day.date + "T00:00:00");
    const dayLabel = dateObj.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    day.batches.forEach((batch, batchIdx) => {
      if (dayIdx === selectedDayIndex && batchIdx === sourceBatchIdx) return;
      optionsHtml += `<button class="modal-option" data-day="${dayIdx}" data-batch="${batchIdx}">
        ${dayLabel} &mdash; ${batch.time_of_day}
      </button>`;
    });
  });

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Move "${escapeHtml(group.name)}" to:</div>
      <div class="modal-note-section">
        <label class="modal-label" for="move-group-note">Add a note (optional):</label>
        <textarea id="move-group-note" class="modal-textarea" rows="2" placeholder="e.g. Mixing later today">${group.note ? escapeHtml(group.note) : ""}</textarea>
      </div>
      <div class="modal-options">${optionsHtml}</div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelectorAll(".modal-option").forEach(btn => {
    btn.addEventListener("click", () => {
      const note = overlay.querySelector("#move-group-note").value.trim();
      const targetDayIdx = parseInt(btn.dataset.day);
      const targetBatchIdx = parseInt(btn.dataset.batch);
      removeModal();

      // Move the group: gray out original, copy to target
      const sourceDay = viewed.days[selectedDayIndex];
      const srcLabel = new Date(sourceDay.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" }) + " " + sourceBatch.time_of_day;
      const targetDay = viewed.days[targetDayIdx];
      const targetBatch = targetDay.batches[targetBatchIdx];
      const tgtLabel = new Date(targetDay.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" }) + " " + targetBatch.time_of_day;

      group.moved_to = tgtLabel;
      if (note) group.note = note;

      if (!targetBatch.groups) targetBatch.groups = [];
      targetBatch.groups.push({
        name: group.name,
        food_ids: [...group.food_ids],
        status: "pending",
        confirmed_at: null,
        rescheduled_from: srcLabel,
        ...(note ? { note } : {})
      });

      saveSchedule();
      rerender();
    });
  });
}

// ===== Create Group =====

function showCreateGroupModal(batch, batchIdx, day) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  // Available: ungrouped, active items in this batch
  const groups = batch.groups || [];
  const groupedIds = new Set();
  groups.forEach(g => g.food_ids.forEach(id => groupedIds.add(id)));

  const available = batch.foods.filter(f => !f.removed && !f.moved_to && !groupedIds.has(f.food_id));

  let itemsHtml = available.map(f => {
    const info = foodLookup[f.food_id] || { name: f.food_id };
    return `<label class="off-day-toggle">
      <input type="checkbox" class="group-food-cb" data-food-id="${f.food_id}">
      <span>${escapeHtml(info.name)}</span>
    </label>`;
  }).join("");

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Create Group</div>
      <div class="modal-note-section">
        <label class="modal-label">Group name:</label>
        <input type="text" id="group-name" class="modal-input" placeholder="e.g. Morning Shake, Seed Mix">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Select ingredients to group:</label>
        <div class="off-days-list">${itemsHtml}</div>
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn" id="create-group-btn">Create Group</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector("#group-name").focus();
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelector("#create-group-btn").addEventListener("click", () => {
    const name = overlay.querySelector("#group-name").value.trim();
    if (!name) {
      overlay.querySelector("#group-name").classList.add("modal-textarea-error");
      return;
    }

    const selectedIds = [];
    overlay.querySelectorAll(".group-food-cb:checked").forEach(cb => {
      selectedIds.push(cb.dataset.foodId);
    });
    if (selectedIds.length < 2) {
      alert("Select at least 2 ingredients to group.");
      return;
    }

    removeModal();
    // Ask: apply to this session only, or all same sessions for remaining weeks?
    showGroupScopeModal(name, selectedIds, batch, batchIdx, day);
  });
}

function showGroupScopeModal(groupName, foodIds, batch, batchIdx, day) {
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Apply "${groupName}" group to:</div>
      <div class="modal-options">
        <button class="modal-option" id="group-this-only">This session only
          <div class="modal-option-desc">Group only in today's ${batch.time_of_day} session</div>
        </button>
        <button class="modal-option" id="group-same-session">Same session every day this week
          <div class="modal-option-desc">Group in every ${batch.time_of_day} session for the rest of the week</div>
        </button>
        <button class="modal-option" id="group-all-weeks">Same session every day until next visit
          <div class="modal-option-desc">Group in every ${batch.time_of_day} session across all remaining weeks</div>
        </button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  function createGroup(b) {
    if (!b.groups) b.groups = [];
    if (b.groups.some(g => g.name.toLowerCase() === groupName.toLowerCase())) return;
    b.groups.push({
      name: groupName,
      food_ids: [...foodIds],
      status: "pending",
      confirmed_at: null
    });
  }

  // Find or create matching batch in a day, adding missing food items if needed
  function findOrCreateBatch(d, timeOfDay) {
    let b = d.batches.find(b => b.time_of_day === timeOfDay);
    if (!b) {
      const prefix = d.day.slice(0, 3).toLowerCase();
      b = { batch_id: `${prefix}_${timeOfDay}`, time_of_day: timeOfDay, foods: [] };
      d.batches.push(b);
    }
    // Ensure all grouped food_ids exist in the batch
    foodIds.forEach(id => {
      if (!b.foods.some(f => f.food_id === id && !f.removed)) {
        b.foods.push({ food_id: id, status: "pending", confirmed_at: null, rescheduled_from: null });
      }
    });
    return b;
  }

  overlay.querySelector("#group-this-only").addEventListener("click", () => {
    createGroup(batch);
    saveSchedule();
    rerender();
    removeModal();
  });

  overlay.querySelector("#group-same-session").addEventListener("click", () => {
    const viewed = getViewedWeek();
    viewed.days.forEach(d => {
      if (d.off_day) return;
      const b = findOrCreateBatch(d, batch.time_of_day);
      createGroup(b);
    });
    saveSchedule();
    rerender();
    removeModal();
  });

  overlay.querySelector("#group-all-weeks").addEventListener("click", () => {
    console.log("[Group] Creating group '" + groupName + "' on all days, foods:", foodIds);
    let created = 0;
    schedule.days.forEach(d => {
      if (d.off_day) return;
      const b = findOrCreateBatch(d, batch.time_of_day);
      console.log("[Group] Day " + d.date + " batch " + b.time_of_day + " groups before:", JSON.stringify(b.groups || []));
      createGroup(b);
      console.log("[Group] Day " + d.date + " groups after:", JSON.stringify(b.groups));
      created++;
    });
    console.log("[Group] Created on " + created + " days");

    // Store as a "persistent group" so new weeks inherit it
    if (!schedule.persistent_groups) schedule.persistent_groups = [];
    if (!schedule.persistent_groups.some(g => g.name === groupName && g.time_of_day === batch.time_of_day)) {
      schedule.persistent_groups.push({
        name: groupName,
        food_ids: [...foodIds],
        time_of_day: batch.time_of_day
      });
    }

    saveSchedule();
    rerender();
    removeModal();
    console.log("[Group] Done. Current day groups:", JSON.stringify(schedule.days[selectedDayIndex].batches[0].groups));
  });
}

// ===== Add Ingredient to Batch =====

function showAddIngredientModal(batch, batchIdx) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  // Show only items currently in this batch (grayed out reference list)
  let optionsHtml = "";
  const activeFoods = batch.foods.filter(f => !f.removed && !f.moved_to);
  activeFoods.forEach(f => {
    const info = foodLookup[f.food_id] || { name: f.food_id, dose_amount: null, dose_unit: "" };
    const label = info.dose_amount != null
      ? `${info.name} — ${formatAmount(info.dose_amount)} ${info.dose_unit || ""}`
      : info.name;
    optionsHtml += `<div class="modal-option" style="opacity:0.5; pointer-events:none; font-size:0.85rem;">
      ${escapeHtml(label)}
    </div>`;
  });

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Add ingredient to ${batch.time_of_day}</div>
      <div class="modal-note-section custom-item-section">
        <label class="modal-label">Add a new item:</label>
        <div class="custom-item-row">
          <input type="text" id="custom-name" class="modal-input" placeholder="Name" style="flex:2">
          <input type="number" id="custom-amount" class="modal-input" placeholder="Amt" step="any" inputmode="decimal" style="width:60px">
          <input type="text" id="custom-unit" class="modal-input" placeholder="Unit" style="flex:1">
          <button class="modal-save-btn custom-add-btn" style="flex-shrink:0;padding:10px 14px">Add</button>
        </div>
      </div>
      <div class="modal-options">${optionsHtml}</div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  // Add custom item
  overlay.querySelector(".custom-add-btn").addEventListener("click", () => {
    const name = overlay.querySelector("#custom-name").value.trim();
    if (!name) { overlay.querySelector("#custom-name").classList.add("modal-textarea-error"); return; }
    const amount = parseFloat(overlay.querySelector("#custom-amount").value) || null;
    const unit = overlay.querySelector("#custom-unit").value.trim() || "serving";

    // Create a new food id and add to guidelines
    const customId = "custom_" + Date.now();
    let customCat = guidelines.categories.find(c => c.category === "Custom Items");
    if (!customCat) {
      customCat = { category: "Custom Items", frequency: "daily", items: [] };
      guidelines.categories.push(customCat);
    }
    customCat.items.push({
      id: customId, name, dose: amount != null ? `${formatAmount(amount)} ${unit}` : name,
      dose_amount: amount, dose_unit: unit, frequency: "daily"
    });
    saveGuidelines();
    buildFoodLookup();

    // Add to all days this week
    const viewed = getViewedWeek();
    viewed.days.forEach(d => {
      if (d.off_day) return;
      let b = d.batches.find(b => b.time_of_day === batch.time_of_day);
      if (!b) {
        const prefix = d.day.slice(0, 3).toLowerCase();
        b = { batch_id: `${prefix}_${batch.time_of_day}`, time_of_day: batch.time_of_day, foods: [], groups: [] };
        d.batches.push(b);
      }
      if (!b.foods.some(f => f.food_id === customId && !f.removed)) {
        b.foods.push({ food_id: customId, status: "pending", confirmed_at: null, rescheduled_from: null });
      }
    });

    removeModal();
    saveSchedule();
    rerender();
  });
}

// ===== Add Ingredient Scope Modal =====
// After picking an ingredient, ask where to add it: today only, all days this week, or all weeks

function showAddIngredientScopeModal(foodId, sourceBatch) {
  const info = foodLookup[foodId] || { name: foodId };
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Add "${info.name}" to:</div>
      <div class="modal-options">
        <button class="modal-option" id="add-today-only">This session only
          <div class="modal-option-desc">Add only to today's ${sourceBatch.time_of_day} session</div>
        </button>
        <button class="modal-option" id="add-all-days">All days this week
          <div class="modal-option-desc">Add to every ${sourceBatch.time_of_day} session this week</div>
        </button>
        <button class="modal-option" id="add-all-weeks">All days in this session
          <div class="modal-option-desc">Add to every ${sourceBatch.time_of_day} session across all remaining weeks</div>
        </button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  function addToBatch(b) {
    if (b.foods.some(f => f.food_id === foodId && !f.removed)) return; // already exists
    b.foods.push({ food_id: foodId, status: "pending", confirmed_at: null, rescheduled_from: null });
  }

  function findOrCreateBatch(day, timeOfDay) {
    let b = day.batches.find(b => b.time_of_day === timeOfDay);
    if (!b) {
      const prefix = day.day.slice(0, 3).toLowerCase();
      b = { batch_id: `${prefix}_${timeOfDay}`, time_of_day: timeOfDay, foods: [], groups: [] };
      day.batches.push(b);
    }
    return b;
  }

  // Today only
  overlay.querySelector("#add-today-only").addEventListener("click", () => {
    addToBatch(sourceBatch);
    removeModal();
    saveSchedule();
    rerender();
  });

  // All days this week
  overlay.querySelector("#add-all-days").addEventListener("click", () => {
    const viewed = getViewedWeek();
    viewed.days.forEach(d => {
      if (d.off_day) return;
      const b = findOrCreateBatch(d, sourceBatch.time_of_day);
      addToBatch(b);
    });
    removeModal();
    saveSchedule();
    rerender();
  });

  // All days in this session (current + future weeks)
  overlay.querySelector("#add-all-weeks").addEventListener("click", () => {
    schedule.days.forEach(d => {
      if (d.off_day) return;
      const b = findOrCreateBatch(d, sourceBatch.time_of_day);
      addToBatch(b);
    });
    removeModal();
    saveSchedule();
    rerender();
  });
}

// ===== Dose Edit Modal (edit guidelines dose_amount) =====

function showDoseEditModal(foodId, info) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  const currentAmount = info.dose_amount != null ? info.dose_amount : "";
  const currentUnit = info.dose_unit || "";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Edit dose for "${info.name}"</div>
      <div class="dose-edit-form">
        <label class="modal-label">Amount:</label>
        <input type="number" id="edit-dose-amount" class="modal-input" value="${currentAmount}" step="any" inputmode="decimal">
        <label class="modal-label">Unit:</label>
        <input type="text" id="edit-dose-unit" class="modal-input" value="${escapeAttr(currentUnit)}" placeholder="e.g. peanuts, tsp, ml">
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn">Save</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector("#edit-dose-amount").focus();

  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelector(".modal-save-btn").addEventListener("click", () => {
    const newAmount = parseFloat(overlay.querySelector("#edit-dose-amount").value);
    const newUnit = overlay.querySelector("#edit-dose-unit").value.trim();
    if (isNaN(newAmount) || !newUnit) return;

    const oldAmount = info.dose_amount;

    // Update in guidelines
    guidelines.categories.forEach(cat => {
      cat.items.forEach(item => {
        if (item.id === foodId) {
          item.dose_amount = newAmount;
          item.dose_unit = newUnit;
          item.dose = `${formatAmount(newAmount)} ${newUnit}`;
        }
      });
    });

    // Dose decrease warning
    if (oldAmount != null && newAmount < oldAmount) {
      showDoseWarning(info.name, oldAmount, newAmount, newUnit);
    }

    buildFoodLookup();
    saveGuidelines();
    rerender();
    removeModal();
  });
}

// ===== Dose Note Modal =====

function showDoseNoteModal(food, info, newPct) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Note required for ${newPct}% dose</div>
      <p class="modal-subtitle">Please explain why the dose for "${info.name}" was reduced.</p>
      <div class="modal-note-section">
        <textarea id="dose-note" class="modal-textarea" rows="2" placeholder="e.g. Only ate half, refused the rest"></textarea>
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn">Save</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector("#dose-note").focus();

  overlay.querySelector(".modal-save-btn").addEventListener("click", () => {
    const val = overlay.querySelector("#dose-note").value.trim();
    if (!val) {
      overlay.querySelector("#dose-note").classList.add("modal-textarea-error");
      overlay.querySelector("#dose-note").placeholder = "A note is required";
      return;
    }
    food.dose_pct = newPct;
    food.note = val;
    saveSchedule();
    rerender();
    removeModal();
  });

  function cancelDose() { removeModal(); renderDayView(); }
  overlay.querySelector(".modal-cancel").addEventListener("click", cancelDose);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) cancelDose(); });
}

// ===== Note Modal =====

function showNoteModal(food, info) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Note for "${info.name}"</div>
      <div class="modal-note-section">
        <textarea id="item-note" class="modal-textarea" rows="3" placeholder="e.g. Only ate half, will try again later">${food.note ? escapeHtml(food.note) : ""}</textarea>
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn">Save Note</button>
        ${food.note ? '<button class="modal-delete-note-btn">Remove Note</button>' : ""}
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector("#item-note").focus();

  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelector(".modal-save-btn").addEventListener("click", () => {
    food.note = overlay.querySelector("#item-note").value.trim() || null;
    saveSchedule();
    rerender();
    removeModal();
  });

  const delBtn = overlay.querySelector(".modal-delete-note-btn");
  if (delBtn) delBtn.addEventListener("click", () => {
    food.note = null;
    saveSchedule();
    rerender();
    removeModal();
  });
}

// ===== Move Modal =====

function showMoveModal(food, info) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  const viewed = getViewedWeek();
  const sourceDayIdx = moveTarget.dayIdx;

  // Build options: same day (other sessions) + all other days in the week
  let sameDayHtml = "";
  let otherDayHtml = "";

  viewed.days.forEach((day, dayIdx) => {
    if (day.off_day) return;

    const dateObj = new Date(day.date + "T00:00:00");
    const dayLabel = dateObj.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

    day.batches.forEach((batch, batchIdx) => {
      if (dayIdx === moveTarget.dayIdx && batchIdx === moveTarget.batchIdx) return;
      const btn = `<button class="modal-option" data-day="${dayIdx}" data-batch="${batchIdx}" data-same="${dayIdx === sourceDayIdx ? "1" : "0"}">
        ${dayLabel} &mdash; ${batch.time_of_day}
      </button>`;
      if (dayIdx === sourceDayIdx) sameDayHtml += btn;
      else otherDayHtml += btn;
    });
  });

  let sectionsHtml = "";
  if (sameDayHtml) sectionsHtml += `<div class="modal-label">Same day:</div><div class="modal-options">${sameDayHtml}</div>`;
  if (otherDayHtml) sectionsHtml += `<div class="modal-label" style="margin-top:10px">Other days:</div><div class="modal-options">${otherDayHtml}</div>`;

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Move "${info.name}" to:</div>
      <div class="modal-note-section">
        <label class="modal-label" for="move-note">Add a note (optional):</label>
        <textarea id="move-note" class="modal-textarea" rows="2" placeholder="e.g. Taking with dinner instead">${food.note ? escapeHtml(food.note) : ""}</textarea>
      </div>
      ${sectionsHtml}
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.querySelector(".modal-cancel").addEventListener("click", () => { removeModal(); moveTarget = null; });
  overlay.addEventListener("click", (e) => { if (e.target === overlay) { removeModal(); moveTarget = null; } });

  overlay.querySelectorAll(".modal-option").forEach(btn => {
    btn.addEventListener("click", () => {
      const note = overlay.querySelector("#move-note").value.trim();
      const targetDayIdx = parseInt(btn.dataset.day);
      const targetBatchIdx = parseInt(btn.dataset.batch);
      removeModal();
      showMoveTypeModal(food, info, moveTarget, targetDayIdx, targetBatchIdx, note);
    });
  });
}

// Secondary move confirmation: one-time (gray out) vs permanent (remove from list)
function showMoveTypeModal(food, info, source, targetDayIdx, targetBatchIdx, note) {
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">How should "${info.name}" be moved?</div>
      <div class="modal-options">
        <button class="modal-option" id="move-once">Just this once
          <div class="modal-option-desc">Stays grayed out in the original session, copy goes to the new one</div>
        </button>
        <button class="modal-option" id="move-permanent">Permanently
          <div class="modal-option-desc">Removed from the original session entirely, only in the new one going forward</div>
        </button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);

  overlay.querySelector(".modal-cancel").addEventListener("click", () => { removeModal(); moveTarget = null; });
  overlay.addEventListener("click", (e) => { if (e.target === overlay) { removeModal(); moveTarget = null; } });

  overlay.querySelector("#move-once").addEventListener("click", () => {
    moveFoodItem(source, targetDayIdx, targetBatchIdx, note, "once");
    removeModal();
    moveTarget = null;
  });

  overlay.querySelector("#move-permanent").addEventListener("click", () => {
    moveFoodItem(source, targetDayIdx, targetBatchIdx, note, "permanent");
    removeModal();
    moveTarget = null;
  });
}

// ===== Remove Modal =====

function showRemoveModal(food, info) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Remove "${info.name}"</div>
      <div class="modal-note-section">
        <label class="modal-label" for="remove-note">Add a note (optional):</label>
        <textarea id="remove-note" class="modal-textarea" rows="2" placeholder="e.g. Allergic reaction, skipping this week"></textarea>
      </div>
      <p class="modal-subtitle">Where would you like to remove it from?</p>
      <div class="modal-options">
        <button class="modal-option remove-this-only">Today only</button>
        <button class="modal-option remove-today">All days this week</button>
        <button class="modal-option remove-all-week modal-option-danger">All days this session</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  function removeWithNote(items) {
    const note = overlay.querySelector("#remove-note").value.trim();
    items.forEach(f => { f.removed = true; if (note) f.remove_note = note; });
    saveSchedule();
    rerender();
    removeModal();
  }

  // Today only — remove from all batches on the current day
  overlay.querySelector(".remove-this-only").addEventListener("click", () => {
    const viewed = getViewedWeek();
    const matches = [];
    viewed.days[selectedDayIndex].batches.forEach(b => {
      b.foods.forEach(f => { if (f.food_id === food.food_id && !f.removed) matches.push(f); });
    });
    removeWithNote(matches);
  });

  // All days this week
  overlay.querySelector(".remove-today").addEventListener("click", () => {
    const viewed = getViewedWeek();
    const matches = [];
    viewed.days.forEach(d => d.batches.forEach(b => {
      b.foods.forEach(f => { if (f.food_id === food.food_id && !f.removed) matches.push(f); });
    }));
    removeWithNote(matches);
  });

  // All days this session (current week — all remaining weeks would need archive access)
  overlay.querySelector(".remove-all-week").addEventListener("click", () => {
    const matches = [];
    schedule.days.forEach(d => d.batches.forEach(b => {
      b.foods.forEach(f => { if (f.food_id === food.food_id && !f.removed) matches.push(f); });
    }));
    removeWithNote(matches);
  });
}

// Move food item
function moveFoodItem(source, targetDayIdx, targetBatchIdx, note, moveType) {
  const viewed = getViewedWeek();
  const sourceDay = viewed.days[source.dayIdx];
  const sourceBatch = sourceDay.batches[source.batchIdx];
  const food = sourceBatch.foods[source.foodIdx];

  const srcLabel = new Date(sourceDay.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" }) + " " + sourceBatch.time_of_day;
  const targetDay = viewed.days[targetDayIdx];
  const targetBatch = targetDay.batches[targetBatchIdx];
  const tgtLabel = new Date(targetDay.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short" }) + " " + targetBatch.time_of_day;

  if (moveType === "permanent") {
    // Permanent move — remove from source session, add to target session
    food.removed = true;
    if (note) food.note = note;

    // Mirror to all future days in this week: move from source time_of_day to target time_of_day
    for (let di = source.dayIdx + 1; di < viewed.days.length; di++) {
      const futureDay = viewed.days[di];
      if (futureDay.off_day) continue;

      // Find and remove from source session
      const futureSrcBatch = futureDay.batches.find(b => b.time_of_day === sourceBatch.time_of_day);
      if (futureSrcBatch) {
        const idx = futureSrcBatch.foods.findIndex(f => f.food_id === food.food_id && !f.removed && !f.moved_to);
        if (idx !== -1) futureSrcBatch.foods[idx].removed = true;
      }

      // Add to target session (create batch if needed)
      let futureTgtBatch = futureDay.batches.find(b => b.time_of_day === targetBatch.time_of_day);
      if (!futureTgtBatch) {
        const prefix = futureDay.day.slice(0, 3).toLowerCase();
        futureTgtBatch = { batch_id: `${prefix}_${targetBatch.time_of_day}`, time_of_day: targetBatch.time_of_day, foods: [] };
        futureDay.batches.push(futureTgtBatch);
      }
      // Only add if not already there
      if (!futureTgtBatch.foods.some(f => f.food_id === food.food_id && !f.removed)) {
        futureTgtBatch.foods.push({
          food_id: food.food_id, status: "pending", confirmed_at: null, rescheduled_from: null
        });
      }
    }
  } else {
    // One-time move — gray out in original list (today only)
    food.moved_to = tgtLabel;
    if (note) food.note = note;
  }

  // Add to target batch for the selected day
  targetBatch.foods.push({
    food_id: food.food_id,
    status: "pending",
    confirmed_at: null,
    rescheduled_from: srcLabel,
    dose_pct: food.dose_pct != null ? food.dose_pct : 100,
    removed: false,
    ...(note ? { note } : {})
  });

  saveSchedule();
  rerender();
}

// ===== Dose Decrease Warning =====

function showDoseWarning(name, oldAmt, newAmt, unit) {
  const area = document.getElementById("warnings");
  const div = document.createElement("div");
  div.className = "dose-warning";
  div.innerHTML = `
    <span>&#9888; Dose for <strong>${escapeHtml(name)}</strong> decreased from ${formatAmount(oldAmt)} to ${formatAmount(newAmt)} ${escapeHtml(unit)}. Please verify with your care team.</span>
    <button class="dismiss-warning">&times;</button>
  `;
  div.querySelector(".dismiss-warning").addEventListener("click", () => div.remove());
  area.appendChild(div);
}

// ===== New Week Button =====

function initNewWeekButton() {
  // Buttons are now inside the gear editor, wired up in renderEditorContent()
}

// ===== New Session (10-12 week cycle) =====

function showNewSessionModal() {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  const today = new Date();
  const todayStr = toLocalDateStr(today);

  const curSessionNum = guidelines.session && guidelines.session.session_number ? guidelines.session.session_number : "";
  const curTotalSessions = guidelines.session && guidelines.session.total_sessions ? guidelines.session.total_sessions : "";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Start New Session</div>
      <p class="modal-subtitle">Enter the session start date and your next Food Challenge appointment date. Weeks will be calculated automatically.</p>
      <div class="modal-note-section" style="display:flex; gap:12px;">
        <div style="flex:1">
          <label class="modal-label">Session #:</label>
          <input type="number" id="session-number" class="modal-input" min="1" value="${curSessionNum}" placeholder="e.g. 11" style="width:100%">
        </div>
        <div style="flex:1">
          <label class="modal-label">Total sessions:</label>
          <input type="number" id="session-total" class="modal-input" min="1" value="${curTotalSessions}" placeholder="e.g. 24" style="width:100%">
        </div>
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Session start date:</label>
        <input type="date" id="session-start" class="modal-input" value="${todayStr}">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Next Food Challenge appointment:</label>
        <input type="date" id="session-appt" class="modal-input">
      </div>
      <div id="session-calc" class="session-calc"></div>
      <div class="modal-button-row">
        <button class="modal-save-btn" id="create-session-btn">Create Session</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  // Auto-calculate weeks when dates change
  const startInput = overlay.querySelector("#session-start");
  const apptInput = overlay.querySelector("#session-appt");
  const calcDiv = overlay.querySelector("#session-calc");

  function updateCalc() {
    const s = startInput.value;
    const a = apptInput.value;
    if (!s || !a) { calcDiv.textContent = ""; return; }
    const start = new Date(s + "T00:00:00");
    const appt = new Date(a + "T00:00:00");
    const diffDays = Math.round((appt - start) / 86400000);
    const weeks = Math.ceil(diffDays / 7);
    if (weeks <= 0) {
      calcDiv.innerHTML = '<span style="color:#c04040">Appointment must be after start date</span>';
    } else {
      calcDiv.innerHTML = `<strong>${weeks} weeks</strong> (${diffDays} days)`;
    }
  }
  startInput.addEventListener("change", updateCalc);
  apptInput.addEventListener("change", updateCalc);

  overlay.querySelector("#create-session-btn").addEventListener("click", () => {
    const startStr = startInput.value;
    const apptStr = apptInput.value;
    if (!startStr || !apptStr) return;

    const start = new Date(startStr + "T00:00:00");
    const appt = new Date(apptStr + "T00:00:00");
    const diffDays = Math.round((appt - start) / 86400000);
    if (diffDays <= 0) return;

    // Update guidelines session
    const sessionNum = parseInt(overlay.querySelector("#session-number").value) || null;
    const totalSess = parseInt(overlay.querySelector("#session-total").value) || null;
    guidelines.session = {
      start_date: startStr,
      end_date: apptStr,
      visit_dates: [apptStr],
      session_number: sessionNum,
      total_sessions: totalSess
    };

    // Update period label
    const startMonth = start.toLocaleDateString("en-US", { month: "long" });
    const endMonth = appt.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    guidelines.period = `${startMonth}–${endMonth}`;

    saveGuidelines();

    // Clear archive, start fresh at week 1
    // Align start to Monday
    const startDow = start.getDay();
    if (startDow !== 1) {
      // Move back to previous Monday
      const backToMon = startDow === 0 ? 6 : startDow - 1;
      start.setDate(start.getDate() - backToMon);
    }
    const alignedStart = toLocalDateStr(start);
    guidelines.session.start_date = alignedStart;
    saveGuidelines();

    schedule.archive = [];
    schedule.persistent_groups = [];
    generateNewWeek(alignedStart, [], 1);

    renderSessionProgress();
    removeModal();
  });
}

function showNewWeekModal() {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  // Default to next Monday
  const today = new Date();
  const daysToMon = (8 - today.getDay()) % 7 || 7;
  const nextMon = new Date(today);
  nextMon.setDate(today.getDate() + daysToMon);
  const defaultDate = toLocalDateStr(nextMon);

  const nextWeekNum = (schedule.week_number || 0) + 1;

  // Build day checkboxes dynamically based on start date
  function buildDayCheckboxes(startStr) {
    let html = "";
    for (let i = 0; i < 7; i++) {
      const dt = new Date(startStr + "T00:00:00");
      dt.setDate(dt.getDate() + i);
      const label = dt.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
      html += `<label class="off-day-toggle">
        <input type="checkbox" class="day-checkbox" data-day="${i}" checked>
        <span>${label}</span>
      </label>`;
    }
    return html;
  }

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Create New Week</div>
      <div class="modal-note-section">
        <label class="modal-label">Week #:</label>
        <input type="number" id="new-week-number" class="modal-input" value="${nextWeekNum}" min="1" max="20" style="width:80px">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Week start date:</label>
        <input type="date" id="new-week-date" class="modal-input" value="${defaultDate}">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Select active days (uncheck off-days):</label>
        <div class="off-days-list" id="off-days-list">${buildDayCheckboxes(defaultDate)}</div>
      </div>
      <div class="modal-button-row">
        <button class="modal-save-btn" id="create-week-btn">Create Week</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  // Update day labels when date changes
  overlay.querySelector("#new-week-date").addEventListener("change", (e) => {
    const list = overlay.querySelector("#off-days-list");
    if (list && e.target.value) list.innerHTML = buildDayCheckboxes(e.target.value);
  });

  overlay.querySelector("#create-week-btn").addEventListener("click", () => {
    const startDate = overlay.querySelector("#new-week-date").value;
    if (!startDate) return;

    const offDayIndices = [];
    overlay.querySelectorAll(".day-checkbox").forEach(cb => {
      if (!cb.checked) offDayIndices.push(parseInt(cb.dataset.day));
    });

    const weekNum = parseInt(overlay.querySelector("#new-week-number").value) || 1;
    generateNewWeek(startDate, offDayIndices, weekNum);
    removeModal();
  });
}

function generateNewWeek(startDateStr, offDayIndices, weekNumber) {
  // Archive current schedule
  if (!schedule.archive) schedule.archive = [];
  schedule.archive.push({ week_start: schedule.week_start, week_number: schedule.week_number, days: schedule.days });

  const startDate = new Date(startDateStr + "T00:00:00");

  // Try to import layout from previous week's matching day-of-week
  // This preserves the user's rearrangements (which items are in morning vs afternoon vs evening)
  const prevWeekDays = schedule.days;
  const prevByDayName = {};
  prevWeekDays.forEach(d => { if (!d.off_day) prevByDayName[d.day] = d; });

  function makeFresh(id) {
    return { food_id: id, status: "pending", confirmed_at: null, rescheduled_from: null };
  }

  // Clone a previous day's layout: same batches, same item order, reset statuses
  function cloneDay(prevDay, dateStr, dayName, dayPrefix) {
    const batches = prevDay.batches.map(b => ({
      batch_id: `${dayPrefix}_${b.time_of_day}`,
      time_of_day: b.time_of_day,
      foods: b.foods
        .filter(f => !f.removed && !f.moved_to)
        .map(f => makeFresh(f.food_id)),
      // Carry over groups too (reset status)
      ...(b.groups && b.groups.length > 0 ? {
        groups: b.groups.filter(g => !g.moved_to).map(g => ({
          name: g.name,
          food_ids: [...g.food_ids],
          status: "pending",
          confirmed_at: null
        }))
      } : {})
    }));
    return { date: dateStr, day: dayName, batches };
  }

  // Fallback: build from guidelines if no previous day exists
  function buildFromGuidelines(dateStr, dayName, dayPrefix, jsDay) {
    const dayIdx = jsDay === 0 ? 6 : jsDay - 1;
    const morningIds = [], afternoonIds = [];

    guidelines.categories.forEach(cat => {
      const isMorning = cat.category === "Medications" || cat.frequency === "daily";
      cat.items.forEach(item => {
        let itemDays = item.days;
        if (!itemDays) {
          switch (item.frequency) {
            case "daily": itemDays = [0,1,2,3,4,5,6]; break;
            case "weekdays": itemDays = [0,1,2,3,4]; break;
            case "3x_week": itemDays = [0,2,4]; break;
            case "3_5x_week": itemDays = [0,1,2,3,4]; break;
            case "1x_week": itemDays = [0]; break;
            default: itemDays = [0,1,2,3,4,5,6];
          }
        }
        if (!itemDays.includes(dayIdx)) return;
        if (isMorning || item.frequency === "daily" || item.frequency === "weekdays") {
          morningIds.push(item.id);
        } else {
          afternoonIds.push(item.id);
        }
      });
    });

    // Spread 1x/week items across weekdays
    const oneXItems = [];
    guidelines.categories.forEach(cat => {
      cat.items.forEach(item => {
        if (item.frequency === "1x_week" && !item.days) oneXItems.push(item.id);
      });
    });
    const weekdaySlots = [0,1,2,3,4];
    oneXItems.forEach((id, idx) => {
      if (weekdaySlots[idx % 5] === dayIdx) {
        if (!afternoonIds.includes(id)) afternoonIds.push(id);
      }
    });

    const batches = [{ batch_id: `${dayPrefix}_morning`, time_of_day: "morning", foods: morningIds.map(id => makeFresh(id)) }];
    if (afternoonIds.length > 0) {
      batches.push({ batch_id: `${dayPrefix}_afternoon`, time_of_day: "afternoon", foods: afternoonIds.map(id => makeFresh(id)) });
    }
    batches.push({ batch_id: `${dayPrefix}_evening`, time_of_day: "evening", foods: [] });
    return { date: dateStr, day: dayName, batches };
  }

  const newDays = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(startDate);
    date.setDate(startDate.getDate() + i);
    const dateStr = toLocalDateStr(date);
    const dayName = date.toLocaleDateString("en-US", { weekday: "long" });
    const dayPrefix = dayName.slice(0, 3).toLowerCase();

    if (offDayIndices.includes(i)) {
      newDays.push({ date: dateStr, day: dayName, off_day: true, off_reason: "Food challenge visit", batches: [] });
      continue;
    }

    // Use previous week's same day as template if available
    const prevDay = prevByDayName[dayName];
    if (prevDay) {
      newDays.push(cloneDay(prevDay, dateStr, dayName, dayPrefix));
    } else {
      newDays.push(buildFromGuidelines(dateStr, dayName, dayPrefix, date.getDay()));
    }
  }

  schedule.week_start = startDateStr;
  schedule.week_number = weekNumber;
  schedule.days = newDays;
  selectedDayIndex = 0;
  viewingArchiveIndex = -1;

  // Apply persistent groups to new week's batches
  if (schedule.persistent_groups) {
    schedule.persistent_groups.forEach(pg => {
      newDays.forEach(d => {
        if (d.off_day) return;
        d.batches.forEach(b => {
          if (b.time_of_day === pg.time_of_day) {
            const batchFoodIds = b.foods.map(f => f.food_id);
            if (pg.food_ids.every(id => batchFoodIds.includes(id))) {
              if (!b.groups) b.groups = [];
              if (!b.groups.some(g => g.name === pg.name)) {
                b.groups.push({
                  name: pg.name,
                  food_ids: [...pg.food_ids],
                  status: "pending",
                  confirmed_at: null
                });
              }
            }
          }
        });
      });
    });
  }

  saveSchedule();
  rerender();
  renderSessionProgress();
}

// Pick N days from available, preferring preferred indices
function pickDays(available, count, preferred) {
  const picked = [];
  preferred.forEach(p => { if (available.includes(p) && picked.length < count) picked.push(p); });
  available.forEach(a => { if (!picked.includes(a) && picked.length < count) picked.push(a); });
  return picked;
}

// ===== Google Sheets Integration =====

function initExport() {
  document.getElementById("export-btn").addEventListener("click", showExportModal);
}

function showExportModal() {
  if (!sheetsConfig || !sheetsConfig.scriptUrl) {
    showSheetsSetupModal();
    return;
  }
  showSyncOptions();
}

// ---- Google Sheets Connection Setup ----
// Connects to your EXISTING Google Sheet by its ID.
// Sheet ID is in the URL: docs.google.com/spreadsheets/d/SHEET_ID_HERE/edit
function showSheetsSetupModal() {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Connect Google Sheet</div>
      <p class="modal-subtitle">Connect to your existing paper-style spreadsheet.</p>
      <div class="modal-note-section">
        <label class="modal-label">Google Apps Script Web App URL:</label>
        <input type="url" id="sheets-url-input" class="modal-input" placeholder="https://script.google.com/macros/s/..." value="${sheetsConfig ? sheetsConfig.scriptUrl || '' : ''}">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Secret key:</label>
        <input type="text" id="sheets-key-input" class="modal-input" placeholder="The key you set in the script" value="${sheetsConfig ? sheetsConfig.key || '' : ''}">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Your name:</label>
        <input type="text" id="sheets-user-input" class="modal-input" placeholder='e.g. "dad" or "mom"' value="${sheetsConfig ? sheetsConfig.userId || '' : ''}">
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Google Sheet ID:</label>
        <input type="text" id="sheets-id-input" class="modal-input" placeholder="The long ID from your sheet URL" value="${sheetsConfig ? sheetsConfig.sheetId || '' : ''}">
        <div style="font-size:0.7rem; color:#888; margin-top:4px;">
          Open your sheet → copy the ID from the URL:<br>
          docs.google.com/spreadsheets/d/<b>THIS_PART</b>/edit
        </div>
      </div>
      <div class="modal-note-section">
        <label class="modal-label">Sheet tab name:</label>
        <input type="text" id="sheets-tab-input" class="modal-input" placeholder="Name of the tab with your weekly grid" value="${sheetsConfig ? sheetsConfig.tabName || '' : ''}">
        <div style="font-size:0.7rem; color:#888; margin-top:4px;">
          The name of the tab (at the bottom of Google Sheets) that has your weekly food grid.
        </div>
      </div>
      <div id="sheets-setup-status" class="copy-feedback"></div>
      <div class="modal-button-row">
        <button class="modal-save-btn" id="sheets-connect-btn">Connect</button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });

  overlay.querySelector("#sheets-connect-btn").addEventListener("click", async () => {
    const url = overlay.querySelector("#sheets-url-input").value.trim();
    const key = overlay.querySelector("#sheets-key-input").value.trim();
    const userId = overlay.querySelector("#sheets-user-input").value.trim().toLowerCase();
    const sheetId = overlay.querySelector("#sheets-id-input").value.trim();
    const tabName = overlay.querySelector("#sheets-tab-input").value.trim();
    const status = overlay.querySelector("#sheets-setup-status");

    if (!url) { status.textContent = "Enter the Web App URL"; status.style.color = "#c04040"; return; }
    if (!key) { status.textContent = "Enter the secret key"; status.style.color = "#c04040"; return; }
    if (!userId) { status.textContent = "Enter your name"; status.style.color = "#c04040"; return; }
    if (!sheetId) { status.textContent = "Enter the Google Sheet ID"; status.style.color = "#c04040"; return; }

    status.textContent = "Connecting...";
    status.style.color = "#666";

    try {
      // Verify script URL + key
      const checkUrl = url + (url.includes("?") ? "&" : "?") + "action=check&key=" + encodeURIComponent(key);
      const resp = await fetch(checkUrl, { redirect: "follow" });
      let result;
      try { result = JSON.parse(await resp.text()); } catch (pe) {
        status.textContent = "Invalid response. Deploy as Web App with 'Anyone' access.";
        status.style.color = "#c04040"; return;
      }
      if (result.error) { status.textContent = "Error: " + result.error; status.style.color = "#c04040"; return; }
      if (!result.version || result.version < 5) {
        status.textContent = "Script outdated. Paste latest google-apps-script.js and redeploy (Version: New version).";
        status.style.color = "#e6a700"; return;
      }

      // Connect to the existing sheet
      status.textContent = "Connecting to your sheet...";
      const connectResp = await fetch(url, {
        method: "POST", redirect: "follow",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ action: "connect-sheet", key: key, userId: userId, sheetId: sheetId })
      });
      let connectResult;
      try { connectResult = JSON.parse(await connectResp.text()); } catch (pe) {
        status.textContent = "Invalid response from connect."; status.style.color = "#c04040"; return;
      }
      if (connectResult.error) { status.textContent = "Error: " + connectResult.error; status.style.color = "#c04040"; return; }

      // Auto-detect tab name if not provided
      const finalTab = tabName || (connectResult.tabs && connectResult.tabs[0]) || "Sheet1";

      sheetsConfig = {
        scriptUrl: url, key: key, userId: userId,
        sheetId: connectResult.sheetId, sheetUrl: connectResult.url,
        tabName: finalTab
      };
      localStorage.setItem("sheetsConfig", JSON.stringify(sheetsConfig));

      // Upload current data to hidden AppData
      if (schedule && guidelines) {
        status.textContent = "Uploading app data...";
        await cloudSaveNow();
      }

      status.textContent = "Connected! Tab: " + finalTab + " | Tabs found: " + (connectResult.tabs || []).join(", ");
      status.style.color = "#4a9e3f";
      setTimeout(() => { showSyncOptions(); }, 1500);
    } catch (err) {
      status.textContent = "Connection failed: " + err.message;
      status.style.color = "#c04040";
    }
  });
}

// ---- Sync Options Modal ----
function showSyncOptions() {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";

  const connected = sheetsConfig && sheetsConfig.sheetId;
  const connLabel = connected
    ? `<span style="color:#4a9e3f; font-size:0.8rem;">Connected${sheetsConfig.userId ? ' as ' + sheetsConfig.userId : ''} · Tab: ${sheetsConfig.tabName || '?'}</span>`
    : '';

  overlay.innerHTML = `
    <div class="modal-content">
      <div class="modal-title">Sync to Google Sheet</div>
      <p class="modal-subtitle">${connLabel}<br>Write ✓ checkmarks to your spreadsheet.</p>
      <div class="modal-options">
        <button class="modal-option" id="sync-current">Sync this week
          <div class="modal-option-desc">Write ✓ for confirmed, → for moved items</div>
        </button>
        <button class="modal-option" id="sync-all">Sync all weeks
          <div class="modal-option-desc">Update every week in one batch</div>
        </button>
      </div>
      <div style="margin-top:12px;">
        <button class="modal-option" id="sheets-settings-btn" style="font-size:0.8rem; padding:8px 12px;">
          Settings
          <div class="modal-option-desc">Change connection</div>
        </button>
      </div>
      <button class="modal-cancel">Cancel</button>
    </div>
  `;

  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });
  overlay.querySelector("#sheets-settings-btn").addEventListener("click", showSheetsSetupModal);

  overlay.querySelector("#sync-current").addEventListener("click", () => {
    syncWeekToSheet(getViewedWeek());
  });
  overlay.querySelector("#sync-all").addEventListener("click", () => {
    syncAllWeeksToSheet();
  });
}

// ---- Result modal ----
function showSyncResult(success, message) {
  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal-content" style="text-align:center; padding:30px;">
      <div style="font-size:2rem; margin-bottom:8px;">${success ? "&#10004;" : "&#10008;"}</div>
      <div class="modal-title" style="color:${success ? '#4a9e3f' : '#c04040'}">${success ? 'Done!' : 'Error'}</div>
      <p class="modal-subtitle" style="white-space:pre-wrap">${message}</p>
      ${sheetsConfig && sheetsConfig.sheetUrl ? `<a href="${sheetsConfig.sheetUrl}" target="_blank" style="color:#3b6b8a; font-size:0.85rem;">Open Google Sheet</a><br>` : ''}
      <button class="modal-cancel" style="margin-top:12px;">Close</button>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector(".modal-cancel").addEventListener("click", removeModal);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) removeModal(); });
}

// ---- Compute the Monday of the week containing a date ----
// Your sheet uses Monday-start weeks. The app's dates can be any day.
// This maps any date to the Monday that starts its sheet week.
function getMondayISO(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  const jsDay = d.getDay(); // 0=Sun, 1=Mon, ... 6=Sat
  const diff = jsDay === 0 ? -6 : 1 - jsDay; // days to subtract to reach Monday
  d.setDate(d.getDate() + diff);
  return toLocalDateStr(d); // returns "YYYY-MM-DD"
}

// Get day-of-week index: 0=Mon, 1=Tue, 2=Wed, 3=Thu, 4=Fri, 5=Sat, 6=Sun
function getDayOfWeek(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  const jsDay = d.getDay(); // 0=Sun, 1=Mon...
  return jsDay === 0 ? 6 : jsDay - 1; // convert to 0=Mon...6=Sun
}

// ---- Build marks for a week ----
// Scans all food items in a week and returns marks for the mark-cells API.
function buildWeekMarks(week) {
  const marks = [];

  (week.days || []).forEach(day => {
    if (day.off_day) return;
    const mondayDate = getMondayISO(day.date);
    const dayOfWeek = getDayOfWeek(day.date);

    (day.batches || []).forEach(batch => {
      // Handle groups: mark each member food (only if confirmed)
      const groups = batch.groups || [];
      const groupedIds = new Set();
      groups.forEach(g => {
        g.food_ids.forEach(id => groupedIds.add(id));
        if (g.status !== "confirmed" && !g.note) return; // skip pending groups
        g.food_ids.forEach(foodId => {
          const info = foodLookup[foodId];
          if (!info) return;
          let value = "";
          if (g.status === "confirmed") value = "✓";
          marks.push({
            mondayDate, foodName: info.name, dayOfWeek, value,
            note: g.note || null
          });
        });
      });

      // Individual foods (not in a group) — only send confirmed, moved, or noted items
      batch.foods.forEach(f => {
        if (groupedIds.has(f.food_id)) return;
        if (f.removed) return; // skip removed items entirely
        const info = foodLookup[f.food_id];
        if (!info) return;

        let value = "";
        let note = f.note || null;

        if (f.moved_to) {
          value = "→";
        } else if (f.status === "confirmed") {
          value = "✓";
          if (f.dose_pct != null && f.dose_pct < 100) {
            value = "✓ " + f.dose_pct + "%";
          }
        } else {
          // Pending with no note — skip, don't overwrite sheet data
          if (!note) return;
        }

        marks.push({ mondayDate, foodName: info.name, dayOfWeek, value, note });
      });
    });
  });

  return marks;
}

// ---- Sync one week to Google Sheet ----
async function syncWeekToSheet(week) {
  const marks = buildWeekMarks(week);

  if (marks.length === 0) {
    showSyncResult(false, "No food items to sync in this week.");
    return;
  }

  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal-content" style="text-align:center; padding:30px;">
      <div style="font-size:1.5rem; margin-bottom:12px;">Syncing...</div>
      <div class="modal-subtitle">Writing ${marks.length} cells to Google Sheet</div>
    </div>
  `;
  document.body.appendChild(overlay);

  try {
    const resp = await fetch(sheetsConfig.scriptUrl, {
      method: "POST", redirect: "follow",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({
        action: "mark-cells",
        key: sheetsConfig.key,
        userId: sheetsConfig.userId || "default",
        sheetId: sheetsConfig.sheetId,
        tabName: sheetsConfig.tabName,
        marks: marks
      })
    });
    const respText = await resp.text();
    let result;
    try { result = JSON.parse(respText); } catch (pe) {
      console.error("[Sync] Non-JSON response:", respText.substring(0, 500));
      showSyncResult(false, "Script returned invalid response. Paste the latest code and redeploy.");
      return;
    }

    if (result.error) {
      showSyncResult(false, result.error);
    } else {
      let msg = result.marked + " cell(s) updated!";
      if (result.errors && result.errors.length > 0) {
        msg += "\n\nWarnings:\n" + result.errors.join("\n");
      }
      showSyncResult(true, msg);
    }
  } catch (err) {
    console.error("[Sync] Failed:", err);
    showSyncResult(false, "Connection failed. Check your internet and try again.");
  }
}

// ---- Sync all weeks ----
async function syncAllWeeksToSheet() {
  const allWeeks = [...(schedule.archive || []), { week_start: schedule.week_start, week_number: schedule.week_number, days: schedule.days }];

  let allMarks = [];
  allWeeks.forEach(week => { allMarks = allMarks.concat(buildWeekMarks(week)); });

  if (allMarks.length === 0) {
    showSyncResult(false, "No food items to sync.");
    return;
  }

  removeModal();
  const overlay = document.createElement("div");
  overlay.id = "app-modal";
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal-content" style="text-align:center; padding:30px;">
      <div style="font-size:1.5rem; margin-bottom:12px;">Syncing...</div>
      <div class="modal-subtitle">Writing ${allMarks.length} cells across ${allWeeks.length} week(s)</div>
    </div>
  `;
  document.body.appendChild(overlay);

  try {
    // Send in batches of 50 to avoid Apps Script timeout
    const BATCH = 50;
    let totalMarked = 0;
    let allErrors = [];

    for (let i = 0; i < allMarks.length; i += BATCH) {
      const batch = allMarks.slice(i, i + BATCH);
      const resp = await fetch(sheetsConfig.scriptUrl, {
        method: "POST", redirect: "follow",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({
          action: "mark-cells",
          key: sheetsConfig.key,
          userId: sheetsConfig.userId || "default",
          sheetId: sheetsConfig.sheetId,
          tabName: sheetsConfig.tabName,
          marks: batch
        })
      });
      const result = JSON.parse(await resp.text());
      if (result.error) { showSyncResult(false, result.error); return; }
      totalMarked += result.marked || 0;
      if (result.errors) allErrors = allErrors.concat(result.errors);
    }

    let msg = totalMarked + " cell(s) updated across " + allWeeks.length + " week(s)!";
    if (allErrors.length > 0) {
      msg += "\n\nWarnings:\n" + allErrors.slice(0, 10).join("\n");
      if (allErrors.length > 10) msg += "\n...and " + (allErrors.length - 10) + " more";
    }
    showSyncResult(true, msg);
  } catch (err) {
    console.error("[Sync All] Failed:", err);
    showSyncResult(false, "Connection failed. Check your internet and try again.");
  }
}

// ===== Guidelines Editor =====

function initGuidelinesEditor() {
  document.getElementById("open-editor-btn").addEventListener("click", () => {
    document.getElementById("guidelines-editor").classList.remove("hidden");
    renderEditorContent();
  });
  document.getElementById("close-editor").addEventListener("click", () => {
    document.getElementById("guidelines-editor").classList.add("hidden");
    buildFoodLookup();
    rerender();
  });
}

// Sync guidelines changes into the current week's schedule.
// Adds new items to the correct days and removes items no longer in guidelines.
function syncGuidelinesToCurrentWeek() {
  // Build a set of all food IDs that should exist, and which days they belong to
  const shouldExist = {}; // foodId → { days: Set of appDay (0=Mon..6=Sun), category }
  guidelines.categories.forEach(cat => {
    cat.items.forEach(item => {
      const days = item.days || [0, 1, 2, 3, 4, 5, 6];
      shouldExist[item.id] = { days: new Set(days), category: cat.category, frequency: cat.frequency };
    });
  });

  // For each day in the current week, add missing items and soft-remove deleted items
  schedule.days.forEach(day => {
    if (day.off_day) return;
    const d = new Date(day.date + "T00:00:00");
    const jsDay = d.getDay(); // 0=Sun
    const appDay = jsDay === 0 ? 6 : jsDay - 1; // 0=Mon..6=Sun

    // Determine which batch to add to (medications + daily → morning, others → afternoon)
    const morningBatch = day.batches.find(b => b.time_of_day === "morning");
    const afternoonBatch = day.batches.find(b => b.time_of_day === "afternoon");

    // Collect all existing food_ids across all batches (not removed)
    const existingIds = new Set();
    day.batches.forEach(b => {
      b.foods.forEach(f => {
        if (!f.removed) existingIds.add(f.food_id);
      });
    });

    // Remove items that no longer belong on this day (day unchecked in guidelines)
    day.batches.forEach(b => {
      b.foods.forEach(f => {
        if (f.removed) return;
        const spec = shouldExist[f.food_id];
        if (spec && !spec.days.has(appDay)) {
          // Item exists on this day but shouldn't — soft-remove it
          f.removed = true;
          console.log("[Sync] Removed", foodLookup[f.food_id]?.name || f.food_id, "from", day.date, "(day unchecked)");
        }
      });
    });

    // Add missing items
    let added = 0;
    for (const foodId in shouldExist) {
      const spec = shouldExist[foodId];
      if (!spec.days.has(appDay)) continue; // not scheduled for this day
      if (existingIds.has(foodId)) continue; // already in schedule

      const isMorning = spec.category === "Medications" || spec.frequency === "daily";
      const targetBatch = isMorning ? morningBatch : afternoonBatch;
      if (targetBatch) {
        targetBatch.foods.push({
          food_id: foodId, status: "pending", confirmed_at: null,
          rescheduled_from: null, dose_pct: 100, note: null, moved_to: null, removed: false
        });
        added++;
        console.log("[Sync] Added", foodLookup[foodId]?.name || foodId, "to", day.date, targetBatch.time_of_day);
      }
    }
    if (added) console.log("[Sync]", day.date, ":", added, "items added");
  });

  saveSchedule();
}

function renderEditorContent() {
  const container = document.getElementById("editor-content");
  container.innerHTML = "";

  // Session & Week management section
  const mgmtSection = document.createElement("div");
  mgmtSection.className = "editor-category";
  mgmtSection.innerHTML = `
    <h3 class="editor-cat-title">Session & Schedule</h3>
    <div style="padding:8px 0;">
      <div style="display:flex; gap:8px; margin-bottom:8px;">
        <div style="flex:1">
          <label class="modal-label" style="font-size:0.75rem;">Session #</label>
          <input type="number" id="edit-session-num" class="modal-input" value="${guidelines.session ? guidelines.session.session_number || '' : ''}" min="1" style="width:100%">
        </div>
        <div style="flex:1">
          <label class="modal-label" style="font-size:0.75rem;">of Total</label>
          <input type="number" id="edit-session-total" class="modal-input" value="${guidelines.session ? guidelines.session.total_sessions || '' : ''}" min="1" style="width:100%">
        </div>
      </div>
      <div style="margin-bottom:8px;">
        <label class="modal-label" style="font-size:0.75rem;">Session start date (Monday):</label>
        <input type="date" id="edit-session-start" class="modal-input" value="${guidelines.session ? guidelines.session.start_date || '' : ''}">
      </div>
      <div style="margin-bottom:8px;">
        <label class="modal-label" style="font-size:0.75rem;">Next appointment date:</label>
        <input type="date" id="edit-session-end" class="modal-input" value="${guidelines.session ? guidelines.session.end_date || '' : ''}">
      </div>
      <button class="modal-save-btn" id="save-session-dates" style="width:100%; padding:8px;">Save Session Dates</button>
    </div>
    <button class="editor-mgmt-btn" id="editor-new-session">New Session
      <span class="editor-mgmt-desc">Reset everything — start a new 10-12 week cycle</span>
    </button>
    <button class="editor-mgmt-btn" id="editor-new-week">+ Add Week
      <span class="editor-mgmt-desc">Add an extra week (e.g. appointment rescheduled)</span>
    </button>
    <h3 class="editor-cat-title" style="margin-top:20px;">Google Sheets</h3>
    <button class="editor-mgmt-btn" id="editor-sheets-setup">${sheetsConfig && sheetsConfig.sheetId ? 'Connected' : 'Connect Google Sheets'}
      <span class="editor-mgmt-desc">${sheetsConfig && sheetsConfig.userId ? sheetsConfig.userId + ' — tap to change' : 'Save data to Google Sheets for backup and sharing'}</span>
    </button>
    ${sheetsConfig && sheetsConfig.sheetUrl ? `<a href="${sheetsConfig.sheetUrl}" target="_blank" class="editor-mgmt-btn" style="text-align:center; text-decoration:none; color:#3b6b8a;">Open Google Sheet</a>` : ''}
    ${sheetsConfig && sheetsConfig.sheetId ? `<button class="editor-mgmt-btn" id="editor-sheets-disconnect" style="color:#c04040;">Disconnect<span class="editor-mgmt-desc">Remove Google Sheets connection (data stays in your Drive)</span></button>` : ''}
  `;
  container.appendChild(mgmtSection);

  mgmtSection.querySelector("#editor-sheets-setup").addEventListener("click", () => {
    document.getElementById("guidelines-editor").classList.add("hidden");
    showSheetsSetupModal();
  });
  const disconnectBtn = mgmtSection.querySelector("#editor-sheets-disconnect");
  if (disconnectBtn) {
    disconnectBtn.addEventListener("click", () => {
      if (confirm("Disconnect from Google Sheets? Your data will stay in your Google Drive.")) {
        sheetsConfig = null;
        localStorage.removeItem("sheetsConfig");
        renderEditorContent();
      }
    });
  }

  mgmtSection.querySelector("#save-session-dates").addEventListener("click", () => {
    const num = parseInt(mgmtSection.querySelector("#edit-session-num").value) || null;
    const total = parseInt(mgmtSection.querySelector("#edit-session-total").value) || null;
    const startStr = mgmtSection.querySelector("#edit-session-start").value;
    const endStr = mgmtSection.querySelector("#edit-session-end").value;

    if (!guidelines.session) guidelines.session = {};
    if (num) guidelines.session.session_number = num;
    if (total) guidelines.session.total_sessions = total;
    if (startStr) guidelines.session.start_date = startStr;
    if (endStr) {
      guidelines.session.end_date = endStr;
      guidelines.session.visit_dates = [endStr];
    }

    // Update period label
    if (startStr && endStr) {
      const s = new Date(startStr + "T00:00:00");
      const e = new Date(endStr + "T00:00:00");
      guidelines.period = s.toLocaleDateString("en-US", { month: "long" }) + "–" + e.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    }

    saveGuidelines();
    renderSessionProgress();
    alert("Session dates saved!");
  });

  mgmtSection.querySelector("#editor-new-session").addEventListener("click", () => {
    document.getElementById("guidelines-editor").classList.add("hidden");
    showNewSessionModal();
  });
  mgmtSection.querySelector("#editor-new-week").addEventListener("click", () => {
    document.getElementById("guidelines-editor").classList.add("hidden");
    showNewWeekModal();
  });

  // Week context banner
  const viewed = getViewedWeek();
  const weekCtx = document.createElement("div");
  weekCtx.className = "editor-week-context";
  weekCtx.innerHTML = `
    <span>Editing: <strong>Week ${viewed.week_number || "?"}</strong></span>
    <span class="editor-week-dates">${viewed.days && viewed.days.length ? new Date(viewed.days[0].date + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) + " – " + new Date(viewed.days[viewed.days.length-1].date + "T00:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : ""}</span>
  `;
  container.appendChild(weekCtx);

  // OCR section
  const ocrSection = document.createElement("div");
  ocrSection.className = "ocr-section";
  ocrSection.innerHTML = `
    <h3>Import from Photo</h3>
    <div class="ocr-dropzone" id="ocr-dropzone">
      <span>Drop image here or tap to upload</span>
      <input type="file" id="ocr-file" accept="image/*" capture="environment">
    </div>
    <div id="ocr-status" class="ocr-status hidden"></div>
    <div id="ocr-results" class="ocr-results hidden"></div>
  `;
  container.appendChild(ocrSection);
  initOCR();

  // Categories
  guidelines.categories.forEach((cat, catIdx) => {
    const section = document.createElement("div");
    section.className = "editor-category";

    const dayAbbr = ["M","T","W","Th","F","Sa","Su"];
    const dayFull = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];

    function getItemDays(item) {
      // If item has explicit days array, use it. Otherwise derive from frequency.
      if (item.days) return item.days;
      switch (item.frequency) {
        case "daily": return [0,1,2,3,4,5,6];
        case "weekdays": return [0,1,2,3,4];
        case "3x_week": return [0,2,4]; // Mon,Wed,Fri
        case "3_5x_week": return [0,1,2,3,4];
        case "1x_week": return [0]; // default Monday
        default: return [0,1,2,3,4,5,6];
      }
    }

    let itemsHtml = cat.items.map((item, itemIdx) => {
      const itemDays = getItemDays(item);
      const dayChecks = dayAbbr.map((d, di) => {
        const checked = itemDays.includes(di) ? "checked" : "";
        return `<label class="day-check-label" title="${dayFull[di]}">
          <input type="checkbox" class="day-check" data-day="${di}" ${checked}>
          <span>${d}</span>
        </label>`;
      }).join("");

      const freqLabel = itemDays.length === 7 ? "Daily" : itemDays.length >= 5 ? `${itemDays.length}x/wk` : `${itemDays.length}x/wk`;

      return `
      <div class="editor-item-row" data-cat="${catIdx}" data-item="${itemIdx}">
        <div class="editor-item-top">
          <input class="editor-input editor-name" value="${escapeAttr(item.name)}" placeholder="Name">
          <input class="editor-input editor-amount" type="number" step="any" inputmode="decimal" value="${item.dose_amount != null ? item.dose_amount : ""}" placeholder="Amt">
          <input class="editor-input editor-unit" value="${escapeAttr(item.dose_unit || "")}" placeholder="Unit">
          <button class="editor-delete-btn" title="Remove">&times;</button>
        </div>
        <div class="editor-item-days">
          <span class="freq-label">${freqLabel}</span>
          ${dayChecks}
        </div>
      </div>`;
    }).join("");

    section.innerHTML = `
      <h3 class="editor-cat-title">${escapeHtml(cat.category)}</h3>
      <div class="editor-items">${itemsHtml}</div>
      <button class="editor-add-btn" data-cat="${catIdx}">+ Add Item</button>
    `;

    container.appendChild(section);

    // Delete item buttons
    section.querySelectorAll(".editor-delete-btn").forEach((btn, i) => {
      btn.addEventListener("click", () => {
        cat.items.splice(i, 1);
        saveGuidelines();
        renderEditorContent();
      });
    });

    // Add item button
    section.querySelector(".editor-add-btn").addEventListener("click", () => {
      const nextId = "food_" + String(Date.now()).slice(-4);
      cat.items.push({ id: nextId, name: "", dose: "", dose_amount: null, dose_unit: "", frequency: cat.frequency || "daily" });
      saveGuidelines();
      renderEditorContent();
    });

    // Save on blur for each input
    section.querySelectorAll(".editor-item-row").forEach(row => {
      const catI = parseInt(row.dataset.cat);
      const itemI = parseInt(row.dataset.item);
      const item = guidelines.categories[catI].items[itemI];

      function saveItem() {
        const oldAmount = item.dose_amount;
        item.name = row.querySelector(".editor-name").value.trim();
        item.dose_amount = parseFloat(row.querySelector(".editor-amount").value) || null;
        item.dose_unit = row.querySelector(".editor-unit").value.trim();
        item.dose = item.dose_amount != null && item.dose_unit ? `${formatAmount(item.dose_amount)} ${item.dose_unit}` : "";

        // Capture day checkboxes
        const selectedDays = [];
        row.querySelectorAll(".day-check").forEach(cb => {
          if (cb.checked) selectedDays.push(parseInt(cb.dataset.day));
        });
        item.days = selectedDays;
        // Derive frequency label from days
        if (selectedDays.length === 7) item.frequency = "daily";
        else if (selectedDays.length === 5 && [0,1,2,3,4].every(d => selectedDays.includes(d))) item.frequency = "weekdays";
        else if (selectedDays.length === 3) item.frequency = "3x_week";
        else if (selectedDays.length >= 3 && selectedDays.length <= 5) item.frequency = "3_5x_week";
        else if (selectedDays.length === 1) item.frequency = "1x_week";
        else item.frequency = "custom";

        // Update freq label display
        const freqEl = row.querySelector(".freq-label");
        if (freqEl) freqEl.textContent = selectedDays.length === 7 ? "Daily" : `${selectedDays.length}x/wk`;

        if (oldAmount != null && item.dose_amount != null && item.dose_amount < oldAmount) {
          showDoseWarning(item.name, oldAmount, item.dose_amount, item.dose_unit);
        }
        saveGuidelines();
      }

      row.querySelectorAll("input, .day-check").forEach(el => el.addEventListener("change", saveItem));
    });
  });

  // Add category button
  const addCatBtn = document.createElement("button");
  addCatBtn.className = "editor-add-cat-btn";
  addCatBtn.textContent = "+ Add Category";
  addCatBtn.addEventListener("click", () => {
    const name = prompt("Category name:");
    if (!name) return;
    guidelines.categories.push({ category: name, frequency: "daily", items: [] });
    saveGuidelines();
    renderEditorContent();
  });
  container.appendChild(addCatBtn);

  // Save & Close button at the bottom
  const saveCloseBtn = document.createElement("button");
  saveCloseBtn.className = "editor-save-close-btn";
  saveCloseBtn.textContent = "Save & Close";
  saveCloseBtn.addEventListener("click", () => {
    saveGuidelines();
    buildFoodLookup();
    syncGuidelinesToCurrentWeek();
    document.getElementById("guidelines-editor").classList.add("hidden");
    rerender();
  });
  container.appendChild(saveCloseBtn);
}

// ===== OCR with Tesseract.js =====

function initOCR() {
  const dropzone = document.getElementById("ocr-dropzone");
  const fileInput = document.getElementById("ocr-file");

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("dragover"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files.length) processOCRImage(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) processOCRImage(fileInput.files[0]);
  });
}

async function processOCRImage(file) {
  const status = document.getElementById("ocr-status");
  const results = document.getElementById("ocr-results");
  status.classList.remove("hidden");
  status.textContent = "Recognizing text... this may take a moment.";
  results.classList.add("hidden");

  try {
    const worker = await Tesseract.createWorker("eng");
    const { data } = await worker.recognize(file);
    await worker.terminate();

    status.textContent = "Text extracted! Review and edit below, then click Apply.";
    parseOCRResults(data.text, results);
  } catch (err) {
    status.textContent = "OCR failed: " + err.message;
    console.error("OCR error:", err);
  }
}

function parseOCRResults(text, resultsContainer) {
  resultsContainer.classList.remove("hidden");

  // Split lines, try to parse food name + dose from each
  const lines = text.split("\n").map(l => l.trim()).filter(l => l.length > 2);
  const parsed = lines.map(line => {
    // Try patterns: "FoodName 2 tsp", "FoodName - 10 nuts", "FoodName: 65ml"
    const match = line.match(/^(.+?)\s*[-:=]?\s*(\d+\.?\d*\/?\d*)\s*(.+)?$/);
    if (match) {
      return { name: match[1].trim(), amount: match[2], unit: (match[3] || "serving").trim(), raw: line };
    }
    return { name: line, amount: "", unit: "", raw: line };
  });

  let rowsHtml = parsed.map((p, i) => `
    <div class="ocr-row" data-idx="${i}">
      <input class="editor-input ocr-name" value="${escapeAttr(p.name)}" placeholder="Name">
      <input class="editor-input ocr-amount" value="${escapeAttr(p.amount)}" placeholder="Amt">
      <input class="editor-input ocr-unit" value="${escapeAttr(p.unit)}" placeholder="Unit">
      <label class="ocr-include"><input type="checkbox" checked> Include</label>
    </div>
  `).join("");

  resultsContainer.innerHTML = `
    <div class="ocr-rows">${rowsHtml}</div>
    <div class="modal-button-row">
      <button class="modal-save-btn" id="ocr-apply-btn">Apply to Guidelines</button>
    </div>
  `;

  resultsContainer.querySelector("#ocr-apply-btn").addEventListener("click", () => {
    // Find or create a "Daily Foods" category (default)
    let targetCat = guidelines.categories.find(c => c.frequency === "daily");
    if (!targetCat) {
      targetCat = { category: "Imported Foods", frequency: "daily", items: [] };
      guidelines.categories.push(targetCat);
    }

    resultsContainer.querySelectorAll(".ocr-row").forEach(row => {
      const include = row.querySelector("input[type=checkbox]").checked;
      if (!include) return;

      const name = row.querySelector(".ocr-name").value.trim();
      const amount = parseFloat(row.querySelector(".ocr-amount").value) || null;
      const unit = row.querySelector(".ocr-unit").value.trim() || "serving";
      if (!name) return;

      const id = "food_" + String(Date.now()).slice(-4) + "_" + Math.random().toString(36).slice(2, 5);

      // Check for dose decrease if item already exists
      const existing = targetCat.items.find(it => it.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        if (amount != null && existing.dose_amount != null && amount < existing.dose_amount) {
          showDoseWarning(name, existing.dose_amount, amount, unit);
        }
        existing.dose_amount = amount;
        existing.dose_unit = unit;
        existing.dose = amount != null ? `${formatAmount(amount)} ${unit}` : "";
      } else {
        targetCat.items.push({
          id, name, dose: amount != null ? `${formatAmount(amount)} ${unit}` : "",
          dose_amount: amount, dose_unit: unit, frequency: targetCat.frequency
        });
      }
    });

    saveGuidelines();
    buildFoodLookup();
    renderEditorContent();
    document.getElementById("ocr-status").textContent = "Items applied to guidelines!";
    document.getElementById("ocr-results").classList.add("hidden");
  });
}

// ===== Progress Footer =====

let prevPct = -1; // -1 = initial load (suppress confetti), then tracks real pct

function renderProgress() {
  const footer = document.getElementById("progress-bar");
  const viewed = getViewedWeek();
  const day = viewed.days[selectedDayIndex];
  if (!day) { footer.innerHTML = ""; return; }
  const { done, total } = countDay(day);
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);

  // SVG progress ring (radius 28, circumference ~176)
  const r = 28;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  const ringColor = pct === 100 ? "#4a9e3f" : "#3b6b8a";

  footer.innerHTML = `
    <div class="progress-ring-wrap">
      <svg class="progress-ring" width="70" height="70" viewBox="0 0 70 70">
        <circle class="progress-ring-bg" cx="35" cy="35" r="${r}" />
        <circle class="progress-ring-fg" cx="35" cy="35" r="${r}"
          stroke="${ringColor}"
          stroke-dasharray="${circ}"
          stroke-dashoffset="${offset}"
          style="transition: stroke-dashoffset 0.5s ease, stroke 0.3s" />
      </svg>
      <div class="progress-ring-text">${pct}%</div>
    </div>
    <div class="progress-info">
      <div class="progress-count">${done} <span class="progress-of">of</span> ${total}</div>
      <div class="progress-label">doses completed</div>
    </div>
  `;

  // Confetti on 100% — but not on initial page load
  if (pct === 100 && prevPct > 0 && prevPct < 100 && total > 0) {
    triggerConfetti();
  }
  prevPct = pct;
}

function triggerConfetti() {
  const container = document.createElement("div");
  container.className = "confetti-container";
  document.body.appendChild(container);

  const colors = ["#3b6b8a", "#4a9e3f", "#7b6cb7", "#d4a843", "#e8785e", "#5cc4e0"];
  for (let i = 0; i < 50; i++) {
    const piece = document.createElement("div");
    piece.className = "confetti-piece";
    piece.style.left = Math.random() * 100 + "%";
    piece.style.background = colors[Math.floor(Math.random() * colors.length)];
    piece.style.animationDelay = Math.random() * 0.5 + "s";
    piece.style.animationDuration = (1.5 + Math.random() * 1.5) + "s";
    container.appendChild(piece);
  }

  setTimeout(() => container.remove(), 3500);
}

// ===== Helpers =====

function countDay(day) {
  let done = 0, total = 0;
  if (day.off_day) return { done: 0, total: 0 };

  day.batches.forEach(b => {
    const groups = b.groups || [];
    const groupedIds = new Set();
    // Include food_ids from ALL groups (even moved-away) to suppress individual counting
    groups.forEach(g => g.food_ids.forEach(id => groupedIds.add(id)));

    // Count groups (skip moved-away — the copy in target batch will count)
    groups.forEach(g => {
      if (g.moved_to) return;
      total++;
      if (g.status === "confirmed") done++;
    });

    // Count ungrouped items (skip removed AND moved-away — the copy counts instead)
    b.foods.forEach(f => {
      if (f.removed || f.moved_to) return;
      if (groupedIds.has(f.food_id)) return;
      total++;
      if (f.status === "confirmed") done++;
    });
  });
  return { done, total };
}

function rerender() {
  renderWeekNav();
  renderDayTabs();
  renderDayView();
  renderProgress();
  renderSessionProgress();
}

function removeModal() {
  const m = document.getElementById("app-modal");
  if (m) m.remove();
}

// Get frequency badge text: "Daily · 3/7 done" or "3x/wk · 1/3 done"
function getFreqBadge(foodId) {
  const viewed = getViewedWeek();
  const guideItem = findGuidelineItem(foodId);
  if (!guideItem) return "";

  // Determine how many times this week it's scheduled vs confirmed
  let scheduled = 0, confirmed = 0;
  viewed.days.forEach(d => {
    if (d.off_day) return;
    d.batches.forEach(b => {
      b.foods.forEach(f => {
        if (f.food_id === foodId && !f.removed) {
          if (!f.moved_to) {
            scheduled++;
            if (f.status === "confirmed") confirmed++;
          }
        }
      });
      // Also check groups
      (b.groups || []).forEach(g => {
        if (!g.moved_to && g.food_ids.includes(foodId)) {
          scheduled++;
          if (g.status === "confirmed") confirmed++;
        }
      });
    });
  });

  // Frequency label
  let freqLabel;
  const freq = guideItem.frequency;
  if (freq === "daily") freqLabel = "Daily";
  else if (freq === "weekdays") freqLabel = "Weekdays";
  else if (freq === "3x_week") freqLabel = "3x/wk";
  else if (freq === "3_5x_week") freqLabel = "3-5x/wk";
  else if (freq === "1x_week") freqLabel = "1x/wk";
  else freqLabel = `${scheduled}x/wk`;

  return `${freqLabel} · ${confirmed}/${scheduled}`;
}

// Find a guideline item by id
function findGuidelineItem(foodId) {
  for (const cat of guidelines.categories) {
    for (const item of cat.items) {
      if (item.id === foodId) return item;
    }
  }
  return null;
}

// Timezone-safe date string (YYYY-MM-DD) from a Date object in local time
function toLocalDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Debounce cloud saves to avoid hammering the API on rapid check-offs
let cloudSaveTimer = null;
function debouncedCloudSave() {
  if (cloudSaveTimer) clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(() => { cloudSaveNow(); }, 1500);
}

async function cloudSaveNow() {
  if (!sheetsConfig || !sheetsConfig.scriptUrl || !sheetsConfig.key) return;
  try {
    const resp = await fetch(sheetsConfig.scriptUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({
        action: "save",
        key: sheetsConfig.key,
        userId: sheetsConfig.userId || "default",
        sheetId: sheetsConfig.sheetId,
        schedule: schedule,
        guidelines: guidelines
      })
    });
    const respText = await resp.text();
    const result = JSON.parse(respText);
    if (result.error) throw new Error(result.error);
    // Update local cache
    localStorage.setItem("cache_schedule", JSON.stringify(schedule));
    localStorage.setItem("cache_guidelines", JSON.stringify(guidelines));
    hideSaveWarning();
  } catch (e) {
    console.warn("Cloud save failed:", e.message);
    // Still save to cache for offline resilience
    localStorage.setItem("cache_schedule", JSON.stringify(schedule));
    localStorage.setItem("cache_guidelines", JSON.stringify(guidelines));
    showSaveWarning("Changes saved locally — will sync to Google Sheets when connection returns");
  }
}

async function saveSchedule() {
  // Cloud mode: save to Google Sheets
  if (sheetsConfig && sheetsConfig.scriptUrl && sheetsConfig.key) {
    debouncedCloudSave();
    return;
  }
  // Local mode: save to server
  try {
    const res = await fetch("data/schedule.json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(schedule, null, 2)
    });
    if (!res.ok) throw new Error("Server returned " + res.status);
    hideSaveWarning();
  } catch (e) {
    showSaveWarning("Changes not saved — is the server running? (node scripts/server.js)");
  }
}

async function saveGuidelines() {
  // Cloud mode: save to Google Sheets
  if (sheetsConfig && sheetsConfig.scriptUrl && sheetsConfig.key) {
    debouncedCloudSave();
    return;
  }
  // Local mode: save to server
  try {
    const res = await fetch("data/guidelines.json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(guidelines, null, 2)
    });
    if (!res.ok) throw new Error("Server returned " + res.status);
    hideSaveWarning();
  } catch (e) {
    showSaveWarning("Changes not saved — is the server running? (node scripts/server.js)");
  }
}

function showSaveWarning(msg) {
  let banner = document.getElementById("save-warning");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "save-warning";
    banner.className = "save-warning";
    document.body.prepend(banner);
  }
  banner.textContent = msg;
  banner.classList.remove("hidden");
}

function hideSaveWarning() {
  const banner = document.getElementById("save-warning");
  if (banner) banner.classList.add("hidden");
}
