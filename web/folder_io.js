/* ==============================================================================
  Module Name   : folder_io.js
  Author        : ADN
  Version       : 1.3.0
  Date          : December 2026
  Environment   : ComfyUI (Custom Nodes - LiteGraph & Nodes 2.0 Compatible)
  Dependencies  : /adn/list_folders, /adn/list_images, /adn/list_videos,
                  /adn/list_audio, /view ComfyUI endpoint

  Description :
    Centralized frontend extension for ADN I/O nodes providing:
    - Hierarchical cascading subfolder dropdown menu (compatible with both
      LiteGraph classic canvas widgets and Nodes 2.0 / PrimeVue DOM widgets)
    - Live folder discovery via /adn/list_folders
    - Automatic dynamic file list synchronization for image_file, video_file,
      and audio_file widgets when sub_folder changes
    - Shared widget observation and /view URL utilities for preview modules
   ============================================================================== */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// ASCII-safe Unicode escapes (immune to file encoding differences)
const ICON_FOLDER = "\uD83D\uDCC1";
const ICON_ARROW = "\u25B8";

// Configuration map for all ADN nodes using folder/file widgets
const ADN_IO_NODE_CONFIG = {
    ADN_Image_Loader_Node: {
        folderWidget: "sub_folder",
        fileWidget: "image_file",
        endpoint: "/adn/list_images",
        emptyFallback: "no_image.jpg",
        defaultRoot: "input",
    },
    ADN_Image_Loader_Batch_Node: {
        folderWidget: "sub_folder",
        fileWidget: null,
        endpoint: "/adn/list_images",
        emptyFallback: null,
        defaultRoot: "input",
    },
    ADN_Image_Saver_Node: {
        folderWidget: "output_subfolder",
        fileWidget: null,
        endpoint: null,
        emptyFallback: null,
        defaultRoot: "output",
    },
    ADN_Video_Loader_Node: {
        folderWidget: "sub_folder",
        fileWidget: "video_file",
        endpoint: "/adn/list_videos",
        emptyFallback: "no_video.mp4",
        defaultRoot: "input",
    },
    ADN_Video_Saver_Node: {
        folderWidget: "output_subfolder",
        fileWidget: null,
        endpoint: null,
        emptyFallback: null,
        defaultRoot: "output",
    },
    ADN_Audio_Loader_Node: {
        folderWidget: "sub_folder",
        fileWidget: "audio_file",
        endpoint: "/adn/list_audio",
        emptyFallback: "no_audio.wav",
        defaultRoot: "input",
    },
    ADN_Audio_Saver_Node: {
        folderWidget: "output_subfolder",
        fileWidget: null,
        endpoint: null,
        emptyFallback: null,
        defaultRoot: "output",
    },
};

/**
 * Parses a folder specification string ('input/sub' or 'output') into { rootType, subfolder }.
 */
export function parseFolderSpec(folderSpec) {
    const clean = (folderSpec || "input").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const parts = clean.split("/");
    const rootType = ["input", "output"].includes(parts[0]) ? parts[0] : "input";
    const subfolder = parts.slice(1).join("/");
    return { rootType, subfolder };
}

/**
 * Builds the ComfyUI /view URL for a given file, subfolder, and root type.
 */
export function buildViewUrl(filename, subfolder, rootType, cacheBust = false) {
    const params = new URLSearchParams({
        filename: filename,
        type: rootType || "input",
        subfolder: subfolder || "",
    });
    if (cacheBust) {
        params.set("t", Date.now().toString());
    }
    return api.apiURL(`/view?${params.toString()}`);
}

/**
 * Safely updates a widget value via BaseWidget.setValue (LiteGraph & Nodes 2.0) or fallback.
 */
export function setWidgetValueSafe(node, widget, newValue) {
    if (!widget) return;
    if (typeof widget.setValue === "function") {
        widget.setValue(newValue, { e: null, node, canvas: app.canvas });
    } else {
        widget.value = newValue;
        widget.callback?.(newValue);
    }
}

/**
 * Hooks into BaseWidget.setValue, property setter, and legacy callback so multiple
 * listeners can subscribe to widget value changes cleanly without conflict.
 */
