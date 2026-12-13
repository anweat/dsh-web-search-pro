/**
 * Inline-HTML stripping for evidence excerpts. Page text reaches the pipeline as
 * Markdown-ish text (Jina's markdown, the HTTP extractor's output, raw `.md`
 * files), and Markdown may carry raw HTML: `<table><tr><td>`, `<sup>`, `<br />`,
 * `<a id="x"></a>` anchors, `<img>` badges, MDX components (`<Embed ... />`),
 * leaked `<script>` / `<style>` bodies, and entities (`&amp;`, `&nbsp;`). Excerpts
 * show plain text, so {@link stripMarkup} removes those tags, keeps the text
 * between them, turns block-level tags into line breaks and decodes entities.
 *
 * What it must not touch, because there `<...>` is content and not markup:
 * - fenced code blocks, indented code blocks and inline code spans (left as is,
 *   entities included);
 * - angle brackets that are not an HTML tag: `List<T>`, `<repository-url>`,
 *   `100K<n<1M`, `a < b`, autolinks `<https://...>`, `#include <map>`.
 *   A tag is removed only when it is a known HTML element or carries attributes
 *   (`<Embed title="..." />`), and a bare opening tag such as `<i>` or `<map>`
 *   only when it is void (`<br>`) or its closing tag appears in the same text
 *   (for structural elements like `<table>`: any known closing tag will do);
 * - plain-text sources (source code, `.txt`, JSON ... see {@link isPlainTextUrl}):
 *   their text is never treated as markup.
 * `Block.text` stays raw (see clean.ts); this only shapes what excerpts show.
 * @module web-search-pro/pipeline/markup
 */
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^\s*([-*+•]|\d+[.)])\s/;
/** HTML element names (lower-case). Unknown names are left alone unless the tag carries attributes. */
const HTML_ELEMENTS = new Set([
    'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio', 'b', 'base', 'bdi', 'bdo', 'big', 'blockquote', 'body', 'br', 'button',
    'canvas', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt',
    'em', 'embed', 'fieldset', 'figcaption', 'figure', 'font', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html',
    'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map', 'mark', 'math', 'menu', 'meta', 'meter', 'nav', 'noscript',
    'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'pre', 'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'search', 'section',
    'select', 'slot', 'small', 'source', 'span', 'strike', 'strong', 'style', 'sub', 'summary', 'sup', 'svg', 'table', 'tbody', 'td', 'template', 'textarea',
    'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'video', 'wbr',
]);
/** Void elements: no closing tag, so a bare `<br>` is markup on its own. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements that become a line break. */
const BLOCK = new Set([
    'address', 'article', 'aside', 'blockquote', 'body', 'br', 'caption', 'center', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption',
    'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'html', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section',
    'summary', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul',
]);
/**
 * Structural elements: a bare opening tag of one of these is markup whenever the same text holds other HTML for sure
 * (a closing tag of a known element), even without its own closing tag (a block cut out of a long `<table>`). Short
 * inline names (`<i>`, `<b>`, `<a>`, `<map>`, `<video>`) are not here: alone they read as placeholders or prose.
 */
