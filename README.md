# Agent Prompt Pad

A sidebar pad for sending prompts to Claude Code running in your VS Code terminal.

## Features

- Type a prompt in the Prompt Pad and send it directly to your Claude Code terminal
- **Terminal selector** — choose which terminal to target when you have multiple Claude agents running
- **Esc** — sends the Escape key to cancel the current Claude operation
- **Yes** — confirms the current permission prompt
- **Yes to All** — selects "always allow" on Claude Code permission prompts
- **Send** — sends your prompt (`⌘↩` on Mac, `Ctrl+Enter` on Windows/Linux)
- **Prompt history** — press `↑` / `↓` to browse your last 10 sent prompts
- **Paste or drop an image** — paste from clipboard or drag a file/tab into the pad to insert its path at the cursor

## Usage

1. Click the Agent Prompt Pad icon in the Activity Bar
2. Select the target terminal from the dropdown (auto-selects any terminal named "claude")
3. Type your prompt in the text area
4. Click **Send** or press `⌘↩` / `Ctrl+Enter`

The terminal list updates automatically as terminals open and close.
