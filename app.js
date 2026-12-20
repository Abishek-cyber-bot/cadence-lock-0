"use strict";

// Phase 2: High-resolution keystroke timing capture (performance.now())
// and strict input hygiene (paste/drop blocking, repeat & modifier filtering,
// Backspace/Delete syncing).

const STORAGE_KEY = "cadenceLock.profile.v1";
const HISTORY_KEY = "cadenceLock.history.v1";
const MAX_HISTORY_ITEMS = 5;

const elements = {
  app: document.querySelector(".app"),
  tabEnroll: document.getElementById("tab-enroll"),
  tabVerify: document.getElementById("tab-verify"),
  btnResetProfile: document.getElementById("btn-reset-profile"),

  sectionEnroll: document.getElementById("section-enroll"),
  enrollForm: document.getElementById("enroll-form"),
  enrollInput: document.getElementById("enroll-input"),
  enrollProgress: document.getElementById("enroll-progress"),
  enrollFeedback: document.getElementById("enroll-feedback"),
  repDots: Array.from(document.querySelectorAll(".rep-dot")),

  sectionVerify: document.getElementById("section-verify"),
  verifyForm: document.getElementById("verify-form"),
  verifyInput: document.getElementById("verify-input"),
  verifyStatus: document.getElementById("verify-status"),
  verifyScore: document.getElementById("verify-score"),
  verifyFeedback: document.getElementById("verify-feedback"),
  toleranceSlider: document.getElementById("tolerance-slider"),
  toleranceValue: document.getElementById("tolerance-value"),
  modeNormalized: document.getElementById("mode-normalized"),

  cadenceBars: document.getElementById("cadence-bars"),
  historyList: document.getElementById("history-list"),
};

const REQUIRED_ENROLL_REPS = 3;

const state = {
  activeMode: "enroll",
  profile: null,
  pendingPassphrase: "",
  enrollSamples: [],
  threshold: Number(elements.toleranceSlider.value),
  lastAttempt: null,
};

/**
 * Computes inter-keystroke flight times (in ms) from high-resolution timestamps.
 * For N characters, returns N - 1 intervals.
 */
function getIntervals(timestamps) {
  const deltas = [];
  for (let i = 1; i < timestamps.length; i++) {
    deltas.push(timestamps[i] - timestamps[i - 1]);
  }
  return deltas;
}

/**
 * Tracks performance.now() timestamps synced 1-to-1 with an input's characters.
 * Handles paste/drop blocking, event.repeat, modifier keys, Backspace/Delete,
 * selection replacements, and full input clears without off-by-one errors.
 */
function createKeystrokeTracker(inputEl, onBlocked) {
  const timestamps = [];

  function handlePasteOrDrop(event) {
    event.preventDefault();
    if (typeof onBlocked === "function") {
      const action = event.type === "paste" ? "Paste" : "Drag-and-drop";
      onBlocked(`${action} is disabled — type your passphrase naturally.`);
    }
  }

  function handleKeydown(event) {
    // 1. Ignore auto-repeated events when a key is held down.
    if (event.repeat) return;

    const start = inputEl.selectionStart ?? inputEl.value.length;
    const end = inputEl.selectionEnd ?? inputEl.value.length;
    const hasSelection = end > start;

    // 2. Keep timestamps synced on Backspace / Delete.
    if (event.key === "Backspace") {
      if (hasSelection) {
        timestamps.splice(start, end - start);
      } else if (start > 0) {
        timestamps.splice(start - 1, 1);
      }
      return;
    }

    if (event.key === "Delete") {
      if (hasSelection) {
        timestamps.splice(start, end - start);
      } else if (start < timestamps.length) {
        timestamps.splice(start, 1);
      }
      return;
    }

    // 3. Ignore keyboard shortcuts (Ctrl+A, Cmd+V, etc.) and modifier/control keys
    //    such as Shift, Control, Alt, Meta, CapsLock, Tab, Enter, Arrow keys.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1) return;

    // 4. Record high-resolution timestamp for the printable character.
    const now = performance.now();
    if (hasSelection) {
      timestamps.splice(start, end - start, now);
    } else if (start < timestamps.length) {
      timestamps.splice(start, 0, now);
    } else {
      timestamps.push(now);
    }
  }

  function handleInputSync() {
    // Safety net for full clears (e.g. Ctrl+A + Backspace) or unexpected edits.
    if (inputEl.value.length === 0) {
      timestamps.length = 0;
    } else if (timestamps.length > inputEl.value.length) {
      timestamps.length = inputEl.value.length;
    }
  }

  inputEl.addEventListener("paste", handlePasteOrDrop);
  inputEl.addEventListener("drop", handlePasteOrDrop);
  inputEl.addEventListener("keydown", handleKeydown);
  inputEl.addEventListener("input", handleInputSync);

  return {
    getTimestamps() {
      return timestamps.slice();
    },
    getIntervals() {
      return getIntervals(timestamps);
    },
    isSynced() {
      return timestamps.length === inputEl.value.length;
    },
    reset() {
      timestamps.length = 0;
      inputEl.value = "";
    },
  };
}