const STRUCTURAL = new Set([
    'table', 'caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'div', 'p', 'span',
    'section', 'article', 'blockquote', 'figure', 'figcaption', 'details', 'summary', 'center', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);
/** Elements whose content is not text: dropped together with the content. */
const DROP_WITH_CONTENT = 'script|style|noscript|template|svg|math|head|title|iframe|object|canvas|select|textarea';
const NAMED_ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwj: '', zwnj: '',
    mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
    sbquo: '‚', bdquo: '„', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷', para: '¶', sect: '§',
    cent: '¢', pound: '£', euro: '€', yen: '¥', le: '≤', ge: '≥', ne: '≠', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔',
    dagger: '†', Dagger: '‡', prime: '′', Prime: '″', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ',
    iexcl: '¡', iquest: '¿', acute: '´', uml: '¨', cedil: '¸', ordf: 'ª', ordm: 'º', not: '¬', macr: '¯', brvbar: '¦', curren: '¤',
};
/** Decode HTML entities in one pass (so `&amp;lt;` becomes `&lt;`). Unknown names and invalid code points stay as written. */
export function decodeEntities(text) {
    return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g, (whole, body) => {
        if (body[0] === '#') {
            const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
                return whole;
            return cp === 0xa0 ? ' ' : String.fromCodePoint(cp);
        }
        return NAMED_ENTITIES[body] ?? whole;
    });
}
/** Path extensions whose text is plain text or source code, never markup. */
const PLAIN_EXT = new Set([
    'txt', 'text', 'log', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'diff', 'patch',
    'c', 'h', 'cc', 'cpp', 'cxx', 'hh', 'hpp', 'hxx', 'ipp', 'inl', 'm', 'mm', 'cs', 'java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'go', 'rs', 'swift',
    'py', 'pyi', 'rb', 'php', 'pl', 'pm', 'lua', 'r', 'jl', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'mli', 'fs', 'fsx', 'clj', 'zig', 'nim', 'v', 'sv', 'vhd',
    'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'proto', 'cmake',
    'mk', 'dockerfile', 'tf', 'hcl', 'nix', 'glsl', 'hlsl', 'wgsl', 'shader', 'cu', 'cuh', 'asm', 's', 'ld', 'lock',
]);
/**
 * True when the page at `url` is plain text or source code (by the extension of its path), so `<...>` in it is content.
 * Pages without such an extension (HTML pages, `.md`, `.html`) are read as Markdown that may carry HTML.
 */
