import { expect, type Locator, type Page } from '@playwright/test';

export function fileToolbar(page: Page) {
  return page.locator('file-viewer').first().getByRole('toolbar', { name: 'File viewer', exact: true }).first();
}

export async function expectPanelBoundary(panel: Locator, dark: boolean) {
  await expect(panel).toHaveCSS('border', `1px solid ${dark ? 'rgb(85, 85, 85)' : 'rgb(187, 187, 187)'}`);
  await expect(panel).toHaveCSS('border-radius', '6px');
  await expect(panel).not.toHaveCSS('box-shadow', 'none');
}

export async function expectPanelSpacing(panel: Locator, toolbar: Locator, offset = 0) {
  await expect.poll(async () => {
    const [bounds, chrome] = await Promise.all([panel.boundingBox(), toolbar.boundingBox()]);
    return Math.abs(bounds!.y - chrome!.y - chrome!.height - 8 - offset);
  }).toBeLessThan(1);
  await expect.poll(() => panel.evaluate(element =>
    element.ownerDocument.defaultView!.innerHeight - element.getBoundingClientRect().bottom,
  )).toBeGreaterThanOrEqual(7.5);
}

export async function expectFlushToolbar(page: Page, toolbar = fileToolbar(page)) {
  const [bounds, header, width] = await Promise.all([
    toolbar.boundingBox(),
    page.locator('viewer-page page-header').boundingBox(),
    page.evaluate(() => document.documentElement.clientWidth),
  ]);
  expect(bounds).not.toBeNull();
  expect(header).not.toBeNull();
  expect(bounds!.x).toBeCloseTo(0, 0);
  expect(bounds!.x + bounds!.width).toBeCloseTo(width, 0);
  expect(bounds!.y).toBeCloseTo(header!.y + header!.height, 0);
  await expect(toolbar).toHaveCSS('margin', '0px');
}

export async function openToolbarMenu(toolbar: Locator, name: 'Tools' | 'Actions') {
  const toggle = toolbar.getByRole('button', { name, exact: true });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
}

export async function leaveEditing(session: Locator) {
  const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
  await openToolbarMenu(toolbar, 'Actions');
  if (await toolbar.getByRole('button', { name: 'Edit', exact: true }).isVisible()) return;
  await toolbar.getByRole('button', { name: 'Exit', exact: true }).click();
  const dialog = session.getByRole('dialog', { name: 'Unsaved changes', exact: true });
  await expect.poll(async () => await dialog.isVisible()
    || await toolbar.getByRole('button', { name: 'Exit', exact: true }).count() === 0).toBe(true);
  if (await dialog.isVisible()) {
    await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });
  }
}

export async function commitEditing(session: Locator) {
  const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
  await openToolbarMenu(toolbar, 'Actions');
  await toolbar.getByRole('button', { name: 'Commit', exact: true }).click();
  await openToolbarMenu(toolbar, 'Actions');
  await expect(toolbar.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
}

export async function saveAs(session: Locator) {
  const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
  await openToolbarMenu(toolbar, 'Actions');
  if (await toolbar.getByRole('button', { name: 'Commit', exact: true }).isVisible()) await commitEditing(session);
  await toolbar.getByRole('button', { name: 'Save As', exact: true }).click();
}

export async function saveReadModeWithKeyboard(session: Locator) {
  const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
  await openToolbarMenu(toolbar, 'Actions');
  const edit = toolbar.getByRole('button', { name: 'Edit', exact: true });
  await expect(edit).toBeVisible();
  await edit.press('ControlOrMeta+s');
}

export async function enterEditing(session: Locator, mode?: 'source' | 'json' | 'notebook') {
  const toolbar = session.getByRole('toolbar', { name: 'File viewer', exact: true }).first();
  await expect(toolbar).toBeVisible({ timeout: 15000 });
  await openToolbarMenu(toolbar, 'Actions');
  const edit = toolbar.getByRole('button', { name: 'Edit', exact: true });
  if (await edit.isVisible()) await edit.click();
  await openToolbarMenu(toolbar, 'Actions');
  await expect(toolbar.getByRole('button', { name: 'Exit', exact: true })).toBeVisible({ timeout: 15000 });
  const modes = toolbar.getByRole('combobox', { name: 'Editing mode', exact: true });
  if (mode && await modes.count()) await modes.selectOption(mode);
}
