const { Modal, Notice, Plugin, PluginSettingTab, Setting, TFile } = require('obsidian');

const DEFAULT_SETTINGS = {
    defaultLayout: 'horizontal',
    defaultDepth: 10
};

const CARD_WIDTH = 300;
const CARD_HEIGHT = 80;
const IMG_WIDTH = 300;
const IMG_HEIGHT = 300;
const H_SPACING = 120;
const V_SPACING = 80;
const TAB_REPLACEMENT = '  ';
const WIKI_LINK_REGEX = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const IMAGE_REGEX = /^!\[\[([^\]]+)\]\]$/;
const CHAR_PIXEL_WIDTH = 23;
const TEXT_HEIGHT = 60;

const uuid = () => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`;
};

// --- ???????? ---
// ?????????????,????? padding?
// ====== 可调默认值（若外部已有常量会优先用外部的）======
var DEFAULT_FONT = "16px 'Noto Sans SC', 'PingFang SC', system-ui, sans-serif";
var H_PADDING = typeof H_PADDING !== "undefined" ? H_PADDING : 25;       // 每侧 padding
var MIN_TEXT_WIDTH = typeof MIN_TEXT_WIDTH !== "undefined" ? MIN_TEXT_WIDTH : 50;
var MAX_TEXT_WIDTH = typeof MAX_TEXT_WIDTH !== "undefined" ? MAX_TEXT_WIDTH : 600;
// 如果你的样式里设置了 letter-spacing，请把数值（px）传给 estimateWidth 的 options.letterSpacing

// 复用离屏 canvas
var __measureCtx = (function () {
  if (typeof document !== "undefined") {
    var c = document.createElement("canvas");
    return c.getContext("2d");
  }
  return null; // Node 环境没有 canvas 时需自行引入 node-canvas
})();

// 简单缓存，减少重复测量
var __widthCache = new Map();
function __cacheKey(line, font, letterSpacing) {
  return font + "|" + letterSpacing + "|" + line;
}

// 把整行形如 [[path|label]] 的文本提取出 label
function __displayLabel(line) {
  var m = line.match(/^\s*\[\[[^\]|]+?\|(.*)]]\s*$/);
  return m ? m[1] : line;
}

// 实测单行像素宽度（不含 padding），考虑 letter-spacing
function measureLineWidth(line, font, letterSpacing) {
  if (!__measureCtx) {
    // 没有 canvas 的兜底：按字符个数粗略估算（退化处理）
    var approx = 0;
    for (var i = 0; i < line.length; i++) {
      var code = line.charCodeAt(i);
      approx += code <= 0x007F ? 9 : 18; // ASCII 9px，CJK 18px
    }
    if (letterSpacing && line.length > 1) {
      approx += (line.length - 1) * letterSpacing;
    }
    return approx;
  }

  var normalized = line.replace(/\t/g, "    ");
  var key = __cacheKey(normalized, font, letterSpacing || 0);
  if (__widthCache.has(key)) return __widthCache.get(key);

  __measureCtx.font = font;
  var base = __measureCtx.measureText(normalized).width;
  var spacing = (letterSpacing && normalized.length > 1)
    ? (normalized.length - 1) * letterSpacing
    : 0;

  var w = base + spacing;
  __widthCache.set(key, w);
  return w;
}

/**
 * 计算内容块真实宽度：
 * - 多行取最长行
 * - 识别整行 wiki 链接 [[..|label]]
 * - 加左右 padding
 * - 裁剪到最小/最大宽度
 */
function estimateWidth(content, options) {
  options = options || {};
  var font = options.font || DEFAULT_FONT;
  var paddingX = typeof options.paddingX === "number" ? options.paddingX : H_PADDING;
  var minW = typeof options.minWidth === "number" ? options.minWidth : MIN_TEXT_WIDTH;
  var maxW = typeof options.maxWidth === "number" ? options.maxWidth : MAX_TEXT_WIDTH;
  var letterSpacing = typeof options.letterSpacing === "number" ? options.letterSpacing : 0;
  var trimTrailing = options.trimTrailingSpaces !== false; // 默认去掉行尾空格

  if (!content) return Math.max(minW, Math.min(maxW, 2 * paddingX));

  var lines = String(content).split(/\r?\n/).map(function (l) {
    var label = __displayLabel(l);
    return trimTrailing ? label.replace(/\s+$/u, "") : label;
  });

  var maxLine = 0;
  for (var i = 0; i < lines.length; i++) {
    var w = measureLineWidth(lines[i], font, letterSpacing);
    if (w > maxLine) maxLine = w;
  }

  var total = Math.round(maxLine + 2 * paddingX);
  if (total < minW) total = minW;
  if (total > maxW) total = maxW;
  return total;
}

// ====== 用法示例 ======
// estimateWidth("重力和弹力");
// estimateWidth("[[滑动摩擦力.canvas|滑动摩擦力]]", { font: "18px 'Noto Sans SC', sans-serif", letterSpacing: 0.2 });


// 获取用于测量的可见文本：去掉链接语法，只保留真正显示给用户的文字。
const visibleText = (text) => {
    if (!text) return '';
    let result = text.replace(WIKI_LINK_REGEX, (_m, target, alias) => {
        const display = (alias || target || '').trim();
        return display.replace(/\.(md|canvas)$/i, '');
    });
    result = result.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    return result.replace(/[*_`]/g, '');
};

