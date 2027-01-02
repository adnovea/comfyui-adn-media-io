"""
================================================================================
Module Name   : HTML to Image (ADN)
Author        : ADN
Version       : 1.0.9
Date          : January 2027
Environment   : ComfyUI (Custom Nodes - Linux/Docker Ready)
Dependencies  : os, sys, re, subprocess, concurrent.futures, json, base64, io,
                pathlib, torch, numpy, PIL, playwright

Description :
    Custom node for ComfyUI allowing HTML/CSS rendering with dynamic variable
    placeholder substitution (${TEXTx}) and transparent alpha compositing
    over an optional base image extracted from tensor input or JSON metadata
    ("thumbnail" JPEG Data URI), updating the metadata JSON payload with the
    composited image.

Included Nodes :
    - HTML to Image (ADN) : Renders HTML/CSS content via headless Chromium
      configured for Linux/Docker containers, dynamically reloads template.html
      on execution, replaces text placeholders from variables and JSON metadata,
      overlays the result on an optional input image (or keeps transparency),
      and outputs both the composited RGBA image tensor and updated metadata JSON.
================================================================================
"""

import os
import sys
import re
import subprocess
import concurrent.futures
import json
import base64
import io
from pathlib import Path
import torch
import numpy as np
from PIL import Image


def load_default_template():
    """Load default HTML template dynamically from external template.html file."""
    template_file = Path(__file__).with_name("template.html")
    return template_file.read_text(encoding="utf-8") if template_file.exists() else ""


INITIAL_TEMPLATE = load_default_template()


