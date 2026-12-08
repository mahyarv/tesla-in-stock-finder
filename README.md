# Tesla In-Stock Finder

**Tesla In-Stock Finder** is a Google Chrome extension that watches Tesla's inventory page for real, ready-to-buy in-stock cars matching the exact specs you want—and sends an **instant alert to your phone and computer** the moment one appears, complete with a **one-tap link straight to that car's order page**.

> **What you'll need:**
> - A **PC or Mac** running **Google Chrome** that can **stay powered on and awake** (monitoring stops if your computer shuts down, goes to sleep, or Chrome is closed)
> - An **iPhone** or **Android** phone with the free **ntfy** app (**required** — this is how you receive instant alerts the moment a car is in stock, no account needed)

---

## Step 1: Download & Unzip the Extension

1. Go to the [**Releases page**](https://github.com/mahyarv/tesla-in-stock-finder/releases) and open the latest release.
2. Under **Assets**, click **Source code (zip)** to download the `.zip` file to your computer.
3. **Unzip the downloaded file:**
   - **Windows:** Right-click the `.zip` file → click **Extract All…** → click **Extract**.
   - **Mac:** Double-click the `.zip` file to unpack it into a normal folder.
4. **Move the unzipped folder somewhere permanent** (like your **Documents** folder).
   > **Important:** Do **not** delete or move this folder after installing—Chrome reads the extension directly from it.

---

## Step 2: Install It in Google Chrome

1. Open **Google Chrome**.
2. Click the address bar at the top, type `chrome://extensions`, and press **Enter**.
3. In the top-right corner, turn the **Developer mode** switch **ON**.
4. In the top-left corner, click **Load unpacked**.
5. Select the unzipped `tesla-in-stock-finder` folder and click **Select Folder** (or **Open** on Mac).
   - *Tip:* If Chrome shows an error like *"Manifest file is missing or unreadable"*, open that folder one level deeper and select the inner folder that contains `manifest.json`.
6. **Pin the extension icon** so it's always easy to click:
   - Click the **puzzle piece icon** (🧩) in the top-right corner of Chrome.
   - Find **Tesla In-Stock Finder** and click the **pin icon** (📌) next to it.

![How to install in Google Chrome](docs/screenshots/install-chrome.png)

---

## Step 3: Set Up Instant Phone Push Notifications (Required — Free, No Account Needed)

In-stock Teslas can sell within minutes, so **phone push notifications are how you'll know the moment a matching car appears**. The extension uses a free, privacy-friendly app called **ntfy** (pronounced *"notify"*)—you do **not** need to create an account or enter an email address.

1. **Install the ntfy app on your phone:**
   - **iPhone:** Download [**ntfy on the Apple App Store**](https://apps.apple.com/us/app/ntfy/id1625396347) and install it.
   - **Android:** Download [**ntfy on the Google Play Store**](https://play.google.com/store/apps/details?id=io.heckel.ntfy&hl=en_US) and install it.
   - When the app asks permission to send notifications, tap **Allow**.
2. **Get your private topic name from Chrome:**
   - Click the **Tesla In-Stock Finder** icon in Chrome's toolbar.
   - Scroll to **Phone alerts (ntfy)**. You'll see a randomly generated private topic name already filled in (for example, `tsf-a8k3m9x2p4`).
   - Click **Copy** (or, if you prefer, type your own unique, hard-to-guess lowercase name with no spaces and click **Save topic**).
3. **Subscribe in the ntfy app on your phone:**
   - Open the **ntfy** app.
   - Tap the **+** button.
   - Type or paste that **exact same topic name** (all lowercase, no spaces).
   - Tap **Subscribe**.
4. **Test your phone alerts:**
   - Back in Chrome's extension popup, click **Send test push**.
   - Within a few seconds, a sample Tesla alert should appear on your phone!
   - **Try tapping the notification:** Tapping a car alert opens that exact vehicle's Tesla order page directly in your phone's browser so you can buy it right away.

![Instant phone push notification via ntfy](docs/screenshots/phone-push.png)

> **Tips for reliable phone notifications:**
> - **Keep your topic name private:** Anyone who knows your topic name can subscribe to it, so keep the random name (or choose a secret one) and don't post it publicly.
> - **iPhone:** Go to *Settings → Notifications → ntfy* and make sure **Allow Notifications**, **Lock Screen**, and **Banners** are turned on. If you use *Focus / Do Not Disturb*, add **ntfy** to your Allowed Apps.
> - **Android:** If alerts arrive late while your screen is locked, go to *Settings → Apps → ntfy → Battery* and choose **Unrestricted** so battery saver doesn't delay alerts.
> - **Desktop alerts too:** You'll also get an on-screen banner and a computer desktop notification whenever a car matches (just make sure Chrome notifications are allowed in Windows/Mac settings).

---

## Step 4: Choose Which Cars You Want Alerts For (Your Watchlist)

> **Important:** Alerts **only** fire for cars that match your **Watchlist filters**. If your watchlist is empty, you will not get any notifications.

### Option A: Use the Watchlist Builder in the Popup (Easiest)
1. Click the **Tesla In-Stock Finder** icon in Chrome.
2. Scroll to **Watchlist filters**.
3. Pick what you're looking for using the dropdown menus (leave any menu on **"Any"** if you don't mind):
   - **Model:** Model Y, Model 3, Model S, Model X, Cybertruck, or Any model
   - **Condition:** New only (no demo), Demo only, or Any (New or Demo)
   - **Trim:** e.g., Premium All-Wheel Drive, Long Range All-Wheel Drive, Performance, or Any trim
   - **Exterior Color:** Any color, White, Quicksilver, Stealth Grey / Silver, Black, Red / Ultra Red, or Deep Blue
   - **Seats:** Any seats, 5 seats, 7 seats, or 6 seats
4. Click **+ Add watch filter**.
5. Repeat if you want to watch more than one configuration. Click the red **×** next to any filter to remove it.

![Extension popup settings, ntfy topic, watchlist filters, and ZIP code](docs/screenshots/popup.png)

### Option B: Watch a Specific Car Directly on Tesla's Website
When browsing Tesla's inventory page, click **☆ Watch this spec** on any car card inside the **In-stock now** side panel. That saves that car's exact combination (model, trim, color, seats, and new vs. demo) to your watchlist.

---

## Step 5: Set Your ZIP Code & Start Monitoring

1. Click the **Tesla In-Stock Finder** icon in Chrome.
2. Scroll down to **Inventory zip**, replace the default ZIP code (`78725`), and enter **your own 5-digit ZIP code**.
3. Click **Open inventory**.
   - This opens Tesla's new Model Y inventory page for your area.
   - *Searching for a Model 3, S, X, Cybertruck, or Used/CPO instead?* Simply go to that inventory page on `tesla.com/inventory/...` as you normally would—the extension works automatically on **any** Tesla inventory page.
4. A side panel labeled **In-stock now** will open on the right side of the page showing:
   - A live summary of your watch filters and how many in-stock cars match each one
   - Only ready-to-buy in-stock cars ("To be ordered" cars are hidden unless you check **Show to-be-ordered**)
   - A **Watchlist only** filter, **Sort** dropdown (**Ready-now first** or **Price low → high**), and a **⟳ Refresh** button
   - An **Open / order** button on each card that takes you directly to that car's purchase page
   - *(You can hide or reopen the panel anytime using the red **In-stock** button on the right edge of the screen.)*

![In-stock now side panel on Tesla inventory page](docs/screenshots/drawer.png)
5. **Keep your PC or Mac powered on, awake, and the Tesla tab open!**
   - The extension checks Tesla's inventory automatically in the background (every **5 seconds** by default).
   - You **can** switch to other tabs or minimize Chrome and it will keep running.
   - However, **your PC or Mac MUST stay turned on and awake**, with **Google Chrome running** and **the Tesla inventory tab open**—if your computer goes to sleep, you close a laptop lid, you quit Chrome, or you close that tab, checking stops until you open it again.
   - *Tip for unattended monitoring:* Plug your laptop into power and set your computer's sleep timer to **Never** while you're hunting for a car:
     - **Windows:** *Settings → System → Power & battery → Screen and sleep* → set sleep when plugged in to **Never**.
     - **Mac:** *System Settings → Battery* (or *Displays / Lock Screen*) → turn on **Prevent automatic sleeping when the display is off** (your screen can still turn off/dim, as long as the computer itself stays awake).

---

## Optional: Test Car Alerts End-to-End (Test Mode)

Want to see a real car alert come through before waiting for one in your area? Use **Test Mode**:

1. Open the extension popup and add a broad watch filter (for example: **Model Y · Any trim · Any color · Any seats**).
2. Change **Inventory zip** to `00000`.
   - `00000` searches nationwide inventory and turns off the 1-hour alert cooldown so matching cars alert immediately on every check.
3. Click **Open inventory**.
4. You should receive a desktop alert and a phone push notification right away for matching cars!
5. When you're done testing, change **Inventory zip** back to **your real 5-digit ZIP code**, remove any broad test filter, and click **Open inventory** again.

---

## Understanding the Popup Settings

| Setting | What it does |
| --- | --- |
| **New-arrival alerts** | Master on/off switch for desktop and phone alerts. |
| **Auto-refresh** | Turns automatic background checking on or off. |
| **every ___ s** | How often to check for new cars (default **5** seconds; allowed range **5–600**). Small random timing variations are added automatically so checks look natural. If Tesla blocks you frequently, raise this to **30–60**. |
| **Test block recovery** | Optional test button that simulates a Tesla block (clears Tesla cookies and reloads the tab). Only use if you want to test recovery. |
| **Phone alerts (ntfy)** | Shows your private ntfy topic with **Copy**, **Save topic**, and **Send test push** buttons. |
| **Watchlist filters** | Add or remove the exact car specs you want to be alerted about. |
| **Inventory zip** | Your 5-digit ZIP code (or `00000` for Test Mode). |
| **Open inventory / Reload tab** | Quick buttons to open the Tesla inventory page or manually reload your open inventory tab. |

---

## What Do "TESLA BLOCKED" and "RECOVERED" Alerts Mean?

Tesla's website uses anti-bot protection and occasionally blocks frequent checking. You don't need to panic—the extension handles this automatically:

1. **`TESLA BLOCKED - recovering`**: Tesla temporarily blocked the session. The extension automatically clears Tesla's cookies and reloads the tab to get a fresh session.
2. **`RECOVERED - tesla.com polling resumed`**: The fresh session worked and monitoring is back to normal!
3. **`STILL BLOCKED - backing off retries`**: Tesla is still blocking after 3 attempts. The extension will automatically slow down how often it retries and stop sending block notifications until it recovers.

> **Good to know:**
> - Clearing Tesla cookies will **sign you out of your Tesla account in Chrome**. That's normal—just sign back in when you're ready to buy. *(Tip: Stay logged into tesla.com on your **phone's browser** so when you tap a phone alert, you can place the order right away!)*
> - If you get blocked often, open the extension popup and increase the check interval (for example, to **45** or **60** seconds).
> - If Tesla simply has **zero cars** in your area (*"Don't see the Tesla you're looking for?"*), that is **not** a block—the extension knows the page is healthy and keeps watching silently.

---

## Important Things to Know

- **One alert per hour per car:** Once the extension alerts you about a specific car, it waits **1 hour** before alerting you about that same car again (so your phone doesn't buzz every few seconds). Different matching cars alert immediately.
- **Your PC or Mac must stay on and awake:** Closing the Tesla tab, quitting Chrome, shutting down, closing a laptop lid, or letting your computer go to sleep stops all checking and alerts until it's back open. (Your monitor/screen can turn off—just make sure the computer itself doesn't go to sleep.)
- **No automatic purchasing:** The extension never places an order for you—it alerts you and opens the exact car's order page so you can review and purchase it yourself.
- **Privacy:** Your watchlist and settings are stored only on your own computer inside Chrome. The only external service contacted is `ntfy.sh` when sending push notifications to your topic.

---

## Troubleshooting

- **I clicked "Send test push" and nothing arrived on my phone:**
  - Make sure the topic name in the **ntfy** app matches the topic in the Chrome popup *exactly* (all lowercase, no spaces).
  - If you typed a custom topic in Chrome, make sure you clicked **Save topic** before clicking **Send test push**.
  - Check that notifications are enabled for the **ntfy** app in your phone's settings, and that Do Not Disturb / Focus mode isn't muting it.
- **I see a matching car on Tesla's site, but I didn't get an alert:**
  - Check that **New-arrival alerts** is checked in the popup.
  - Check that you have at least one filter under **Watchlist filters**, and double-check **Condition** (e.g., a *Demo* car won't match a *New only* filter).
  - Make sure the car is actually **in stock** (cars labeled *To be ordered* do not trigger alerts).
  - Remember the **1-hour cooldown** per car (it won't re-alert for the same car within an hour unless you're in Test Mode `00000`).
- **The popup says "BG dead — reload ext" or stops updating:**
  - Go to `chrome://extensions`, find **Tesla In-Stock Finder**, and click its circular reload icon (**↻**). Then reload your Tesla inventory tab.
- **How do I pause or uninstall the extension?**
  - **To pause:** Close the Tesla inventory tab, or uncheck **Auto-refresh** / **New-arrival alerts** in the popup.
  - **To uninstall:** Go to `chrome://extensions`, find **Tesla In-Stock Finder**, and click **Remove**.

---

<details>
<summary>Technical / Developer Info</summary>

- **Architecture deep dive:** See [`ARCHITECTURE.md`](ARCHITECTURE.md).
- **Files:**
  - `manifest.json` — Chrome Manifest V3 configuration (`storage`, `notifications`, `tabs`, `alarms`, `cookies`; host permissions for `tesla.com` and `ntfy.sh`).
  - `interceptor.js` — Runs at `document_start` in `MAIN` world; hooks `fetch`/`XHR`, scans React Fiber for VINs, and handles lightweight in-page API polling with preventive session refreshes.
  - `inventory-parser.js` — Pure inventory extraction and classification logic shared by the extension and Node tests.
  - `content.js` / `panel.css` — On-page drawer UI, watchlist matching, DOM-scrape fallback, cooldown/alert dispatch, and block reporting.
  - `background.js` — Service worker for `chrome.alarms` background polling, desktop notifications, `ntfy.sh` phone pushes, and cookie-clearing block recovery with backoff.
  - `popup.html` / `popup.js` — Toolbar popup UI and watchlist filter builder.
- **Run unit tests:**
  ```bash
  node test/inventory-parser.test.js
  ```

</details>
