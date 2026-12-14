![ReadX. One click to translate. One more to restore.](docs/assets/readx-cover.jpg)

# ReadX

ReadX is a Chrome extension that translates web pages into your selected target language, with Simplified Chinese as the default. Click its toolbar icon once to turn translation on; new pages then translate automatically. Click it again to turn translation off and restore the original.

## What it translates

- **Web pages and documentation.** ReadX translates headings, body text, menus, and buttons, including eligible text that loads after you turn it on.
- **Devin.** ReadX translates the interface on `app.devin.ai` while leaving conversation text and Markdown content in their original language.
- **Product terminology.** The Linear translation rules keep names such as Issue, Cycle, and Project recognizable when they refer to product objects. You can add your own term mappings in ReadX Settings using one `original = translation` pair per line.

## Install and use

You’ll need Chrome 120 or later and an API key from a supported provider. ReadX loads directly from the source folder.

1. [Download the source ZIP](https://github.com/cunyu6666/readx-translate/archive/refs/heads/main.zip) and extract it.
2. Open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the extracted folder that contains the extension manifest.
3. Pin **ReadX** to the Chrome toolbar. Open a regular web page and click ReadX to open its settings.
4. Select a provider, enter its API key and model, and save the configuration. Allow Chrome to access the selected API domain when prompted. MiniMax China with `MiniMax-M3` is the default.
5. Return to the page and click ReadX to turn translation on. Reloaded, newly opened, and same-page SPA routes translate automatically while it is on. Click ReadX again to turn translation off and restore translated pages.

Right-click the toolbar icon to open ReadX Settings or retry translation on the current page.

## Providers

ReadX includes presets for MiniMax China, Anthropic, OpenAI, DeepSeek, Qwen through DashScope China, Kimi Global, and Google Gemini through its OpenAI-compatible API. You can edit the model for each preset. ReadX Settings also lets you choose Simplified Chinese, Traditional Chinese, or English as the target language; translations are cached separately by language.

For another region, gateway, or compatible service, choose a custom provider and enter its full HTTPS request URL.

| Custom protocol | Example endpoint | Authentication |
| --- | --- | --- |
| OpenAI Chat Completions | `https://api.example.com/v1/chat/completions` | Bearer API key |
| Anthropic Messages | `https://api.example.com/v1/messages` | `x-api-key` |

Each provider keeps its own saved configuration and key. Select a provider and save to activate it. Leave the key field empty to retain the saved key for the same endpoint. Changing a custom endpoint requires a key for that endpoint. Use **Check connection** after saving to translate one sample phrase.

Upgrading preserves the existing MiniMax configuration and glossary. Changing providers cancels pending translation requests. You can restore the original page or retry translation from the toolbar menu. Cached translations are separated by target language, provider, endpoint, and model.

The provider presets and protocol separation are inspired by [CC Switch](https://github.com/farion1231/cc-switch).

## Translation data

ReadX runs its content script on regular HTTP and HTTPS pages so it can continue translation after navigation while translation is on. It does not send page text to a provider unless you have configured a key and turned translation on. For model requests, it sends selected page text, a category such as navigation or body text, and relevant glossary entries to the active provider. These requests can use your provider’s quota. Full HTML, page URLs, cookies, and input values are excluded from the translation payload. Chrome requests optional host access for the selected API domain when you save a configuration.

API keys and the cache of original text and translations are stored locally in Chrome’s extension storage. Content scripts receive sanitized settings without API keys. You can delete each provider’s key and clear the cache from ReadX Settings.

## Supported pages

ReadX works on regular HTTP and HTTPS pages. It skips code blocks and editable areas. Text inside images or iframes, Chrome’s built-in pages, and the built-in PDF viewer are outside its translation scope.

## Development checks

Run `node --test` for provider and configuration regression tests. Run `node --check` on the JavaScript files to check syntax. No dependency installation or build step is required.

ReadX Settings bundles the Latin subset of [Source Serif 4](https://github.com/adobe-fonts/source-serif) under the [SIL Open Font License 1.1](fonts/OFL.txt).