export function watchWidgetValue(widget, onChange) {
    if (!widget || typeof onChange !== "function") return;

    if (!widget._adnListeners) {
        widget._adnListeners = [];
        let lastValue = widget.value;

        const notifyAll = (val) => {
            if (val !== lastValue) {
                lastValue = val;
                for (const fn of widget._adnListeners) {
                    try {
                        fn(val);
                    } catch (err) {
                        console.error("[ADN FolderIO] Widget listener error:", err);
                    }
                }
            }
        };

        if (typeof widget.setValue === "function") {
            const origSetValue = widget.setValue;
            widget.setValue = function () {
                const res = origSetValue.apply(this, arguments);
                notifyAll(this.value);
                return res;
            };
        }

        const origCallback = widget.callback;
        widget.callback = function (value) {
            const res = origCallback ? origCallback.apply(this, arguments) : undefined;
            notifyAll(this.value !== undefined ? this.value : value);
            return res;
        };

        const desc = Object.getOwnPropertyDescriptor(widget, "value");
        if (!desc || desc.configurable) {
            let internalVal = widget.value;
            Object.defineProperty(widget, "value", {
                configurable: true,
                enumerable: true,
                get() {
                    return desc && desc.get ? desc.get.call(this) : internalVal;
                },
                set(newVal) {
                    const prev = desc && desc.get ? desc.get.call(this) : internalVal;
                    if (desc && desc.set) {
                        desc.set.call(this, newVal);
                    } else {
                        internalVal = newVal;
                    }
                    if (newVal !== prev) {
                        notifyAll(newVal);
                    }
                },
            });
        }
    }

    widget._adnListeners.push(onChange);
}

// ==============================================================================
// HIERARCHICAL CASCADING FOLDER MENU (LITEGRAPH & NODES 2.0 COMPATIBLE)
// ==============================================================================
let activeCascadeMenus = [];
let activeFolderContext = null;

function closeCascadeMenus() {
    for (const el of activeCascadeMenus) {
        el.remove();
    }
    activeCascadeMenus = [];
}

/**
 * Dismisses any native PrimeVue or LiteGraph combo overlay that may have opened concurrently.
 */
function dismissNativeDropdownOverlays() {
    const overlays = document.querySelectorAll(
        ".p-select-overlay, .p-popover, [role='listbox'], .litecontextmenu"
    );
    for (const el of overlays) {
        if (!activeCascadeMenus.some((m) => m.contains(el))) {
            el.remove();
        }
    }
}

/**
 * Converts a flat list of folder paths ('input', 'input/a/b', 'output') into a nested tree.
 */
function buildFolderTree(folderPaths) {
    const root = { name: "", fullPath: null, children: new Map() };

    for (const rawPath of folderPaths) {
        const clean = String(rawPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
        if (!clean) continue;
        const segments = clean.split("/");
        let current = root;

        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (!current.children.has(seg)) {
                current.children.set(seg, {
                    name: seg,
                    fullPath: null,
                    children: new Map(),
                });
            }
            current = current.children.get(seg);
            if (i === segments.length - 1) {
                current.fullPath = clean;
            }
        }
    }
    return root;
}

/**
 * Renders a cascading DOM popup menu for the folder tree at (anchorX, anchorY).
 */
