# BeaverNet Status for SillyTavern

See which BeaverNet models are busy, where your request is in the queue, and how many requests you have left.

**Requires SillyTavern 1.20.0 or newer** and a BeaverNet connection through **Chat Completion → Custom (OpenAI-compatible)**. You can view public queues and IP limits without a BeaverNet key.

[Quick start](#quick-start) · [API key and IP limits](#api-key-and-ip-limits) · [Dashboard](#read-the-dashboard) · [Pins](#pin-a-metric) · [Pools](#monitor-a-pool) · [Troubleshooting](#troubleshooting)

<img src="docs/queue.png" width="400" alt="BeaverNet dashboard showing an hourly limit of 99 out of 100 requests used, a personal queue position of third, and eight requests waiting on the server.">

*Simulated pool request routed from `@favorites` to `Otter/Pine`.*

## Quick start

1. **Install BeaverNet Status.** In SillyTavern, open **Extensions → Install extension** and paste this repository URL.

   ```text
   https://github.com/CortexFire/SillyTavern-BeaverNetStatus
   ```

   Leave the branch or tag field blank, select **Install** (or **Install just for me**), and confirm if prompted. The installer uses Git on the SillyTavern server. For a private repository, that Git setup needs read access. [SillyTavern's extension guide](https://docs.sillytavern.app/extensions/#third-party-extensions)

   **Manual install.** Copy this folder into `data/default-user/extensions/` in your SillyTavern installation. Use your account folder in place of `default-user` if needed. Check that [manifest.json](manifest.json) is directly inside `extensions/SillyTavern-BeaverNetStatus/`, then reload the tab.
   
3. **Connect to BeaverNet** if needed. In **API Connections**, choose **Chat Completion → Custom (OpenAI-compatible)**, fill in these fields, and select **Connect**.

   | Field | Value |
   | --- | --- |
   | Custom Endpoint (Base URL) | `https://net.beaverai.org/v1` |
   | Custom API Key | Your BeaverNet key if you chat with one |
   | Enter a Model ID | `beaverlite` or the full `provider/model` ID for a specific model |

4. **Open the indicator above the message box.** A **Checked** time at the bottom confirms that the limits check succeeded. For account limits and personal pools, [set the monitoring key](#api-key-and-ip-limits).

## API key and IP limits

The monitor uses SillyTavern's active key for `net.beaverai.org`. SillyTavern stores it separately from the **Custom API Key** used for chat.

| Dashboard header | What the monitor checks | What to save |
| --- | --- | --- |
| **API key** | Your BeaverNet account limits and personal pools | The same BeaverNet key you use for chat |
| **Server IP** | The IP allowance of the machine running SillyTavern | `none` or `sk-xxx` |
| **Browser IP** | The IP allowance of the network your browser uses | Leave the host without a saved entry |

1. Open the dashboard and select **Settings** (the gear), or select **Missing API key** when it appears. 
2. Choose **Manage API key → Add Secret**, enter the value from the table, and select **Save**. To activate an existing entry, use its **Select** checkmark.
3. Close the key manager, select **Back**, and check the header after the dashboard refreshes. Recheck the monitoring key when switching chat profiles between BeaverNet accounts.

To switch back to **Browser IP**, remove the saved entries for this host. An empty entry still counts, and other extensions can use the same host key. [BeaverNet guide to keys and IP access](https://net.beaverai.org/docs/consumers/keys)

## Read the dashboard

Click the indicator or focus it and press **Enter** or **Space**. **Escape** goes back from settings, cancels pin selection, or closes the dashboard.

| What you see | What it means |
| --- | --- |
| **Ready** or **1 of 2 in use** | The reported server load is below capacity. Your account limits still apply. |
| **Busy, 8 in queue** | The model or server is at capacity, with eight requests waiting across the server. **Busy** can also appear on its own when the count is zero or unknown. |
| **This request** shows **3rd in queue** | BeaverNet reported your position in the response stream. The position can move in either direction. |
| **Hour** shows **99/100** | One request remains in this hourly window. **Key** and **IP** identify the allowance being counted. **Shared** includes other callers. |
| **—** | BeaverNet hasn't reported the value. A published limit can appear before usage is available. |

**Usage** shows today's and this month's request and token totals, plus the daily prompt-token cap. Hover over a countdown for the local reset time or a token count for the exact total.

An amber dot can indicate stale data or 10% or less remaining. Red can indicate an exhausted limit, a restriction, or an error. Hover over the indicator for details.

The compact indicator shows the model name. If the model name is blank, it uses the provider name or the full ID.

## Pin a metric

The indicator defaults to **Provider queue**. To watch your hourly allowance, open the dashboard, choose **Pin**, and select the **Hour** row for your key. Press **Cancel** or **Escape** to keep your current pin.

## Monitor a pool

In **Enter a Model ID**, use `beaverlite`, `sillytavern`, or a personal pool ID such as `@favorites`. Personal pools need a BeaverNet account key in the chat connection and the monitor. [BeaverNet guide to models and pools](https://net.beaverai.org/docs/consumers/models-and-pools)

While your pool request runs, the indicator shows **Waiting**, your queue position, **Processing**, or **Generating**, depending on what BeaverNet reports. It starts with the pool name and shows the routed model as soon as BeaverNet identifies it. Your pin returns when the request ends.

Use **Pin → Pool availability** to see how many online provider/model pairs have spare capacity. For example, two ready members, one busy member, and one paused member give **2/3 available**. Models can share server slots. Pool rules, prompt size, and account limits can affect routing.

The **Request limits** dropdown follows the routed model through retries. With streaming off, the model may appear only after the reply finishes. Between requests, the dropdown uses the last answering model if it's still a member, or the first pool member. Choose a member to inspect its limits, then reopen the dashboard to resume automatic tracking.

**Queue** shows known paused, offline, and unavailable members in gray. A wildcard can miss models that were already absent from the catalog when you connected.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No indicator | Check that **BeaverNet Status** is enabled, reload, and verify the [connection type and exact endpoint](#quick-start). |
| **Missing API key** | Select the message to open [monitor settings](#api-key-and-ip-limits). Public queue data can still load. |
| **Key rejected** or **Key unavailable** | Open **Manage API key** and select a valid key for `net.beaverai.org`. The monitor keeps using the saved entry until you change or remove it. |
| **Disconnected** after switching or deleting a key | Select **Connect** in API Connections. While chat is disconnected, the dashboard checks metrics only while open. |
| **Check connection overrides** | Check for an authorization header, a model override in the request body, or a separate credential selection. Use the standard Custom key and model fields. |
| **Access blocked** | Check your BeaverNet account for restrictions. |
| Queue count but no personal position | Enable streaming in SillyTavern and **Request info in streams** under BeaverNet **Account → Settings**. Your position appears when BeaverNet sends a queue update for your request. [BeaverNet guide to streamed request info](https://net.beaverai.org/docs/consumers/completions#stream-info) |
| **Stale** or **Refresh limited** | **Last success**, when shown, tells you how old the limits data is. The monitor retries automatically. [BeaverNet guide to usage and limits](https://net.beaverai.org/docs/consumers/standing) |

## Compatibility, updates, and removal

BeaverNet Status wraps the browser’s `window.fetch` function. This lets the extension read queue updates and identify which model BeaverNet selected for your request. BeaverNet sends these details in the raw chat response, outside the data SillyTavern exposes through its generation events. The wrapper reads a copy of each matching BeaverNet response and passes the original response to SillyTavern.

Other extensions that replace `fetch` can conflict with BeaverNet Status. Changes to how SillyTavern sends or handles chat requests can also break live tracking.

If you have problems with chat, disable **BeaverNet Status** in **Extensions → Manage extensions**. Reload SillyTavern and try again.

To update a Git installation, use **Extensions → Manage extensions**. For a manual installation, replace the extension files. Reload SillyTavern after updating.

To uninstall, remove **BeaverNet Status** in SillyTavern's extension manager. Any saved host key stays in SillyTavern's key manager.

<details>
<summary>Privacy and refresh intervals</summary>

The monitor requests the model catalog and public queues directly from your browser, so BeaverNet sees your browser's public IP in every mode. Use a VPN if you do not want BeaverNet to see your IP. Limits checks go through the browser in **Browser IP** mode and the SillyTavern server in **Server IP** or **API key** mode. Personal pool lookups go through the server once BeaverNet confirms the account key. 

The monitor keeps dashboard data in memory and saves pin preferences through SillyTavern, which also manages credential storage.

Each tab normally checks limits and queues every 10 seconds with the dashboard closed, every 5 seconds with it open, and every 1.25 seconds while waiting for the first output. Hidden tabs pause checks when no request is waiting. The catalog and personal pool rules refresh every minute and on **Refresh**, subject to retry delays.

</details>

<details>
<summary>Run the tests</summary>

Run these commands from the extension directory. The unit tests were verified with Node.js 24 and need no extra packages.

```sh
npm test
```

The browser check uses Google Chrome and the folder layout in [Quick start](#quick-start) to load SillyTavern's `public/style.css`. Install Playwright locally if needed.

```sh
npm install --no-save --package-lock=false playwright@1.62.1
node tests/browser.mjs
```

Look for zero failed unit tests and a browser summary starting with `Chrome passed`. The checks run with synthetic data and the browser check writes screenshots to `output/playwright/`.

</details>

## License

See the [repository license (AGPL-3.0)](LICENSE).
