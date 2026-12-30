# ComfyUI ADN Media I/O

A modular suite of custom nodes for **ComfyUI** designed for end-to-end media management, sequential batch processing, and asset preparation:

* **Media I/O (Image, Audio & Video):** Load and save individual files or directory batches with inline UI players, responsive node previews, folder structure preservation, and embedded ComfyUI workflows.
* **Metadata & Geotagging:** Extract, build, and inject structured EXIF, IPTC, XMP, ID3v2, Matroska/QuickTime tags, GPS coordinates, and cover art thumbnails.

> **Compatibility Notice – Nodes 2.0:**  
> This extension is **not yet fully debugged with ComfyUI Nodes 2.0**. While core functionality and inline media previews work across both LiteGraph and Nodes 2.0, minor UI layout discrepancies may still occur under Nodes 2.0.

---

## Overview

**ComfyUI ADN Media I/O** organizes nodes in the picture below into color-coded categories for clear visual pipelines:

* **Blue (`ADN/Image io`) – Image I/O:** Load single images (`JPG`, `PNG`, `WEBP`)  or traverse input and output directories sequentially while preserving filenames, directory trees with metadata support.

* **Yellow (`ADN/Audio io`) – Audio I/O:** Load and export audio files (`WAV`, `FLAC`, `OGG`, `MP3`) with inline UI playback, adaptive cover art display, dry-run previewing, workflow embedding, and JSON metadata tagging (`including cover image`)

* **Green (`ADN/Video io`) – Video I/O:** Load and export video files (`MP4`, `MKV`, `WEBM`, `MOV`) with inline UI video playback, responsive node scaling, dry-run previewing, workflow embedding, and JSON metadata tagging  (`including cover image`).

* **Cyan (`ADN/data`) – Metadata & Utilities:** Build EXIF/IPTC/JSON payloads, resolve GPS coordinates via OpenStreetMap, and manage execution timing.

