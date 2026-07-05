const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HISTORY_KEY = 'promptHistory';
const HISTORY_MAX = 10;

function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

// Matches [y/n], [Y/n], (1/2), (1/2/3), etc.
const PROMPT_RE = /(\[y\/n\]|\[Y\/n\]|\[y\/N\]|\[Y\/N\]|\(\d+(?:\/\d+)+\))/i;

function detectPrompt(text) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line && PROMPT_RE.test(line)) return line;
  }
  return null;
}

class PromptPadProvider {
  constructor(context) {
    this._view = null;
    this._context = context;
    this._promptShowing = false;
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this._getHtml();

    webviewView.webview.onDidReceiveMessage(message => {
      if (message.command === 'ready') {
        const history = this._context.globalState.get(HISTORY_KEY, []);
        webviewView.webview.postMessage({ command: 'history', history });
        this._pushTerminals();
      } else if (message.command === 'send') {
        this._clearPromptStatus();
        this._saveToHistory(message.text);
        this._sendToTerminal(message.text, message.terminalName);
      } else if (message.command === 'escape') {
        this._clearPromptStatus();
        this._sendEscape(message.terminalName);
      } else if (message.command === 'yes') {
        this._clearPromptStatus();
        this._sendYes(message.terminalName);
      } else if (message.command === 'yesAll') {
        this._clearPromptStatus();
        this._sendYesAll(message.terminalName);
      } else if (message.command === 'image') {
        this._saveImage(message.data, message.type);
      } else if (message.command === 'uriDrop') {
        this._handleUriDrop(message.uri);
      }
    });

    // Push updated terminal list whenever terminals open or close
    this._context.subscriptions.push(
      vscode.window.onDidOpenTerminal(() => this._pushTerminals()),
      vscode.window.onDidCloseTerminal(() => this._pushTerminals()),
      vscode.window.onDidStartTerminalShellExecution(e => this._onShellExecution(e))
    );
  }

  async _onShellExecution(e) {
    if (!e.terminal.name.toLowerCase().includes('claude')) return;
    for await (const data of e.execution.read()) {
      const text = stripAnsi(data);
      const matched = detectPrompt(text);
      if (matched) {
        this._promptShowing = true;
        this._view?.webview.postMessage({
          command: 'terminalPrompt',
          terminalName: e.terminal.name,
          text: matched
        });
      } else if (this._promptShowing) {
        this._clearPromptStatus();
      }
    }
  }

  _clearPromptStatus() {
    this._promptShowing = false;
    this._view?.webview.postMessage({ command: 'clearPrompt' });
  }

  _pushTerminals() {
    if (!this._view) return;
    const names = vscode.window.terminals.map(t => t.name);
    this._view.webview.postMessage({ command: 'terminals', names });
  }

