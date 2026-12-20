# CadenceLock (Lite) — Keystroke Rhythm Authenticator

A biometric-style keystroke dynamics authenticator built in **pure Vanilla HTML5, CSS3, and ES6+ JavaScript** (no frameworks or external libraries). It authenticates users not only by what passphrase they type, but by the inter-keystroke timing rhythm captured with `performance.now()`.

## Screenshots

### Enrollment Mode (0 / 3)
![Enrollment Mode](screenshots/enrollment-mode.png)

### Unlock Mode (`UNLOCKED` — 91.3% match with Live Visual Cadence & Attempt History)
![Unlock Mode](screenshots/unlock-mode.png)

## Features

- **Enrollment Mode**: Records 3 consecutive matching passphrase repetitions, computes average inter-keystroke flight times, and persists the profile in `localStorage` (`cadenceLock.profile.v1`).
- **Unlock / Verification Mode**: Compares live attempts against the stored profile with a configurable threshold slider (`40%`–`95%`) and accessible `UNLOCKED` / `DENIED` feedback (`aria-live="polite"`).
- **Live Visual Cadence Bar**: Compares **Expected** vs. **Actual** inter-keystroke intervals per character transition with smooth CSS transitions.
- **Strict Input Hygiene**: Blocks `paste` and `drop`, ignores `event.repeat`, skips modifier/non-character keys, and keeps timestamps synced on `Backspace`, `Delete`, selection replacements, and full clears.
- **Normalized Rhythm Mode** *(optional bonus)*: Toggle between raw millisecond comparison and relative rhythm proportions.
- **Attempt History Log** *(optional bonus)*: Saves and displays the last 5 unlock attempts in `localStorage` (`cadenceLock.history.v1`).

## How the Similarity Algorithm Works

1. `getIntervals(timestamps)` computes the flight time between consecutive keystrokes:
   `deltas[i] = timestamps[i + 1] - timestamps[i]`.
2. During enrollment, `averageIntervals(samples)` averages each interval across 3 repetitions.
3. During verification, `calculateSimilarity(expected, actual, { normalized })`:
   - In **Strict MS Mode** (default), compares raw millisecond intervals.
   - In **Normalized Rhythm Mode**, `normalizeIntervals()` divides each interval by the sum of all intervals so the array sums to `1`.
   - Scores each interval with:
     ```js
     const base = Math.max(target, minBase);
     const relativeError = Math.abs(act[i] - target) / base;
     return Math.max(0, 1 - relativeError);
     ```
   - Averages all interval scores and multiplies by `100` (rounded to 1 decimal place).
4. `applyVerificationUI()` unlocks if `scorePercent >= threshold` and denies otherwise.

---

## README Questions

### Question 01 — Edge Cases: Backspace & Modifier Keys

> *If I type 5 letters, hit Backspace twice, and then hold Shift for a capital letter, how does your keydown handler keep the timestamps synced with the actual text? Show me where you handle that in your code.*

Both `enroll-input` and `verify-input` use `createKeystrokeTracker(inputEl, onBlocked)` in `app.js`, which maintains a `timestamps` array with **one `performance.now()` entry per character** in `inputEl.value`:

1. **Typing 5 letters**: Each printable character passes `event.key.length === 1` and pushes a `performance.now()` timestamp (5 timestamps for 5 letters).
2. **Hitting `Backspace` twice**: `handleKeydown` intercepts `event.key === "Backspace"` and removes the timestamp matching the caret or selection (`timestamps.splice(start - 1, 1)` for a single character, or `timestamps.splice(start, end - start)` for a highlighted range). After two Backspaces, 3 timestamps remain for 3 letters.
3. **Holding `Shift` for a capital letter**:
   - Auto-repeat events from holding `Shift` are ignored by `if (event.repeat) return;`.
   - Even the initial `Shift` press is ignored by `if (event.key.length !== 1) return;` because `"Shift".length === 5`.
   - When the capital letter is finally pressed (e.g., `"A"`), `event.key.length === 1` passes, so **exactly 1** timestamp is recorded — leaving 4 timestamps synced with the 4 characters.
4. **Safety net (`handleInputSync`)**: On full clears (e.g., `Ctrl+A` + `Backspace`) or unexpected input edits, the `input` listener resets `timestamps` when `inputEl.value.length === 0` or trims it if it ever exceeds `inputEl.value.length`.

```javascript
// app.js -> createKeystrokeTracker -> handleKeydown
function handleKeydown(event) {
  if (event.repeat) return;

  const start = inputEl.selectionStart ?? inputEl.value.length;
  const end = inputEl.selectionEnd ?? inputEl.value.length;
  const hasSelection = end > start;

  if (event.key === "Backspace") {
    if (hasSelection) {
      timestamps.splice(start, end - start);
    } else if (start > 0) {
      timestamps.splice(start - 1, 1);
    }
    return;
  }

  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key.length !== 1) return;

  const now = performance.now();
  if (hasSelection) {
    timestamps.splice(start, end - start, now);
  } else if (start < timestamps.length) {
    timestamps.splice(start, 0, now);
  } else {
    timestamps.push(now);
  }
}
```

### Question 02 — Scoring & Tolerance Slider

> *Open your scoring function. If the saved gap between two keys is 200ms and I type it in 300ms, what exact score does your code give me, and what changes when I drag the tolerance slider?*

In `calculateSimilarity(expected, actual, { normalized = false })` in `app.js` (Strict MS Mode, where `minBase = 1`):

```javascript
const base = Math.max(target, minBase);        // Math.max(200, 1) = 200
const relativeError = Math.abs(act[i] - target) / base; // |300 - 200| / 200 = 0.5
return Math.max(0, 1 - relativeError);         // Math.max(0, 1 - 0.5) = 0.5
```

- For a saved interval of **200ms** typed in **300ms**, the exact score is **`0.5`**, which is **`50.0%`**.
- **What changes when you drag the tolerance slider (`#tolerance-slider`)**:
  - The similarity score formula itself stays deterministic (`50.0%` does **not** change).
  - Instead, the slider updates `state.threshold` (`40%`–`95%`, default `70%`) and immediately re-runs `applyVerificationUI(state.lastAttempt.scorePercent, state.threshold, state.lastAttempt.modeLabel)`.
  - At the default `70%` threshold, `50.0% < 70%` → **`DENIED`**.
  - Dragging the slider down to `50%` (or lower) flips the result immediately to **`UNLOCKED`** (`50.0% >= 50%`); dragging it higher makes verification stricter.

## Running Locally

Open `index.html` directly in any modern browser, or serve the folder with any static server (e.g. VS Code Live Server or `npx serve .`). No build step or dependencies are required.
