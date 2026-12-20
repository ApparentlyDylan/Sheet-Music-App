# Putting Stave on your iPad (personal use)

Stave is an installable web app (a "PWA"). You host the `web/` folder once on any HTTPS address. Then you open it in Safari on the iPad and add it to the Home Screen. From then on it opens full-screen like a native app, works offline (including in airplane mode on stage), and keeps all your music on the iPad.

> Your scores, annotations and recordings never leave the iPad. The host only serves the app's code. The app makes no network requests for your data, and its security policy (`connect-src 'self'`) stops it from sending anything to other sites.

---

## Option A: GitHub Pages (recommended, free, about 5 minutes)

This repository is public, so GitHub Pages is free. A deploy workflow is already in `.github/workflows/pages.yml`.

1. **Put the code on `main`.** Merge the `claude/vigilant-hawking-jzkq26` branch into `main` (open a pull request on GitHub and merge it).
2. **Turn on Pages.** On GitHub go to the repository → **Settings → Pages**. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. **Deploy.** Go to the **Actions** tab → **Deploy Stave to GitHub Pages** → **Run workflow**. Pushes to `main` also deploy automatically.
4. Your app address will be **`https://apparentlydylan.github.io/Sheet-Music-App/`** (it's also shown on the Pages settings screen).

> The code in a public repository is visible to anyone. Your music is not: it is never uploaded anywhere.

## Option B: Netlify Drop or Cloudflare Pages (no Git needed)

- **Netlify Drop:** go to <https://app.netlify.com/drop> and drag the `web` folder onto the page. You get an HTTPS address straight away.
- **Cloudflare Pages:** create a project, choose "Upload assets" and upload the `web` folder.

Both services read `web/_headers`, which adds extra security headers: blocking framing (clickjacking), `nosniff`, and limiting camera and microphone access to the app itself. GitHub Pages ignores `_headers`, but the main security policy is also built into `index.html`, so it applies everywhere.

---

## Install on the iPad

1. Open the app address in **Safari**. It must be Safari: on iPadOS, adding a web app to the Home Screen with full offline support works best there.
2. Tap **Share → Add to Home Screen → Add**.
3. **Open Stave from the Home Screen icon** and import your music *there*. Safari tabs and the Home Screen app keep **separate storage**, so music imported in a Safari tab won't appear in the installed app.
4. In Stave, go to **Settings → Storage & backup → Protect storage**. This asks iPadOS to keep the data even when the device runs low on space.

### Getting music in
- **Import PDFs** (+ in the Scores panel): pick files from the Files app, iCloud Drive, Dropbox and so on.
- **Drag and drop** PDFs from Files in Split View onto Stave.
- **Darkroom:** photograph paper music. It's cleaned up and saved as a PDF.
- Music you bought from online stores: download the PDF to Files, then import it.

### Page-turner pedals
Bluetooth pedals (AirTurn, PageFlip, Donner and others) work in their keyboard modes: arrow keys, Page Up/Down or Space. Pair the pedal in iPadOS **Settings → Bluetooth** and set it to arrow-key mode.

### Microphone (tuner and recorder)
The first time you use them, iPadOS asks for microphone permission. That needs HTTPS, which all the hosting options above provide.

---

## Keep your library safe

A web app's data lives inside iPadOS's website storage for that address. It is kept between launches, and Home Screen apps are exempt from Safari's automatic cleanup of website data. It **is** deleted if you remove the Home Screen icon, clear website data in Settings → Safari, or change the address you host the app at.

- Use **Settings → Back up library** regularly and save the .zip to iCloud Drive or Files.
- To move to a new iPad or a new address: back up, install on the new one, then **Restore…**.
- Don't change the hosting address after importing music. A different address has separate, empty storage. If you must change it, back up and restore.

## Updating
When you push changes, the installed app downloads them in the background and uses them the **next time you open it**. A small notice says when an update is ready. Your data is not affected.

---

## Option C (advanced): a real native app
If you want an App Store-style install (for example, to open PDFs straight from the Files app's "Open in…" menu), wrap the same `web/` folder with **[Capacitor](https://capacitorjs.com/)**:

```bash
npm create @capacitor/app   # set the web dir to "web"
npx cap add ios
npx cap open ios            # opens Xcode on a Mac
```

What this needs:
- A **Mac with Xcode**.
- A free Apple ID lets you install on your own iPad, but the app must be re-signed **every 7 days**.
- A paid Apple Developer account ($99/year) gives a one-year signature and TestFlight.

For personal use, Option A or B is simpler and needs no Mac.

## Security summary
- **No accounts, servers, analytics or third-party code at runtime.** Everything is served from your own address, and pdf.js and pdf-lib are bundled in `web/vendor/`.
- **Content Security Policy:** scripts only from the app itself, no `eval`, no plugins, no outbound connections, no form posts, no external frames.
- **PDFs** are only drawn as images (pdf.js with scripting and XFA forms off), so a malicious PDF can't run code or open links.
- **Metadata** you type (titles, tags…) is always inserted as plain text, never as HTML.
- **Backups** are checked when restored (identifiers and structure are validated, only files made by Stave are accepted).
- **Microphone** audio is analyzed in memory for the tuner and only saved when you press Record.