function setFeedback(outputEl, message, tone = "") {
  outputEl.textContent = message;
  outputEl.classList.remove("warn", "match", "mismatch");
  if (tone) outputEl.classList.add(tone);
}

const enrollTracker = createKeystrokeTracker(elements.enrollInput, (msg) =>
  setFeedback(elements.enrollFeedback, msg, "warn")
);

const verifyTracker = createKeystrokeTracker(elements.verifyInput, (msg) =>
  setFeedback(elements.verifyFeedback, msg, "warn")
);

function formatIntervals(intervals) {
  return intervals.map((ms) => `${Math.round(ms)}ms`).join(", ");
}

function averageIntervals(samples) {
  const length = samples[0].length;
  const averages = [];
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let s = 0; s < samples.length; s++) {
      sum += samples[s][i];
    }
    averages.push(sum / samples.length);
  }
  return averages;
}

function saveProfile(profile) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}

function loadProfile() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.passphrase === "string" &&
      parsed.passphrase.length >= 2 &&
      Array.isArray(parsed.avgIntervals) &&
      parsed.avgIntervals.length === parsed.passphrase.length - 1
    ) {
      return parsed;
    }
  } catch {
    // Ignore corrupted storage entries and start fresh.
  }
  return null;
}

function normalizeIntervals(intervals) {
  const total = intervals.reduce((sum, val) => sum + val, 0);
  if (total <= 0) return intervals.map(() => 0);
  return intervals.map((val) => val / total);
}

/**
 * Computes deterministic rhythm similarity between expected and actual intervals.
 *
 * Strict MS Mode (default):
 *   intervalScore = max(0, 1 - |actual - expected| / max(expected, 1))
 *   Example: expected = 200ms, actual = 300ms -> 1 - 100/200 = 0.50 (50.0%).
 *
 * Normalized Rhythm Mode:
 *   Converts each interval array into relative proportions summing to 1 before
 *   applying the same per-interval error formula.
 */
function calculateSimilarity(expected, actual, { normalized = false } = {}) {
  if (expected.length === 0 || expected.length !== actual.length) {
    return { scorePercent: 0, intervalScores: [] };
  }

  const exp = normalized ? normalizeIntervals(expected) : expected;
  const act = normalized ? normalizeIntervals(actual) : actual;
  const minBase = normalized ? 0.0001 : 1;

  const intervalScores = exp.map((target, i) => {
    const base = Math.max(target, minBase);
    const relativeError = Math.abs(act[i] - target) / base;
    return Math.max(0, 1 - relativeError);
  });

  const meanScore =
    intervalScores.reduce((sum, s) => sum + s, 0) / intervalScores.length;

  return {
    scorePercent: Math.round(meanScore * 1000) / 10,
    intervalScores,
  };
}

