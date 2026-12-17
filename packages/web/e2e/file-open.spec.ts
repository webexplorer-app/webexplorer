import { test, expect, Page } from '@playwright/test';
import { expectFlushToolbar, expectPanelBoundary, expectPanelSpacing, fileToolbar, openToolbarMenu } from './editing-helpers';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFile } from 'node:fs/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const fixturesDir = path.join(__dirname, 'fixtures');

/**
 * Helper to open a file in the app by setting it on the file input inside the
 * file-picker shadow DOM, then triggering the change event.
 */
async function openFile(page: Page, fileName: string) {
  const filePath = path.join(fixturesDir, fileName);

  // The file input is inside: app-root > home-page > file-picker > input[type=file]
  // All use shadow DOM, so we use deep locators.
  const fileInput = page.locator('app-root')
    .locator('home-page')
    .locator('file-picker')
    .locator('input[type="file"]');

  await fileInput.setInputFiles(filePath);
}

/**
 * Helper to verify the app navigated to the viewer page and rendered a viewer.
 */
async function expectViewerLoaded(page: Page, viewerTag: string, timeout = 15000) {
  // After file selection, the app navigates to viewer-page which contains file-viewer
  const fileViewer = page.locator('app-root').locator('viewer-page').locator('file-viewer');
  await expect(fileViewer).toBeVisible({ timeout });

  // The specific viewer component should be rendered inside file-viewer's shadow DOM
  const viewer = fileViewer.locator(viewerTag);
  await expect(viewer).toBeVisible({ timeout });
}

