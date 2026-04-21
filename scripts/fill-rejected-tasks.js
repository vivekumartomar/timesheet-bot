const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { chromium } = require("playwright");

dotenv.config();

const REQUIRED_ENV_VARS = ["PORTAL_URL", "PORTAL_USERNAME", "PORTAL_PASSWORD"];
const SCREENSHOT_DIR = path.join(__dirname, "..", "screenshots");
const DEBUG_DIR = path.join(__dirname, "..", "debug");
const USER_DATA_DIR = path.join(__dirname, "..", ".playwright-profile");
const REJECTED_DATA_PATH = path.join(__dirname, "..", "rejected-data.json");
const DEFAULT_SSO_WAIT_MS = Number(process.env.SSO_WAIT_MS || 120000);
const DEFAULT_CAPTCHA_WAIT_MS = Number(process.env.CAPTCHA_WAIT_MS || 120000);
const DEFAULT_SPLIT_HOURS = Number(process.env.DEFAULT_SPLIT_HOURS || 2);
const DEFAULT_CHROME_PATHS = [
  process.env.BROWSER_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  path.join(
    process.env.LOCALAPPDATA || "",
    "Google",
    "Chrome",
    "Application",
    "chrome.exe"
  )
].filter(Boolean);

function validateEnv() {
  const missing = REQUIRED_ENV_VARS.filter((name) => !process.env[name]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }
}

function ensureDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function normalizeValue(value) {
  return String(value ?? "").trim();
}

function normalizeForMatch(value) {
  return normalizeValue(value).toLowerCase();
}

function pickRandomItem(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return "";
  }

  return items[Math.floor(Math.random() * items.length)];
}

function titleCase(value) {
  return normalizeValue(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function buildDescriptionOptions(row) {
  const project = titleCase(row.project || "project work");
  const qpmTask = normalizeValue(row.qpmTask || "assigned QPM task");
  const task = normalizeValue(row.task || "task");
  const subTask = normalizeValue(row.subTask || "sub task");

  return [
    `Worked on ${project} for ${task.toLowerCase()} under ${subTask.toLowerCase()}.`,
    `Handled ${qpmTask.toLowerCase()} for ${project} with focus on ${subTask.toLowerCase()}.`,
    `Spent time on ${task.toLowerCase()} and ${subTask.toLowerCase()} for ${project}.`,
    `Continued ${project} work for ${qpmTask.toLowerCase()} and updated ${subTask.toLowerCase()}.`,
    `Completed ${subTask.toLowerCase()} activities for ${project} as part of ${task.toLowerCase()}.`,
    `Progressed ${qpmTask.toLowerCase()} work in ${project} with ${subTask.toLowerCase()} effort.`
  ];
}

function buildGeneratedDescription(row, chunkIndex, chunkCount) {
  const manualNotes = normalizeValue(row.notes || row.description);
  if (manualNotes) {
    return manualNotes;
  }

  const notesOptions = Array.isArray(row.notesOptions) && row.notesOptions.length > 0
    ? row.notesOptions
    : buildDescriptionOptions(row);
  const selected = pickRandomItem(notesOptions) || "Worked on assigned project activities.";

  if (chunkCount <= 1) {
    return selected;
  }

  const chunkLabels = ["first", "second", "third", "fourth", "fifth", "sixth"];
  const chunkLabel = chunkLabels[chunkIndex] || `part ${chunkIndex + 1}`;
  return `${selected} ${chunkLabel.charAt(0).toUpperCase() + chunkLabel.slice(1)} ${chunkCount > 1 ? `2-hour slot` : "slot"}.`;
}

function normalizeDateForMatch(value) {
  const normalized = normalizeValue(value);

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return normalized;
  }

  const slashMatch = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const [, day, month, year] = slashMatch;
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }

  return normalized;
}

function normalizeMonthFilter(value) {
  const normalized = normalizeValue(value);

  if (!normalized) {
    return "";
  }

  if (/^\d{4}-\d{2}$/.test(normalized)) {
    return normalized;
  }

  if (/^\d{2}$/.test(normalized)) {
    const currentYear = new Date().getFullYear();
    return `${currentYear}-${normalized}`;
  }

  const monthNames = {
    january: "01",
    february: "02",
    march: "03",
    april: "04",
    may: "05",
    june: "06",
    july: "07",
    august: "08",
    september: "09",
    october: "10",
    november: "11",
    december: "12"
  };

  const monthNumber = monthNames[normalized.toLowerCase()];
  if (monthNumber) {
    const currentYear = new Date().getFullYear();
    return `${currentYear}-${monthNumber}`;
  }

  return normalized;
}