function applyVerificationUI(scorePercent, threshold, modeLabel) {
  const unlocked = scorePercent >= threshold;
  elements.app.dataset.state = unlocked ? "match" : "mismatch";
  elements.verifyStatus.textContent = unlocked ? "UNLOCKED" : "DENIED";
  elements.verifyStatus.className = unlocked
    ? "pill pill-match"
    : "pill pill-mismatch";
  elements.verifyScore.textContent = `${scorePercent.toFixed(1)}%`;

  setFeedback(
    elements.verifyFeedback,
    unlocked
      ? `Access granted (${modeLabel}). ${scorePercent.toFixed(1)}% >= ${threshold}% threshold.`
      : `Access denied (${modeLabel}). ${scorePercent.toFixed(1)}% < ${threshold}% threshold.`,
    unlocked ? "match" : "mismatch"
  );
  return unlocked;
}

function formatKeyLabel(char) {
  return char === " " ? "␣" : char;
}

function renderCadenceBars(passphrase, expectedIntervals, actualIntervals = null) {
  if (!passphrase || !expectedIntervals || expectedIntervals.length === 0) {
    elements.cadenceBars.innerHTML =
      '<p class="empty-state">Enroll a passphrase to visualize inter-keystroke intervals.</p>';
    return;
  }

  const maxActual =
    actualIntervals && actualIntervals.length > 0 ? Math.max(...actualIntervals) : 0;
  const maxVal = Math.max(...expectedIntervals, maxActual, 1);

  elements.cadenceBars.innerHTML = "";
  const pendingWidths = [];

  for (let i = 0; i < expectedIntervals.length; i++) {
    const exp = expectedIntervals[i];
    const act =
      actualIntervals && i < actualIntervals.length ? actualIntervals[i] : null;

    const row = document.createElement("div");
    row.className = "bar-row";

    const label = document.createElement("span");
    label.className = "bar-label";
    label.textContent = `${formatKeyLabel(passphrase[i])} → ${formatKeyLabel(passphrase[i + 1])}`;

    const track = document.createElement("div");
    track.className = "bar-track";

    const expBar = document.createElement("div");
    expBar.className = "bar bar-expected";
    const expPct = Math.min(100, Math.max(2, (exp / maxVal) * 100));

    const actBar = document.createElement("div");
    actBar.className = "bar bar-actual";
    const actPct = act !== null ? Math.min(100, Math.max(2, (act / maxVal) * 100)) : 0;

    track.append(expBar, actBar);

    const values = document.createElement("span");
    values.className = "bar-values";
    values.textContent =
      act !== null
        ? `${Math.round(exp)} / ${Math.round(act)}ms`
        : `${Math.round(exp)} / --ms`;

    row.append(label, track, values);
    elements.cadenceBars.appendChild(row);
    pendingWidths.push({ expBar, expPct, actBar, actPct });
  }

  // Trigger CSS width transitions on the next animation frame.
  requestAnimationFrame(() => {
    pendingWidths.forEach(({ expBar, expPct, actBar, actPct }) => {
      expBar.style.width = `${expPct}%`;
      actBar.style.width = `${actPct}%`;
    });
  });
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ITEMS) : [];
  } catch {
    return [];
  }
}

function saveHistory(items) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
}

function renderHistory(items) {
  elements.historyList.innerHTML = "";
  if (!items || items.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-state";
    li.textContent = "No unlock attempts recorded yet.";
    elements.historyList.appendChild(li);
    return;
  }

  items.forEach((entry) => {
    const li = document.createElement("li");
    li.className = "history-item";

    const status = document.createElement("span");
    status.className = entry.unlocked
      ? "history-status-match"
      : "history-status-mismatch";
    status.textContent = entry.unlocked ? "UNLOCKED" : "DENIED";

    const details = document.createElement("span");
    details.textContent = `${entry.scorePercent.toFixed(1)}% (min ${entry.threshold}%) · ${entry.modeLabel}`;

    const time = document.createElement("span");
    time.textContent = entry.time;

    li.append(status, details, time);
    elements.historyList.appendChild(li);
  });
}

function recordAttempt({ scorePercent, threshold, unlocked, modeLabel }) {
  const history = loadHistory();
  history.unshift({
    unlocked,
    scorePercent,
    threshold,
    modeLabel,
    time: new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
  });
  const trimmed = history.slice(0, MAX_HISTORY_ITEMS);
  saveHistory(trimmed);
  renderHistory(trimmed);
}

