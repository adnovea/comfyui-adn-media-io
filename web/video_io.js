/**
 * ==============================================================================
 * Module Name   : Video Loader & Preview UI Extension (ADN)
 * Author        : ADN
 * Version       : 2.1.0
 * Date          : December 2026
 * Environment   : ComfyUI Frontend Extension (web/video_loader.js)
 * Dependencies  : ./folder_io.js, /adn/video_info, /view ComfyUI endpoint
 *
 * Description :
 *     Frontend extension for ComfyUI:
 *     - Default node width matching Image Loader (ADN) (340px)
 *     - Dedicated main HTML5 video player controlled strictly by user Play/Pause
 *     - Inline video duration & integer framerate label below the preview (e.g., 3:51 - 10fps)
 *     - Floating hover mini-player tooltip beside hovered dropdown filename:
 *       shows 1st frame immediately and starts playback after 1s hover
 *     Folder scanning and file list synchronization are handled by folder_io.js.
 * ==============================================================================
 */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
    parseFolderSpec,
    buildViewUrl,
    watchWidgetValue,
} from "./folder_io.js";

const VIDEO_INFO_LABEL_HEIGHT = 18;
let activeVideoMenuContext = null;
const videoInfoCache = new Map();

/**
 * Formats duration in seconds and integer frame rate into "M:SS / XXfps" (e.g., "3:51 - 10fps").
 * change into "XXfps" (e.g., "10fps").
 */
function formatVideoInfo(durationSec, fpsVal) {
    const roundedFps = Math.round(Number(fpsVal) || 0);
    if (roundedFps <= 0) return "";
    const totalSec = Math.max(0, Math.round(Number(durationSec) || 0));
    const minutes = Math.floor(totalSec / 60);
    const seconds = String(totalSec % 60).padStart(2, "0");
    return `${roundedFps}fps`;
//    return `${minutes}:${seconds} / ${roundedFps}fps`;
}

/**
 * Fetches and caches the formatted video duration and framerate from the lightweight backend endpoint.
 */
async function fetchCachedVideoInfo(folderSpec, filename, bypassCache = false) {
    if (!filename || filename === "no_video.mp4") return "";
    const cacheKey = `${folderSpec}::${filename}`;
    if (!bypassCache && videoInfoCache.has(cacheKey)) {
        return videoInfoCache.get(cacheKey);
    }

    try {
        const params = new URLSearchParams({
            folder: folderSpec,
            filename: filename,
        });
        const resp = await api.fetchApi(`/adn/video_info?${params.toString()}`);
        if (!resp.ok) return "";
        const data = await resp.json();
        const formatted = formatVideoInfo(data.duration, data.fps);
        videoInfoCache.set(cacheKey, formatted);
        return formatted;
    } catch {
        return "";
    }
}

/**
 * Create or retrieve the main embedded HTML5 video player and info label widget on a ComfyUI node.
 * Never autoplays; plays strictly when the user clicks Play/Pause.
 */
function ensureVideoPreviewWidget(node) {
    if (node._adnVideoElement) {
        return { videoEl: node._adnVideoElement, infoEl: node._adnVideoInfoElement };
    }

    const container = document.createElement("div");
    Object.assign(container.style, {
        width: "100%",
        height: "100%",
        minHeight: "0",
        display: "flex",
        flexDirection: "column",
        padding: "4px 6px",
        boxSizing: "border-box",
        overflow: "hidden",
    });

    // Wrapper relatif qui absorbe exactement l'espace restant sans laisser <video> imposer sa hauteur intrinsèque
    const videoWrapper = document.createElement("div");
    Object.assign(videoWrapper.style, {
        position: "relative",
        width: "100%",
        flex: "1 1 0%",
        minHeight: "0",
        overflow: "hidden",
        borderRadius: "6px",
        backgroundColor: "#111",
    });

    const videoEl = document.createElement("video");
    videoEl.controls = true;
    videoEl.autoplay = false;
    videoEl.loop = false;
    videoEl.playsInline = true;
    videoEl.preload = "metadata";
    Object.assign(videoEl.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        objectFit: "contain",
        display: "block",
    });

    const infoEl = document.createElement("div");
    Object.assign(infoEl.style, {
        color: "var(--input-text, #222)",
        fontSize: "11px",
        fontFamily: "sans-serif",
        lineHeight: "14px",
        marginTop: "4px",
        flex: "0 0 auto",
        textAlign: "center",
        display: "none",
        userSelect: "text",
        width: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    });

    videoWrapper.appendChild(videoEl);
    container.appendChild(videoWrapper);
    container.appendChild(infoEl);

    node.addDOMWidget("adn_video_preview", "preview", container, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: () => 120,
    });

    videoEl.addEventListener("loadedmetadata", () => {
        app.graph?.setDirtyCanvas(true, true);
    });

    node._adnVideoElement = videoEl;
    node._adnVideoInfoElement = infoEl;
    return { videoEl, infoEl };
}

/**
 * Update the main node video player source URL and duration/fps label (always paused until user presses Play).
 */
