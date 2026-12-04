![ReadX. One click to translate. One more to restore.](docs/assets/readx-cover.jpg)

# ReadX

ReadX is a Chrome extension that translates the current web page into Simplified Chinese. Click its toolbar icon to translate the page in place. Click it again to restore the original.

## What it translates

- **Web pages and documentation.** ReadX translates headings, body text, menus, and buttons, including eligible text that loads after you turn it on.
- **Devin.** ReadX translates the interface on `app.devin.ai` while leaving conversation text and Markdown content in their original language.
- **Product terminology.** The Linear translation rules keep names such as Issue, Cycle, and Project recognizable when they refer to product objects. You can add your own term mappings in ReadX Settings using one `original = translation` pair per line.

## Install and use

You’ll need Chrome 120 or later and a MiniMax API key. ReadX loads directly from the source folder.

1. [Download the source ZIP](https://github.com/cunyu6666/readx-translate/archive/refs/heads/main.zip) and extract it.
2. Open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the extracted folder that contains the extension manifest.
3. Pin **ReadX** to the Chrome toolbar. Open a regular web page and click ReadX to open its settings.
4. Paste your MiniMax API key and save the configuration. The default model is `MiniMax-M3`. You can choose a different model in settings.
5. Return to the page and click ReadX to translate. Click again to restore the original. Translation is enabled per page, so click again after a reload or on a newly opened page.

Right-click the toolbar icon to open ReadX Settings or retry translation on the current page.

## Translation data

ReadX uses Chrome’s temporary access to the active tab when you click its icon. For model requests, it sends selected page text, a category such as navigation or body text, and relevant glossary entries to the MiniMax API. These requests can use your MiniMax quota. Full HTML, page URLs, cookies, and input values are excluded from the translation payload.

The API key and the cache of original text and translations are stored locally in Chrome’s extension storage. You can clear the cache from ReadX Settings.

## Supported pages

ReadX works on regular HTTP and HTTPS pages. It skips code blocks and editable areas. Text inside images or iframes, Chrome’s built-in pages, and the built-in PDF viewer are outside its translation scope.