test.describe('Unified component styling', () => {
  for (const [file, tag, content] of [
    ['test.svg', 'image-viewer'],
    ['test.md', 'markdown-viewer'],
    ['toolbar.rtf', 'rtf-viewer', String.raw`{\rtf1\ansi{\fonttbl{\f0 Times New Roman;}}\f0\fs24 Toolbar test.\par}`],
    ['test.dot', 'graphviz-viewer'],
    ['test.mermaid', 'mermaid-viewer'],
    ['test.geojson', 'geojson-viewer'],
    ['test.vg.json', 'vega-viewer'],
    ['test.tmj', 'tiledmap-viewer'],
    ['toolbar.drawio', 'drawio-viewer', '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>'],
    ['toolbar.excalidraw', 'excalidraw-viewer', '{"type":"excalidraw","elements":[]}'],
    ['toolbar.puml', 'plantuml-viewer', '@startuml\nAlice -> Bob: Toolbar test\n@enduml'],
  ]) {
    test(`${tag} shares preview/source mode selection and narrow layout`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      if (tag === 'plantuml-viewer') {
        await page.route('https://www.plantuml.com/**', route => route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>',
        }));
      }
      await page.goto('/');
      if (content) {
        await page.locator('file-picker input[type="file"]').setInputFiles({
          name: file,
          mimeType: 'text/plain',
          buffer: Buffer.from(content),
        });
      } else {
        await openFile(page, file);
      }
      await expectViewerLoaded(page, tag);
      const toolbar = fileToolbar(page);
      await expect(toolbar).toBeVisible({ timeout: 15000 });
      await expectFlushToolbar(page, toolbar);
      const view = toolbar.getByRole('group', { name: 'View', exact: true });
      const mode = view.getByRole('combobox', { name: 'View mode', exact: true });
      await expect(mode).toBeVisible({ timeout: 15000 });
      await expect(mode).toHaveValue(tag === 'markdown-viewer' ? 'source' : 'preview');
      await expect(mode.locator('option')).toHaveText(['Preview', 'Text']);
      await expect(view.getByRole('button', { name: /^(Preview|Text)$/ })).toHaveCount(0);
      await mode.selectOption('source');
      await expect(mode).toHaveValue('source');
      await expect(page.locator(`${tag} .source-container, ${tag} .source`)).toBeVisible();
      if (tag === 'tiledmap-viewer') {
        await openToolbarMenu(toolbar, 'Tools');
        await expect(toolbar.getByRole('button', { name: 'Zoom in', exact: true })).toBeDisabled();
      }
      await mode.focus();
      await mode.press('Home');
      await expect(mode).toBeFocused();
      await expect(mode).toHaveValue('preview');
      for (const button of await toolbar.locator('button:visible, select:visible').all()) {
        const bounds = await button.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
      }
    });
  }

  test('toolbar groups preserve filtering and native input keys', async ({ page }) => {
    await page.goto('/');
    await openFile(page, 'test.log');
    const toolbar = fileToolbar(page);
    const tools = toolbar.getByRole('group', { name: 'Tools', exact: true });
    const error = tools.getByRole('button', { name: 'ERROR (1)', exact: true });
    await expect(error).toHaveAttribute('aria-pressed', 'true');
    await error.click();
    await expect(error).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('log-viewer .log-row')).toHaveCount(3);
    const search = tools.getByRole('textbox', { name: 'Search logs...' });
    await search.fill('Application');
    await expect(page.locator('log-viewer .log-row')).toHaveCount(1);
    await search.press('Home');
    await search.press('ArrowRight');
    await search.press('x');
    await expect(search).toHaveValue('Axpplication');
  });

  test('toolbar grouping preserves tree search and graphviz engine selection', async ({ page }) => {
    await page.goto('/');
    await openFile(page, 'test.json');
    const tree = page.locator('tree-viewer');
    const toolbar = fileToolbar(page);
    await expect(toolbar.getByRole('group', { name: 'View', exact: true })).toBeVisible();
    await expect(toolbar.getByRole('group', { name: 'Tools', exact: true })).toBeVisible();
    await toolbar.getByRole('button', { name: 'Collapse All' }).click();
    await expect(tree.locator('.children')).toHaveCount(0);
    await toolbar.getByRole('button', { name: 'Expand All' }).click();
    await expect(tree.locator('.children')).toHaveCount(1);
    await toolbar.getByRole('textbox', { name: 'Search...' }).fill('description');
    await expect(tree.locator('.node-row.highlight')).toHaveCount(1);
    await expect(tree.locator('.node-row.highlight')).toContainText('description');

    await page.goto('/');
    await openFile(page, 'test.dot');
    const graph = fileToolbar(page);
    const engine = graph.getByRole('combobox', { name: 'Engine:' });
    await engine.selectOption('neato');
    await expect(engine).toHaveValue('neato');
    await engine.press('Home');
    await expect(engine).toHaveValue('dot');
    await expect(graph.getByRole('combobox', { name: 'View mode', exact: true })).toHaveValue('preview');
  });

  test('code display controls remain read-only and reversible', async ({ page }) => {
    await page.goto('/');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'toolbar.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from('const value={answer:42};'),
    });
    const viewer = page.locator('code-viewer');
    const toolbar = fileToolbar(page);
    await expect(toolbar.getByRole('button', { name: 'Prettify', exact: true })).toBeVisible({ timeout: 15000 });
    const view = toolbar.getByRole('group', { name: 'Tools', exact: true });
    const wrap = view.getByRole('button', { name: 'Word Wrap', exact: true });
    const prettify = view.getByRole('button', { name: 'Prettify', exact: true });
    await expect(prettify).toHaveAttribute('aria-pressed', 'true');
    await prettify.click();
    await expect(prettify).toHaveAttribute('aria-pressed', 'false');
    await expect(viewer.locator('.cm-content')).toHaveText('const value={answer:42};');
    await prettify.click();
    await expect(prettify).toHaveAttribute('aria-pressed', 'true');
    await expect(viewer.locator('.cm-content')).toContainText('answer: 42');
    const pressed = await wrap.getAttribute('aria-pressed');
    await wrap.click();
    await expect(wrap).toHaveAttribute('aria-pressed', pressed === 'true' ? 'false' : 'true');
    await expect(viewer.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
    await expect(viewer.getByRole('group', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect.poll(() => viewer.evaluate(async element => {
      const file = (element as HTMLElement & { file: File }).file;
      return file.text();
    })).toBe('const value={answer:42};');
  });

  test('toolbar keyboard navigation skips disabled buttons and preserves native activation', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(async () => {
      const toolbarModule = '/src/components/viewer-toolbar.ts';
      const baseModule = '/src/components/styled-element.ts';
      const { viewerToolbar, toolbarButton } = await import(toolbarModule);
      const { StyledLitElement } = await import(baseModule);
      customElements.define('toolbar-test', class extends StyledLitElement {
        render() {
          return viewerToolbar({
            navigation: toolbarButton('Previous', () => {}, { disabled: true }),
            view: toolbarButton('Preview', () => {}),
            tools: toolbarButton('Reset', () => {}, { disabled: true }),
            actions: toolbarButton('Edit', () => { this.dataset.activated = 'true'; }),
          });
        }
      });
      document.addEventListener('keydown', event => {
        if (event.key === ' ') document.body.dataset.shortcut = 'triggered';
      });
      document.body.append(document.createElement('toolbar-test'));
    });
    const toolbar = page.locator('toolbar-test').getByRole('toolbar');
    const preview = toolbar.getByRole('button', { name: 'Preview', exact: true });
    const edit = toolbar.getByRole('group', { name: 'Actions', exact: true }).getByRole('button', { name: 'Edit', exact: true });
    await preview.focus();
    await preview.press('ArrowRight');
    await expect(edit).toBeFocused();
    await edit.press('ArrowRight');
    await expect(preview).toBeFocused();
    await preview.press('End');
    await expect(edit).toBeFocused();
    await edit.press('Space');
    await expect(page.locator('toolbar-test')).toHaveAttribute('data-activated', 'true');
    await expect(page.locator('body')).not.toHaveAttribute('data-shortcut');
    await edit.press('Home');
    await expect(preview).toBeFocused();
  });

  for (const dark of [false, true]) {
    test(`shares toolbar and control styles in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
      const appearances = [];

      for (const [file, tag, toolbarSelector] of [
        ['test.svg', 'image-viewer', '.toolbar'],
        ['test.js', 'code-viewer', '.toolbar'],
        ['test.pdf', 'pdf-viewer', '.pdf__toolbar'],
      ]) {
        await page.goto('/');
        await openFile(page, file);
        await expectViewerLoaded(page, tag);
        const toolbar = page.locator('file-viewer').first().locator(toolbarSelector);
        const button = toolbar.locator('button:not(.pdf__toolbar__menu__toggle):not(.ui-toolbar-menu-toggle):visible, select:visible').first();
        await expect(button).toBeVisible();
        await expect(button).toHaveCSS('min-height', '36px');
        await expect(button).toHaveCSS('border-radius', '6px');
        if (tag === 'image-viewer') {
          await toolbar.getByRole('combobox', { name: 'View mode', exact: true }).selectOption('source');
          await expect(page.locator('image-viewer .source-container')).toHaveCSS(
            'background-color', dark ? 'rgb(26, 26, 26)' : 'rgb(250, 250, 250)',
          );
        }
        appearances.push(await toolbar.evaluate(element => {
          const style = getComputedStyle(element);
          const buttonStyle = getComputedStyle(element.querySelector('button:not(.pdf__toolbar__menu__toggle), select')!);
          return {
            background: style.backgroundColor,
            color: style.color,
            padding: style.padding,
            gap: style.gap,
            font: buttonStyle.fontFamily,
            fontSize: buttonStyle.fontSize,
          };
        }));
      }

      expect(appearances[1]).toEqual(appearances[0]);
      expect(appearances[2]).toEqual(appearances[0]);
      expect(appearances[0].background).toBe(dark ? 'rgb(30, 30, 30)' : 'rgb(245, 245, 245)');
      expect(appearances[0].color).toBe(dark ? 'rgb(224, 224, 224)' : 'rgb(51, 51, 51)');
    });
  }

  test('dialogs and panels react to a custom palette without remounting', async ({ page }) => {
    await page.goto('/');
    const credits = page.locator('credits-dialog');
    await credits.evaluate(element => Object.assign(element, { open: true }));
    await expect(credits.locator('.dialog')).toBeVisible();

    await page.evaluate(() => {
      document.body.style.setProperty('--background', '#102030');
      document.body.style.setProperty('--background-alt', '#203040');
      document.body.style.setProperty('--surface', '#304050');
      document.body.style.setProperty('--text', '#f0f1f2');
      document.body.style.setProperty('--border', '#506070');
    });
    await expect(credits.locator('.dialog')).toHaveCSS('background-color', 'rgb(16, 32, 48)');
    await expect(credits.locator('.dialog-header')).toHaveCSS('background-color', 'rgb(48, 64, 80)');
    await expect(credits.locator('.dialog-title')).toHaveCSS('color', 'rgb(240, 241, 242)');
    await expect(credits.locator('.dialog')).toHaveCSS('border-top-color', 'rgb(80, 96, 112)');
    await credits.locator('.close-btn').click();

    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'style.ini',
      mimeType: 'text/plain',
      buffer: Buffer.from('[general]\nname=example\n[display]\nmode=auto\n'),
    });
    await expectViewerLoaded(page, 'config-viewer');
    await expect(page.locator('config-viewer .sidebar')).toHaveCSS('background-color', 'rgb(32, 48, 64)');
    await expect(page.locator('config-viewer .sidebar-header')).toHaveCSS('background-color', 'rgb(48, 64, 80)');
    await expect(page.locator('config-viewer .sidebar-header')).toHaveCSS('color', 'rgb(240, 241, 242)');
  });

  test('controls wrap on narrow screens and expose keyboard focus', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await openFile(page, 'test.js');
    await expectViewerLoaded(page, 'code-viewer');
    const buttons = fileToolbar(page).getByRole('button');
    const button = buttons.first();
    await button.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(button).toBeFocused();
    await expect(button).toHaveCSS('outline-style', 'solid');
    await expect(button).toHaveCSS('outline-width', '2px');

    for (const item of await buttons.all()) {
      const bounds = await item.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(375);
    }
    await expect(page.locator('page-toolbar .toolbar')).toHaveCSS('display', 'grid');
  });

  test('disabled navigation remains disabled with shared control styles', async ({ page }) => {
    await page.goto('/');
    await openFile(page, 'test.epub');
    await expectViewerLoaded(page, 'epub-viewer');
    await expectFlushToolbar(page);
    const previous = page.locator('epub-viewer .epub-controls button').first();
    await expect(previous).toBeDisabled();
    await expect(previous).toHaveCSS('opacity', '0.5');
    await expect(previous).toHaveCSS('min-height', '36px');
  });

  for (const dark of [false, true]) {
    test(`Markdown preview uses a non-modal side panel in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
      await page.goto('/');
      await page.locator('file-picker input[type="file"]').setInputFiles({
        name: 'style.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# Example\n\n<button>Document button</button>\n'),
      });
      await expectViewerLoaded(page, 'markdown-viewer');
      const toolbar = fileToolbar(page);
      const toggle = toolbar.getByRole('button', { name: 'Preview panel', exact: true });
      const panel = page.locator('markdown-viewer').getByRole('complementary', { name: 'Preview', exact: true });
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 812 });
        await openToolbarMenu(toolbar, 'Tools');
        await toggle.click();
        await expect(panel).toBeVisible();
        await expectPanelBoundary(panel, dark);
        await expectPanelSpacing(panel, toolbar);
        await openToolbarMenu(toolbar, 'Tools');
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        if (width === 375) await page.keyboard.press('Escape');
        await expect(panel).toHaveCSS('background-color', dark ? 'rgb(26, 26, 26)' : 'rgb(250, 250, 250)');
        await expect(panel.locator('.ui-viewer-panel-header')).toHaveCSS('background-color', dark ? 'rgb(30, 30, 30)' : 'rgb(245, 245, 245)');
        await expect(panel.locator('.markdown-container button')).toHaveCSS('min-height', '0px');
        await expect(panel.locator('.markdown-container button')).toHaveText('Document button');
        await expect(page.locator('markdown-viewer .source-container')).toBeVisible();
        const paneBounds = await panel.boundingBox();
        const sourceBounds = await page.locator('markdown-viewer .ui-viewer-content').boundingBox();
        expect(paneBounds!.x).toBeGreaterThan(sourceBounds!.x);
        expect(paneBounds!.x + paneBounds!.width).toBeLessThan(sourceBounds!.x + sourceBounds!.width);
        expect(sourceBounds!.width).toBe(width);
        expect(sourceBounds!.width).toBeGreaterThan(0);
        expect(sourceBounds!.x + sourceBounds!.width).toBeLessThanOrEqual(width);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('file-viewer').first().getByRole('toolbar')).toHaveCount(1);
        await panel.getByRole('button', { name: 'Close panel', exact: true }).click();
        await expect(panel).toHaveCount(0);
        await expect(width === 375 ? toolbar.getByRole('button', { name: 'Tools', exact: true }) : toggle).toBeFocused();
        await openToolbarMenu(toolbar, 'Tools');
        await toggle.click();
        await openToolbarMenu(toolbar, 'Tools');
        await toggle.click();
        await expect(panel).toHaveCount(0);
        await openToolbarMenu(toolbar, 'Tools');
        await toggle.click();
        await panel.getByRole('button', { name: 'Close panel', exact: true }).focus();
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
        await openToolbarMenu(toolbar, 'Tools');
        await toggle.click();
        const modes = toolbar.getByRole('combobox', { name: 'View mode', exact: true });
        await modes.selectOption('preview');
        await expect(panel).toHaveCount(0);
        await expect(toggle).toHaveCount(0);
        await expect(page.locator('markdown-viewer .ui-viewer-content')).toContainText('Example');
        await modes.selectOption('source');
      }
    });
  }
});