  _saveImage(dataUrl, mimeType) {
    try {
      const base64 = dataUrl.replace(/^data:[^;]+;base64,/, '');
      const ext = (mimeType || 'image/png').split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
      const dir = path.join(os.tmpdir(), 'agent-prompt-pad');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `image-${Date.now()}.${ext}`);
      fs.writeFileSync(file, Buffer.from(base64, 'base64'));
      this._view?.webview.postMessage({ command: 'imagePath', path: file });
    } catch (err) {
      vscode.window.showWarningMessage(`Agent Prompt Pad: Could not save image: ${err.message}`);
    }
  }

  _handleUriDrop(uri) {
    try {
      const parsed = vscode.Uri.parse(uri);
      const p = parsed.scheme === 'file' ? parsed.fsPath : uri;
      this._view?.webview.postMessage({ command: 'imagePath', path: p });
    } catch {
      this._view?.webview.postMessage({ command: 'imagePath', path: uri });
    }
  }

  _saveToHistory(text) {
    const history = this._context.globalState.get(HISTORY_KEY, []);
    const deduped = history.filter(h => h !== text);
    const updated = [text, ...deduped].slice(0, HISTORY_MAX);
    this._context.globalState.update(HISTORY_KEY, updated);
  }

  _getTerminal(terminalName) {
    if (terminalName) {
      const match = vscode.window.terminals.find(t => t.name === terminalName);
      if (match) return match;
    }
    // Fallbacks
    return (
      vscode.window.terminals.find(t => t.name.toLowerCase().includes('claude')) ||
      vscode.window.activeTerminal
    );
  }

  _sendYes(terminalName) {
    const terminal = this._getTerminal(terminalName);
    if (!terminal) {
      vscode.window.showWarningMessage('Agent Prompt Pad: No terminal found. Open a terminal first.');
      return;
    }
    terminal.show(true);
    terminal.sendText('\r', false);
  }

  _sendYesAll(terminalName) {
    const terminal = this._getTerminal(terminalName);
    if (!terminal) {
      vscode.window.showWarningMessage('Agent Prompt Pad: No terminal found. Open a terminal first.');
      return;
    }
    terminal.show(true);
    terminal.sendText('\x1b[B', false); // down arrow to select "always allow"
    terminal.sendText('\r', false);     // Enter to confirm
  }

  _sendEscape(terminalName) {
    const terminal = this._getTerminal(terminalName);
    if (!terminal) {
      vscode.window.showWarningMessage('Agent Prompt Pad: No terminal found. Open a terminal first.');
      return;
    }
    terminal.show(true);
    terminal.sendText('\x1b', false);
  }

  _sendToTerminal(text, terminalName) {
    if (!text || !text.trim()) return;
    const terminal = this._getTerminal(terminalName);
    if (!terminal) {
      vscode.window.showWarningMessage('Agent Prompt Pad: No terminal found. Open a terminal first.');
      return;
    }
    terminal.show(true);
    setTimeout(() => {
      // Paste the text (bracketed so TUIs treat it as one block), then send
      // Enter as a separate keystroke — a trailing \n inside a paste is
      // treated as literal text by Claude Code, not as submit.
      terminal.sendText(`\x1b[200~${text}\x1b[201~`, false);
      setTimeout(() => terminal.sendText('\r', false), 150);
    }, 50);
  }

  _getHtml() {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    display: flex;
    flex-direction: column;
    height: 100vh;
    padding: 8px;
    background: var(--vscode-sideBar-background);
    color: var(--vscode-foreground);
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
  }

  select {
    width: 100%;
    margin-bottom: 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    padding: 4px 6px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    border-radius: 2px;
    outline: none;
  }

  select:focus {
    border-color: var(--vscode-focusBorder);
  }

  .prompt-status {
    background: var(--vscode-inputValidation-warningBackground, rgba(255, 200, 0, 0.1));
    border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(255, 200, 0, 0.5));
    color: var(--vscode-foreground);
    padding: 6px 8px;
    border-radius: 2px;
    margin-bottom: 6px;
    font-size: 11px;
    word-break: break-word;
  }

  .prompt-status.hidden { display: none; }

  .prompt-status .terminal-name {
    opacity: 0.7;
    margin-right: 4px;
  }

  textarea {
    flex: 1;
    resize: none;
    width: 100%;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent);
    padding: 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 13px);
    line-height: 1.5;
    outline: none;
    border-radius: 2px;
  }

  textarea:focus {
    border-color: var(--vscode-focusBorder);
  }

  textarea::placeholder {
    color: var(--vscode-input-placeholderForeground);
  }

  .buttons {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }

  button {
    flex: 1;
    padding: 6px 12px;
    cursor: pointer;
    border: none;
    border-radius: 2px;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
  }

  #sendBtn {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
  }

  #sendBtn:hover {
    background: var(--vscode-button-hoverBackground);
  }

  #escBtn, #yesBtn, #yesAllBtn {
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
    flex: 0 0 auto;
  }

  #escBtn, #yesBtn { width: 50px; }
  #yesAllBtn { width: 80px; }

  #escBtn:hover, #yesBtn:hover, #yesAllBtn:hover {
    background: var(--vscode-button-secondaryHoverBackground);
  }

  .hint {
    margin-top: 5px;
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
    text-align: right;
  }
</style>
</head>
<body>
<select id="terminalSelect"><option value="">— no terminals —</option></select>
<div id="promptStatus" class="prompt-status hidden">
  <span class="terminal-name" id="promptTerminal"></span><span id="promptText"></span>
</div>
<textarea id="prompt" placeholder="Type your prompt here..."></textarea>
<div class="buttons">
  <button id="escBtn">Esc</button>
  <button id="yesBtn">Yes</button>
  <button id="yesAllBtn">Yes to All</button>
  <button id="sendBtn">Send</button>
</div>
<div class="hint">⌘↩ send &nbsp;·&nbsp; ↑↓ history &nbsp;·&nbsp; paste/drop image</div>