def ensure_playwright():
    """Ensure Playwright is installed in the current Python environment."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("[ADN_HTML2Image_Node] Auto-installing playwright...")
        subprocess.check_call([sys.executable, "-m", "pip", "install", "playwright"])
        subprocess.check_call([sys.executable, "-m", "playwright", "install", "chromium"])
        from playwright.sync_api import sync_playwright
    return sync_playwright


def _render_in_isolated_thread(rendered_html, width, height):
    """Render HTML to transparent PNG bytes inside an isolated thread to avoid asyncio loop conflicts."""
    sync_playwright = ensure_playwright()

    # Chromium flags optimized for Linux/Docker containers
    launch_args = [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-software-rasterizer",
        "--no-zygote",
        "--single-process",
    ]

    def run_browser():
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=launch_args)
            page = browser.new_page(viewport={"width": width, "height": height})
            page.set_content(rendered_html, wait_until="load")
            png_bytes = page.screenshot(omit_background=True)
            browser.close()
            return png_bytes

    try:
        return run_browser()
    except Exception as e:
        err_msg = str(e)
        if "Executable doesn't exist" in err_msg:
            print("[ADN_HTML2Image_Node] Downloading Chromium browser...")
            subprocess.check_call([sys.executable, "-m", "playwright", "install", "chromium"])
            return run_browser()
        elif "Target page, context or browser has been closed" in err_msg or "Host system is missing dependencies" in err_msg:
            print("[ADN_HTML2Image_Node] Attempting to install Linux system dependencies (install-deps)...")
            try:
                subprocess.check_call([sys.executable, "-m", "playwright", "install-deps", "chromium"])
                return run_browser()
            except Exception as dep_err:
                raise RuntimeError(
                    "Chromium failed to start in this Docker container due to missing Linux system libraries.\n"
                    "Please run as root inside your container: python -m playwright install-deps chromium"
                ) from dep_err
        raise e

class ADN_HTML2Image_Node:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "variables": ("STRING", {
                    "multiline": True,
                    "default": "TEXT1=text1\nTEXT2=text2\nTEXT3=text3\nTEXT4=text4\nTEXT5=HTML 2 IMAGE\nTEXT6=text6\nTEXT7=text7\nTEXT8=[description]\nTEXT9=text9"
                }),
                "html": ("STRING", {
                    "multiline": True,
                    "default": INITIAL_TEMPLATE
                }),
            },
            "optional": {
                "image": ("IMAGE",),
                "metadata_json": ("STRING", {"forceInput": True}),
            }
        }

    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("image", "metadata_json")
    FUNCTION = "process"
    CATEGORY = "ADN/Image io"

    def tensor_to_pil(self, tensor):
        """Convert single ComfyUI image tensor [B, H, W, C] to PIL Image."""
        img_np = np.clip(255. * tensor[0].cpu().numpy(), 0, 255).astype(np.uint8)
        return Image.fromarray(img_np)

    def pil_to_tensor(self, pil_img):
        """Convert PIL Image to ComfyUI RGBA tensor [1, H, W, 4] preserving transparency."""
        pil_rgba = pil_img.convert("RGBA")
        img_np = np.array(pil_rgba).astype(np.float32) / 255.0
        return torch.from_numpy(img_np)[None,]

    def base64_to_pil(self, b64_str):
        """Decode Data URI (data:image/...;base64,...) or raw base64 string to PIL Image."""
        if "," in b64_str:
            b64_str = b64_str.split(",", 1)[1]
        img_data = base64.b64decode(b64_str)
        return Image.open(io.BytesIO(img_data))

    def pil_to_base64(self, pil_img, max_size=512, max_bytes=45000):
        """Encode PIL Image to a size-capped JPEG Data URI string (< 45 KB) for metadata safety."""
        # Flatten RGBA onto black background before JPEG compression
        if pil_img.mode == "RGBA":
            bg = Image.new("RGB", pil_img.size, (0, 0, 0))
            bg.paste(pil_img, mask=pil_img.split()[3])
            rgb_img = bg
        else:
            rgb_img = pil_img.convert("RGB")

        # Resize proportionally to keep thumbnail compact for metadata headers
        if max(rgb_img.size) > max_size:
            rgb_img = rgb_img.copy()
            rgb_img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)

        # Iteratively step down JPEG quality until the payload fits within max_bytes
        quality = 85
        b64_encoded = ""
        while quality >= 40:
            buffered = io.BytesIO()
            rgb_img.save(buffered, format="JPEG", quality=quality, optimize=True)
            b64_encoded = base64.b64encode(buffered.getvalue()).decode("utf-8")
            if len(b64_encoded) <= max_bytes:
                break
            quality -= 10

        return f"data:image/jpeg;base64,{b64_encoded}"

    def substitute_placeholders(self, html_template, variables_str, meta):
        """Parse KEY=VALUE lines, resolve [json_key] references, and replace ${KEY} placeholders."""
        var_map = {}
        for line in variables_str.splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()

            # Dynamic lookup from metadata_json when value is formatted as [key]
            if val.startswith("[") and val.endswith("]") and isinstance(meta, dict):
                meta_key = val[1:-1].strip()
                val = str(meta.get(meta_key, ""))

            # Convert explicit newline escape sequences (\n) to HTML <br> tags
            val = val.replace("\\n", "<br>")
            var_map[key] = val

        # Replace all ${KEY} placeholders (undefined keys default to empty string)
        def replacer(match):
            placeholder_key = match.group(1)
            return var_map.get(placeholder_key, "")

        return re.sub(r"\$\{([A-Za-z0-9_]+)\}", replacer, html_template)

    def process(self, variables, html, image=None, metadata_json=None):
        # 0. Reload template.html dynamically on each execution if using the default template
        active_html = html
        if not active_html.strip() or active_html == INITIAL_TEMPLATE:
            fresh_template = load_default_template()
            if fresh_template:
                active_html = fresh_template

        # 1. Parse input metadata JSON while preserving all existing keys
        meta = {}
        if metadata_json and metadata_json.strip():
            try:
                parsed = json.loads(metadata_json)
                if isinstance(parsed, dict):
                    meta = parsed
            except Exception as e:
                print(f"[ADN_HTML2Image_Node] Error parsing metadata_json: {e}")

        # 2. Extract background image (Priority: 'image' input > 'metadata_json["thumbnail"]')
        base_img = None
        if image is not None:
            base_img = self.tensor_to_pil(image).convert("RGBA")
        elif "thumbnail" in meta and meta["thumbnail"]:
            try:
                base_img = self.base64_to_pil(meta["thumbnail"]).convert("RGBA")
            except Exception as e:
                print(f"[ADN_HTML2Image_Node] Failed to decode thumbnail from metadata_json: {e}")

        # 3. Substitute ${TEXTx} placeholders in HTML template
        rendered_html = self.substitute_placeholders(active_html, variables, meta)

        # 4. Determine target canvas dimensions
        if base_img is not None:
            width, height = base_img.size
        else:
            width, height = 1024, 1024

        # 5. Render HTML to transparent PNG in an isolated worker thread
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(_render_in_isolated_thread, rendered_html, width, height)
            html_png_bytes = future.result()

        overlay_img = Image.open(io.BytesIO(html_png_bytes)).convert("RGBA")

        # 6. Composite rendered HTML over base image (or keep transparent overlay)
        if base_img is not None:
            final_img = Image.alpha_composite(base_img, overlay_img)
        else:
            final_img = overlay_img

        # 7. Update metadata_json with composited JPEG Data URI under "thumbnail"
        meta["thumbnail"] = self.pil_to_base64(final_img)
        updated_metadata_json = json.dumps(meta, ensure_ascii=False, indent=2)

        # 8. Convert final PIL image back to ComfyUI RGBA tensor
        out_tensor = self.pil_to_tensor(final_img)

        return (out_tensor, updated_metadata_json)


NODE_CLASS_MAPPINGS = {
    "ADN_HTML2Image_Node": ADN_HTML2Image_Node
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ADN_HTML2Image_Node": "HTML to Image (ADN)"
}