test.describe('File Opening - Documents', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens PDF file', async ({ page }) => {
    await openFile(page, 'test.pdf');
    await expectViewerLoaded(page, 'pdf-viewer');
  });

  for (const dark of [false, true]) {
    test(`PDF read/edit actions and editing panels follow the native pattern in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
      await page.reload();
      await openFile(page, 'test.pdf');
      const toolbar = page.locator('pdf-viewer pdf-toolbar');
      await expect(page.locator('pdf-viewer pdf-pages canvas').first()).toBeVisible({ timeout: 15000 });
      const panel = page.locator('pdf-viewer pdf-editor .pdf__editor__panel');
      await expect(panel).toBeHidden();
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 812 });
        await expect(toolbar.locator('.pdf__toolbar__item__group--center').getByRole('combobox')).toBeVisible();
        await expectFlushToolbar(page, toolbar);
        const actions = toolbar.getByRole('button', { name: 'Actions', exact: true });
        const tools = toolbar.getByRole('button', { name: 'Tools', exact: true });
        await openToolbarMenu(toolbar, 'Actions');
        await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
        await openToolbarMenu(toolbar, 'Actions');
        await expect(toolbar.getByRole('button', { name: 'Commit', exact: true })).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Save As', exact: true })).toHaveCount(0);
        await expect(toolbar.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0);
        await expect(panel).toBeVisible();
        await expectPanelBoundary(page.locator('pdf-viewer pdf-editor'), dark);
        await expectPanelSpacing(page.locator('pdf-viewer pdf-editor'), toolbar);
        const main = page.locator('pdf-viewer .pdf-main');
        const editorBounds = await page.locator('pdf-viewer pdf-editor').boundingBox();
        const mainBounds = await main.boundingBox();
        expect(editorBounds!.x).toBeGreaterThan(mainBounds!.x);
        expect(editorBounds!.x + editorBounds!.width).toBeLessThan(mainBounds!.x + mainBounds!.width);
        expect(mainBounds!.width).toBeGreaterThan(0);
        await expect(page.locator('pdf-viewer .pdf-sidebar')).toBeHidden();
        await openToolbarMenu(toolbar, 'Tools');
        await toolbar.getByRole('button', { name: 'Annotation', exact: true }).click();
        await expect(panel.getByRole('button', { name: 'Pencil', exact: true })).toBeVisible();
        await expect(panel.getByRole('button', { name: 'Pencil', exact: true })).toHaveCSS('min-height', '36px');
        await openToolbarMenu(toolbar, 'Tools');
        await toolbar.getByRole('button', { name: 'Fill Form', exact: true }).click();
        await expect(panel.getByRole('heading', { name: 'Fill Form', exact: true })).toBeVisible();
        for (const [button, heading] of [['Extract', 'Extract'], ['Add Stamp', 'Stamps']]) {
          await openToolbarMenu(toolbar, 'Tools');
          await toolbar.getByRole('button', { name: button, exact: true }).click();
          await expect(panel.getByRole('heading', { name: heading, exact: true })).toBeVisible();
          await openToolbarMenu(toolbar, 'Tools');
          await expect(toolbar.getByRole('button', { name: button, exact: true })).toHaveAttribute('aria-pressed', 'true');
          await expect(main).toBeVisible();
        }
        await openToolbarMenu(toolbar, 'Actions');
        await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
        await expect(panel).toBeHidden();
        await openToolbarMenu(toolbar, 'Actions');
        await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Save As', exact: true })).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Print', exact: true })).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toHaveCount(0);
        if (width === 375) {
          await page.keyboard.press('Escape');
          await expect(actions).toBeFocused();
          await expect(tools).toBeVisible();
        }
      }
      await openToolbarMenu(toolbar, 'Actions');
      await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
      await openToolbarMenu(toolbar, 'Tools');
      await toolbar.getByRole('button', { name: 'Annotation', exact: true }).click();
      await panel.getByRole('button', { name: 'Pencil', exact: true }).click();
      const canvas = await page.locator('pdf-viewer pdf-pages canvas').first().boundingBox();
      const x = Math.min(canvas!.x + canvas!.width * 0.75, page.viewportSize()!.width - 60);
      const y = canvas!.y + canvas!.height / 4;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y + 30, { steps: 5 });
      await page.mouse.up();
      await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
      expect(await page.locator('pdf-viewer .pdf-main').evaluate(element => {
        const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, composed: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      })).toBe(true);
      await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
      await expect(panel.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
      await page.locator('pdf-viewer .pdf-main').evaluate(element => element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, composed: true, cancelable: true }),
      ));
      await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
      await openToolbarMenu(toolbar, 'Actions');
      await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
      const warning = toolbar.getByRole('dialog');
      await expect(warning).toBeVisible();
      await expect(warning.locator('.pdf__toolbar__warning__content')).toHaveCSS('background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)');
      await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(warning).toBeHidden();
      await expect(toolbar.getByRole('button', { name: 'Actions', exact: true })).toBeFocused();
      await openToolbarMenu(toolbar, 'Actions');
      await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
      await warning.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(warning).toBeHidden();
      await expect(panel).toBeHidden();
      await openToolbarMenu(toolbar, 'Actions');
      await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
      await openToolbarMenu(toolbar, 'Tools');
      await toolbar.getByRole('button', { name: 'Annotation', exact: true }).click();
      await panel.getByRole('button', { name: 'Pencil', exact: true }).click();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y + 30, { steps: 5 });
      await page.mouse.up();
      await openToolbarMenu(toolbar, 'Actions');
      await toolbar.getByRole('button', { name: 'Commit', exact: true }).click();
      await expect(panel).toBeHidden({ timeout: 15000 });
      await openToolbarMenu(toolbar, 'Actions');
      const download = page.waitForEvent('download');
      await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
      await expect(page.locator('pdf-viewer pdf-downloader .pdf__downloader__content')).toHaveCSS(
        'background-color', dark ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)',
      );
      await page.locator('pdf-viewer pdf-downloader').getByRole('link', { name: 'Download', exact: true }).click();
      const bytes = await readFile((await (await download).path())!);
      expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
      const original = await readFile(path.join(fixturesDir, 'test.pdf'));
      expect(bytes).not.toEqual(original);
      expect(await page.locator('pdf-viewer').evaluate(async element => Array.from(new Uint8Array(
        await (element as HTMLElement & { file: File }).file.arrayBuffer(),
      )))).toEqual(Array.from(original));
    });

    test(`PDF toolbar side groups switch between buttons and menus in ${dark ? 'dark' : 'light'} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
      await page.reload();
      await openFile(page, 'test.pdf');
      await expectViewerLoaded(page, 'pdf-viewer');
      const toolbar = page.locator('pdf-viewer pdf-toolbar');
      const tools = toolbar.getByRole('button', { name: 'Tools', exact: true });
      const actions = toolbar.getByRole('button', { name: 'Actions', exact: true });
      const left = toolbar.locator('.pdf__toolbar__item__group--left');
      const right = toolbar.locator('.pdf__toolbar__item__group--right');

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(tools).toBeHidden();
      await expect(actions).toBeHidden();
      await expect(left).toBeVisible();
      await expect(right).toBeVisible();
      await expect(left).toHaveCSS('flex-direction', 'row');
      await expect(right).toHaveCSS('flex-direction', 'row');

      for (const width of [640, 375]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(tools).toBeVisible();
        await expect(actions).toBeVisible();
        await expect(left).toBeHidden();
        await expect(right).toBeHidden();

        await tools.click();
        await expect(tools).toHaveAttribute('aria-expanded', 'true');
        await expect(left).toBeVisible();
        await expect(right).toBeHidden();
        await expect(left).toHaveCSS('flex-direction', 'column');
        await expect(left).toHaveCSS('background-color', dark ? 'rgb(30, 30, 30)' : 'rgb(245, 245, 245)');
        const bounds = await left.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);

        await page.keyboard.press('Escape');
        await expect(left).toBeHidden();
        await expect(tools).toBeFocused();
        await actions.click();
        await expect(right).toBeVisible();
        await expect(left).toBeHidden();
        await expect(right).toHaveCSS('background-color', dark ? 'rgb(30, 30, 30)' : 'rgb(245, 245, 245)');
        await page.keyboard.press('Escape');
        await expect(right).toBeHidden();
      }

      await tools.click();
      await toolbar.getByRole('button', { name: 'Thumbnails', exact: true }).click();
      await expect(page.locator('pdf-viewer .pdf-sidebar')).toBeVisible();
      await expect(tools).toHaveAttribute('aria-expanded', 'false');
      await expect(left).toBeHidden();
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(tools).toBeHidden();
      await expect(actions).toBeHidden();
      await expect(left).toBeVisible();
      await expect(right).toBeVisible();
    });
  }

  test('PDF pages fill the viewport below the header after resizing', async ({ page }) => {
    await openFile(page, 'test.pdf');
    await expectViewerLoaded(page, 'pdf-viewer');
    const pages = page.locator('pdf-viewer pdf-pages');
    await expect(pages.locator('canvas').first()).toBeVisible();

    for (const viewport of [{ width: 1280, height: 720 }, { width: 640, height: 900 }]) {
      await page.setViewportSize(viewport);
      await expect.poll(async () => {
        const bounds = await pages.boundingBox();
        return bounds ? Math.abs(bounds.y + bounds.height - viewport.height) : Infinity;
      }).toBeLessThanOrEqual(1);
      const bounds = await pages.boundingBox();
      const header = await page.locator('page-header').boundingBox();
      const toolbar = await page.locator('pdf-toolbar').boundingBox();
      expect(bounds!.x).toBe(0);
      expect(bounds!.width).toBe(viewport.width);
      expect(bounds!.y).toBeCloseTo(header!.height + toolbar!.height, 0);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height);
    }
  });

  test('PDF sidebar floats without resizing pages when tools are toggled', async ({ page }) => {
    await openFile(page, 'test.pdf');
    await expectViewerLoaded(page, 'pdf-viewer');
    const viewer = page.locator('pdf-viewer');
    const sidebar = viewer.locator('.pdf-sidebar');
    const toolbar = viewer.locator('pdf-toolbar');
    const main = viewer.locator('.pdf-main');
    await expect(sidebar).toBeHidden();
    const fullWidth = (await main.boundingBox())!.width;

    await toolbar.getByRole('button', { name: 'Thumbnails', exact: true }).click();
    await expect(sidebar).toBeVisible();
    await expectPanelBoundary(sidebar, false);
    await expectPanelSpacing(sidebar, toolbar);
    await expect(viewer.locator('pdf-thumbnails .pdf__thumbnails__panel')).toBeVisible();
    expect((await main.boundingBox())!.width).toBe(fullWidth);

    const bookmarks = toolbar.getByRole('button', { name: 'Bookmarks', exact: true });
    await bookmarks.click();
    await expect(sidebar).toBeVisible();
    expect((await main.boundingBox())!.width).toBe(fullWidth);
    await expect(viewer.locator('pdf-thumbnails .pdf__thumbnails__panel')).toBeHidden();
    await expect(viewer.locator('pdf-bookmarks .pdf__bookmarks__panel')).toBeVisible();

    await bookmarks.click();
    await expect(sidebar).toBeHidden();
    expect((await main.boundingBox())!.width).toBe(fullWidth);
    for (const [button, tag] of [
      ['Metadata', 'pdf-metadata'], ['Attachments', 'pdf-attachments'],
      ['Signatures', 'pdf-signatures'], ['Search', 'pdf-search'],
    ]) {
      const toggle = toolbar.getByRole('button', { name: button, exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator(`${tag} div[class*="__panel"]`)).toBeVisible();
      await expect(sidebar.locator(`${tag} div[class*="__panel"]`)).toHaveCSS('background-color', 'rgb(250, 250, 250)');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(viewer.locator('pdf-downloader .pdf__downloader__dialog')).toBeHidden();
      await expect(viewer.locator('pdf-printer .pdf__printer__dialog')).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(sidebar).toBeHidden();
      expect((await main.boundingBox())!.width).toBe(fullWidth);
    }

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await openFile(page, 'test.js');
    await expectViewerLoaded(page, 'code-viewer');
    await expect(page.locator('file-viewer')).not.toHaveAttribute('fill-viewport');
    await expect(page.locator('page-content .page-content')).toHaveCSS('padding-top', '0px');
    await expectFlushToolbar(page);
  });

  test('opens DOCX file', async ({ page }) => {
    await openFile(page, 'test.docx');
    await expectViewerLoaded(page, 'word-viewer');
  });

  test('opens XLSX file', async ({ page }) => {
    await openFile(page, 'test.xlsx');
    await expectViewerLoaded(page, 'excel-viewer');
  });

  test('opens RTF file', async ({ page }) => {
    await openFile(page, 'test.rtf');
    await expectViewerLoaded(page, 'rtf-viewer');
  });
});