function handleVerifySubmit(event) {
  event.preventDefault();
  if (!state.profile) {
    setFeedback(elements.verifyFeedback, "Enroll a passphrase first.", "warn");
    return;
  }

  const text = elements.verifyInput.value;
  const timestamps = verifyTracker.getTimestamps();
  const actualIntervals = getIntervals(timestamps);

  if (text !== state.profile.passphrase) {
    state.lastAttempt = null;
    elements.app.dataset.state = "mismatch";
    elements.verifyStatus.textContent = "DENIED";
    elements.verifyStatus.className = "pill pill-mismatch";
    elements.verifyScore.textContent = "0.0%";
    setFeedback(
      elements.verifyFeedback,
      "Passphrase text does not match the enrolled profile.",
      "mismatch"
    );
    verifyTracker.reset();
    return;
  }

  if (!verifyTracker.isSynced()) {
    setFeedback(
      elements.verifyFeedback,
      "Keystroke timing got out of sync. Please retype your passphrase.",
      "warn"
    );
    verifyTracker.reset();
    return;
  }

  const normalized = elements.modeNormalized.checked;
  const modeLabel = normalized ? "Normalized Rhythm" : "Strict MS";
  const { scorePercent, intervalScores } = calculateSimilarity(
    state.profile.avgIntervals,
    actualIntervals,
    { normalized }
  );

  state.lastAttempt = {
    scorePercent,
    intervalScores,
    actualIntervals,
    normalized,
    modeLabel,
  };

  const unlocked = applyVerificationUI(scorePercent, state.threshold, modeLabel);
  renderCadenceBars(state.profile.passphrase, state.profile.avgIntervals, actualIntervals);
  recordAttempt({
    scorePercent,
    threshold: state.threshold,
    unlocked,
    modeLabel,
  });
  verifyTracker.reset();
}

function clearProfile() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(HISTORY_KEY);
  state.profile = null;
  state.pendingPassphrase = "";
  state.enrollSamples = [];
  state.lastAttempt = null;
  elements.app.dataset.state = "idle";
  elements.tabVerify.disabled = true;
  elements.btnResetProfile.disabled = true;
  elements.verifyStatus.textContent = "LOCKED";
  elements.verifyStatus.className = "pill pill-idle";
  elements.verifyScore.textContent = "--%";
  updateEnrollProgress();
  renderCadenceBars(null, null, null);
  renderHistory([]);
  enrollTracker.reset();
  verifyTracker.reset();
  setFeedback(
    elements.enrollFeedback,
    `Enter your passphrase to start sample 1 of ${REQUIRED_ENROLL_REPS}.`
  );
  setMode("enroll");
  elements.enrollInput.focus();
}

function updateEnrollProgress() {
  const count = state.enrollSamples.length;
  elements.enrollProgress.textContent = `${count} / ${REQUIRED_ENROLL_REPS}`;
  elements.repDots.forEach((dot, idx) => {
    dot.classList.toggle("done", idx < count);
  });
}

function applyProfileLoaded(profile) {
  state.profile = profile;
  elements.tabVerify.disabled = false;
  elements.btnResetProfile.disabled = false;
  elements.enrollProgress.textContent = `${REQUIRED_ENROLL_REPS} / ${REQUIRED_ENROLL_REPS}`;
  elements.repDots.forEach((dot) => dot.classList.add("done"));
  renderCadenceBars(profile.passphrase, profile.avgIntervals, null);
  setFeedback(
    elements.verifyFeedback,
    `Profile ready (${profile.passphrase.length} characters). Type it to unlock.`
  );
}

