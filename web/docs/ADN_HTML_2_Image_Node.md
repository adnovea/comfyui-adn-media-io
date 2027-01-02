# HTML to Image (ADN)

**Node ID:** `ADN_HTML_2_Image`  
**Category:** `ADN/image io`

## Overview

A rendering and compositing node that converts HTML/CSS code into a transparent image via headless Chromium, substitutes dynamic `${TEXTx}` placeholders from key-value variables and JSON metadata, and composites the result over an optional base image. The resulting composited image is output both as a standard ComfyUI tensor and embedded as a Base64 PNG inside the updated `metadata_json` payload.

## Inputs

### Required

| Parameter   | Type     | Description                                                                                                                                                                                                          |
|:----------- |:-------- |:-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `variables` | `STRING` | Multiline key-value pairs (`KEY=VALUE`) used to replace `${KEY}` placeholders in the HTML template (e.g., `TEXT1=ADN RECORDS`, `TEXT8=[description]`where `[description]` is a metadata from the metadata_json input). |
| `html`      | `STRING` | The raw HTML/CSS source code to render (defaults to a 3x3 album cover grid loaded from `template.html`).                                                                                                             |

### Optional

| Parameter       | Type     | Description                                                                                                                                                                                         |
|:--------------- |:-------- |:--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image`         | `IMAGE`  | Background image tensor to composite the rendered HTML onto. Takes priority over any image stored inside `metadata_json`.                                                                           |
| `metadata_json` | `STRING` | Existing JSON metadata string (e.g., from **Image Loader (ADN)** or **Metadata Builder (ADN)**) used both as a fallback source for the background image and to resolve `[key]` variable references. |

## Outputs

| Output          | Type     | Description                                                                                                      |
|:--------------- |:-------- |:---------------------------------------------------------------------------------------------------------------- |
| `image`         | `IMAGE`  | The rendered HTML image, or the composited result if a base image was provided.                                  |
| `metadata_json` | `STRING` | The updated JSON string with the resulting composited image stored under the `"image"` key (Base64-encoded PNG). |

## Behavior & Compatibility

* **Background Image Priority & Canvas Sizing:**
  * Uses the `image` tensor input first if connected; otherwise falls back to decoding `metadata_json["image"]` (Base64).
  * Automatically matches the rendered HTML viewport dimensions to the base image size, or defaults to `1024x1024` when no base image is provided.
* **Placeholder Substitution & Dynamic JSON Lookup:**
  * Replaces `${KEY}` tags in the HTML with their matching `KEY=VALUE` entry from `variables`.
  * Wrapping a value in brackets (e.g., `TEXT8=[description]`) dynamically fetches the corresponding key from `metadata_json`.
  * Supports explicit line breaks via `\n` (converted to `<br>`), ignores lines starting with `#`, and strips any unmapped `${TEXTx}` placeholders so raw tags never appear on the final image.
* **Default 3x3 Album Cover Template (`template.html`):**
  * Provides 9 individually styled CSS grid zones (`#text1` to `#text9`) covering top/middle/bottom and left/center/right alignments, complete with global outer margins, an inner border frame, and automatic word-wrapping.
* **Linux & Docker Headless Execution:**
  * Runs Playwright Chromium inside an isolated worker thread with `--no-sandbox` and `--single-process` flags to avoid `asyncio` event loop conflicts and container restrictions.