function getRejectedMonthFilter() {
  return normalizeMonthFilter(process.env.REJECTED_MONTH || "");
}

function loadRejectedData() {
  if (!fs.existsSync(REJECTED_DATA_PATH)) {
    throw new Error(`Could not find rejected data file at ${REJECTED_DATA_PATH}`);
  }

  const raw = fs.readFileSync(REJECTED_DATA_PATH, "utf8");
  const parsed = JSON.parse(raw);

  if (!parsed || typeof parsed !== "object") {
    throw new Error("rejected-data.json must contain an object.");
  }

  if (!Array.isArray(parsed.rows)) {
    throw new Error("rejected-data.json must include a rows array.");
  }

  if (!getRejectedMonthFilter()) {
    throw new Error("Set REJECTED_MONTH in .env, for example REJECTED_MONTH=2026-03.");
  }

  return {
    ...parsed,
    rows: expandRejectedRows(parsed.rows)
  };
}

function expandRejectedRows(rows) {
  const expandedRows = [];

  for (const row of rows) {
    const totalHours = Number(row.hours ?? row.totalHours ?? DEFAULT_SPLIT_HOURS);
    const splitHours = Number(row.splitHours || DEFAULT_SPLIT_HOURS);

    if (!Number.isFinite(totalHours) || totalHours <= 0) {
      continue;
    }

    if (!Number.isFinite(splitHours) || splitHours <= 0 || totalHours <= splitHours) {
      expandedRows.push({
        ...row,
        hours: totalHours,
        notes: buildGeneratedDescription(row, 0, 1)
      });
      continue;
    }

    const chunkCount = Math.ceil(totalHours / splitHours);
    let remainingHours = totalHours;

    for (let index = 0; index < chunkCount; index += 1) {
      const chunkHours = Math.min(splitHours, remainingHours);
      remainingHours -= chunkHours;

      expandedRows.push({
        ...row,
        hours: chunkHours,
        notes: buildGeneratedDescription(row, index, chunkCount)
      });
    }
  }

  return expandedRows;
}

async function getSelectOptionLabels(selectLocator) {
  const optionLocators = selectLocator.locator("option");
  const count = await optionLocators.count();
  const labels = [];

  for (let index = 0; index < count; index += 1) {
    labels.push(normalizeValue(await optionLocators.nth(index).textContent()));
  }

  return labels;
}

async function waitForSelectOptionsToLoad(
  page,
  selectLocator,
  fieldLabel,
  timeoutMs = 15000
) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const labels = await getSelectOptionLabels(selectLocator);
    const realOptions = labels.filter((label) => {
      const normalizedLabel = normalizeForMatch(label);
      return normalizedLabel && !normalizedLabel.startsWith("select ");
    });

    if (realOptions.length > 0) {
      console.log(`${fieldLabel} options loaded: ${realOptions.join(", ")}`);
      return realOptions;
    }

    await page.waitForTimeout(1000);
  }

  return [];
}

async function selectBestOption(selectLocator, requestedValue, fieldLabel) {
  const labels = await getSelectOptionLabels(selectLocator);
  const normalizedRequestedValue = normalizeForMatch(requestedValue);

  const exactMatch = labels.find(
    (label) => normalizeForMatch(label) === normalizedRequestedValue
  );
  if (exactMatch) {
    await selectLocator.selectOption({ label: exactMatch });
    return exactMatch;
  }

  const containsMatch = labels.find((label) => {
    const normalizedLabel = normalizeForMatch(label);
    return (
      normalizedLabel &&
      !normalizedLabel.startsWith("select ") &&
      normalizedLabel.includes(normalizedRequestedValue)
    );
  });
  if (containsMatch) {
    await selectLocator.selectOption({ label: containsMatch });
    return containsMatch;
  }

  throw new Error(
    `${fieldLabel} value "${requestedValue}" was not found. Available options: ${labels.join(", ")}`
  );
}

