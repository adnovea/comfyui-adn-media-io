/* ==============================================================================
  Module Name   : audio_loader.js
  Author        : ADN
  Version       : 2.1.0
  Date          : December 2026
  Environment   : ComfyUI (Custom Nodes - LiteGraph & Nodes 2.0)
  Dependencies  : ./folder_io.js, /adn/audio_thumbnail, /adn/audio_info, /view ComfyUI endpoint

  Description :
    ComfyUI frontend extension for ADN_Audio_Loader_Node and ADN_Audio_Saver_Node
    providing an embedded HTML5 audio player + cover art + audio info widget
    directly inside the node and a floating hover audio/cover preview tooltip
    when browsing filenames in the dropdown list. Folder scanning and file list
    synchronization are handled centrally by folder_io.js.
   ============================================================================== */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { buildViewUrl, watchWidgetValue } from "./folder_io.js";

const AUDIO_INFO_LABEL_HEIGHT = 20;

// Shared floating tooltip element for hover audio previews in the file dropdown
let hoverTooltip = null;
let hoverThumb = null;
let hoverAudio = null;
let hoverLabel = null;
let hoverPlayTimer = null;
let activeHoverContext = null;
const thumbnailCache = new Map();
const audioInfoCache = new Map();

/**
 * Formats duration in seconds and sample rate in Hz into "M:SS - XX.XkHz" (e.g., "3:05 - 44.1kHz").
 * changed into "XX.XkHz" (e.g., "44.1kHz").
 */
function formatAudioInfo(durationSec, sampleRateHz) {
    if (!sampleRateHz || sampleRateHz <= 0) return "";
    const totalSec = Math.max(0, Math.round(Number(durationSec) || 0));
    const minutes = Math.floor(totalSec / 60);
    const seconds = String(totalSec % 60).padStart(2, "0");

    const khzVal = Number((sampleRateHz / 1000).toFixed(2));
    return `${khzVal}kHz`;
//    return `${minutes}:${seconds} / ${khzVal}kHz`;
}

/**
 * Fetches and caches the formatted audio duration and sample rate from the lightweight backend endpoint.
 */
async function fetchCachedAudioInfo(folderSpec, filename, bypassCache = false) {
    if (!filename || filename === "no_audio.wav") return "";
    const cacheKey = `${folderSpec}::${filename}`;
    if (!bypassCache && audioInfoCache.has(cacheKey)) {
        return audioInfoCache.get(cacheKey);
    }

    try {
        const params = new URLSearchParams({
            folder: folderSpec,
            filename: filename,
        });
        const resp = await api.fetchApi(`/adn/audio_info?${params.toString()}`);
        if (!resp.ok) return "";
        const data = await resp.json();
        const formatted = formatAudioInfo(data.duration, data.sample_rate);
        audioInfoCache.set(cacheKey, formatted);
        return formatted;
    } catch {
        return "";
    }
}

/**
 * Lazily initializes and returns the floating DOM tooltip for audio hover previews.
 */
function getHoverTooltip() {
    if (!hoverTooltip) {
        hoverTooltip = document.createElement("div");
        Object.assign(hoverTooltip.style, {
            position: "fixed",
            zIndex: "9999999",
            pointerEvents: "none",
            display: "none",
            backgroundColor: "rgba(25, 25, 28, 0.96)",
            border: "1px solid #666",
            borderRadius: "6px",
            padding: "8px",
            boxShadow: "0 6px 18px rgba(0, 0, 0, 0.7)",
            width: "260px",
            textAlign: "center",
        });

        hoverThumb = document.createElement("img");
        Object.assign(hoverThumb.style, {
            width: "100%",
            height: "auto",
            maxHeight: "244px",
            objectFit: "contain",
            display: "none",
            borderRadius: "4px",
            marginBottom: "6px",
        });

        hoverAudio = document.createElement("audio");
        hoverAudio.controls = false;
        hoverAudio.preload = "metadata";
        hoverAudio.style.display = "none";

        hoverLabel = document.createElement("div");
        Object.assign(hoverLabel.style, {
            color: "#eee",
            fontSize: "11px",
            fontFamily: "sans-serif",
            wordBreak: "break-all",
        });

        hoverTooltip.appendChild(hoverThumb);
        hoverTooltip.appendChild(hoverAudio);
        hoverTooltip.appendChild(hoverLabel);
        document.body.appendChild(hoverTooltip);
    }
    return hoverTooltip;
}

