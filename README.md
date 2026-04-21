# Timesheet Bot

Node.js Playwright automation scaffold for entering timesheet data from `week-data.json` and handling rejected task corrections from `rejected-data.json`.

## What This Includes

- Playwright-based browser automation
- `dotenv` for portal configuration
- Headful browser mode for easier debugging
- JSON-driven timesheet rows
- Automatic row splitting into `2`-hour blocks for daily entries
- Randomized description generation from project/QPM task/task/subtask when notes are omitted
- Matching split-and-generate support for rejected task corrections
- Automatic screenshots on runtime errors
- SSO-friendly login scaffold with room for manual handoff or IdP selectors
- Chrome launch support with optional `BROWSER_PATH` override
- Explicit manual CAPTCHA pause instead of automated CAPTCHA handling
- Persistent browser profile so SSO sessions can be reused between runs
- Separate rejected-task automation command
- Clear `TODO` markers where portal-specific selectors must be replaced

## Project Files

- `package.json` - dependencies and npm script
- `.env.example` - sample environment variables
- `week-data.json` - sample weekly timesheet rows
- `rejected-data.json` - rejected task date plus rows to refill
- `scripts/fill-timesheet.js` - main automation script
- `scripts/fill-rejected-tasks.js` - rejected task automation script

## Setup

1. Install dependencies:

```bash
npm install
```

2. Copy the example environment file and add your real portal credentials:

```bash
cp .env.example .env
```

If you are using PowerShell, you can run:

```powershell
Copy-Item .env.example .env
```

3. Update `.env` with your actual values:

```env
PORTAL_URL=https://your-timesheet-portal.example.com
PORTAL_USERNAME=your.username
PORTAL_PASSWORD=your-password
SSO_WAIT_MS=120000
CAPTCHA_WAIT_MS=120000
DEFAULT_SPLIT_HOURS=2
BROWSER_PATH=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe
REUSE_SSO_SESSION=true
KEEP_BROWSER_OPEN=false
REJECTED_MONTH=2026-03
```

4. Edit `week-data.json` with the rows you want to enter.
You can provide a daily entry such as `hours: 8`, and the script will split it into four `2`-hour rows automatically.
5. Edit `rejected-data.json` when you want to refill rejected tasks.
6. Set `REJECTED_MONTH` in `.env` when you want the rejected-task script to work month-wise, for example `2026-03` for March 2026.
You can also give `hours: 8` in `rejected-data.json`, and the script will split it into four `2`-hour rejected-task rows automatically.

## Run The Script

```bash
npm run fill-timesheet
```

The script will:

1. Open Chromium in headful mode
2. Reuse the previous SSO browser session when available
3. Read rows from `week-data.json`
4. Split larger day entries into `2`-hour rows
5. Generate varied descriptions when `notes` is not provided
6. Fill each row in the portal
7. Close the browser automatically after success unless `KEEP_BROWSER_OPEN=true`
8. Save a full-page screenshot under `screenshots/` if an error occurs

## Run Rejected Tasks

```bash
npm run fill-rejected-tasks
```

The rejected-task script will:

1. Reuse the previous SSO browser session when available
2. Open the `Rejected Tasks` page
3. Match rejected rows only by `REJECTED_MONTH` from `.env`
4. Split larger rejected entries into `2`-hour rows
5. Generate varied descriptions when `notes` is not provided
6. Fill the rejected task rows for that date
7. Submit the corrected entries

## Important

- Do not commit your real `.env` file or any real credentials.
- Replace the placeholder selectors in `scripts/fill-timesheet.js` before expecting the automation to work.
- Replace the placeholder selectors in `scripts/fill-rejected-tasks.js` if the rejected task page differs from the standard timesheet form.
- The current script is a scaffold and assumes a generic SSO and timesheet flow.
- If your SSO includes MFA, device approval, or extra prompts, complete those manually in the opened browser window.
- If a CAPTCHA appears, complete it manually in the browser window and let the script continue after that step.
- If Chrome is installed in a non-standard location, set `BROWSER_PATH` in `.env`.
- The browser profile is stored in `.playwright-profile/`, so a successful login can be reused on the next run.
- Set `KEEP_BROWSER_OPEN=true` only when you want the browser to remain open after a successful submit.
- Set `DEFAULT_SPLIT_HOURS=2` to control how a larger daily entry should be divided into smaller rows.
- Set `REJECTED_MONTH=YYYY-MM` to target one month only, such as `2026-03` for March 2026.

## Selector TODOs

Search for `TODO:` in `scripts/fill-timesheet.js` and replace those selectors or waits with your portal's actual values.
