const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");
const { chromium } = require("playwright");

dotenv.config();

const REQUIRED_ENV_VARS = ["PORTAL_URL", "PORTAL_USERNAME", "PORTAL_PASSWORD"];
const SCREENSHOT_DIR = path.join(__dirname, "..", "screenshots");
const WEEK_DATA_PATH = path.join(__dirname, "..", "week-data.json");
const DEBUG_DIR = path.join(__dirname, "..", "debug");
const USER_DATA_DIR = path.join(__dirname, "..", ".playwright-profile");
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

function loadWeekData() {
  if (!fs.existsSync(WEEK_DATA_PATH)) {
    throw new Error(`Could not find week data file at ${WEEK_DATA_PATH}`);
  }

  const raw = fs.readFileSync(WEEK_DATA_PATH, "utf8");
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error("week-data.json must contain an array of timesheet rows.");
  }

  return expandWeekData(parsed);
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

function expandWeekData(rows) {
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

async function selectFirstAvailableOption(selectLocator, fieldLabel) {
  const labels = await getSelectOptionLabels(selectLocator);
  const firstRealOption = labels.find((label) => {
    const normalizedLabel = normalizeForMatch(label);
    return normalizedLabel && !normalizedLabel.startsWith("select ");
  });

  if (!firstRealOption) {
    throw new Error(
      `${fieldLabel} has no selectable options. Available options: ${labels.join(", ")}`
    );
  }

  await selectLocator.selectOption({ label: firstRealOption });
  console.log(`${fieldLabel} auto-selected: ${firstRealOption}`);
  return firstRealOption;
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

async function waitForManualCaptcha(page) {
  const captchaFrame = page.frameLocator(
    'iframe[title*="captcha"], iframe[title*="Captcha"], iframe[src*="recaptcha"]'
  );
  const captchaCheckbox = captchaFrame.locator(
    '#recaptcha-anchor'
  );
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

  const captchaChecked = async () => {
    if (!(await captchaCheckbox.isVisible().catch(() => false))) {
      return false;
    }

    const ariaChecked = await captchaCheckbox.getAttribute("aria-checked").catch(() => null);
    return ariaChecked === "true";
  };

  const deadline = Date.now() + DEFAULT_CAPTCHA_WAIT_MS;

  while (Date.now() < deadline) {
    if (await captchaChecked()) {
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

  // TODO: Replace this selector if the portal first shows an "SSO Login" button/link.
  const ssoEntryLocator = page.locator('button:has-text("SSO Login"), a:has-text("SSO Login")').first();
  if (await ssoEntryLocator.isVisible().catch(() => false)) {
    await ssoEntryLocator.click();
  }

  // TODO: Replace these selectors with the actual identity provider selectors if needed.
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
  const usernameVisible = await hasVisibleLocator(usernameLocator);
  const passwordVisibleAtStart = await hasVisibleLocator(passwordLocator);

  if (usernameVisible) {
    await fillIfVisible(usernameLocator, process.env.PORTAL_USERNAME, "username");
  }

  // If password is not present yet, this is likely a multi-step SSO flow.
  if (!passwordVisibleAtStart && (await hasVisibleLocator(nextLocator))) {
    await clickIfVisible(nextLocator, "next button");
  }

  const passwordVisible = await hasVisibleLocator(passwordLocator);

  if (passwordVisible) {
    await fillIfVisible(passwordLocator, process.env.PORTAL_PASSWORD, "password");
  } else {
    console.log(
      `No password field detected. Complete SSO manually in the browser within ${DEFAULT_SSO_WAIT_MS / 1000} seconds if needed.`
    );
  }

  await waitForManualCaptcha(page);

  // Submit only after credentials are filled and any manual CAPTCHA step is done.
  await clickIfVisible(submitLocator, "login button");

  // TODO: Replace this with a reliable post-login indicator for your portal, such as:
  // await page.waitForURL('**/dashboard');
  // await page.locator('text=Timesheet').waitFor();
  await page.waitForURL(
    (url) => !url.toString().includes("/Account/Login"),
    { timeout: DEFAULT_SSO_WAIT_MS }
  ).catch(() => null);
  await page.waitForLoadState("networkidle").catch(() => null);
  await page.waitForTimeout(3000);
}

async function navigateToTimesheet(page) {
  await page.waitForURL(
    (url) => !url.toString().includes("sso.q3tech.in/Account/Login"),
    { timeout: 60000 }
  ).catch(() => null);

  const timesheetNavLink = page.locator('a[href="./timesheetindex"], a:has-text("Timesheet")').first();

  if (await hasVisibleLocator(timesheetNavLink)) {
    await timesheetNavLink.click();
  } else {
    await page.goto("https://timetracker.q3tech.in/timesheetindex", {
      waitUntil: "domcontentloaded"
    });
  }

  await page.waitForLoadState("networkidle");
  console.log(`Current app page: ${page.url()}`);
  console.log(`Page title: ${await page.title().catch(() => "Unavailable")}`);
}

async function fillTimesheetRow(page, row, index) {
  console.log(`Filling row ${index + 1}:`, row);

  const addRowButton = page.locator('button:has-text("Add Row")').first();
  let rowCount = await page.locator(".time-tracker-sheet-body").count();

  while (rowCount <= index) {
    await addRowButton.click();
    await page.waitForTimeout(500);
    rowCount = await page.locator(".time-tracker-sheet-body").count();
  }

  const currentRow = page.locator(".time-tracker-sheet-body").nth(index);
  const selects = currentRow.locator("select");
  const projectSelect = selects.nth(0);
  const qpmTaskSelect = selects.nth(1);
  const taskSelect = selects.nth(2);
  const subTaskSelect = selects.nth(3);
  const statusSelect = selects.nth(4);
  const hoursInput = currentRow.locator("input.hour-input").first();
  const descriptionInput = currentRow.locator('textarea[placeholder="Enter Description"]').first();

  await selectBestOption(projectSelect, normalizeValue(row.project), "Project");
  await page.waitForTimeout(2000);

  // TODO: Confirm which QPM Task should be used for each project when not provided in week-data.json.
  const availableQpmOptions = await waitForSelectOptionsToLoad(
    page,
    qpmTaskSelect,
    "QPM Task"
  );

  if (row.qpmTask && availableQpmOptions.length > 0) {
    await selectBestOption(qpmTaskSelect, normalizeValue(row.qpmTask), "QPM Task");
  } else {
    for (const optionText of availableQpmOptions) {
      await qpmTaskSelect.selectOption({ label: optionText });
      break;
    }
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
  } else if (availableSubTaskOptions.length > 0) {
    await selectFirstAvailableOption(subTaskSelect, "SubTask");
  } else {
    throw new Error("SubTask options did not load for the selected row.");
  }

  await selectBestOption(
    statusSelect,
    normalizeValue(row.status || "Completed"),
    "Task Status"
  );

  await hoursInput.click({ force: true });
  await hoursInput.fill(String(row.hours ?? ""));
  await descriptionInput.fill(String(row.notes ?? row.description ?? ""));

  // TODO: Add a row-level validation check here if the portal shows inline errors or auto-calculated values.
  await page.waitForTimeout(500);
}

async function submitTimesheet(page) {
  await page.locator('button:has-text("Submit")').first().click();

  const successIndicators = [
    page.locator('text=/timesheet.*submitted/i').first(),
    page.locator('text=/submitted successfully/i').first(),
    page.locator('text=/successfully submitted/i').first(),
    page.locator('text=/saved successfully/i').first(),
    page.locator('.toast, .alert, .swal2-popup, .modal, [role="alert"]').filter({
      hasText: /success|submitted|saved/i
    }).first()
  ];

  // TODO: Replace these generic success matchers with the exact success popup/message selector from your portal.
  await Promise.any(
    successIndicators.map((locator) =>
      locator.waitFor({ state: "visible", timeout: 15000 })
    )
  ).catch(async () => {
    await saveDebugArtifacts(page, "timesheet-submit-timeout");
    throw new Error(
      "Timesheet submit was clicked, but no success message or popup appeared within 15 seconds."
    );
  });

  console.log("Timesheet submit success message detected.");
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

async function main() {
  validateEnv();
  const weekData = loadWeekData();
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
    await navigateToTimesheet(page);

    for (let i = 0; i < weekData.length; i += 1) {
      await fillTimesheetRow(page, weekData[i], i);
    }

    await submitTimesheet(page);
    console.log("Timesheet automation completed.");
    keepBrowserOpenAfterSuccess = shouldKeepBrowserOpen();
  } catch (error) {
    console.error("Automation failed:", error);
    await saveDebugArtifacts(page, "timesheet-error");
    await takeErrorScreenshot(page, "timesheet-error");
    process.exitCode = 1;
  } finally {
    if (keepBrowserOpenAfterSuccess) {
      console.log("Keeping browser open after successful submit.");
      return;
    }

    await context.close();
  }
}

main().catch((error) => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