class MarkdownToCanvasPlugin extends Plugin {
    async onload() {
        await this.loadSettings();
        console.log('Markdown to Canvas Plugin loaded.');

        this.addCommand({
            id: 'convert-note-to-canvas',
            name: 'Convert note to Canvas',
            editorCallback: (_editor, view) => {
                const sourceFile = view.file;
                if (!sourceFile) {
                    new Notice('Please save the note before converting to a canvas.');
                    return;
                }
                new ConversionModal(this.app, sourceFile, this.settings, (result) => {
                    this.createCanvas(result.fileName, sourceFile, result.layout, result.depth);
                }).open();
            }
        });

        this.registerEvent(
            this.app.workspace.on('file-menu', (menu, file) => {
                if (file instanceof TFile && file.extension === 'md') {
                    menu.addItem((item) => {
                        item.setTitle('Convert to Canvas')
                            .setIcon('layout')
                            .onClick(() => {
                                new ConversionModal(this.app, file, this.settings, (result) => {
                                    this.createCanvas(result.fileName, file, result.layout, result.depth);
                                }).open();
                            });
                    });
                }
            })
        );

        this.addSettingTab(new MarkdownToCanvasSettingTab(this.app, this));
    }

    onunload() {
        console.log('Markdown to Canvas Plugin unloaded.');
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    parseMarkdown(content, maxDepth) {
        const lines = content.split(/\r?\n/);
        const items = [];
        const stack = [];
        let indentUnit = null;
        let headingOffset = 0;

        for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (!line.trim()) continue;

            const headingMatch = line.match(/^(#+)\s+(.*)/);
            if (headingMatch) {
                indentUnit = null;
                headingOffset = headingMatch[1].length;
                const level = Math.max(0, headingMatch[1].length - 1);
                const node = this.createNode(headingMatch[2], level);
                this.attachNode(items, stack, node, level, maxDepth);
                continue;
            }

            const listMatch = rawLine.match(/^(\s*)([-*+]|\d+\.)\s+(.*)/);
            if (!listMatch) continue;

            const indent = listMatch[1].replace(/\t/g, TAB_REPLACEMENT);
            if (indentUnit === null && indent.length > 0) indentUnit = indent.length;
            const relativeLevel = indentUnit ? Math.floor(indent.length / indentUnit) : (indent.length > 0 ? 1 : 0);
            const level = headingOffset + relativeLevel;
            const node = this.createNode(listMatch[3], level);
            this.attachNode(items, stack, node, level, maxDepth);
        }

        return items;
    }

    createNode(text, level) {
        const trimmed = text.trim();
        const imageMatch = trimmed.match(IMAGE_REGEX);
        if (imageMatch) {
            return { id: uuid(), level, isImage: true, text: imageMatch[1] };
        }
        return {
            id: uuid(),
            level,
            isImage: false,
            rawText: trimmed
        };
    }

    attachNode(items, stack, node, level, maxDepth) {
        if (typeof maxDepth === 'number' && level >= maxDepth) return;

        while (stack.length && stack[stack.length - 1].level >= level) {
            stack.pop();
        }

        if (stack.length > 0) {
            node.parentId = stack[stack.length - 1].id;
        }

        stack.push({ id: node.id, level });
        items.push(node);
    }

    buildCanvas(items, layout) {
        const nodes = [];
        const edges = [];
        const tracker = new Map();
        const isHorizontal = layout === 'horizontal';

        for (const item of items) {
            const depth = Math.max(0, item.level);
            const offset = tracker.get(depth) ?? 0;
            const x = isHorizontal ? depth * (CARD_WIDTH + H_SPACING) : offset;
            const y = isHorizontal ? offset : depth * (CARD_HEIGHT + V_SPACING);
            let width = item.isImage ? IMG_WIDTH : CARD_WIDTH;
            let height = item.isImage ? IMG_HEIGHT : CARD_HEIGHT;
            let nodeData;

            if (item.isImage) {
                nodeData = {
                    id: item.id,
                    type: 'file',
                    file: item.text
                };
            } else {
                // 1) 取出需要展示的文字（例如 [[链接|别名]] 只取别名）
                const displayText = visibleText(item.rawText);
                // 2) 根据展示文字计算卡片宽度，让卡片贴合内容
                width = estimateWidth(displayText);
                // 3) 高度固定为 60，保持视觉一致
                height = TEXT_HEIGHT;
                nodeData = {
                    id: item.id,
                    type: 'text',
                    text: item.rawText
                };
            }

            const styleAttributes = {};

            nodes.push({
                x,
                y,
                width,
                height,
                styleAttributes,
                ...nodeData
            });

            tracker.set(depth, offset + (isHorizontal ? height + V_SPACING : width + H_SPACING));

            if (item.parentId) {
                edges.push({
                    id: uuid(),
                    fromNode: item.parentId,
                    toNode: item.id,
                    fromSide: isHorizontal ? 'right' : 'bottom',
                    toSide: isHorizontal ? 'left' : 'top',
                    toFloating: false,
                    styleAttributes: {}
                });
            }
        }

        return { nodes, edges };
    }

    async createCanvas(newFileName, sourceFile, layout, depth) {
        if (!sourceFile.parent) {
            new Notice(`Error: Cannot determine the parent folder for "${sourceFile.name}".`);
            return;
        }

        const parentPath = sourceFile.parent.path === '/' ? '' : sourceFile.parent.path;
        const newFilePath = `${parentPath ? parentPath + '/' : ''}${newFileName}.canvas`;
        const exists = await this.app.vault.adapter.exists(newFilePath);
        if (exists) {
            new Notice(`Error: File "${newFileName}.canvas" already exists.`);
            return;
        }

        try {
            const content = await this.app.vault.cachedRead(sourceFile);
            const items = this.parseMarkdown(content, depth);
            if (items.length === 0) {
                new Notice('No headings or list items found to convert.');
                return;
            }

            const { nodes, edges } = this.buildCanvas(items, layout);
            const canvasData = {
                nodes,
                edges,
                metadata: {
                    version: '1.0-1.0',
                    frontmatter: {}
                }
            };

            const file = await this.app.vault.create(newFilePath, JSON.stringify(canvasData, null, 2));
            new Notice(`Canvas "${newFileName}.canvas" created successfully!`);
            await this.app.workspace.getLeaf(true).openFile(file);
        } catch (error) {
            console.error('Error creating canvas file:', error);
            new Notice('Failed to create canvas. See console for details.');
        }
    }
}

module.exports = MarkdownToCanvasPlugin;


class ConversionModal extends Modal {
    constructor(app, sourceFile, settings, onSubmit) {
        super(app);
        this.onSubmit = onSubmit;
        this.result = {
            fileName: `Canvas - ${sourceFile.basename}`,
            layout: settings.defaultLayout,
            depth: settings.defaultDepth
        };
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl('h2', { text: 'Convert Note to Canvas' });

        new Setting(contentEl)
            .setName('New canvas name')
            .addText((text) =>
                text
                    .setPlaceholder('Enter file name')
                    .setValue(this.result.fileName)
                    .onChange((value) => (this.result.fileName = value))
            );

        new Setting(contentEl)
            .setName('Layout direction')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('horizontal', 'Horizontal (L → R)')
                    .addOption('vertical', 'Vertical (T → B)')
                    .setValue(this.result.layout)
                    .onChange((value) => (this.result.layout = value));
            });

        new Setting(contentEl)
            .setName('Depth limit')
            .setDesc('Limit the conversion to a specific number of nested levels.')
            .addText((text) =>
                text
                    .setValue(this.result.depth.toString())
                    .onChange((value) => {
                        const depth = parseInt(value, 10);
                        if (!isNaN(depth) && depth > 0) {
                            this.result.depth = depth;
                        }
                    })
            );

        new Setting(contentEl)
            .addButton((btn) =>
                btn
                    .setButtonText('Convert')
                    .setCta()
                    .onClick(() => {
                        this.close();
                        this.onSubmit(this.result);
                    })
            );
    }

    onClose() {
        this.contentEl.empty();
    }
}

class MarkdownToCanvasSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Markdown to Canvas Settings' });

        new Setting(containerEl)
            .setName('Default Layout')
            .setDesc('Set the default direction for new canvases.')
            .addDropdown((dropdown) => {
                dropdown
                    .addOption('horizontal', 'Horizontal')
                    .addOption('vertical', 'Vertical')
                    .setValue(this.plugin.settings.defaultLayout)
                    .onChange(async (value) => {
                        this.plugin.settings.defaultLayout = value;
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName('Default Depth')
            .setDesc('Set how many nested levels should be converted by default.')
            .addText((text) =>
                text
                    .setValue(this.plugin.settings.defaultDepth.toString())
                    .onChange(async (value) => {
                        const depth = parseInt(value, 10);
                        if (!isNaN(depth) && depth > 0) {
                            this.plugin.settings.defaultDepth = depth;
                            await this.plugin.saveSettings();
                        }
                    })
            );
    }
}

// 调试入口：直接运行 `node main.js "文本"` 输出估算宽度
if (require.main === module) {
    const input = process.argv.slice(2).join(' ') || '';
    console.log(`文本: ${input}`);
    console.log(`估算宽度: ${estimateWidth(input)}`);
}