test.describe('File Opening - Ebooks', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens EPUB file', async ({ page }) => {
    await openFile(page, 'test.epub');
    await expectViewerLoaded(page, 'epub-viewer');
  });
});

test.describe('File Opening - Media', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens PNG image', async ({ page }) => {
    await openFile(page, 'test.png');
    await expectViewerLoaded(page, 'image-viewer');
  });

  test('opens SVG image', async ({ page }) => {
    await openFile(page, 'test.svg');
    await expectViewerLoaded(page, 'image-viewer');
  });

  test('opens WAV audio', async ({ page }) => {
    await openFile(page, 'test.wav');
    await expectViewerLoaded(page, 'audio-viewer');
  });

  test('opens MP4 video', async ({ page }) => {
    await openFile(page, 'test.mp4');
    await expectViewerLoaded(page, 'video-viewer');
  });
});

test.describe('File Opening - Archives', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens ZIP archive', async ({ page }) => {
    await openFile(page, 'test.zip');
    await expectViewerLoaded(page, 'archive-viewer');
  });

  test('opens gzip file', async ({ page }) => {
    await openFile(page, 'test.gz');
    await expectViewerLoaded(page, 'archive-viewer');
  });
});

test.describe('File Opening - Code', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens JavaScript file', async ({ page }) => {
    await openFile(page, 'test.js');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens TypeScript/CSS file', async ({ page }) => {
    await openFile(page, 'test.css');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens HTML file', async ({ page }) => {
    await openFile(page, 'test.html');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens Python file', async ({ page }) => {
    await openFile(page, 'test.py');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens Rust file', async ({ page }) => {
    await openFile(page, 'test.rs');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens Go file', async ({ page }) => {
    await openFile(page, 'test.go');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens Java file', async ({ page }) => {
    await openFile(page, 'test.java');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens C file', async ({ page }) => {
    await openFile(page, 'test.c');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens PHP file', async ({ page }) => {
    await openFile(page, 'test.php');
    await expectViewerLoaded(page, 'code-viewer');
  });

  test('opens JSON file', async ({ page }) => {
    await openFile(page, 'test.json');
    await expectViewerLoaded(page, 'tree-viewer');
  });

  test('opens XML file', async ({ page }) => {
    await openFile(page, 'test.xml');
    await expectViewerLoaded(page, 'tree-viewer');
  });

  test('preserves XML attributes, comments, CDATA and text in the shared tree', async ({ page }) => {
    await page.waitForLoadState('networkidle');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'tree.xml', mimeType: 'application/xml',
      buffer: Buffer.from('<root owner="Writer"><!--Literal comment--><item><![CDATA[<raw>]]>Plain text</item></root>'),
    });
    const tree = page.locator('tree-viewer');
    await fileToolbar(page).getByRole('button', { name: 'Expand All', exact: true }).click();
    await expect(tree.locator('.tag-name')).toHaveText(['<root>', '<item>']);
    await expect(tree.locator('.attr-name')).toHaveText('owner');
    await expect(tree.locator('.attr-value')).toHaveText('"Writer"');
    await expect(tree.locator('.comment')).toHaveText('<!-- Literal comment -->');
    await expect(tree.locator('.cdata')).toHaveText('<![CDATA[<raw>]]>');
    await expect(tree.locator('.text-content')).toHaveText('Plain text');
  });

  test('opens YAML file', async ({ page }) => {
    await openFile(page, 'test.yaml');
    await expectViewerLoaded(page, 'default-viewer');
  });

  test('opens SQL file', async ({ page }) => {
    await openFile(page, 'test.sql');
    await expectViewerLoaded(page, 'code-viewer');
  });
});