function handleEnrollSubmit(event) {
  event.preventDefault();
  const text = elements.enrollInput.value;
  const timestamps = enrollTracker.getTimestamps();
  const intervals = getIntervals(timestamps);

  if (text.length < 3) {
    setFeedback(
      elements.enrollFeedback,
      "Passphrase must be at least 3 characters long.",
      "warn"
    );
    return;
  }

  if (!enrollTracker.isSynced()) {
    setFeedback(
      elements.enrollFeedback,
      "Keystroke timing got out of sync. Please retype the sample cleanly.",
      "warn"
    );
    enrollTracker.reset();
    return;
  }

  // First sample locks in the target passphrase.
  if (state.enrollSamples.length === 0) {
    state.pendingPassphrase = text;
  } else if (text !== state.pendingPassphrase) {
    setFeedback(
      elements.enrollFeedback,
      `Passphrase mismatch — sample ${state.enrollSamples.length + 1} must match exactly (case-sensitive).`,
      "mismatch"
    );
    enrollTracker.reset();
    return;
  }

  state.enrollSamples.push(intervals);
  enrollTracker.reset();
  updateEnrollProgress();

  const recorded = state.enrollSamples.length;
  if (recorded < REQUIRED_ENROLL_REPS) {
    setFeedback(
      elements.enrollFeedback,
      `Sample ${recorded} of ${REQUIRED_ENROLL_REPS} saved. Repeat your passphrase (${formatIntervals(intervals)}).`,
      "match"
    );
    elements.enrollInput.focus();
    return;
  }

  // Completed all 3 samples: compute average rhythm profile and persist.
  const profile = {
    passphrase: state.pendingPassphrase,
    avgIntervals: averageIntervals(state.enrollSamples),
    createdAt: new Date().toISOString(),
  };

  saveProfile(profile);
  state.enrollSamples = [];
  state.pendingPassphrase = "";
  applyProfileLoaded(profile);

  setFeedback(
    elements.enrollFeedback,
    "Enrollment complete! Rhythm profile saved to localStorage.",
    "match"
  );
  setMode("verify");
  elements.verifyInput.focus();
}

function setMode(mode) {
  state.activeMode = mode;
  const isEnroll = mode === "enroll";

  elements.sectionEnroll.hidden = !isEnroll;
  elements.sectionVerify.hidden = isEnroll;

  elements.tabEnroll.classList.toggle("active", isEnroll);
  elements.tabEnroll.setAttribute("aria-pressed", String(isEnroll));

  elements.tabVerify.classList.toggle("active", !isEnroll);
  elements.tabVerify.setAttribute("aria-pressed", String(!isEnroll));
}

function initUI() {
  elements.tabEnroll.addEventListener("click", () => setMode("enroll"));
  elements.tabVerify.addEventListener("click", () => {
    if (state.profile) setMode("verify");
  });

  elements.btnResetProfile.addEventListener("click", clearProfile);

  elements.toleranceSlider.addEventListener("input", () => {
    state.threshold = Number(elements.toleranceSlider.value);
    elements.toleranceValue.textContent = `${state.threshold}%`;
    if (state.lastAttempt && state.profile) {
      applyVerificationUI(
        state.lastAttempt.scorePercent,
        state.threshold,
        state.lastAttempt.modeLabel
      );
    }
  });

  elements.modeNormalized.addEventListener("change", () => {
    if (!state.lastAttempt || !state.profile) return;
    const normalized = elements.modeNormalized.checked;
    const modeLabel = normalized ? "Normalized Rhythm" : "Strict MS";
    const { scorePercent, intervalScores } = calculateSimilarity(
      state.profile.avgIntervals,
      state.lastAttempt.actualIntervals,
      { normalized }
    );
    state.lastAttempt = {
      ...state.lastAttempt,
      scorePercent,
      intervalScores,
      normalized,
      modeLabel,
    };
    applyVerificationUI(scorePercent, state.threshold, modeLabel);
  });

  elements.enrollForm.addEventListener("submit", handleEnrollSubmit);
  elements.verifyForm.addEventListener("submit", handleVerifySubmit);

  // Update the visual cadence bars live as the user types during verification.
  elements.verifyInput.addEventListener("input", () => {
    if (!state.profile) return;
    const liveIntervals = verifyTracker.getIntervals();
    renderCadenceBars(
      state.profile.passphrase,
      state.profile.avgIntervals,
      liveIntervals.length > 0 ? liveIntervals : null
    );
  });

  renderHistory(loadHistory());

  const savedProfile = loadProfile();
  if (savedProfile) {
    applyProfileLoaded(savedProfile);
    setMode("verify");
  } else {
    updateEnrollProgress();
    setMode("enroll");
  }
}

initUI();