function openFolderCascadeMenu(folderPaths, currentValue, anchorX, anchorY, onSelect, depth = 0, parentRect = null) {
    if (depth === 0) {
        dismissNativeDropdownOverlays();
    }

    while (activeCascadeMenus.length > depth) {
        const removed = activeCascadeMenus.pop();
        removed?.remove();
    }

    const treeNode = depth === 0 ? buildFolderTree(folderPaths) : folderPaths;
    const menuEl = document.createElement("div");
    Object.assign(menuEl.style, {
        position: "fixed",
        zIndex: String(1000000 + depth),
        backgroundColor: "rgba(28, 28, 32, 0.98)",
        border: "1px solid #555",
        borderRadius: "6px",
        padding: "4px 0",
        minWidth: "170px",
        maxWidth: "280px",
        maxHeight: "340px",
        overflowY: "auto",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.75)",
        fontFamily: "sans-serif",
        fontSize: "12px",
        color: "#eee",
        userSelect: "none",
    });

    // Arm hover expansion only after actual pointer movement inside this menu level
    menuEl._adnHoverArmed = false;
    menuEl.addEventListener("pointermove", () => {
        menuEl._adnHoverArmed = true;
    }, { once: true });

    const createRow = (label, isSelected, hasChildren, onHover, onClick) => {
        const row = document.createElement("div");
        Object.assign(row.style, {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "5px 12px",
            cursor: "pointer",
            backgroundColor: isSelected ? "rgba(65, 130, 220, 0.45)" : "transparent",
            fontWeight: isSelected ? "600" : "400",
            gap: "12px",
        });

        const textSpan = document.createElement("span");
        textSpan.textContent = label;
        textSpan.style.overflow = "hidden";
        textSpan.style.textOverflow = "ellipsis";
        textSpan.style.whiteSpace = "nowrap";
        row.appendChild(textSpan);

        if (hasChildren) {
            const arrowSpan = document.createElement("span");
            arrowSpan.textContent = ICON_ARROW;
            arrowSpan.style.color = "#aaa";
            row.appendChild(arrowSpan);
        }

        const triggerHover = () => {
            row.style.backgroundColor = isSelected ? "rgba(65, 130, 220, 0.65)" : "rgba(255, 255, 255, 0.12)";
            if (menuEl._adnHoverArmed) {
                onHover?.(row);
            }
        };

        row.addEventListener("mouseenter", triggerHover);
        row.addEventListener("pointermove", () => {
            if (menuEl._adnHoverArmed && activeCascadeMenus.length <= depth + 1) {
                onHover?.(row);
            }
        });
        row.addEventListener("mouseleave", () => {
            row.style.backgroundColor = isSelected ? "rgba(65, 130, 220, 0.45)" : "transparent";
        });
        row.addEventListener("pointerdown", (ev) => {
            ev.stopPropagation();
            onClick?.();
        });

        return row;
    };

    const entries = Array.from(treeNode.children.values()).sort((a, b) => {
        if (depth === 0) {
            const order = { input: 0, output: 1 };
            const oa = order[a.name] ?? 2;
            const ob = order[b.name] ?? 2;
            if (oa !== ob) return oa - ob;
        }
        return a.name.localeCompare(b.name);
    });

    for (const child of entries) {
        const hasChildren = child.children.size > 0;
        const isSelected = currentValue === child.fullPath || (hasChildren && currentValue?.startsWith(`${child.fullPath}/`));

        const row = createRow(
            `${ICON_FOLDER} ${child.name}`,
            isSelected,
            hasChildren,
            (rowEl) => {
                if (hasChildren) {
                    const rect = rowEl.getBoundingClientRect();
                    openFolderCascadeMenu(child, currentValue, rect.right, rect.top, onSelect, depth + 1, rect);
                } else {
                    while (activeCascadeMenus.length > depth + 1) {
                        activeCascadeMenus.pop()?.remove();
                    }
                }
            },
            () => {
                if (child.fullPath) {
                    closeCascadeMenus();
                    onSelect(child.fullPath);
                }
            }
        );
        menuEl.appendChild(row);
    }

    document.body.appendChild(menuEl);
    activeCascadeMenus.push(menuEl);

    const menuRect = menuEl.getBoundingClientRect();
    let left = anchorX;
    let top = anchorY;

    if (depth > 0 && parentRect) {
        left = parentRect.right + 2;
        if (left + menuRect.width > window.innerWidth - 8) {
            left = Math.max(8, parentRect.left - menuRect.width - 2);
        }
    } else if (left + menuRect.width > window.innerWidth - 8) {
        left = Math.max(8, window.innerWidth - menuRect.width - 8);
    }

    if (top + menuRect.height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - menuRect.height - 8);
    }

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
}

// Close cascading menus when clicking outside or pressing Escape
document.addEventListener("pointerdown", (ev) => {
    if (activeCascadeMenus.length === 0) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (target && activeCascadeMenus.some((m) => m.contains(target))) return;
    closeCascadeMenus();
}, true);

document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && activeCascadeMenus.length > 0) {
        closeCascadeMenus();
    }
}, true);

// ==============================================================================
// FOLDER & FILE SYNCHRONIZATION CONTROLLER
// ==============================================================================
async function openHierarchicalPickerForNode(node, folderWidget, config, clientX, clientY) {
    activeFolderContext = { node, folderWidget, config };
    let folders = Array.isArray(folderWidget.options?.values) ? [...folderWidget.options.values] : [];
    try {
        const resp = await api.fetchApi(`/adn/list_folders?default=${encodeURIComponent(config.defaultRoot)}`);
        if (resp.ok) {
            const data = await resp.json();
            if (Array.isArray(data.folders) && data.folders.length > 0) {
                folders = data.folders;
                if (Array.isArray(folderWidget.options?.values)) {
                    folderWidget.options.values.splice(0, folderWidget.options.values.length, ...folders);
                } else if (folderWidget.options) {
                    folderWidget.options.values = folders;
                }
            }
        }
    } catch {
        // Fallback to cached combo values if network request fails
    }

    openFolderCascadeMenu(folders, folderWidget.value, clientX, clientY, (selectedPath) => {
        setWidgetValueSafe(node, folderWidget, selectedPath);
    });
}

