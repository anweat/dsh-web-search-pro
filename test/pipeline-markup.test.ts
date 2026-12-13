import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanExcerptText } from '../src/pipeline/clean.ts'
import { decodeEntities, isPlainTextUrl, stripMarkup } from '../src/pipeline/markup.ts'
import { runPipeline, type PipelineDeps } from '../src/pipeline/run.ts'
import { excerptOf, selectEvidence } from '../src/pipeline/select.ts'
import { extractText } from '../src/extract.ts'
import type { ScoredBlock, TaskSpec } from '../src/pipeline/types.ts'

const BT = String.fromCharCode(96)
const FENCE = BT.repeat(3)

// ── tags ────────────────────────────────────────────────────────────────────

test('stripMarkup: inline tags go, their text stays; attributes and self-closing tags too', () => {
  assert.equal(stripMarkup('Qiao Gu<sup>1</sup>, Ali <b>Kuwajerwala</b><sup>2</sup>'), 'Qiao Gu1, Ali Kuwajerwala2')
  assert.equal(stripMarkup('## <a id="step4"></a>Step 4 - Create the HDA'), '## Step 4 - Create the HDA')
  assert.equal(stripMarkup('Intro<br />\nAnnouncing\n<Embed title="Agents" typeOfEmbed="youtube" url="https://y.test/v" />\nnext'), 'Intro\nAnnouncing\n\nnext')
  assert.equal(stripMarkup('<span class="x" data-id=\'3\'>styled</span> text'), 'styled text')
  assert.equal(stripMarkup('<Tip>\n  Only in Beijing.\n</Tip>\n<Callout icon="info" theme="info">\nNote'), 'Only in Beijing.\n\nNote')
})

test('stripMarkup: nested tags, block tags become line / paragraph breaks, tables keep their cells', () => {
  assert.equal(stripMarkup('<p>Para <b>bold <i>nested <em>deep</em></i></b> end</p><p>Second</p>'), 'Para bold nested deep end\n\nSecond')
  assert.equal(stripMarkup('<div><div>one</div><div>two</div></div>'), 'one\ntwo')
  assert.equal(stripMarkup('<ul><li>a</li><li>b</li></ul>after'), 'a\nb\n\nafter')
  assert.equal(
    stripMarkup('<table><caption>对比</caption><thead><tr><th>维度</th><th>A</th></tr></thead><tbody><tr><td>全双工</td><td>是</td></tr></tbody></table>后文'),
    '对比\n| 维度 | A\n| 全双工 | 是\n\n后文',
  )
  // A block cut out of a long table: its closing tags are in another block.
  assert.equal(stripMarkup('<table><caption>对比</caption><thead><tr><th>维度</th><th>A</th></tr></thead><tbody><tr><td>全双工</td><td>是'), '对比\n| 维度 | A\n| 全双工 | 是')
  // ...but a lone inline name next to real HTML is still not assumed to be a tag.
  assert.equal(stripMarkup('<p>total in <i>(cached <k>) tokens</p>'), 'total in <i>(cached <k>) tokens')
})

test('stripMarkup: script, style, noscript and comments are dropped with their content', () => {
  assert.equal(stripMarkup('before<script type="module">const a = `<b>${x}</b>`; if (a < b) go()</script>after'), 'before\nafter')
  assert.equal(stripMarkup('x<style>p > a { color: red }</style>y'), 'x\ny')
  assert.equal(stripMarkup('A<!-- <div>hidden</div> -->B'), 'AB')
  assert.equal(stripMarkup('<noscript><img src="a.png" alt="lazy"></noscript>Caption'), 'Caption')
  assert.equal(stripMarkup('<SCRIPT>alert(1)</SCRIPT>Text'), 'Text')
})

test('stripMarkup: images become their alt text; a link left empty by an alt-less image goes', () => {
  assert.equal(stripMarkup('[<img decoding="async" src="car.jpg" alt="Wireframe car" loading="lazy">](https://u.test/a)'), '[Wireframe car](https://u.test/a)')
  assert.equal(stripMarkup('[<img src="//b.test/p.jpg" width="35" alt="">](https://u.test/b) Joel Burgess said'), 'Joel Burgess said')
})

// ── entities ────────────────────────────────────────────────────────────────

