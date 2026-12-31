/* ==============================================================================
  Module Name   : image_loader.js
  Author        : ADN
  Version       : 2.3.0
  Date          : December 2026
  Environment   : ComfyUI (Custom Nodes - LiteGraph & Nodes 2.0)
  Dependencies  : ./folder_io.js, /view ComfyUI endpoint, /adn/image_size

  Description :
    ComfyUI frontend extension for ADN_Image_Loader_Node, ADN_Image_Loader_Batch_Node,
    and ADN_Image_Saver_Node providing inline node thumbnail previews that fill the
    available node space cleanly in both LiteGraph and Nodes 2.0 without resizing
    the node, plus a floating hover thumbnail tooltip in filename dropdowns.
   ============================================================================== */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
    buildViewUrl,
    watchWidgetValue,
    setWidgetValueSafe,
    syncNodeFolderFiles,
} from "./folder_io.js";

// Shared floating tooltip element for hover previews in the file dropdown
let hoverTooltip = null;
let hoverImg = null;
let hoverLabel = null;
let activeHoverContext = null;

/**
 * Lazily initializes and returns the floating DOM tooltip for file hover previews.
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

        hoverImg = document.createElement("img");
        Object.assign(hoverImg.style, {
            width: "100%",
            height: "auto",
            maxHeight: "244px",
            display: "block",
            borderRadius: "4px",
            objectFit: "contain",
        });
        hoverImg.onerror = () => hideHoverPreview();

        hoverLabel = document.createElement("div");
        Object.assign(hoverLabel.style, {
            color: "#eee",
            fontSize: "11px",
            fontFamily: "sans-serif",
            marginTop: "6px",
            wordBreak: "break-all",
        });

        hoverTooltip.appendChild(hoverImg);
        hoverTooltip.appendChild(hoverLabel);
        document.body.appendChild(hoverTooltip);
    }
    return hoverTooltip;
}

/**
 * Hides the floating hover preview tooltip.
 */
function hideHoverPreview() {
    if (hoverTooltip && hoverTooltip.style.display !== "none") {
        hoverTooltip.style.display = "none";
    }
}

/**
 * Fetches the exact source image dimensions from the lightweight backend endpoint.
 */
async function fetchSourceImageDimensions(subfolder, filename) {
    try {
        const params = new URLSearchParams({
            subfolder: subfolder || "",
            filename: filename || "",
        });
        const response = await api.fetchApi(`/adn/image_size?${params.toString()}`);
        if (!response.ok) return null;
        const data = await response.json();
        if (data && data.width > 0 && data.height > 0) {
            return `${data.width} x ${data.height}`;
        }
    } catch (err) {
        console.warn("[ADN_Image_Loader] Failed to fetch source image dimensions:", err);
    }
    return null;
}

/**
 * Create or retrieve the embedded image preview and source dimensions DOM widget on a ComfyUI node.
 */
function ensureImagePreviewWidget(node) {
    if (node._adnImageElement) {
        return { imgEl: node._adnImageElement, dimEl: node._adnDimElement };
    }
    const box = document.createElement("div");
    Object.assign(box.style, {
        width: "100%", height: "100%", minHeight: "0", padding: "4px 6px",
        boxSizing: "border-box", display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center", overflow: "hidden",
    });
    const frame = document.createElement("div");
    Object.assign(frame.style, {
        position: "relative", width: "100%", flex: "1 1 0%",
        minHeight: "0", overflow: "hidden", borderRadius: "4px", display: "none",
    });
    const imgEl = document.createElement("img");
    Object.assign(imgEl.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%",
        objectFit: "contain", display: "block",
    });
    const dimEl = document.createElement("div");
    Object.assign(dimEl.style, {
        color: "var(--input-text, #aaa)", fontSize: "11px", fontFamily: "sans-serif",
        lineHeight: "14px", marginTop: "4px", flex: "0 0 auto",
        textAlign: "center", display: "none", userSelect: "none",
    });
    const savedNameEl = document.createElement("div");
    Object.assign(savedNameEl.style, {
        color: "var(--input-text, #ccc)", fontSize: "11px", fontFamily: "sans-serif",
        lineHeight: "14px", marginTop: "2px", flex: "0 0 auto",
        textAlign: "center", display: "none", userSelect: "text",
        width: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
    });
    frame.appendChild(imgEl);
    box.appendChild(frame);
    box.appendChild(dimEl);
    box.appendChild(savedNameEl);

    node.addDOMWidget?.("adn_image_preview", "custom", box, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: () => (frame.style.display !== "none" ? 120 : 0),
    });

    imgEl.onload = () => {
        frame.style.display = "block";
        if (dimEl.dataset.pendingDim) {
            dimEl.textContent = dimEl.dataset.pendingDim;
            dimEl.style.display = "block";
        }
        app.graph?.setDirtyCanvas(true, true);
    };
    imgEl.onerror = () => {
        frame.style.display = "none";
        imgEl.removeAttribute("src");
        dimEl.style.display = "none";
        dimEl.textContent = "";
        dimEl.dataset.pendingDim = "";
        app.graph?.setDirtyCanvas(true, true);
    };
    node._adnImageWrap = frame;
    node._adnImageElement = imgEl;
    node._adnDimElement = dimEl;
    node._adnSavedNameElement = savedNameEl;
    return { imgEl, dimEl, savedNameEl };
}