/**
 * Synchronizes the file list for a node's selected sub_folder via backend /adn/list_* route.
 */
export async function syncNodeFolderFiles(node, preserveSelection = false) {
    const config = ADN_IO_NODE_CONFIG[node?.comfyClass];
    if (!config || !config.endpoint) return null;

    const folderWidget = node.widgets?.find((w) => w.name === config.folderWidget);
    const fileWidget = config.fileWidget ? node.widgets?.find((w) => w.name === config.fileWidget) : null;
    if (!folderWidget) return null;

    // Track request sequence per node so stale async responses never overwrite newer state
    node._adnSyncSeq = (node._adnSyncSeq || 0) + 1;
    const currentSeq = node._adnSyncSeq;

    const folderSpec = folderWidget.value || config.defaultRoot;
    try {
        const resp = await api.fetchApi(`${config.endpoint}?folder=${encodeURIComponent(folderSpec)}`);
        if (!resp.ok || currentSeq !== node._adnSyncSeq) return null;

        const data = await resp.json();
        if (currentSeq !== node._adnSyncSeq) return null;
        const rawFiles = Array.isArray(data.files) ? data.files : [];
        const displayFiles = rawFiles.length > 0
            ? rawFiles
            : (config.emptyFallback ? [config.emptyFallback] : []);

        node._adnFolderState = {
            rootType: data.root_type || config.defaultRoot,
            subfolder: data.subfolder || "",
            files: rawFiles,
            displayFiles: displayFiles,
        };

        if (fileWidget) {
            if (!fileWidget.options) {
                fileWidget.options = {};
            }
            // Mutate array in-place to preserve any Vue/Proxy reference
            if (Array.isArray(fileWidget.options.values)) {
                fileWidget.options.values.splice(0, fileWidget.options.values.length, ...displayFiles);
            } else {
                fileWidget.options.values = [...displayFiles];
            }

            const currentFile = fileWidget.value;
            const nextFile = preserveSelection && displayFiles.includes(currentFile)
                ? currentFile
                : displayFiles[0];

            setWidgetValueSafe(node, fileWidget, nextFile);
        }

        node.dispatchEvent?.(new CustomEvent("adn:folder-updated", { detail: node._adnFolderState }));
        node._adnOnFolderUpdated?.(node._adnFolderState);
        node.setDirtyCanvas?.(true, true);
        return node._adnFolderState;
    } catch (err) {
        console.error(`[ADN FolderIO] Failed to list files for ${node.comfyClass}:`, err);
        return null;
    }
}

/**
 * Opens a searchable DOM file selector synchronized with the active sub_folder (Nodes 2.0).
 * Keeps standard PrimeVue/ARIA attributes so hover previews (image/video/audio) attach seamlessly.
 */