<script>
  const vscode = acquireVsCodeApi();
  const textarea = document.getElementById('prompt');
  const terminalSelect = document.getElementById('terminalSelect');
  const promptStatus = document.getElementById('promptStatus');
  const promptTerminal = document.getElementById('promptTerminal');
  const promptText = document.getElementById('promptText');

  let history = [];
  let historyIndex = -1;

  vscode.postMessage({ command: 'ready' });

  function clearPromptStatus() {
    promptStatus.classList.add('hidden');
  }

  window.addEventListener('message', event => {
    const { command } = event.data;

    if (command === 'history') {
      history = event.data.history || [];

    } else if (command === 'terminalPrompt') {
      promptTerminal.textContent = event.data.terminalName + ': ';
      promptText.textContent = event.data.text;
      promptStatus.classList.remove('hidden');

    } else if (command === 'clearPrompt') {
      clearPromptStatus();

    } else if (command === 'imagePath') {
      insertAtCursor(event.data.path);

    } else if (command === 'terminals') {
      const names = event.data.names || [];
      const current = terminalSelect.value;
      terminalSelect.innerHTML = '';

      if (names.length === 0) {
        terminalSelect.innerHTML = '<option value="">— no terminals —</option>';
      } else {
        names.forEach(name => {
          const opt = document.createElement('option');
          opt.value = name;
          opt.textContent = name;
          terminalSelect.appendChild(opt);
        });
        // Restore previous selection if still available, otherwise prefer a claude terminal
        if (names.includes(current)) {
          terminalSelect.value = current;
        } else {
          const claudeName = names.find(n => n.toLowerCase().includes('claude'));
          terminalSelect.value = claudeName || names[0];
        }
      }
    }
  });

  function selectedTerminal() {
    return terminalSelect.value || null;
  }

  function insertAtCursor(text) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const before = textarea.value.slice(0, start);
    const after = textarea.value.slice(end);
    const pad = before && !before.endsWith(' ') && !before.endsWith('\\n') ? ' ' : '';
    textarea.value = before + pad + text + ' ' + after;
    const pos = (before + pad + text + ' ').length;
    textarea.selectionStart = textarea.selectionEnd = pos;
    textarea.focus();
  }

  function sendImageFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      vscode.postMessage({ command: 'image', data: reader.result, type: file.type });
    };
    reader.readAsDataURL(file);
  }

  textarea.addEventListener('paste', e => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        e.preventDefault();
        sendImageFile(item.getAsFile());
        return;
      }
    }
  });

  // Capture drags at the document level so drops anywhere in the pad work,
  // and always preventDefault so VS Code's own drop handling doesn't swallow them.
  ['dragenter', 'dragover'].forEach(type => {
    document.addEventListener(type, e => {
      e.preventDefault();
      e.stopPropagation();
    });
  });

  document.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    const dt = e.dataTransfer;
    if (!dt) return;

    // OS drags (Finder, browsers) provide real File objects
    if (dt.files && dt.files.length) {
      for (const file of dt.files) {
        if (file.type.startsWith('image/')) {
          sendImageFile(file);
          return;
        }
      }
    }

    // VS Code Explorer/editor-tab drags provide a URI list, not File objects
    const uriList = dt.getData('text/uri-list') || dt.getData('application/vnd.code.uri-list');
    if (uriList) {
      const uri = uriList.split(/\\r?\\n/).find(line => line && !line.startsWith('#'));
      if (uri) {
        vscode.postMessage({ command: 'uriDrop', uri });
        return;
      }
    }

    const text = dt.getData('text/plain');
    if (text) insertAtCursor(text.trim());
  });

  function send() {
    const text = textarea.value.trim();
    if (!text) return;
    clearPromptStatus();
    vscode.postMessage({ command: 'send', text, terminalName: selectedTerminal() });
    history = [text, ...history.filter(h => h !== text)].slice(0, 10);
    historyIndex = -1;
    textarea.value = '';
    textarea.focus();
  }

  document.getElementById('sendBtn').addEventListener('click', send);

  document.getElementById('escBtn').addEventListener('click', () => {
    clearPromptStatus();
    vscode.postMessage({ command: 'escape', terminalName: selectedTerminal() });
    textarea.focus();
  });

  document.getElementById('yesBtn').addEventListener('click', () => {
    clearPromptStatus();
    vscode.postMessage({ command: 'yes', terminalName: selectedTerminal() });
    textarea.focus();
  });

  document.getElementById('yesAllBtn').addEventListener('click', () => {
    clearPromptStatus();
    vscode.postMessage({ command: 'yesAll', terminalName: selectedTerminal() });
    textarea.focus();
  });

  textarea.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      send();
      return;
    }

    if (e.key === 'ArrowUp') {
      const beforeCursor = textarea.value.slice(0, textarea.selectionStart);
      if (!beforeCursor.includes('\\n') && history.length > 0) {
        e.preventDefault();
        historyIndex = Math.min(historyIndex + 1, history.length - 1);
        textarea.value = history[historyIndex];
        textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      }
    }

    if (e.key === 'ArrowDown') {
      const afterCursor = textarea.value.slice(textarea.selectionEnd);
      if (!afterCursor.includes('\\n') && historyIndex >= 0) {
        e.preventDefault();
        historyIndex--;
        textarea.value = historyIndex >= 0 ? history[historyIndex] : '';
        textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      }
    }
  });

  textarea.focus();
</script>
</body>
</html>`;
  }
}

function activate(context) {
  const provider = new PromptPadProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('agentPromptPad.view', provider)
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
