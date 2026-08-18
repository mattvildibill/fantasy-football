# Sideline — Fantasy Command Center

A personal fantasy football dashboard that reads your live Sleeper league and turns it
into lineup, waiver, trade, and playoff decisions. It is a static site: it runs entirely
in your browser, hits Sleeper's public API directly, and needs no server of its own.

**Live site:** https://mattvildibill.github.io/fantasy-football/

## One-time setup: turn on GitHub Pages

The site builds and deploys itself on every push, but GitHub needs to be told to serve it.
This is the only manual step, and you only do it once:

1. Go to **Settings → Pages** in this repository.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.

That's it. There is no other hosting service involved. Within a minute or two of the next
push the site is live at the URL above; you can watch the run under the **Actions** tab.

If the page 404s right after you flip the switch, re-run the latest workflow from the
Actions tab — the first deploy sometimes lands before Pages is fully enabled.

## What's in it

| Tab | What it answers |
|---|---|
| **My team** | The optimal lineup vs. the one you actually set, and what a swap would have been worth |
| **Matchup** | This week's head-to-head, slot by slot |
| **Schedule** | Every week of the season, with results and projections |
| **Waivers** | Free agents worth more than someone you're rostering |
| **Trades** | Your positional surplus and holes, matched against other teams' |
| **League** | Power rankings by real scoring, not record |
| **Playoffs** | Seeding race, remaining strength of schedule, and the playoff cut line |
| **Scout** | Asks Claude to search the live web — injuries, beat reports, depth charts |

Two separate value layers drive all of it: a **weekly** number for start/sit calls (the real
box score once a week has been played, projections before that) and a **season-long** number
for trade and waiver value.

## The Scout tab needs your own API key

Everything else in the app is free — Sleeper's API needs no key and no login. Scout is the
exception: it calls the Claude API with web search, which bills to your Anthropic account.

Get a key at [console.anthropic.com](https://console.anthropic.com), then paste it into the
Scout tab. It is stored in your browser's `localStorage` and is sent only to Anthropic — it
never touches this repo, the build, or GitHub. Anyone using your deployed site supplies
their own key; there is no shared key baked into the build.

## Changing the default account or league

`src/App.jsx` opens straight into one account so there's no setup screen every visit:

```js
const DEFAULT_USERNAME = "mattvildibill";
const DEFAULT_LEAGUE = "1389873036362022912"; // SD Fantasy Group
```

Edit those two lines and push, or just use **Switch user** in the app — your last choice is
remembered in the browser.

## Running it locally

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production build into dist/
npm run preview  # serve the production build
```

## How the deploy works

`.github/workflows/deploy.yml` builds with Vite and publishes `dist/` through GitHub's
official Pages actions. `vite.config.js` sets `base: "./"` so every asset is referenced
relatively — the build works at the `/fantasy-football/` subpath without the repo name being
hardcoded anywhere, and would keep working if the repo were ever renamed.

<!-- Retrigger: GitHub Pages source was just set to "GitHub Actions" — this commit re-runs the deploy so the site actually goes live. -->