async function fillIfVisible(locator, value, label) {
  if (!(await locator.isVisible().catch(() => false))) {
    return false;
  }

  await locator.click({ force: true });
  await locator.fill("");
  await locator.fill(value);
  console.log(`Filled ${label}.`);
  return true;
}

async function clickIfVisible(locator, label) {
  if (!(await locator.isVisible().catch(() => false))) {
    return false;
  }

  await locator.click();
  console.log(`Clicked ${label}.`);
  return true;
}

async function hasVisibleLocator(locator) {
  return locator.isVisible().catch(() => false);
}

async function extractRejectedRowDate(row) {
  const dateCell = row.locator("td.custom-rozerndatepicker").first();
  const dateInput = dateCell.locator("input.rz-inputtext").first();

  const directValue =
    (await dateInput.inputValue().catch(() => "")) ||
    (await dateInput.getAttribute("value").catch(() => "")) ||
    (await dateInput.getAttribute("aria-label").catch(() => ""));

  const normalizedDirectValue = normalizeDateForMatch(directValue);
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalizedDirectValue)) {
    return normalizedDirectValue;
  }

  const monthText = normalizeValue(
    await dateCell
      .locator(".rz-calendar-month-dropdown .rz-dropdown-label")
      .first()
      .textContent()
      .catch(() => "")
  );
  const yearText = normalizeValue(
    await dateCell
      .locator(".rz-calendar-year-dropdown .rz-dropdown-label")
      .first()
      .textContent()
      .catch(() => "")
  );
  const activeDayText = normalizeValue(
    await dateCell
      .locator(".rz-calendar-view .rz-state-active")
      .first()
      .textContent()
      .catch(() => "")
  );

  const monthMap = {
    january: "01",
    february: "02",
    march: "03",
    april: "04",
    may: "05",
    june: "06",
    july: "07",
    august: "08",
    september: "09",
    october: "10",
    november: "11",
    december: "12"
  };

  const monthNumber = monthMap[monthText.toLowerCase()];
  if (monthNumber && /^\d{4}$/.test(yearText) && /^\d{1,2}$/.test(activeDayText)) {
    return `${yearText}-${monthNumber}-${activeDayText.padStart(2, "0")}`;
  }

  const fallbackText = normalizeValue(await dateCell.textContent().catch(() => ""));
  return normalizeDateForMatch(fallbackText);
}

async function waitForPageLoaderToDisappear(page, timeoutMs = 30000) {
  const loadingModal = page.locator(".modal-page-loading");
  const loadingBackdrop = page.locator(".modal-backdrop-page-loading");

  if (await hasVisibleLocator(loadingModal)) {
    console.log("Waiting for rejected-task page loader to finish.");
  }

  await loadingModal
    .waitFor({ state: "hidden", timeout: timeoutMs })
    .catch(() => null);
  await loadingBackdrop
    .waitFor({ state: "hidden", timeout: timeoutMs })
    .catch(() => null);
  await page.waitForTimeout(1000);
}

async function ensureAllRejectedRowsLoaded(page, maxPasses = 8) {
  const rejectedRows = page.locator(".rejected-time-table tbody tr");
  const tableContainer = page.locator(".rejected-time-table").first();
  let previousCount = -1;
  let stablePasses = 0;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const currentCount = await rejectedRows.count();

    if (currentCount === previousCount) {
      stablePasses += 1;
    } else {
      stablePasses = 0;
      previousCount = currentCount;
    }

    if (stablePasses >= 2) {
      break;
    }

    console.log(`Rejected rows currently loaded: ${currentCount}. Scrolling for more rows.`);

    if (await hasVisibleLocator(tableContainer)) {
      await tableContainer.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      }).catch(() => null);
    }

    await page.mouse.wheel(0, 3000).catch(() => null);
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
    }).catch(() => null);

    await waitForPageLoaderToDisappear(page, 10000);
    await page.waitForTimeout(1000);
  }

  console.log(`Final rejected row count after scrolling: ${await rejectedRows.count()}`);
}

function buildTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function saveDebugArtifacts(page, label = "debug") {
  ensureDirectory(DEBUG_DIR);
  const timestamp = buildTimestamp();
  const basePath = path.join(DEBUG_DIR, `${label}-${timestamp}`);

  if (page.isClosed()) {
    fs.writeFileSync(`${basePath}.txt`, "Page was already closed.");
    console.error(`Saved debug note to ${basePath}.txt`);
    return;
  }

  const url = page.url();
  const title = await page.title().catch(() => "");
  const html = await page.content().catch(() => "");

  fs.writeFileSync(
    `${basePath}.txt`,
    [`URL: ${url}`, `Title: ${title}`].join("\n"),
    "utf8"
  );
  fs.writeFileSync(`${basePath}.html`, html, "utf8");
  console.error(`Saved debug artifacts to ${basePath}.txt and ${basePath}.html`);
}

async function takeErrorScreenshot(page, label = "error") {
  if (page.isClosed()) {
    console.error("Could not save error screenshot because the page is closed.");
    return;
  }

  ensureDirectory(SCREENSHOT_DIR);
  const timestamp = buildTimestamp();
  const screenshotPath = path.join(
    SCREENSHOT_DIR,
    `${label}-${timestamp}.png`
  );

  await page.screenshot({ path: screenshotPath, fullPage: true });
  console.error(`Saved error screenshot to ${screenshotPath}`);
}

async function waitForManualCaptcha(page) {
  const captchaFrame = page.frameLocator(
    'iframe[title*="captcha"], iframe[title*="Captcha"], iframe[src*="recaptcha"]'
  );
  const captchaCheckbox = captchaFrame.locator("#recaptcha-anchor");
  const captchaContainer = page.locator(
    'iframe[title*="captcha"], iframe[title*="Captcha"], iframe[src*="recaptcha"], .g-recaptcha, [id*="captcha"], [class*="captcha"]'
  ).first();

  if (
    !(await captchaContainer.isVisible().catch(() => false)) &&
    !(await captchaCheckbox.isVisible().catch(() => false))
  ) {
    return;
  }

  console.log(
    `CAPTCHA detected. Complete it manually in the browser within ${DEFAULT_CAPTCHA_WAIT_MS / 1000} seconds, then continue.`
  );

  const deadline = Date.now() + DEFAULT_CAPTCHA_WAIT_MS;

  while (Date.now() < deadline) {
    const ariaChecked = await captchaCheckbox.getAttribute("aria-checked").catch(() => null);
    if (ariaChecked === "true") {
      console.log("CAPTCHA checkbox is checked.");
      return;
    }

    await page.waitForTimeout(1000);
  }

  throw new Error(
    `CAPTCHA checkbox was not checked within ${DEFAULT_CAPTCHA_WAIT_MS / 1000} seconds.`
  );
}

function resolveBrowserLaunchOptions() {
  const executablePath = DEFAULT_CHROME_PATHS.find(
    (candidate) => candidate && fs.existsSync(candidate)
  );

  if (executablePath) {
    console.log(`Launching browser with Chrome at ${executablePath}`);
    return {
      headless: false,
      executablePath
    };
  }

  console.log("Chrome executable not found. Falling back to Playwright Chromium.");
  return {
    headless: false
  };
}

function shouldReuseExistingSession() {
  return String(process.env.REUSE_SSO_SESSION || "true").toLowerCase() !== "false";
}

function shouldKeepBrowserOpen() {
  return String(process.env.KEEP_BROWSER_OPEN || "false").toLowerCase() === "true";
}