* (Note: Violet nodes belong to the companion extension [`comfyui_adn_webpreview`](https://github.com/adnovea/comfyui-adn-webpreview) for remote web display.)

<br>

<p align="center">
  <img src="./docs/overview.jpg?raw=true" width="700" alt="ComfyUI ADN Media I/O Overview" />
</p>

---

## Nodes information

For detailed information refer to the node informations ℹ️.

---

###  Geolocation & Metadata Management

**Nodes:** `Metadata Builder (ADN)`, `Metadata Helper (ADN)`, `GetOSM Coordinate (ADN)`

- **Get OSM Coordinates:** Queries OpenStreetMap (`Nominatim`) to retrieve accurate latitude and longitude coordinates from a place name or address. These coordinates can be passed downstream to embed standard GPS location tags directly into your output files.
- **Metadata Builder (ADN):** Creates chained, single key-value metadata entries. Ideal for dynamically constructing custom fields—such as prompts, seed values, author credits, or GPS coordinates—before writing them to a file.
- **Metadata Helper (ADN):** Bundles up to 10 custom tags, the current ISO timestamp, and an embedded JPEG cover thumbnail directly into saved image, audio, or video files. Using standardized metadata ensures your generated assets remain searchable, organized, and display rich previews in media players and file explorers.

<br>

<p align="center">
  <img src="./docs/image-load-save-tags.jpg?raw=true" width="700" alt="ComfyUI ADN Media I/O Overview" />
</p>

> **IMPORTANT – 64 KB Metadata Limit:**  
> Total embedded metadata (including the ComfyUI workflow) cannot exceed **64 KB**. Because complex workflows frequently exceed this limit on their own, verify your workflow size before enabling `save_workflow`. If export errors occur, disable workflow saving or reduce custom metadata size.

---

## Metadata Keys Matrix

> **Case Sensitivity Warning:**  
> Paying strict attention to **letter casing (uppercase vs. lowercase)** is critical: JSON keys are case-sensitive, and any mismatch in capitalization may prevent metadata from being properly mapped or embedded into the target container.

| Metadata Key  | Images                   | Audio                    | Video                       | Description                                                                                   |
|:------------- |:------------------------:|:------------------------:|:---------------------------:|:--------------------------------------------------------------------------------------------- |
| `title`       | :heavy_check_mark:       | -                        | :heavy_check_mark: `(1)`    | Main title or headline of the image or video file (`lowercase`).                              |
| `Title`       | -                        | :heavy_check_mark:       | -                           | Name of the audio track or piece (`Title Case`).                                              |
| `author`      | -                        | -                        | :heavy_check_mark: `(1)`    | Author, director, or creator of the video file (`lowercase`, mirrored to `artist`).           |
| `Artist`      | -                        | :heavy_check_mark:       | :heavy_check_mark: `(2)`    | Performer, band, or creator of the audio track (`Title Case` for Audio).                      |
| `date`        | :heavy_check_mark: `(3)` | -                        | :heavy_check_mark: `(1)(3)` | Creation or capture date in ISO-8601 format (`YYYY-MM-DD HH:MM:SS` or `YYYY-MM-DDTHH:MM:SS`). |
| `Year`        | -                        | :heavy_check_mark:       | -                           | Release or recording year (`Title Case`).                                                     |
| `Album`       | -                        | :heavy_check_mark:       | :heavy_check_mark: `(2)`    | Name of the album or collection (`Title Case` for Audio).                                     |
| `Track`       | -                        | :heavy_check_mark:       | -                           | Track number within an album or release (`Title Case`).                                       |
| `genre`       | -                        | -                        | :heavy_check_mark: `(1)`    | Category or tags describing the video file (`lowercase`).                                     |
| `Genre`       | -                        | :heavy_check_mark:       | -                           | Musical style or audio category (`Title Case`).                                               |
| `description` | :heavy_check_mark:       | -                        | :heavy_check_mark: `(1)`    | Detailed caption, summary, or synopsis (`lowercase`).                                         |
| `Comment`     | -                        | :heavy_check_mark:       | -                           | Additional notes, credits, or free-form remarks (`Title Case`).                               |
| `thumbnail`   | -                        | :heavy_check_mark: `(4)` | :heavy_check_mark: `(5)`    | Embedded cover art JPEG Data URI (`data:image/jpeg;base64,...`) generated from `image`.       |

### Container & InstallationMapping Notes

* **`(1)` Video Container Support (`MKV` / `WebM` vs. `MP4` / `MOV`):** Standard descriptive tags (`title`, `author`/`artist`, `date`, `genre`, `description`) are natively written and recognized across **MKV** and **WebM** containers (via Matroska/Vorbis tags in VLC, ExifToolGUI, and **Video Loader (ADN)**). On **MP4** and **MOV**, QuickTime/iTunes atom restrictions may prevent standard readers from displaying all text tags unless stored in QuickTime-specific atoms.
* **`(2)` Audio Keys in Video (`MKV` / `WebM`):** Because **Video Saver (ADN)** normalizes incoming JSON keys to lowercase, passing `Artist` or `Album` is also accepted by **MKV** and **WebM** containers alongside `title`, `date`, and `genre`.
* **`(3)` Date Mapping:** In **Images**, `date` is internally mapped to `Exif.Photo.DateTimeOriginal` and `Xmp.xmp.CreateDate`. In **Video**, `date` is mirrored to `creation_time` (displayed as `CreateDate` in ExifToolGUI).
* **`(4)` Audio Cover Art:** Embedded as standard cover art in MP3 (`ID3v2 APIC`), FLAC/OGG (`METADATA_BLOCK_PICTURE`), and supported audio containers.
* **`(5)` Video Cover Art in `MP4` / `MOV` vs. `MKV`:**

---

<br>

## Installation

### Via ComfyUI-Manager

First, check if the nodes are available via **ComfyUI Manager**.

 If not, follow the manual installation steps below:

### Via ComfyUI-Manager GIT URL

1. Open **ComfyUI-Manager** from the main ComfyUI menu.
2. Click **Install via Git URL** *(shall be enabled in your Manager settings)*.
3. Paste the repository URL, install, and restart ComfyUI.

### Manual Installation

1. Navigate to your ComfyUI `custom_nodes` directory:
   ```bash
   cd ComfyUI/custom_nodes
   ```
2. Clone this repository:
   ```bash
   git clone https://github.com/adnovea/comfyui-adn-media-io
   ```
3. Install Python dependencies:
   ```bash
   cd comfyui-adn-media-io
   pip install -r requirements.txt
   ```
4. Restart ComfyUI.

<br>

> **Important – Upgrading:**  
> In-place updates are not supported. To upgrade to a newer version, delete the existing extension folder inside `custom_nodes` and perform a fresh installation.
