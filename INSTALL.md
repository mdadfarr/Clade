# Installing Clade

Clade is a desktop window for Claude Code. It runs the `claude` you already
have. It has no login of its own and never goes online itself.

## What you need first

- A Mac with Apple silicon (M1 or later).
- Claude Code, installed and signed in with your own account:
  open Terminal, run `claude`, and finish its login once. If `claude` works
  in Terminal, Clade can use it.

## Install

1. Download `Clade_<version>_aarch64.dmg`.
2. Double-click it. Drag **Clade** onto **Applications**.
3. Eject the disk image (the eject button next to "Clade" in Finder's sidebar).

## First open

Clade is not signed with an Apple Developer account, so macOS stops it the
first time. Pick **one** of these two ways. You only do this once per version.

### A. System Settings (no Terminal)

1. Double-click **Clade** in Applications. macOS says it cannot verify the
   app. Click **Done** (not "Move to Trash").
2. Open **System Settings › Privacy & Security**.
3. Scroll down to **Security**. Next to "Clade was blocked to protect your
   Mac", click **Open Anyway**.
4. Enter your Mac password. Click **Open Anyway** once more.

### B. Terminal (one command)

```
xattr -dr com.apple.quarantine /Applications/Clade.app
```

Then double-click Clade as usual.

This removes the "downloaded from the internet" mark from this one app. It
changes nothing else on your Mac.

### If macOS says "Clade is damaged and can't be opened"

The app is not damaged. macOS shows this for unsigned apps in some cases. Use
way **B** above.

## On first start

Clade asks for a folder to work in. It adds these files there:

| File | What |
|---|---|
| `CLAUDE.md` | one marked section on how replies are written |
| `design.json` | the look |
| `.claude/settings.local.json` | the permission-card hook and one rule: writes inside `artifacts/` are allowed |

Your Claude Code login, settings and other folders are not touched.

## Uninstall

Drag **Clade** from Applications to the Trash. Clade's own settings are in
`~/Library/Application Support/` under Clade's name. Delete that folder too if
you want nothing left.