export function isPlainTextUrl(url) {
    let pathname;
    try {
        pathname = new URL(url).pathname;
    }
    catch {
        pathname = url.split(/[?#]/)[0] ?? '';
    }
    const last = pathname.split('/').pop() ?? '';
    const dot = last.lastIndexOf('.');
    if (dot <= 0 && !/^(Dockerfile|Makefile|CMakeLists\.txt)$/i.test(last))
        return false;
    if (dot <= 0)
        return true;
    return PLAIN_EXT.has(last.slice(dot + 1).toLowerCase());
}
/** Split text into code (fenced or indented blocks) and prose chunks, line by line. */
function splitCode(text) {
    const chunks = [];
    const push = (code, line) => {
        const last = chunks[chunks.length - 1];
        if (last && last.code === code)
            last.text += '\n' + line;
        else
            chunks.push({ code, text: line });
    };
    let fence;
    let prevBlank = true;
    let inIndented = false;
    let inList = false;
    for (const line of text.split('\n')) {
        if (fence) {
            push(true, line);
            const f = FENCE.exec(line);
            if (f && f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1])
                fence = undefined;
            continue;
        }
        const f = FENCE.exec(line);
        if (f) {
            fence = f[1];
            push(true, line);
            prevBlank = false;
            inIndented = false;
            continue;
        }
        const blank = !line.trim();
        // CommonMark indented code: 4+ columns after a blank line (or continuing one), outside a list.
        const indented = /^( {4}|\t)/.test(line) && !blank;
        if (indented && (inIndented || (prevBlank && !inList))) {
            inIndented = true;
            push(true, line);
            prevBlank = false;
            continue;
        }
        if (inIndented && blank) {
            push(true, line);
            prevBlank = true;
            continue;
        }
        inIndented = false;
        if (!blank && !/^\s/.test(line))
            inList = LIST_ITEM.test(line);
        push(false, line);
        prevBlank = blank;
    }
    return chunks;
}
// ── prose ───────────────────────────────────────────────────────────────────
const ATTRS = String.raw `(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>` + '`' + String.raw `]+))?)*`;
/**
 * One scan over a prose chunk, leftmost match wins:
 * 1 code span (`x`, ``x``, not across a blank line) | 2 comment | 3 element dropped with its content (4 its name) | 5 tag (6 slash, 7 name, 8 attributes).
 */
const TOKEN = new RegExp('(`+)(?!`)(?:(?!\\n[ \\t]*\\n)[\\s\\S])+?(?<!`)\\1(?!`)'
    + '|(<!--[\\s\\S]*?-->)'
    + '|(<(' + DROP_WITH_CONTENT + ')\\b' + ATTRS + '\\s*>[\\s\\S]*?<\\/\\4\\s*>)'
    + '|(<(\\/?)([A-Za-z][A-Za-z0-9-]*)(' + ATTRS + ')\\s*\\/?>)', 'gi');
const BREAK = '\u0000';
const CELL = '\u0001';
const PARA = '\u0002';
/** Block elements that end a paragraph (a blank line), not just a line. */
const PARAGRAPH = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'blockquote', 'ul', 'ol', 'dl', 'pre', 'section', 'article', 'figure', 'details', 'hr']);
function altOf(attrs) {
    const m = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    return decodeEntities(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/\s+/g, ' ').trim();
}
function stripProse(text) {
    // Closing tags present in this chunk: a bare `<i>` is markup only when `</i>` follows somewhere.
    const closed = new Set();
    for (const m of text.matchAll(/<\/([A-Za-z][A-Za-z0-9-]*)\s*>/g))
        closed.add(m[1].toLowerCase());
    const hasHtml = [...closed].some(name => HTML_ELEMENTS.has(name));
    let out = '';
    let last = 0;
    let changed = false;
    TOKEN.lastIndex = 0;
    for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
        out += decodeEntities(text.slice(last, m.index));
        last = TOKEN.lastIndex;
        if (m[1] !== undefined) {
            out += m[0];
            continue;
        } // code span: verbatim
        if (m[2] !== undefined) {
            changed = true;
            continue;
        } // comment
        if (m[3] !== undefined) {
            out += BREAK;
            changed = true;
            continue;
        }
        const slash = m[6] === '/';
        const raw = m[7];
        const name = raw.toLowerCase();
        const attrs = m[8] ?? '';
        const known = HTML_ELEMENTS.has(name);
        const selfClosing = /\/\s*>$/.test(m[0]);
        // Components (`<Embed .../>`, `<my-widget>`) are markup when they carry attributes or close themselves.
        const component = /^[A-Z]/.test(raw) && raw.length > 1 || raw.includes('-');
        // Not markup: unknown bare names (`<T>`, `<repository-url>`), and a bare known opening tag that is never closed (`#include <map>`).
        const isTag = slash
            ? known || component
            : /=/.test(attrs) ? known || component || selfClosing : known && (VOID.has(name) || closed.has(name) || selfClosing || hasHtml && STRUCTURAL.has(name)) || component && (selfClosing || closed.has(name));
        if (!isTag) {
            out += m[0];
            continue;
        }
        changed = true;
        if (name === 'img')
            out += slash ? '' : altOf(attrs);
        else if (name === 'td' || name === 'th')
            out += slash ? '' : CELL;
        else if (PARAGRAPH.has(name))
            out += PARA;
        else if (BLOCK.has(name) || component && !known)
            out += BREAK;
    }
    out += decodeEntities(text.slice(last));
    if (!changed)
        return out;
    return out
        // Breaks at the edges of the chunk (a leading `<p>`, a trailing `</div>`) are not kept; without one the first line keeps its indentation.
        .replace(/^[\s\u0000\u0002]*[\u0000\u0002]\s*|[\s\u0000\u0002]+$/g, '')
        .replace(/[ \t]*[\u0000\u0002][\s\u0000\u0002]*/g, m => m.includes(PARA) || (m.match(/\n/g)?.length ?? 0) >= 2 ? '\n\n' : '\n')
        .replace(/(^|\n)[ \t]*\u0001[ \t]*/g, '$1| ')
        .replace(/[ \t]*\u0001[ \t]*/g, ' | ')
        // A link whose only content was an image without alt text.
        .replace(/(^|[ \t])!?\[\s*\]\([^)\s]*\)[ \t]*/gm, '$1')
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n');
}
/**
 * Plain text of Markdown that may carry inline HTML: tags removed (block-level ones become line breaks, table cells
 * ` | `, images their alt text), script / style / comments dropped with their content, entities decoded. Code blocks,
 * code spans and non-tag angle brackets stay as written; see the module comment.
 */
export function stripMarkup(text) {
    if (!/[<&]/.test(text))
        return text;
    return splitCode(text).map(c => c.code ? c.text : stripProse(c.text)).join('\n');
}
//# sourceMappingURL=markup.js.map