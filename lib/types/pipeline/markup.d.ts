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
/** Decode HTML entities in one pass (so `&amp;lt;` becomes `&lt;`). Unknown names and invalid code points stay as written. */
export declare function decodeEntities(text: string): string;
/**
 * True when the page at `url` is plain text or source code (by the extension of its path), so `<...>` in it is content.
 * Pages without such an extension (HTML pages, `.md`, `.html`) are read as Markdown that may carry HTML.
 */
export declare function isPlainTextUrl(url: string): boolean;
/**
 * Plain text of Markdown that may carry inline HTML: tags removed (block-level ones become line breaks, table cells
 * ` | `, images their alt text), script / style / comments dropped with their content, entities decoded. Code blocks,
 * code spans and non-tag angle brackets stay as written; see the module comment.
 */
export declare function stripMarkup(text: string): string;