/**
 * Stops playback, clears the thumbnail, and hides the floating hover preview tooltip.
 */
function hideHoverPreview() {
    if (hoverPlayTimer) {
        clearTimeout(hoverPlayTimer);
        hoverPlayTimer = null;
    }
    if (hoverAudio) {
        hoverAudio.pause();
        hoverAudio.removeAttribute("src");
        hoverAudio.dataset.currentUrl = "";
        hoverAudio.load();
    }
    if (hoverThumb) {
        hoverThumb.style.display = "none";
        hoverThumb.removeAttribute("src");
    }
    if (hoverTooltip && hoverTooltip.style.display !== "none") {
        hoverTooltip.style.display = "none";
    }
}

/**
 * Fetches and caches the embedded cover art Data URI for a given folder and filename.
 */
async function fetchCachedThumbnail(folderSpec, filename) {
    if (!filename || filename === "no_audio.wav") return "";
    const cacheKey = `${folderSpec}::${filename}`;
    if (thumbnailCache.has(cacheKey)) {
        return thumbnailCache.get(cacheKey);
    }

    try {
        const params = new URLSearchParams({
            folder: folderSpec,
            filename: filename,
        });
        const resp = await api.fetchApi(`/adn/audio_thumbnail?${params.toString()}`);
        if (!resp.ok) return "";
        const data = await resp.json();
        const thumbUri = data.thumbnail || "";
        thumbnailCache.set(cacheKey, thumbUri);
        return thumbUri;
    } catch {
        return "";
    }
}

/**
 * Fetches and displays the embedded thumbnail Data URI for the hovered audio file.
 */
async function updateHoverThumbnail(filename, ctx, expectedUrl) {
    const folderSpec = ctx.subfolder ? `${ctx.rootType}/${ctx.subfolder}` : ctx.rootType;
    const thumbUri = await fetchCachedThumbnail(folderSpec, filename);

    if (hoverAudio.dataset.currentUrl === expectedUrl && hoverThumb) {
        if (thumbUri) {
            hoverThumb.src = thumbUri;
            hoverThumb.style.display = "block";
        } else {
            hoverThumb.style.display = "none";
            hoverThumb.removeAttribute("src");
        }
    }
}

/**
 * Resolves the folder context matching the hovered dropdown option.
 */
function resolveContextForFilename(filename) {
    if (activeHoverContext?.files?.includes(filename)) {
        return activeHoverContext;
    }
    const nodes = app.graph?._nodes || [];
    const selectedLoader = nodes.find(
        (n) => n.comfyClass === "ADN_Audio_Loader_Node" && n.is_selected && n._adnFolderState?.files?.includes(filename)
    );
    if (selectedLoader) {
        return selectedLoader._adnFolderState;
    }
    const anyLoader = nodes.find(
        (n) => n.comfyClass === "ADN_Audio_Loader_Node" && n._adnFolderState?.files?.includes(filename)
    );
    return anyLoader ? anyLoader._adnFolderState : null;
}