async function login(page) {
  if (shouldReuseExistingSession() && page.url() && !page.url().includes("about:blank")) {
    const currentUrl = page.url();

    if (!currentUrl.includes("/Account/Login")) {
      console.log(`Reusing existing logged-in session at ${currentUrl}`);
      return;
    }
  }

  await page.goto(process.env.PORTAL_URL, { waitUntil: "domcontentloaded" });

  const usernameLocator = page.locator(
    [
      'input[name="username"]',
      'input[name="email"]',
      'input[name="loginfmt"]',
      'input[id="username"]',
      'input[id="email"]',
      'input[type="email"]',
      'input[placeholder*="email" i]',
      'input[placeholder*="user" i]'
    ].join(", ")
  ).first();
  const passwordLocator = page.locator(
    [
      'input[name="password"]',
      'input[id="password"]',
      'input[type="password"]'
    ].join(", ")
  ).first();
  const nextLocator = page.locator(
    [
      'button:has-text("Next")',
      'input[value="Next"]',
      'button:has-text("Continue")',
      'input[value="Continue"]'
    ].join(", ")
  ).first();
  const submitLocator = page.locator(
    [
      'button[type="submit"]',
      'input[type="submit"]',
      'button:has-text("Sign in")',
      'input[value="Sign in"]',
      'button:has-text("Login")',
      'input[value="Login"]'
    ].join(", ")
  ).first();

  await page.waitForLoadState("domcontentloaded");

  if (await hasVisibleLocator(usernameLocator)) {
    await fillIfVisible(usernameLocator, process.env.PORTAL_USERNAME, "username");
  }

  if (!(await hasVisibleLocator(passwordLocator)) && (await hasVisibleLocator(nextLocator))) {
    await clickIfVisible(nextLocator, "next button");
  }

  if (await hasVisibleLocator(passwordLocator)) {
    await fillIfVisible(passwordLocator, process.env.PORTAL_PASSWORD, "password");
  }

  await waitForManualCaptcha(page);
  await clickIfVisible(submitLocator, "login button");

  await page.waitForURL(
    (url) => !url.toString().includes("/Account/Login"),
    { timeout: DEFAULT_SSO_WAIT_MS }
  ).catch(() => null);
  await page.waitForLoadState("networkidle").catch(() => null);
  await page.waitForTimeout(3000);
}

async function navigateToRejectedTasks(page) {
  await page.waitForURL(
    (url) => !url.toString().includes("sso.q3tech.in/Account/Login"),
    { timeout: 60000 }
  ).catch(() => null);

  const rejectedTasksLink = page
    .locator('a[href="./rejected-tasks"], a:has-text("Rejected Tasks")')
    .first();

  if (await hasVisibleLocator(rejectedTasksLink)) {
    await rejectedTasksLink.click();
  } else {
    await page.goto("https://timetracker.q3tech.in/rejected-tasks", {
      waitUntil: "domcontentloaded"
    });
  }

  await page.waitForLoadState("networkidle");
  await waitForPageLoaderToDisappear(page);
  console.log(`Current app page: ${page.url()}`);
  console.log(`Page title: ${await page.title().catch(() => "Unavailable")}`);
}

async function pickRejectedRows(page) {
  await waitForPageLoaderToDisappear(page);
  await ensureAllRejectedRowsLoaded(page);
  const rejectedRows = page.locator(".rejected-time-table tbody tr");
  const rejectedRowCount = await rejectedRows.count();

  if (rejectedRowCount === 0) {
    throw new Error("No rejected task rows were found on the Rejected Tasks page.");
  }

  const matchedRowIndexes = [];
  const availableDates = [];
  const targetMonth = getRejectedMonthFilter();

  for (let index = 0; index < rejectedRowCount; index += 1) {
    const row = rejectedRows.nth(index);
    const normalizedRowDate = await extractRejectedRowDate(row);
    if (normalizedRowDate) {
      availableDates.push(normalizedRowDate);
    }

    const rowMonth = normalizedRowDate.slice(0, 7);
    if (targetMonth && rowMonth === targetMonth) {
      const checkbox = row.locator('input[name="row.IsSelected"]').first();
      if (await hasVisibleLocator(checkbox)) {
        await checkbox.check().catch(async () => {
          await checkbox.click();
        });
        console.log(`Checked rejected row ${index + 1} for month ${targetMonth}.`);
      }
      matchedRowIndexes.push(index);
    }
  }

  if (matchedRowIndexes.length === 0) {
    throw new Error(
      `No rejected task rows matched month "${targetMonth}". Available row dates: ${Array.from(new Set(availableDates)).join(", ")}`
    );
  }

  console.log(`Matched rejected rows for month ${targetMonth}: ${matchedRowIndexes.length}`);
  return matchedRowIndexes;
}