/**
 * Renders an inline thumbnail preview and source dimensions directly inside a LiteGraph or Nodes 2.0 node.
 */
function renderNodePreview(node, filename, subfolder, rootType) {
    const { imgEl, dimEl } = ensureImagePreviewWidget(node);
    if (!filename || filename === "no_image.jpg") {
        if (node._adnImageWrap) node._adnImageWrap.style.display = "none";
        imgEl.removeAttribute("src");
        imgEl.dataset.rawFile = "";
        dimEl.style.display = "none";
        dimEl.textContent = "";
        dimEl.dataset.pendingDim = "";
        app.graph?.setDirtyCanvas(true, true);
        return;
    }

    const cacheKey = `${rootType}/${subfolder}/${filename}`;
    if (imgEl.dataset.rawFile === cacheKey && imgEl.src) {
        return;
    }

    imgEl.dataset.rawFile = cacheKey;
    dimEl.style.display = "none";
    dimEl.textContent = "";
    dimEl.dataset.pendingDim = "";

    // Build full target subfolder path (e.g., "input" or "input/my_sub") for backend resolution
    const targetSubfolder = subfolder ? `${rootType}/${subfolder}` : rootType;
    fetchSourceImageDimensions(targetSubfolder, filename).then((dimText) => {
        if (imgEl.dataset.rawFile !== cacheKey || !dimText) return;
        dimEl.dataset.pendingDim = dimText;
        if (node._adnImageWrap?.style.display !== "none" && imgEl.complete && imgEl.naturalWidth > 0) {
            dimEl.textContent = dimText;
            dimEl.style.display = "block";
            app.graph?.setDirtyCanvas(true, true);
        }
    });

    imgEl.src = buildViewUrl(filename, subfolder, rootType, true);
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
        (n) => n.comfyClass === "ADN_Image_Loader_Node" && n.is_selected && n._adnFolderState?.files?.includes(filename)
    );
    if (selectedLoader) {
        return selectedLoader._adnFolderState;
    }
    const anyLoader = nodes.find(
        (n) => n.comfyClass === "ADN_Image_Loader_Node" && n._adnFolderState?.files?.includes(filename)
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
    if (!filename || filename === "no_image.jpg") {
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
    if (hoverImg.dataset.currentUrl !== url) {
        hoverImg.dataset.currentUrl = url;
        hoverImg.src = url;
        hoverLabel.textContent = filename;
    }

    const rect = menuEl.getBoundingClientRect();
    const tooltipWidth = 276;
    let left = rect.right + 10;
    if (left + tooltipWidth > window.innerWidth) {
        left = Math.max(10, rect.left - tooltipWidth - 10);
    }
    const tooltipHeight = tooltip.offsetHeight || 200;
    const top = Math.min(Math.max(10, e.clientY - 60), Math.max(10, window.innerHeight - tooltipHeight - 10));

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    tooltip.style.display = "block";
}, true);

// Hide tooltip when clicking anywhere
document.addEventListener("pointerdown", () => {
    hideHoverPreview();
}, true);

// Intercept server-side auto-queued batch prompts via WebSocket executing event
api.addEventListener("executing", ({ detail }) => {
    if (!detail) return;
    const node = app.graph?.getNodeById(Number(detail)) || app.graph?.getNodeById(String(detail));
    if (node && node.comfyClass === "ADN_Image_Loader_Batch_Node" && typeof node._adnSyncBatchExecution === "function") {
        node._adnSyncBatchExecution();
    }
});