// Global pointermove listener supporting LiteGraph (.litecontextmenu) and ComfyUI V2 / PrimeVue dropdowns
document.addEventListener("pointermove", (e) => {
    const target = e.target instanceof Element ? e.target : e.target?.parentElement;
    const menuEl = target?.closest?.(
        ".litecontextmenu, .p-select-overlay, .p-listbox, .p-popover, [role='listbox']"
    );
    if (!menuEl) {
        hideHoverPreview();
        return;
    }

    const entryEl = target.closest(
        ".litemenu-entry, .p-select-option, .p-listbox-option, [role='option']"
    );
    if (!entryEl) {
        hideHoverPreview();
        return;
    }

    const filename = entryEl.textContent?.trim();
    if (!filename || filename === "no_audio.wav") {
        hideHoverPreview();
        return;
    }

    const ctx = resolveContextForFilename(filename);
    if (!ctx) {
        hideHoverPreview();
        return;
    }

    const tooltip = getHoverTooltip();
    const url = buildViewUrl(filename, ctx.subfolder, ctx.rootType);
    if (hoverAudio.dataset.currentUrl !== url) {
        hoverAudio.dataset.currentUrl = url;
        hoverAudio.src = url;
        hoverLabel.textContent = filename;

        hoverThumb.style.display = "none";
        hoverThumb.removeAttribute("src");
        updateHoverThumbnail(filename, ctx, url);

        if (hoverPlayTimer) clearTimeout(hoverPlayTimer);
        hoverPlayTimer = setTimeout(() => {
            hoverAudio.play().catch(() => {
                // Ignore browser autoplay restrictions if user hasn't interacted yet
            });
        }, 1000);
    }

    const rect = menuEl.getBoundingClientRect();
    const tooltipWidth = 276;
    let left = rect.right + 10;
    if (left + tooltipWidth > window.innerWidth) {
        left = Math.max(10, rect.left - tooltipWidth - 10);
    }
    const tooltipHeight = tooltip.offsetHeight || 44;
    const top = Math.min(Math.max(10, e.clientY - 40), Math.max(10, window.innerHeight - tooltipHeight - 10));

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    tooltip.style.display = "block";
}, true);

// Stop hover audio and hide tooltip when clicking anywhere
document.addEventListener("pointerdown", () => {
    hideHoverPreview();
}, true);

