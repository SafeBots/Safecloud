# Safecloud for AI

Made something with Claude? Say **"Save this to Safecloud."** It's encrypted on your own computer and kept in a folder you own.

## Install

**Claude Desktop:** double-click `safecloud-1.0.0.mcpb`, then press Install.

**Claude Code, or another AI app that runs tools on your computer:** from this folder, run `npm ci`, then add it. For Claude Code:

```
claude mcp add safecloud -- node "$PWD/server.js"
```

It needs to run on your computer, so it doesn't work on the ChatGPT or Claude websites or phone apps yet.

## What you can say

- "Save my Holiday folder and this story to Safecloud."
- "What have I saved?"
- "Get the plan back from my Trip save."
- "Share the video with Sam."

## What it does

- **Save** encrypts files here, then reads them all back before saying they're safe. It never replaces an earlier save.
- **Get back** copies files into a new folder. It never overwrites anything.
- **Share** puts a separate encrypted copy on a Jet, a Safecloud server you choose. You get a link file and a file with the words that open it. Send them by different routes.

## Good to know

- **Your recovery words** are in `.safecloud-ai/recovery-words.txt` in your home folder. Copy them into a password manager. Without them nobody can open your saves. They never appear in the chat.
- **A save is one copy, on this computer.** Copy your Safecloud folder to a drive as well. It's safe to do that, because it's encrypted.
- **Shared copies are temporary.** By default a Jet keeps free uploads for an hour, up to 128 MB. Whoever runs the Jet can change both.
- **The Safecloud app opens the same files,** using your recovery words as the password. You don't need this extension to get anything back.
- **Your AI has already seen what's in your chat.** Encryption protects files after that. For files on your computer, it passes on their names and sizes, not what's in them.
- It leaves hidden folders, keys and system settings alone, and only saves from your home folder.

## Not included yet

Group chat, publishing, paid or reserved storage, and working together on a file. The Safecloud app has more.

## Work on it

`npm ci && npm test` saves, damages, restores and shares real archives, and starts the Jet in this repository. Run `npm ci` in the main folder first. `npm run build` makes the `.mcpb` file in `dist`.