test.describe('JSON repair', () => {
  const cases = [
    { name: 'capture.har', content: '{"log":{"version":"1.2","entries":[],},}', viewer: 'tree-viewer', expected: 'log' },
    { name: 'capture.har', content: '{"log":{"entries":[{"response":{"content":{"text":"line one\nline two"}}}]}}', viewer: 'tree-viewer', expected: 'log' },
    { name: 'data.json', content: "{/* comment */message: 'Recovered', count: 2", viewer: 'tree-viewer', expected: 'Recovered' },
    { name: 'analysis.ipynb', content: '{"nbformat":4,"nbformat_minor":5,"cells":[],}', viewer: 'notebook-viewer', expected: 'nbformat 4.5' },
    { name: 'drawing.excalidraw', content: '{"elements":[],}', viewer: 'excalidraw-viewer', expected: '0 element(s)' },
    { name: 'chart.vl.json', content: '{"mark":"point","data":{"values":[],},}', viewer: 'vega-viewer', expected: 'Vega-Lite' },
    { name: 'map.geojson', content: '{"type":"FeatureCollection","features":[],}', viewer: 'geojson-viewer', expected: '0 feature(s)' },
  ];

  for (const [index, fixture] of cases.entries()) {
    test(`repairs ${fixture.name} on request (${index})`, async ({ page }) => {
      await page.goto('/');
      await page.locator('file-picker input[type="file"]').setInputFiles({
        name: fixture.name,
        mimeType: 'application/json',
        buffer: Buffer.from(fixture.content),
      });
      const viewer = page.locator(fixture.viewer);
      const repair = viewer.getByRole('button', { name: 'Repair JSON', exact: true });
      await expect(repair).toBeVisible();
      await expect(viewer.getByRole('status')).toContainText('original file will not be modified');
      await repair.click();
      await expect(viewer.getByRole('status')).toContainText('Showing repaired JSON');
      await expect(repair).toHaveCount(0);
      await expect(viewer.locator('.error')).toHaveCount(0);
      await expect(page.locator('file-viewer').first()).toContainText(fixture.expected);
      expect(await viewer.evaluate(async element => {
        return (element as HTMLElement & { file: File }).file.text();
      })).toBe(fixture.content);
      if (index === 0) {
        await viewer.evaluate(element => {
          (element as HTMLElement & { file: File }).file = new File(['{"next":true}'], 'next.json', { type: 'application/json' });
        });
        await expect(viewer).toContainText('next');
        await expect(viewer.getByRole('status')).toHaveCount(0);
      }
    });
  }

  test('keeps unrecoverable JSON errors visible', async ({ page }) => {
    await page.goto('/');
    await page.locator('file-picker input[type="file"]').setInputFiles({
      name: 'broken.har',
      mimeType: 'application/json',
      buffer: Buffer.from('{"log":1:2}'),
    });
    const viewer = page.locator('tree-viewer');
    await viewer.getByRole('button', { name: 'Repair JSON', exact: true }).click();
    await expect(viewer.locator('.error')).toBeVisible();
    await expect(viewer.getByRole('status')).toHaveCount(0);
    await expect(viewer.locator('.container')).toHaveCount(0);
  });

  test('does not offer repair for valid JSON or invalid XML', async ({ page }) => {
    await page.goto('/');
    await openFile(page, 'test.json');
    const viewer = page.locator('tree-viewer');
    await expect(viewer.locator('.container')).toBeVisible();
    await expect(viewer.getByRole('status')).toHaveCount(0);
    await viewer.evaluate(element => {
      (element as HTMLElement & { file: File }).file = new File(['<root>'], 'broken.xml', { type: 'application/xml' });
    });
    await expect(viewer.locator('.error')).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Repair JSON', exact: true })).toHaveCount(0);
  });
});