// Register the ComfyUI frontend extension using the post-creation nodeCreated hook
app.registerExtension({
    name: "ADN.AudioLoaderDynamicPreview",

    nodeCreated(node) {
        // =====================================================================
        // UNIFIED AUDIO SAVER NODE (ADN_Audio_Saver_Node)
        // =====================================================================
        if (node.comfyClass === "ADN_Audio_Saver_Node") {
            const saverContainer = document.createElement("div");
            Object.assign(saverContainer.style, {
                width: "100%",
                height: "100%",
                minHeight: "0",
                padding: "4px 6px",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: "4px",
                overflow: "hidden",
            });

            const saverCoverWrapper = document.createElement("div");
            Object.assign(saverCoverWrapper.style, {
                position: "relative",
                width: "100%",
                flex: "1 1 0%",
                minHeight: "0",
                overflow: "hidden",
                borderRadius: "4px",
                display: "none",
            });

            const saverCoverEl = document.createElement("img");
            Object.assign(saverCoverEl.style, {
                position: "absolute",
                inset: "0",
                width: "100%",
                height: "100%",
                objectFit: "contain",
                display: "block",
            });
            saverCoverWrapper.appendChild(saverCoverEl);
            saverContainer.appendChild(saverCoverWrapper);

            const saverAudioEl = document.createElement("audio");
            saverAudioEl.controls = true;
            saverAudioEl.preload = "metadata";
            Object.assign(saverAudioEl.style, {
                width: "100%",
                height: "32px",
                flex: "0 0 auto",
                outline: "none",
            });
            saverContainer.appendChild(saverAudioEl);

            const saverInfoEl = document.createElement("div");
            Object.assign(saverInfoEl.style, {
                color: "var(--input-text, #222)",
                fontSize: "11px",
                fontFamily: "sans-serif",
                flex: "0 0 auto",
                textAlign: "center",
                display: "none",
                userSelect: "none",
            });
            saverContainer.appendChild(saverInfoEl);

            const saverNameEl = document.createElement("div");
            Object.assign(saverNameEl.style, {
                color: "var(--input-text, #ccc)",
                fontSize: "11px",
                fontFamily: "sans-serif",
                lineHeight: "14px",
                flex: "0 0 auto",
                textAlign: "center",
                display: "none",
                userSelect: "text",
                width: "100%",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
            });
            saverContainer.appendChild(saverNameEl);

            let hasSaverCover = false;
            if (typeof node.addDOMWidget === "function") {
                node.addDOMWidget("audio_saver_preview", "custom", saverContainer, {
                    serialize: false,
                    hideOnZoom: false,
                    getMinHeight: () => (hasSaverCover ? 156 : 78),
                });
            }

            // Update inline audio player, cover art, and audio info when the node finishes executing
            const origOnExecuted = node.onExecuted;
            node.onExecuted = async function (output) {
                if (origOnExecuted) origOnExecuted.apply(this, arguments);

                const audioList = output?.audio;
                if (Array.isArray(audioList) && audioList.length > 0) {
                    const first = audioList[0];
                    saverAudioEl.src = buildViewUrl(first.filename, first.subfolder, first.type, true);
                    saverAudioEl.load();

                    const rootType = first.type || "output";
                    const folderSpec = first.subfolder ? `${rootType}/${first.subfolder}` : rootType;
                    const cacheKey = `${folderSpec}::${first.filename}`;
                    thumbnailCache.delete(cacheKey);
                    audioInfoCache.delete(cacheKey);

                    const [thumbUri, infoText] = await Promise.all([
                        fetchCachedThumbnail(folderSpec, first.filename),
                        fetchCachedAudioInfo(folderSpec, first.filename, true),
                    ]);

                    // Display duration/sample rate and saved filename on a single line
                    const combinedInfo = [infoText, first.filename].filter(Boolean).join(" / ");
                    if (combinedInfo) {
                        saverInfoEl.textContent = combinedInfo;
                        saverInfoEl.title = combinedInfo;
                        saverInfoEl.style.overflow = "hidden";
                        saverInfoEl.style.textOverflow = "ellipsis";
                        saverInfoEl.style.whiteSpace = "nowrap";
                        saverInfoEl.style.width = "100%";
                        saverInfoEl.style.display = "block";
                    } else {
                        saverInfoEl.style.display = "none";
                        saverInfoEl.textContent = "";
                    }

                    if (thumbUri) {
                        hasSaverCover = true;
                        saverCoverEl.onload = () => node.setDirtyCanvas(true, true);
                        saverCoverEl.src = thumbUri;
                        saverCoverWrapper.style.display = "block";
                    } else {
                        hasSaverCover = false;
                        saverCoverWrapper.style.display = "none";
                        saverCoverEl.removeAttribute("src");
                        node.setDirtyCanvas(true, true);
                    }
                }
            };

            const origOnRemoved = node.onRemoved;
            node.onRemoved = function () {
                saverAudioEl.pause();
                saverAudioEl.removeAttribute("src");
                if (origOnRemoved) return origOnRemoved.apply(this, arguments);
            };

            return;
        }

        // =====================================================================
        // SINGLE AUDIO LOADER NODE (ADN_Audio_Loader_Node)
        // =====================================================================
        if (node.comfyClass !== "ADN_Audio_Loader_Node") return;

        const fileWidget = node.widgets?.find((w) => w.name === "audio_file");
        if (!fileWidget) return;

        // Create an inline HTML5 audio player + cover art + info widget embedded inside the node
        const playerContainer = document.createElement("div");
        Object.assign(playerContainer.style, {
            width: "100%",
            height: "100%",
            minHeight: "0",
            padding: "4px 6px",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: "4px",
            overflow: "hidden",
        });

        const coverWrapper = document.createElement("div");
        Object.assign(coverWrapper.style, {
            position: "relative",
            width: "100%",
            flex: "1 1 0%",
            minHeight: "0",
            overflow: "hidden",
            borderRadius: "4px",
            display: "none",
        });

        const coverEl = document.createElement("img");
        Object.assign(coverEl.style, {
            position: "absolute",
            inset: "0",
            width: "100%",
            height: "100%",
            objectFit: "contain",
            display: "block",
        });
        coverWrapper.appendChild(coverEl);
        playerContainer.appendChild(coverWrapper);

        const audioEl = document.createElement("audio");
        audioEl.controls = true;
        audioEl.preload = "metadata";
        Object.assign(audioEl.style, {
            width: "100%",
            height: "32px",
            flex: "0 0 auto",
            outline: "none",
        });
        playerContainer.appendChild(audioEl);

        const infoEl = document.createElement("div");
        Object.assign(infoEl.style, {
            color: "var(--input-text, #222)",
            fontSize: "11px",
            fontFamily: "sans-serif",
            flex: "0 0 auto",
            textAlign: "center",
            display: "none",
            userSelect: "none",
        });
        playerContainer.appendChild(infoEl);

        let hasCover = false;
        if (typeof node.addDOMWidget === "function") {
            node.addDOMWidget("audio_preview", "custom", playerContainer, {
                serialize: false,
                hideOnZoom: false,
                getMinHeight: () => (hasCover ? 140 : 62),
            });
        }

        const updateInlineCoverAndInfo = async (filename, expectedUrl) => {
            if (!filename || filename === "no_audio.wav") {
                hasCover = false;
                coverWrapper.style.display = "none";
                coverEl.removeAttribute("src");
                infoEl.style.display = "none";
                infoEl.textContent = "";
                node.setDirtyCanvas(true, true);
                return;
            }

            const state = node._adnFolderState || { rootType: "input", subfolder: "" };
            const folderSpec = state.subfolder ? `${state.rootType}/${state.subfolder}` : state.rootType;
            const [thumbUri, infoText] = await Promise.all([
                fetchCachedThumbnail(folderSpec, filename),
                fetchCachedAudioInfo(folderSpec, filename),
            ]);

            if (audioEl.dataset.currentUrl !== expectedUrl) return;

            if (infoText) {
                infoEl.textContent = infoText;
                infoEl.style.display = "block";
            } else {
                infoEl.style.display = "none";
                infoEl.textContent = "";
            }

            if (thumbUri) {
                hasCover = true;
                coverEl.onload = () => node.setDirtyCanvas(true, true);
                coverEl.src = thumbUri;
                coverWrapper.style.display = "block";
            } else {
                hasCover = false;
                coverWrapper.style.display = "none";
                coverEl.removeAttribute("src");
                node.setDirtyCanvas(true, true);
            }
        };

        const updateInlineAudioPlayer = (filename) => {
            if (!filename || filename === "no_audio.wav") {
                audioEl.pause();
                audioEl.removeAttribute("src");
                audioEl.dataset.currentUrl = "";
                audioEl.load();
                updateInlineCoverAndInfo(null, "");
                return;
            }
            const state = node._adnFolderState || { rootType: "input", subfolder: "" };
            const url = buildViewUrl(filename, state.subfolder, state.rootType);
            if (audioEl.dataset.currentUrl !== url) {
                audioEl.dataset.currentUrl = url;
                audioEl.src = url;
                updateInlineCoverAndInfo(filename, url);
            }
        };

        // React when folder_io.js refreshes the folder file list
        node._adnOnFolderUpdated = (state) => {
            activeHoverContext = state;
            updateInlineAudioPlayer(fileWidget.value);
        };

        const origOnSelected = node.onSelected;
        node.onSelected = function () {
            if (origOnSelected) origOnSelected.apply(this, arguments);
            activeHoverContext = node._adnFolderState;
        };

        const origOnMouseDown = node.onMouseDown;
        node.onMouseDown = function () {
            activeHoverContext = node._adnFolderState;
            if (origOnMouseDown) return origOnMouseDown.apply(this, arguments);
        };

        watchWidgetValue(fileWidget, (newFilename) => {
            activeHoverContext = node._adnFolderState;
            updateInlineAudioPlayer(newFilename);
        });

        const origOnRemoved = node.onRemoved;
        node.onRemoved = function () {
            audioEl.pause();
            audioEl.removeAttribute("src");
            if (origOnRemoved) return origOnRemoved.apply(this, arguments);
        };
    },
});