// Register the ComfyUI frontend extension using the post-creation nodeCreated hook
app.registerExtension({
    name: "ADN.ImageLoaderDynamicPreview",

    nodeCreated(node) {
        // =====================================================================
        // 1. SINGLE IMAGE LOADER NODE (ADN_Image_Loader_Node)
        // =====================================================================
        if (node.comfyClass === "ADN_Image_Loader_Node") {
            const fileWidget = node.widgets?.find((w) => w.name === "image_file");
            if (!fileWidget) return;

            ensureImagePreviewWidget(node);

            // React when folder_io.js refreshes the folder file list
            node._adnOnFolderUpdated = (state) => {
                activeHoverContext = state;
                renderNodePreview(node, fileWidget.value, state.subfolder, state.rootType);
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

            watchWidgetValue(fileWidget, (newFile) => {
                const state = node._adnFolderState || { rootType: "input", subfolder: "" };
                activeHoverContext = state;
                renderNodePreview(node, newFile, state.subfolder, state.rootType);
            });
        }

        // =====================================================================
        // 2. BATCH IMAGE LOADER NODE (ADN_Image_Loader_Batch_Node)
        // =====================================================================
        if (node.comfyClass === "ADN_Image_Loader_Batch_Node") {
            const folderWidget = node.widgets?.find((w) => w.name === "sub_folder");
            const batchModeWidget = node.widgets?.find((w) => w.name === "process_batch");
            const indexWidget = node.widgets?.find((w) => w.name === "image_start");
            const countWidget = node.widgets?.find((w) => w.name === "image_number");
            if (!folderWidget || !indexWidget) return;

            ensureImagePreviewWidget(node);
            node._adnBatchStep = -1; // 0-based internal step index

            // Renders the image matching the 1-based user index (or clears preview if out of bounds)
            const updateBatchPreviewByIndex = (oneBasedIndex) => {
                const state = node._adnFolderState || { rootType: "input", subfolder: "", files: [] };
                const files = state.files || [];
                const zeroIdx = Math.floor(Number(oneBasedIndex) || 1) - 1;
                if (files.length === 0 || zeroIdx < 0 || zeroIdx >= files.length) {
                    renderNodePreview(node, null, "", "input");
                    return;
                }
                renderNodePreview(node, files[zeroIdx], state.subfolder, state.rootType);
            };

            // React when folder_io.js finishes syncing the subfolder files
            node._adnOnFolderUpdated = () => {
                const idxToShow = node._adnBatchStep >= 0 ? node._adnBatchStep + 1 : indexWidget.value;
                updateBatchPreviewByIndex(idxToShow);
            };

            // Called when ComfyUI executes this node (handles both TEST mode and auto-queued BATCH steps)
            node._adnSyncBatchExecution = async () => {
                const isBatch = Boolean(batchModeWidget?.value);
                if (!isBatch) {
                    node._adnBatchStep = -1;
                    await syncNodeFolderFiles(node, true);
                    return;
                }

                const startZeroIdx = Math.max(0, Math.floor(Number(indexWidget.value) || 1) - 1);
                const maxCount = countWidget ? Math.floor(Number(countWidget.value)) : -1;

                if (node._adnBatchStep < 0) {
                    node._adnBatchStep = startZeroIdx;
                } else {
                    node._adnBatchStep += 1;
                }

                const state = await syncNodeFolderFiles(node, true);
                const total = state?.files?.length || 0;
                const endZeroIdx = maxCount < 0 ? total : Math.min(total, startZeroIdx + Math.max(0, maxCount));

                if (total > 0 && node._adnBatchStep >= endZeroIdx - 1) {
                    node._adnBatchStep = -1;
                }
            };

            // Reset batch parameters when sub_folder changes
            watchWidgetValue(folderWidget, () => {
                node._adnBatchStep = -1;
                setWidgetValueSafe(node, indexWidget, 1);
                setWidgetValueSafe(node, countWidget, -1);
                setWidgetValueSafe(node, batchModeWidget, false);
                node.setDirtyCanvas(true, true);
            });

            // Watch manual image_start changes (1-based typing, arrows, or mouse drag)
            watchWidgetValue(indexWidget, (value) => {
                node._adnBatchStep = -1;
                updateBatchPreviewByIndex(value);
            });

            if (countWidget) {
                watchWidgetValue(countWidget, () => {
                    node._adnBatchStep = -1;
                });
            }

            if (batchModeWidget) {
                watchWidgetValue(batchModeWidget, () => {
                    node._adnBatchStep = -1;
                    updateBatchPreviewByIndex(indexWidget.value);
                });
            }
        }

        // =====================================================================
        // 3. IMAGE SAVER NODE (ADN_Image_Saver_Node)
        // =====================================================================
        if (node.comfyClass === "ADN_Image_Saver_Node") {
            const { imgEl, dimEl } = ensureImagePreviewWidget(node);

            // Append the saved filename on the same single line as the dimensions ("WxH - filename")
            const origOnLoad = imgEl.onload;
            imgEl.onload = function () {
                if (origOnLoad) origOnLoad.apply(this, arguments);
                const savedLabel = node._adnSavedFilename;
                if (savedLabel && dimEl) {
                    const dims = dimEl.textContent?.trim();
                    const fullText = dims ? `${dims} / ${savedLabel}` : savedLabel;
                    dimEl.textContent = fullText;
                    dimEl.title = fullText;
                    dimEl.style.overflow = "hidden";
                    dimEl.style.textOverflow = "ellipsis";
                    dimEl.style.whiteSpace = "nowrap";
                    dimEl.style.width = "100%";
                    dimEl.style.display = "block";
                }
            };

            const origOnExecuted = node.onExecuted;
            node.onExecuted = function (output) {
                if (origOnExecuted) origOnExecuted.apply(this, arguments);
                node.imgs = null;
                node.imageIndex = null;
                const imgList = output?.adn_images || output?.ui?.adn_images;
                if (Array.isArray(imgList) && imgList.length > 0) {
                    const first = imgList[0];
                    node._adnSavedFilename = imgList.length > 1
                        ? `${first.filename} (+${imgList.length - 1})`
                        : first.filename;
                    if (node._adnImageElement) {
                        node._adnImageElement.dataset.rawFile = "";
                    }
                    renderNodePreview(node, first.filename, first.subfolder || "", first.type || "output");
                }
            };
        }
        
    },
});