function updateMainVideoPlayerSource(node, filename, subfolder = "", type = "input", bypassCache = false) {
    const { videoEl, infoEl } = ensureVideoPreviewWidget(node);
    videoEl.pause();

    if (!filename || filename === "no_video.mp4") {
        videoEl.removeAttribute("src");
        videoEl.dataset.rawFile = "";
        videoEl.load();
        infoEl.style.display = "none";
        infoEl.textContent = "";
        app.graph?.setDirtyCanvas(true, true);
        return;
    }

    const cacheKey = `${type}/${subfolder}/${filename}`;
    if (!bypassCache && videoEl.dataset.rawFile === cacheKey) {
        return;
    }

    videoEl.dataset.rawFile = cacheKey;
    infoEl.style.display = "none";
    infoEl.textContent = "";

    const folderSpec = subfolder ? `${type}/${subfolder}` : type;
    fetchCachedVideoInfo(folderSpec, filename, bypassCache).then((infoText) => {
        if (videoEl.dataset.rawFile !== cacheKey) return;
        const suffix = node.comfyClass === "ADN_Video_Saver_Node" ? filename : "";
        const combined = [infoText, suffix].filter(Boolean).join(" / ");
        if (combined) {
            infoEl.textContent = combined;
            infoEl.title = combined;
            infoEl.style.display = "block";
        } else {
            infoEl.style.display = "none";
            infoEl.textContent = "";
            infoEl.title = "";
        }
        app.graph?.setDirtyCanvas(true, true);
    });

    videoEl.src = buildViewUrl(filename, subfolder, type, true);
    videoEl.load();
}

/**
 * Floating tooltip mini-player displayed beside the hovered filename in the dropdown list.
 * Shows the 1st frame immediately on hover and starts playback if hovered for > 1 second.
 */
function installFloatingHoverMiniPlayer() {
    if (window._adnFloatingVideoTooltipInstalled) {
        return;
    }
    window._adnFloatingVideoTooltipInstalled = true;

    const tooltip = document.createElement("div");
    tooltip.style.position = "fixed";
    tooltip.style.zIndex = "9999999";
    tooltip.style.display = "none";
    tooltip.style.pointerEvents = "none";
    tooltip.style.width = "260px";
    tooltip.style.padding = "8px";
    tooltip.style.borderRadius = "6px";
    tooltip.style.backgroundColor = "rgba(25, 25, 28, 0.96)";
    tooltip.style.border = "1px solid #666";
    tooltip.style.boxShadow = "0 6px 18px rgba(0, 0, 0, 0.7)";
    tooltip.style.textAlign = "center";

    const miniVideo = document.createElement("video");
    miniVideo.muted = false;
    miniVideo.loop = true;
    miniVideo.playsInline = true;
    miniVideo.preload = "metadata";
    miniVideo.style.display = "block";
    miniVideo.style.width = "100%";
    miniVideo.style.maxHeight = "244px";
    miniVideo.style.borderRadius = "4px";
    miniVideo.style.backgroundColor = "#000";
    miniVideo.style.objectFit = "contain";

    const hoverLabel = document.createElement("div");
    hoverLabel.style.color = "#eee";
    hoverLabel.style.fontSize = "11px";
    hoverLabel.style.fontFamily = "sans-serif";
    hoverLabel.style.marginTop = "6px";
    hoverLabel.style.wordBreak = "break-all";

    tooltip.appendChild(miniVideo);
    tooltip.appendChild(hoverLabel);
    document.body.appendChild(tooltip);

    let hoverTimer = null;
    let lastCandidate = null;

    const hideMiniPlayer = () => {
        if (hoverTimer) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
        }
        lastCandidate = null;
        miniVideo.pause();
        tooltip.style.display = "none";
    };

    const positionTooltipBesideElement = (anchorEl) => {
        if (!anchorEl) {
            return;
        }
        const rect = anchorEl.getBoundingClientRect();
        const boxW = 276;
        const boxH = tooltip.offsetHeight || 200;
        let left = rect.right + 10;
        if (left + boxW > window.innerWidth - 8) {
            left = Math.max(8, rect.left - boxW - 10);
        }
        let top = rect.top - 10;
        if (top + boxH > window.innerHeight - 8) {
            top = Math.max(8, window.innerHeight - boxH - 8);
        }
        tooltip.style.left = `${Math.round(left)}px`;
        tooltip.style.top = `${Math.round(top)}px`;
    };

    const getActiveLoaderContext = () => {
        if (activeVideoMenuContext?.node) {
            return activeVideoMenuContext;
        }
        const selected = Object.values(app.canvas?.selected_nodes || {}).find(
            (n) => n?.comfyClass === "ADN_Video_Loader_Node"
        );
        if (selected) {
            const subFolderWidget = selected.widgets?.find((w) => w.name === "sub_folder");
            const videoFileWidget = selected.widgets?.find((w) => w.name === "video_file");
            if (subFolderWidget && videoFileWidget) {
                activeVideoMenuContext = { node: selected, subFolderWidget, videoFileWidget };
                return activeVideoMenuContext;
            }
        }
        return null;
    };

    const showMiniPlayerForEntry = (entryEl) => {
        const ctx = getActiveLoaderContext();
        if (!ctx || !entryEl) {
            hideMiniPlayer();
            return;
        }
        const rawText = entryEl.dataset?.value || entryEl.getAttribute("aria-label") || entryEl.textContent || "";
        const candidate = rawText.trim();
        const allowed = ctx.node?._adnFolderState?.files || ctx.videoFileWidget?.options?.values || [];

        if (!candidate || candidate === "no_video.mp4" || !allowed.includes(candidate)) {
            hideMiniPlayer();
            return;
        }

        positionTooltipBesideElement(entryEl);
        tooltip.style.display = "block";

        if (candidate === lastCandidate) {
            return;
        }
        lastCandidate = candidate;
        hoverLabel.textContent = candidate;

        if (hoverTimer) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
        }

        const state = ctx.node?._adnFolderState || parseFolderSpec(ctx.subFolderWidget?.value);
        const cacheKey = `${state.rootType}/${state.subfolder}/${candidate}`;

        miniVideo.pause();
        miniVideo.dataset.rawFile = cacheKey;
        miniVideo.src = buildViewUrl(candidate, state.subfolder, state.rootType, false);
        miniVideo.load();

        hoverTimer = setTimeout(() => {
            if (tooltip.style.display === "block" && miniVideo.dataset.rawFile === cacheKey) {
                miniVideo.muted = false;
                miniVideo.play().catch(() => {
                    miniVideo.muted = true;
                    miniVideo.play().catch(() => {});
                });
            }
        }, 1000);
    };

    document.addEventListener("pointermove", (ev) => {
        const entry = ev.target?.closest?.(
            ".litemenu-entry, .p-select-option, .p-listbox-option, [role='option'], [data-pc-section='option']"
        );
        if (entry) {
            showMiniPlayerForEntry(entry);
        } else if (lastCandidate !== null) {
            hideMiniPlayer();
        }
    }, true);

    document.addEventListener("pointerdown", () => {
        hideMiniPlayer();
    }, true);

    document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" || ev.key === "Enter") {
            hideMiniPlayer();
            return;
        }
        if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
            requestAnimationFrame(() => {
                const highlighted = document.querySelector(
                    ".litecontextmenu .litemenu-entry:hover, .p-select-option.p-focus, .p-listbox-option.p-focus, [role='option'][aria-selected='true']"
                );
                if (highlighted) {
                    showMiniPlayerForEntry(highlighted);
                }
            });
        }
    }, true);
}

