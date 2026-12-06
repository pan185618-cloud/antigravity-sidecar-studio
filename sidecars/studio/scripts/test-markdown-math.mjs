import assert from 'node:assert/strict';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const formula = '[data-ws-math-raw]';

async function loadAsset(base, route, contentType) {
  const response = await fetch(base + route);
  assert.equal(response.status, 200, route);
  if (contentType) assert.match(response.headers.get('content-type'), contentType, route);
  return response;
}

export async function testMarkdownMath({ base }) {
  const cssRoute = '/vendor/katex/katex.min.css';
  const routes = [
    '/vendor/marked.umd.js',
    '/vendor/purify.min.js',
    '/vendor/katex/katex.min.js',
    '/shared.js',
    '/previewers/markdown-math.js',
    '/previewers/text-viewer.js',
  ];
  const dom = new JSDOM('<!doctype html><div id="toolbar"></div><main id="stage"></main>', {
    url: base,
    runScripts: 'outside-only',
  });
  try {
    const css = await loadAsset(base, cssRoute, /^text\/css\b/).then((response) => response.text());
    const fontPath = css.match(/url\(["']?(fonts\/KaTeX_Main-Regular\.woff2)["']?\)/)?.[1];
    assert.ok(fontPath, 'KaTeX CSS refers to the local WOFF2 file');
    const fontUrl = new URL(fontPath, base + cssRoute);
    const font = await loadAsset(base, fontUrl.pathname, /^font\/woff2$/).then((response) => response.arrayBuffer());
    assert.equal(Buffer.from(font).subarray(0, 4).toString(), 'wOF2');

    const context = dom.getInternalVMContext();
    for (const route of routes) {
      const response = await loadAsset(base, route, /^application\/javascript\b/);
      runInContext(await response.text(), context, { filename: route, timeout: 5000 });
    }
    const { window } = dom;
    const { document, marked, WSMarkdownMath: math } = window;
    // The application mounts font controls separately from the previewer.
    window.WSCompactChrome = { mountFontControls: () => () => {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    const eventErrors = [];
    window.addEventListener('error', (event) => {
      eventErrors.push(event.error);
      event.preventDefault();
    });
    const stage = document.querySelector('#stage');
    const toolbar = document.querySelector('#toolbar');
    const engine = math.getMarkdownEngine();
    const secondMarked = { Marked: marked.Marked };
    assert.equal(math.getMarkdownEngine(marked), engine);
    assert.notEqual(math.getMarkdownEngine(secondMarked), engine);
    assert.equal(math.getMarkdownEngine(secondMarked), math.getMarkdownEngine(secondMarked));
    assert.equal(window.DOMPurify.isSupported, true);

    let preview;
    async function openPreview(source, mdMode, onSaveFile = async () => ({ success: true })) {
      preview?.destroy();
      window.fetch = async () => new Response(source);
      window.TextDecoder = TextDecoder;
      preview = await window.WSModules.renderTextOrImagePreview({
        stageEl: stage,
        toolbarEl: toolbar,
        file: { path: 'math.md', ext: '.md', category: 'markdown' },
        prevState: { mdMode, autoSave: false },
        onSaveFile,
      });
    }

    const aligned = [
      '   $$',
      String.raw`   \begin{aligned}`,
      String.raw`   a &= b \\`,
      '',
      '   c &= d',
      String.raw`   \end{aligned}`,
      '   $$',
    ].join('\n');
    const bracketBlock = String.raw`\[e^{i\pi}+1=0\]`;
    const parenthetical = String.raw`\(a_b+c\)`;
    const escapedCost = String.raw`$\text{cost} = \$5$`;
    const source = [
      '# Formulae',
      'The identity $x^2 + y^2 = z^2$ and ' + parenthetical + '.',
      '$$E=mc^2$$',
      aligned,
      bracketBlock,
      'One line without a blank gap\n  $$\nx+y$$\nThe next line.',
      'A multiline bracket block\n\\[\nx-y\n\\]\nMore text.',
      '| Formula | Notes |\n| --- | --- |\n| $$x^2$$ | **intact** |',
      'Inline double dollars are $$x+y$$ and ' + escapedCost + '.',
      'Allow a single line break in \\(x +\ny\\) and $$x +\ny$$.',
    ].join('\n\n');
    const lexed = engine.lexer(source);
    assert.equal(lexed.map((token) => token.raw).join(''), source);
    assert.deepEqual(
      Array.from(lexed.filter((token) => token.type === 'mathBlock'), (token) => token.raw.trim()),
      ['$$E=mc^2$$', aligned.trim(), bracketBlock, '$$\nx+y$$', '\\[\nx-y\n\\]'],
    );
    assert.doesNotMatch(marked.parse(source), /data-ws-math/);

    const expectedInline = [
      '$x^2 + y^2 = z^2$', parenthetical, '$$x^2$$', '$$x+y$$', escapedCost,
      '\\(x +\ny\\)', '$$x +\ny$$',
    ];
    for (const mode of ['rendered', 'live', 'split']) {
      await openPreview(source, mode);
      assert.equal(preview.getState().mdMode, mode);
      assert.deepEqual(
        Array.from(stage.querySelectorAll('[data-ws-math="inline"]'), (el) => el.dataset.wsMathRaw),
        expectedInline,
        mode,
      );
      assert.equal(stage.querySelectorAll('.ws-md-math-inline > .katex').length, expectedInline.length, mode);
      assert.equal(stage.querySelectorAll('.ws-md-math-block > .katex-display').length, 5, mode);
      assert.equal(stage.querySelector('.ws-md-math-block[data-ws-math-delim="$$"]').dataset.wsMathRaw, '$$E=mc^2$$');
      assert.equal(stage.querySelector('td [data-ws-math]').dataset.wsMathDelim, '$$');
      assert.equal(stage.querySelector('td strong').textContent, 'intact');
      assert.equal(stage.querySelectorAll('.katex-error').length, 0, mode);
    }

    for (const input of [
      '$100 and $200', '$5/$10', '$100+$200', '($5-$10)', '$HOME',
      String.raw`\$x\$`, String.raw`\\(x\\)`, '$ x$', '$x $', '$ A\nB$', '$abc\ndef$',
      '$$$x$$$', '$$ $$', '\\( \\)', '\\(x\n \ny\\)', 'Inline $$x\n\ny$$ text',
      'Code \x60$x$\x60', 'Code \x60\\(x\\)\x60 and \x60$$x$$\x60', '$before \x60$x$\x60',
      '\x60\x60\x60latex\n$x$\n$$x$$\n\\[x\\]\n\x60\x60\x60', '    $$x$$', '$\\frac{a',
    ]) {
      assert.doesNotMatch(engine.parse(input), /data-ws-math/, input);
    }
    for (const [input, code] of [
      ['Before $$ \x60$$\x60 after', '$$'],
      ['Before \\( \x60\\)\x60 after', '\\)'],
    ]) {
      const html = engine.parse(input);
      assert.doesNotMatch(html, /data-ws-math/, input);
      const template = document.createElement('template');
      template.innerHTML = html;
      assert.equal(template.content.querySelector('code').textContent, code, input);
    }
    const lineAfterCurrency = engine.parse('$100 unclosed\nUse $x$ here.');
    assert.match(lineAfterCurrency, /\$100 unclosed\nUse <span[^>]*>\$x\$<\/span> here/);
    for (const input of [
      String.raw`$x\\$`, String.raw`Before \\(literal\\) and \(x\\\)y\)`, String.raw`\$$x$`,
    ]) {
      assert.equal(engine.parse(input).split('data-ws-math=').length - 1, 1, input);
    }
    assert.equal(engine.lexer(String.raw`$$x=\$$$`)[0].type, 'mathBlock');

    const mixedEol = '\uFEFF# Heading\r\n\r\n' + aligned.replaceAll('\n', '\r\n')
      + '\r\n\nParagraph with $E=mc^2$.\n\n' + bracketBlock + '  \r\n\r\nEnd\n';
    const saved = [];
    await openPreview(mixedEol, 'live', async ({ content }) => {
      saved.push(content);
      return { success: true };
    });
    stage.querySelector('.ws-md-live-rendered .ws-md-math-block').closest('.ws-md-live-rendered').click();
    const mathEditor = stage.querySelector('textarea.ws-md-block-editor.is-code');
    assert.equal(mathEditor.value, aligned);
    mathEditor.value = mathEditor.value.replace('a &= b', 'a &= c');
    mathEditor.dispatchEvent(new window.Event('input', { bubbles: true }));
    await preview.flushSave({ silent: true, keepEditing: true });
    assert.deepEqual(saved, [mixedEol.replace('a &= b', 'a &= c')], 'Live editing preserves every other source byte');
    toolbar.querySelectorAll('.ws-seg button')[3].click();
    assert.equal(preview.getState().mdMode, 'split');
    const splitEditor = stage.querySelector('textarea.ws-text-editor');
    splitEditor.value = splitEditor.value.replace('$E=mc^2$', '$F=ma$');
    splitEditor.dispatchEvent(new window.Event('input', { bubbles: true }));
    await new Promise((resolve) => window.setTimeout(resolve, 80));
    assert.ok(Array.from(stage.querySelectorAll(formula)).some((el) => el.dataset.wsMathRaw === '$F=ma$'));

    const untrusted = [
      String.raw`$\href{javascript:alert(1)}{x}$`,
      '$<img src=x onerror=alert(1)>$',
      String.raw`$$\htmlClass{x}{y}$$`,
      String.raw`$\frac{a$`,
      '<script>alert(1)</script>',
      '<img src="x" onerror="alert(1)"> <a href="javascript:alert(1)">link</a>',
    ];
    await openPreview(untrusted.join('\n\n'), 'split');
    assert.equal(stage.querySelectorAll(formula).length, 4);
    assert.equal(stage.querySelector('.katex-error').textContent, String.raw`\frac{a`);
    assert.equal(stage.querySelector('script, img, .x'), null);
    for (const el of stage.querySelectorAll('*')) {
      for (const { name, value } of el.attributes) {
        assert.doesNotMatch(name, /^on/i);
        if (['href', 'src', 'xlink:href'].includes(name)) assert.doesNotMatch(value, /^\s*javascript:/i);
      }
    }

    const inlineRaw = '$E=mc^2$';
    const blockRaw = '$$\na^2+b^2=c^2\n$$';
    const quoteSource = 'Before ' + inlineRaw + ' after.\n\n' + blockRaw + '\n\nLast paragraph.';
    await openPreview(quoteSource, 'split');
    const [inline, block] = stage.querySelectorAll(formula);
    const inlineGlyph = inline.querySelector('.katex-html .mord').firstChild;
    const blockGlyph = block.querySelector('.katex-html .mord').firstChild;
    const paragraph = inline.closest('p');
    const selection = window.getSelection();
    function quote(start, startOffset, end, endOffset) {
      const range = document.createRange();
      range.setStart(start, startOffset);
      range.setEnd(end, endOffset);
      selection.removeAllRanges();
      selection.addRange(range);
      const text = math.extractSelectionText(selection, stage);
      assert.equal(range.startContainer, start);
      assert.equal(range.endContainer, end);
      return text;
    }
    assert.equal(quote(inlineGlyph, 0, inlineGlyph, 1), inlineRaw);
    assert.equal(quote(blockGlyph, 0, blockGlyph, 1), blockRaw);
    assert.equal(quote(paragraph.firstChild, 0, inlineGlyph, 1), 'Before ' + inlineRaw);
    assert.equal(quote(inlineGlyph, 0, paragraph.lastChild, 6), inlineRaw + ' after');
    assert.equal(quote(paragraph.firstChild, 0, paragraph.firstChild, 6), 'Before');
    assert.equal(quote(paragraph.firstChild, 0, paragraph.firstChild, 0), '');
    assert.equal(quote(paragraph.firstChild, 0, stage.querySelector('p:last-of-type').firstChild, 4),
      'Before ' + inlineRaw + ' after.\n' + blockRaw + '\nLast');

    await openPreview('<span data-ws-math-raw="forged" data-ws-math-quote="0">visible</span> and ' + inlineRaw, 'rendered');
    const forged = stage.querySelector('[data-ws-math-raw="forged"]');
    const genuine = stage.querySelector('.ws-md-math-inline');
    const glyph = genuine.querySelector('.katex-html .mord').firstChild;
    genuine.dataset.wsMathRaw = 'overwritten';
    assert.equal(quote(forged.firstChild, 0, forged.firstChild, 7), 'visible');
    assert.equal(quote(glyph, 0, glyph, 1), inlineRaw);
    assert.equal(quote(forged.firstChild, 0, glyph, 1), 'visible and ' + inlineRaw);
    assert.equal(forged.getAttribute('data-ws-math-quote'), '0');
    assert.equal(genuine.hasAttribute('data-ws-math-quote-'), false);

    await openPreview('$\\rule{1em}{120em}$', 'rendered');
    assert.equal(stage.querySelector('.katex-html .katex-rule').style.borderTopWidth, '10em');

    const katex = window.katex;
    delete window.katex;
    await openPreview(quoteSource, 'rendered');
    assert.deepEqual(
      Array.from(stage.querySelectorAll('.is-math-fallback'), (el) => el.textContent),
      [inlineRaw, blockRaw],
    );
    const fallback = stage.querySelector('.is-math-fallback').firstChild;
    assert.equal(quote(fallback, 1, fallback, 2), inlineRaw);
    window.katex = katex;
    preview.destroy();
    assert.deepEqual(eventErrors, [], 'Preview event handlers must complete without exceptions');
    console.log('[markdown math] ALL PASSED (offline assets, 3 preview modes, lossless editing, security, fallback, selection)');
  } finally {
    dom.window.close();
  }
}