async function fillRejectedTaskRow(page, row, index, rejectedRowIndex) {
  console.log(`Filling rejected row ${index + 1}:`, row);

  const rowContainer = page.locator(".rejected-time-table tbody tr").nth(rejectedRowIndex);
  const selects = rowContainer.locator("select");
  const projectSelect = selects.nth(0);
  const qpmTaskSelect = selects.nth(1);
  const taskSelect = selects.nth(2);
  const subTaskSelect = selects.nth(3);
  const statusSelect = selects.nth(4);
  const hoursInput = rowContainer.locator("input.hour-input").first();
  const descriptionInput = rowContainer.locator('textarea[placeholder="Enter Description"]').first();

  await selectBestOption(projectSelect, normalizeValue(row.project), "Project");
  await page.waitForTimeout(2000);

  const availableQpmOptions = await waitForSelectOptionsToLoad(
    page,
    qpmTaskSelect,
    "QPM Task"
  );
  if (row.qpmTask && availableQpmOptions.length > 0) {
    await selectBestOption(qpmTaskSelect, normalizeValue(row.qpmTask), "QPM Task");
  }

  await selectBestOption(taskSelect, normalizeValue(row.task), "Task");
  await page.waitForTimeout(2000);

  const availableSubTaskOptions = await waitForSelectOptionsToLoad(
    page,
    subTaskSelect,
    "SubTask",
    10000
  );
  if (row.subTask && availableSubTaskOptions.length > 0) {
    await selectBestOption(subTaskSelect, normalizeValue(row.subTask), "SubTask");
  } else {
    throw new Error(
      "SubTask is required in rejected-data.json and must match a real portal value."
    );
  }

  await selectBestOption(
    statusSelect,
    normalizeValue(row.status || "Completed"),
    "Task Status"
  );

  await hoursInput.fill(String(row.hours ?? ""));
  await descriptionInput.fill(String(row.notes ?? row.description ?? ""));
  await page.waitForTimeout(500);
}

async function submitRejectedTasks(page) {
  await page.locator('button:has-text("Update"), button:has-text("Save")').first().click();

  const successIndicators = [
    page.locator('text=/submitted successfully/i').first(),
    page.locator('text=/updated successfully/i').first(),
    page.locator('text=/saved successfully/i').first(),
    page.locator('.toast, .alert, .swal2-popup, .modal, [role="alert"]').filter({
      hasText: /success|submitted|updated|saved/i
    }).first()
  ];

  await Promise.any(
    successIndicators.map((locator) =>
      locator.waitFor({ state: "visible", timeout: 15000 })
    )
  ).catch(async () => {
    await saveDebugArtifacts(page, "rejected-submit-timeout");
    throw new Error(
      "Rejected task submit was clicked, but no success message or popup appeared within 15 seconds."
    );
  });

  console.log("Rejected task submit success message detected.");
}

async function main() {
  validateEnv();
  const rejectedData = loadRejectedData();
  ensureDirectory(USER_DATA_DIR);
  let keepBrowserOpenAfterSuccess = false;

  const context = await chromium.launchPersistentContext(
    USER_DATA_DIR,
    resolveBrowserLaunchOptions()
  );
  let page = context.pages()[0];

  if (!page) {
    page = await context.newPage();
  }

  try {
    await login(page);
    await navigateToRejectedTasks(page);
    const matchedRowIndexes = await pickRejectedRows(page);

    if (matchedRowIndexes.length < rejectedData.rows.length) {
      throw new Error(
        `Matched ${matchedRowIndexes.length} rejected rows for month ${getRejectedMonthFilter()}, but rejected-data.json contains ${rejectedData.rows.length} rows.`
      );
    }

    for (let i = 0; i < rejectedData.rows.length; i += 1) {
      await fillRejectedTaskRow(page, rejectedData.rows[i], i, matchedRowIndexes[i]);
    }

    await submitRejectedTasks(page);
    console.log("Rejected task automation completed.");
    keepBrowserOpenAfterSuccess = shouldKeepBrowserOpen();
  } catch (error) {
    console.error("Automation failed:", error);
    await saveDebugArtifacts(page, "rejected-tasks-error");
    await takeErrorScreenshot(page, "rejected-tasks-error");
    process.exitCode = 1;
  } finally {
    if (keepBrowserOpenAfterSuccess) {
      console.log("Keeping browser open after successful rejected task submit.");
      return;
    }

    await context.close().catch(() => null);
  }
}

main().catch((error) => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