test('stripMarkup / decodeEntities: named, decimal and hex entities decode once; unknown ones stay', () => {
  assert.equal(stripMarkup('<p>One &mdash; two&nbsp;three &#x4e2d;&#25991; &amp; &lt;div&gt;</p>'), 'One — two three 中文 & <div>')
  assert.equal(stripMarkup('Tom &amp; Jerry, 5 &lt; 6'), 'Tom & Jerry, 5 < 6')
  // Decoding happens after tag stripping, so escaped markup survives as text.
  assert.equal(stripMarkup('Use &lt;b&gt;bold&lt;/b&gt; here'), 'Use <b>bold</b> here')
  assert.equal(decodeEntities('&amp;lt;'), '&lt;')
  assert.equal(decodeEntities('&bogus; &#xFFFFFFF; &#0; AT&T'), '&bogus; &#xFFFFFFF; &#0; AT&T')
})

// ── what is content, not markup ─────────────────────────────────────────────

test('stripMarkup: angle brackets in code spans, fenced and indented code stay verbatim, entities included', () => {
  const span = '底层 ' + BT + '<video>' + BT + ' 标签，SSML ' + BT + '<bookmark mark="a"/>' + BT + '，' + BT + BT + 'a ' + BT + '<b>' + BT + ' c' + BT + BT
  assert.equal(stripMarkup(span), span)
  const fenced = FENCE + 'html\n<div class="a">&amp;</div>\n<script>x()</script>\n' + FENCE + '\n<div>out</div>'
  assert.equal(stripMarkup(fenced), FENCE + 'html\n<div class="a">&amp;</div>\n<script>x()</script>\n' + FENCE + '\nout')
  const indented = 'Example:\n\n    <p>indented &amp; code</p>\n    <br>\n\nAfter <b>x</b>'
  assert.equal(stripMarkup(indented), 'Example:\n\n    <p>indented &amp; code</p>\n    <br>\n\nAfter x')
  // A list continuation is not indented code.
  assert.equal(stripMarkup('- item\n    <span>nested</span>'), '- item\n    nested')
})

test('stripMarkup: non-tag angle brackets in prose are left alone', () => {
  for (const s of [
    'List<String>, Map<K, V>, Vec<u8> and <T>',
    'git clone <repository-url> && cd x',
    'size 100K<n<1M, a < b and b > c',
    'autolinks <https://concept-graphs.github.io/> and <me@example.com>',
    '#include <map>\n#include <vector>',
    'turn <t> | context <c> tokens | total in <i>(cached <k>) out <o>',
    'the <video> element plays media',
  ]) assert.equal(stripMarkup(s), s)
})

test('isPlainTextUrl: source code and data files are plain text, pages and Markdown are not', () => {
  assert.equal(isPlainTextUrl('https://eic.test/lxr/source/include/BRepTools_History.hxx'), true)
  assert.equal(isPlainTextUrl('https://raw.githubusercontent.com/o/r/main/src/a.py?x=1#L3'), true)
  assert.equal(isPlainTextUrl('https://raw.githubusercontent.com/o/r/main/Dockerfile'), true)
  assert.equal(isPlainTextUrl('https://raw.githubusercontent.com/o/r/main/README.md#1'), false)
  assert.equal(isPlainTextUrl('https://www.sidefx.com/docs/houdini/nodes/cop/cache.md'), false)
  assert.equal(isPlainTextUrl('https://example.com/blog/post'), false)
  assert.equal(isPlainTextUrl('https://example.com/page.html'), false)
})

// ── excerpts ────────────────────────────────────────────────────────────────

test('cleanExcerptText / excerptOf: markup stripped before UI labels, plain-text sources untouched', () => {
  assert.equal(cleanExcerptText('<button>Copy</button>\n<p>The <code>timeout</code> option &amp; more.</p>'), 'The timeout option & more.')
  const code = '#include <map>\ntemplate <typename T> struct A { std::map<int, T> m; }; // <b>x</b> &amp;'
  assert.equal(cleanExcerptText(code, { plainText: true }), code)
  assert.equal(excerptOf('<p>The busy <b>timeout</b> is in ms.</p>', [{ text: 'timeout', weight: 1 }], 600), 'The busy timeout is in ms.')
  assert.equal(excerptOf(code, [{ text: 'map', weight: 1 }], 600, undefined, { plainText: true }), code)
})