async function openDynamicFilePickerForNode(node, fileWidget, anchorX, anchorY) {
    closeCascadeMenus();
    dismissNativeDropdownOverlays();

    if (!node._adnFolderState || !Array.isArray(node._adnFolderState.displayFiles) || node._adnFolderState.displayFiles.length === 0) {
        await syncNodeFolderFiles(node, true);
    }

    const files = node._adnFolderState?.displayFiles || fileWidget.options?.values || [];
    const currentVal = String(fileWidget.value || "");

    const menuEl = document.createElement("div");
    menuEl.className = "p-select-overlay";
    menuEl.setAttribute("role", "listbox");
    Object.assign(menuEl.style, {
        position: "fixed",
        zIndex: "1000000",
        backgroundColor: "rgba(28, 28, 32, 0.98)",
        border: "1px solid #555",
        borderRadius: "6px",
        padding: "6px",
        minWidth: "220px",
        maxWidth: "340px",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.75)",
        fontFamily: "sans-serif",
        fontSize: "12px",
        color: "#eee",
        display: "flex",
        flexDirection: "column",
        gap: "6px",
    });

    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "Filter files...";
    Object.assign(searchInput.style, {
        width: "100%",
        boxSizing: "border-box",
        padding: "5px 8px",
        borderRadius: "4px",
        border: "1px solid #555",
        backgroundColor: "#18181b",
        color: "#eee",
        fontSize: "12px",
        outline: "none",
    });
    searchInput.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    menuEl.appendChild(searchInput);

    const listContainer = document.createElement("div");
    Object.assign(listContainer.style, {
        maxHeight: "300px",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
    });
    menuEl.appendChild(listContainer);

    const renderList = (query = "") => {
        listContainer.innerHTML = "";
        const q = query.trim().toLowerCase();
        const filtered = q ? files.filter((f) => String(f).toLowerCase().includes(q)) : files;

        for (const filename of filtered) {
            const isSelected = filename === currentVal;
            const entry = document.createElement("div");
            entry.className = "p-select-option";
            entry.setAttribute("role", "option");
            entry.setAttribute("aria-selected", isSelected ? "true" : "false");
            entry.dataset.value = filename;
            entry.textContent = filename;

            Object.assign(entry.style, {
                padding: "5px 10px",
                cursor: "pointer",
                borderRadius: "4px",
                backgroundColor: isSelected ? "rgba(65, 130, 220, 0.45)" : "transparent",
                fontWeight: isSelected ? "600" : "400",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
            });

            entry.addEventListener("mouseenter", () => {
                entry.style.backgroundColor = isSelected ? "rgba(65, 130, 220, 0.65)" : "rgba(255, 255, 255, 0.12)";
            });
            entry.addEventListener("mouseleave", () => {
                entry.style.backgroundColor = isSelected ? "rgba(65, 130, 220, 0.45)" : "transparent";
            });
            entry.addEventListener("pointerdown", (ev) => {
                ev.stopPropagation();
                closeCascadeMenus();
                setWidgetValueSafe(node, fileWidget, filename);
            });

            listContainer.appendChild(entry);
        }
    };

    searchInput.addEventListener("input", () => renderList(searchInput.value));
    renderList("");

    document.body.appendChild(menuEl);
    activeCascadeMenus.push(menuEl);

    const menuRect = menuEl.getBoundingClientRect();
    const left = anchorX + menuRect.width > window.innerWidth - 8
        ? Math.max(8, window.innerWidth - menuRect.width - 8)
        : anchorX;
    const top = anchorY + menuRect.height > window.innerHeight - 8
        ? Math.max(8, window.innerHeight - menuRect.height - 8)
        : anchorY;

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
    setTimeout(() => searchInput.focus(), 10);
}

// ==============================================================================
// HYBRID INTERCEPTION FOR LITEGRAPH CLASSIC & NODES 2.0 (PRIMEVUE)
// ==============================================================================
function isPointInsideNode(node, clientX, clientY) {
    const canvasEl = app.canvas?.canvas;
    const ds = app.canvas?.ds;
    if (!canvasEl || !ds || !Array.isArray(node.pos) || !Array.isArray(node.size)) {
        return false;
    }

    const rect = canvasEl.getBoundingClientRect();
    const graphX = (clientX - rect.left) / ds.scale - ds.offset[0];
    const graphY = (clientY - rect.top) / ds.scale - ds.offset[1];

    // Include a small top margin (-35px) to cover the LiteGraph title bar
    return (
        graphX >= node.pos[0] &&
        graphX <= node.pos[0] + node.size[0] &&
        graphY >= node.pos[1] - 35 &&
        graphY <= node.pos[1] + node.size[1]
    );
}

function getCandidateAdnNodes(clientX, clientY, domNodeId = null) {
    const allAdnNodes = (app.graph?._nodes || []).filter(
        (n) => n && ADN_IO_NODE_CONFIG[n.comfyClass]
    );
    if (allAdnNodes.length === 0) return [];

    // 1. Exact match via DOM data-node-id attribute (Nodes 2.0 / inspector panel)
    if (domNodeId !== null && domNodeId !== "") {
        const byId = allAdnNodes.filter((n) => String(n.id) === String(domNodeId));
        if (byId.length > 0) return byId;
    }

    // 2. Geometric hit-test against canvas node bounding boxes
    const hitNodes = allAdnNodes.filter((n) => isPointInsideNode(n, clientX, clientY));
    if (hitNodes.length > 0) return hitNodes;

    // 3. Fallback when clicking inside a detached sidebar inspector for a selected node
    const targetEl = document.elementFromPoint(clientX, clientY);
    const isInsideCanvas = targetEl && app.canvas?.canvas?.contains(targetEl);
    if (!isInsideCanvas && app.canvas?.selectedItems) {
        return Array.from(app.canvas.selectedItems).filter(
            (n) => n && ADN_IO_NODE_CONFIG[n.comfyClass]
        );
    }

    return [];
}