test.describe('File Opening - Data', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens CSV file', async ({ page }) => {
    await openFile(page, 'test.csv');
    await expectViewerLoaded(page, 'excel-viewer');
  });

  test('opens torrent file', async ({ page }) => {
    await openFile(page, 'test.torrent');
    await expectViewerLoaded(page, 'torrent-viewer');
  });

  test('renders Guitar Pro tab file', async ({ page }) => {
    await openFile(page, 'test.gp5');
    await expectViewerLoaded(page, 'tab-viewer');

    const tabViewer = page.locator('app-root')
      .locator('viewer-page')
      .locator('file-viewer')
      .locator('tab-viewer');
    await expect(tabViewer.locator('.at-surface svg').first()).toBeVisible({ timeout: 30000 });
    await expect(tabViewer.locator('.error')).toHaveCount(0);
  });

  test('opens GeoJSON file', async ({ page }) => {
    await openFile(page, 'test.geojson');
    await expectViewerLoaded(page, 'geojson-viewer');
  });

  test('opens Tiled map file', async ({ page }) => {
    await openFile(page, 'test.tmj');
    await expectViewerLoaded(page, 'tiledmap-viewer');
  });

  test('opens Tiled XML map file', async ({ page }) => {
    await openFile(page, 'test.tmx');
    await expectViewerLoaded(page, 'tiledmap-viewer');
  });

  test('opens SQLite database file', async ({ page }) => {
    await openFile(page, 'test.db');
    await expectViewerLoaded(page, 'sqlite-viewer');
    const viewer = page.locator('sqlite-viewer');
    await expect(viewer.locator('table')).toBeVisible();
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      const content = (await viewer.locator('.data-view').boundingBox())!;
      const panel = (await viewer.locator('.table-list').boundingBox())!;
      expect(content.width).toBe(width);
      expect(panel.x).toBeGreaterThan(content.x);
      expect(panel.x + panel.width).toBeLessThan(content.x + content.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
});

test.describe('File Opening - Diagrams', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens Mermaid file', async ({ page }) => {
    await openFile(page, 'test.mermaid');
    await expectViewerLoaded(page, 'mermaid-viewer');
  });

  test('opens Graphviz DOT file', async ({ page }) => {
    await openFile(page, 'test.dot');
    await expectViewerLoaded(page, 'graphviz-viewer');
  });

  test('opens Vega-Lite file', async ({ page }) => {
    await openFile(page, 'test.vg.json');
    await expectViewerLoaded(page, 'vega-viewer');
  });
});

test.describe('File Opening - Other Formats', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('opens Markdown file', async ({ page }) => {
    await openFile(page, 'test.md');
    await expectViewerLoaded(page, 'markdown-viewer');
  });

  test('opens iCalendar file', async ({ page }) => {
    await openFile(page, 'test.ics');
    await expectViewerLoaded(page, 'ical-viewer');
  });

  test('opens subtitle SRT file', async ({ page }) => {
    await openFile(page, 'test.srt');
    await expectViewerLoaded(page, 'subtitle-viewer');
  });

  test('opens diff/patch file', async ({ page }) => {
    await openFile(page, 'test.diff');
    await expectViewerLoaded(page, 'diff-viewer');
  });

  test('opens log file', async ({ page }) => {
    await openFile(page, 'test.log');
    await expectViewerLoaded(page, 'log-viewer');
  });

  test('opens INI config file', async ({ page }) => {
    await openFile(page, 'test.ini');
    await expectViewerLoaded(page, 'config-viewer');
  });

  test('opens plain text file', async ({ page }) => {
    await openFile(page, 'test.txt');
    await expectViewerLoaded(page, 'code-viewer');
  });
});