test('selectEvidence: excerpts of a page are plain text, of a source file verbatim', () => {
  const block = (url: string, text: string, needId: string): ScoredBlock => ({
    candidateId: url, url, title: 't', providers: ['ddg'],
    block: { blockId: 'b_' + url.length, text, start: 0, end: text.length, hash: 'h' + url, headingPath: [] } as unknown as ScoredBlock['block'],
    grades: new Map([[needId, { needId, grade: 3 } as never]]),
  })
  const task = { query: 'map header', needs: [{ id: 'n1', text: 'map header include', critical: true }, { id: 'n2', text: 'map header in C++', critical: true }] }
  const { selected } = selectEvidence(task, [
    block('https://docs.test/page', '<p>Include the <b>map</b> header &amp; use it.</p>', 'n1'),
    block('https://code.test/a.cpp', '#include <map> // <b>map</b> header &amp;', 'n2'),
  ])
  const byUrl = new Map(selected.map(s => [s.block.url, s.excerpt]))
  assert.equal(byUrl.get('https://docs.test/page'), 'Include the map header & use it.')
  assert.equal(byUrl.get('https://code.test/a.cpp'), '#include <map> // <b>map</b> header &amp;')
})

test('pipeline: evidence excerpts and headings of an HTML-carrying Markdown page come out as plain text', async () => {
  const task: TaskSpec = {
    goal: 'busy timeout in node:sqlite', query: 'node:sqlite busy timeout', profile: 'docs_code',
    needs: [{ id: 'n1', text: 'how to set busy timeout in node:sqlite', critical: true }], constraints: [], budget: {},
  }
  const page = '# <br />\n\nIntro line about the documentation site and its many pages of content.\n\n## <a id="busy"></a>Busy timeout\n\n<p>In <b>node:sqlite</b> you set the busy timeout with <code>PRAGMA busy_timeout = 5000</code> on the DatabaseSync connection &mdash; a blocked writer then waits.</p><script>track()</script>\n\nUse ' + BT + '<DatabaseSync>' + BT + ' for it.'
  const deps: PipelineDeps = {
    providerStatus: async ids => new Map(ids.map(id => [id, { state: 'ready' as const }])),
    searchProvider: async () => ({ state: 'ok', sources: [{ url: 'https://docs.test/busy', title: 'Busy', snippet: 'node:sqlite busy timeout' }] }),
    fetchPage: async url => ({ url, text: page }),
    scorers: {},
    configuredEngines: ['ddg'],
    fusion: { k: 60, freshnessBoost: 0, freshnessDays: 30, authorityBoost: 0, authorityDomains: [] },
    newId: () => 'r_markup01',
  }
  const { pack } = await runPipeline(task, deps)
  assert.ok(pack.evidence.length >= 1)
  for (const e of pack.evidence) {
    assert.doesNotMatch(e.excerpt, /<\/?(p|b|code|script|a)\b/, e.excerpt)
    assert.doesNotMatch(e.excerpt, /&mdash;|track\(\)/)
  }
  const busy = pack.evidence.find(e => e.excerpt.includes('PRAGMA busy_timeout = 5000'))!
  assert.ok(busy, 'the busy_timeout passage is in the pack')
  assert.match(busy.excerpt, /In node:sqlite you set the busy timeout with PRAGMA busy_timeout = 5000 on the DatabaseSync connection — a blocked writer then waits\./)
  assert.equal(busy.heading, 'Busy timeout')
  for (const e of pack.evidence) assert.ok(!e.heading || !/<|^ ?>|> ?$/.test(e.heading), e.heading)
  const withSpan = pack.evidence.find(e => e.excerpt.includes('<DatabaseSync>'))
  if (withSpan) assert.match(withSpan.excerpt, /`<DatabaseSync>`/)
})

// ── HTTP extractor ──────────────────────────────────────────────────────────

test('extractText: a link around a lazy-loaded <noscript><img> carries no markup', () => {
  const html = '<html><body><article><p>' + 'Buy models for your scene and game. '.repeat(4) + '</p>'
    + '<p><a href="https://ufo.test/car"><img src="data:," data-src="car.jpg"><noscript><img src="car.jpg" alt="Wireframe car"></noscript> Car interior</a></p>'
    + '<p><a href="https://ufo.test/photo"><img src="p.jpg" alt=""><noscript><img src="p.jpg"></noscript></a> Joel</p></article></body></html>'
  const { text } = extractText(html, 'https://ufo.test/', [])
  assert.doesNotMatch(text, /<img|<noscript/)
  assert.match(text, /\[Car interior\]\(https:\/\/ufo\.test\/car\)/)
  assert.doesNotMatch(text, /\]\(https:\/\/ufo\.test\/photo\)/)
  // Code inside a link keeps its flattened text.
  const code = extractText('<html><body><article><p>' + 'Read the API reference section. '.repeat(4) + '<a href="https://d.test/x"><code>&lt;T&gt;fn</code></a></p></article></body></html>', 'https://d.test/', [])
  assert.match(code.text, /\[<T>fn\]\(https:\/\/d\.test\/x\)/)
})