// 1. Intercept Nodes 2.0 / PrimeVue DOM clicks on sub_folder / output_subfolder AND *_file
function handleNodes2WidgetClick(ev) {
    const target = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
    if (!target) return;

    if (activeCascadeMenus.some((m) => m.contains(target))) return;

    // Match only the specific widget row or select element, never the whole node container
    const widgetRow = target.closest(
        "[data-widget-name], .p-select, .comfy-widget"
    );
    if (!widgetRow) {
        activeFolderContext = null;
        return;
    }

    const explicitName = widgetRow.getAttribute("data-widget-name")
        || widgetRow.closest("[data-widget-name]")?.getAttribute("data-widget-name");

    const nodeContainer = widgetRow.closest("[data-node-id]");
    const domNodeId = nodeContainer ? nodeContainer.getAttribute("data-node-id") : null;
    const candidateNodes = getCandidateAdnNodes(ev.clientX, ev.clientY, domNodeId);
    if (candidateNodes.length === 0) {
        activeFolderContext = null;
        return;
    }

    const labelEl = widgetRow.querySelector(".p-select-label, [data-pc-section='label']");
    const labelText = (labelEl ? labelEl.textContent : widgetRow.textContent)?.trim() || "";

    for (const targetNode of candidateNodes) {
        const config = ADN_IO_NODE_CONFIG[targetNode.comfyClass];
        const folderWidget = targetNode.widgets?.find((w) => w.name === config.folderWidget);
        const fileWidget = config.fileWidget ? targetNode.widgets?.find((w) => w.name === config.fileWidget) : null;

        // A. Check if click targets the dynamic file widget (image_file / video_file / audio_file)
        if (fileWidget) {
            const fileVal = String(fileWidget.value || "");
            const matchesFileName = explicitName === config.fileWidget;
            const matchesFileValue = labelText === fileVal
                || (labelText.startsWith(config.fileWidget) && labelText.endsWith(fileVal));

            if (matchesFileName || matchesFileValue) {
                activeFolderContext = null;
                ev.preventDefault();
                ev.stopImmediatePropagation();

                if (ev.type === "pointerdown" || ev.type === "mousedown") {
                    // Activate hover context for preview modules before opening file picker
                    targetNode.onSelected?.();
                    const rect = widgetRow.getBoundingClientRect();
                    openDynamicFilePickerForNode(targetNode, fileWidget, rect.left, rect.bottom + 2);
                }
                return;
            }
        }

        // B. Check if click targets the hierarchical folder widget (sub_folder / output_subfolder)
        if (folderWidget) {
            const folderVal = String(folderWidget.value || "");
            const matchesFolderName = explicitName === config.folderWidget;
            const matchesFolderValue = labelText === folderVal
                || (labelText.startsWith(config.folderWidget) && labelText.endsWith(folderVal));

            if (matchesFolderName || matchesFolderValue) {
                ev.preventDefault();
                ev.stopImmediatePropagation();

                if (ev.type === "pointerdown" || ev.type === "mousedown") {
                    const rect = widgetRow.getBoundingClientRect();
                    openHierarchicalPickerForNode(targetNode, folderWidget, config, rect.left, rect.bottom + 2);
                }
                return;
            }
        }
    }

    activeFolderContext = null;
}

for (const eventName of ["pointerdown", "mousedown", "click"]) {
    document.addEventListener(eventName, handleNodes2WidgetClick, true);
}