app.registerExtension({
    name: "ADN.VideoLoaderAndSaver",

    nodeCreated(node) {
        if (node.comfyClass === "ADN_Video_Loader_Node") {
            installFloatingHoverMiniPlayer();

            const subFolderWidget = node.widgets?.find((w) => w.name === "sub_folder");
            const videoFileWidget = node.widgets?.find((w) => w.name === "video_file");

            if (subFolderWidget && videoFileWidget) {
                ensureVideoPreviewWidget(node);

                const origMouse = videoFileWidget.mouse;
                videoFileWidget.mouse = function () {
                    activeVideoMenuContext = { node, subFolderWidget, videoFileWidget };
                    return origMouse ? origMouse.apply(this, arguments) : undefined;
                };

                node._adnOnFolderUpdated = (state) => {
                    activeVideoMenuContext = { node, subFolderWidget, videoFileWidget };
                    updateMainVideoPlayerSource(node, videoFileWidget.value, state.subfolder, state.rootType);
                };

                watchWidgetValue(videoFileWidget, (newFile) => {
                    activeVideoMenuContext = { node, subFolderWidget, videoFileWidget };
                    const state = node._adnFolderState || parseFolderSpec(subFolderWidget.value);
                    updateMainVideoPlayerSource(node, newFile, state.subfolder, state.rootType);
                });
            }

            const origOnSelected = node.onSelected;
            node.onSelected = function () {
                if (subFolderWidget && videoFileWidget) {
                    activeVideoMenuContext = { node, subFolderWidget, videoFileWidget };
                }
                return origOnSelected ? origOnSelected.apply(this, arguments) : undefined;
            };

        }

        if (node.comfyClass === "ADN_Video_Saver_Node") {
            ensureVideoPreviewWidget(node);
        }

        if (node.comfyClass === "ADN_Video_Loader_Node" || node.comfyClass === "ADN_Video_Saver_Node") {
            const origOnExecuted = node.onExecuted;
            node.onExecuted = function (message) {
                const res = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
                const payload = message?.adn_videos || message?.ui?.adn_videos || message?.videos || message?.gifs;
                const item = Array.isArray(payload) ? payload[0] : null;
                if (item && item.filename) {
                    updateMainVideoPlayerSource(node, item.filename, item.subfolder || "", item.type || "output", true);
                }
                return res;
            };
        }
        
    },
});