// 2. Intercept LiteGraph classic native .litecontextmenu & Nodes 2.0 overlays via MutationObserver
const domMenuObserver = new MutationObserver((mutations) => {
    for (const mut of mutations) {
        for (const added of mut.addedNodes) {
            if (!(added instanceof HTMLElement)) continue;

            // If our cascade/file menu is open, immediately remove any late PrimeVue overlay
            if (activeCascadeMenus.length > 0 && added.matches?.(".p-select-overlay, .p-popover, [role='listbox']")) {
                if (!activeCascadeMenus.includes(added)) {
                    added.remove();
                    continue;
                }
            }

            // Intercept LiteGraph classic .litecontextmenu for folder cascade or active file highlighting
            const liteMenu = added.matches?.(".litecontextmenu") ? added : added.querySelector?.(".litecontextmenu");
            if (liteMenu) {
                if (activeFolderContext) {
                    const rect = liteMenu.getBoundingClientRect();
                    const { node, folderWidget, config } = activeFolderContext;
                    activeFolderContext = null;
                    liteMenu.remove();
                    openHierarchicalPickerForNode(
                        node,
                        folderWidget,
                        config,
                        rect.left || 150,
                        rect.top || 150
                    );
                } else if (window._adnActiveFileWidget) {
                    const activeVal = String(window._adnActiveFileWidget.value || "");
                    window._adnActiveFileWidget = null;

                    // Highlight the currently selected file entry persistently in the LiteGraph dropdown
                    requestAnimationFrame(() => {
                        const entries = liteMenu.querySelectorAll(".litemenu-entry");
                        for (const entry of entries) {
                            if (entry.textContent?.trim() === activeVal) {
                                entry.style.backgroundColor = "rgba(65, 130, 220, 0.35)";
                                entry.style.fontWeight = "600";
                                entry.scrollIntoView({ block: "nearest" });
                                break;
                            }
                        }
                    });
                }
            }
            
        }
    }
});

domMenuObserver.observe(document.body, { childList: true, subtree: true });

// Register central ComfyUI extension
app.registerExtension({
    name: "ADN.FolderIO",

    nodeCreated(node) {
        const config = ADN_IO_NODE_CONFIG[node.comfyClass];
        if (!config) return;

        const folderWidget = node.widgets?.find((w) => w.name === config.folderWidget);
        if (!folderWidget) return;

        const refreshStateFromWidget = () => {
            const parsed = parseFolderSpec(folderWidget.value || config.defaultRoot);
            if (!node._adnFolderState) {
                node._adnFolderState = {
                    rootType: parsed.rootType,
                    subfolder: parsed.subfolder,
                    files: [],
                    displayFiles: [],
                };
            } else {
                node._adnFolderState.rootType = parsed.rootType;
                node._adnFolderState.subfolder = parsed.subfolder;
            }
        };

        refreshStateFromWidget();

        // Track active node/widget in LiteGraph classic ONLY for the folder widget
        const origFolderMouse = folderWidget.mouse;
        folderWidget.mouse = function () {
            activeFolderContext = { node, folderWidget, config };
            return origFolderMouse ? origFolderMouse.apply(this, arguments) : undefined;
        };

        // Track active file widget when clicked in LiteGraph classic so the current value can be highlighted
        if (config.fileWidget) {
            const fileWidget = node.widgets?.find((w) => w.name === config.fileWidget);
            if (fileWidget) {
                const origFileMouse = fileWidget.mouse;
                fileWidget.mouse = function () {
                    activeFolderContext = null;
                    window._adnActiveFileWidget = fileWidget;
                    return origFileMouse ? origFileMouse.apply(this, arguments) : undefined;
                };
            }
        }

        // Synchronize folder state immediately and fetch file list when sub_folder changes
        if (config.endpoint) {
            node._adnIsConfiguring = false;

            watchWidgetValue(folderWidget, () => {
                refreshStateFromWidget();
                // Do not reset file selection while ComfyUI is restoring workflow widget values
                if (node._adnIsConfiguring) return;
                syncNodeFolderFiles(node, false);
            });

            const initialSyncTimer = setTimeout(() => {
                if (node._adnIsConfiguring) return;
                refreshStateFromWidget();
                syncNodeFolderFiles(node, true);
            }, 150);

            // Re-sync after workflow load / node configuration (preserving saved file selection)
            const origConfigure = node.configure;
            node.configure = function () {
                clearTimeout(initialSyncTimer);
                node._adnIsConfiguring = true;
                let res;
                try {
                    res = origConfigure ? origConfigure.apply(this, arguments) : undefined;
                } finally {
                    node._adnIsConfiguring = false;
                }
                refreshStateFromWidget();
                syncNodeFolderFiles(node, true);
                return res;
            };
        }
        
    },
});
