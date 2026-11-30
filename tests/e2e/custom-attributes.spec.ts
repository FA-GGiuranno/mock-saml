import { expect, test } from '@playwright/test';
import { captureAcsPost, readAttributes, sp } from './helpers';

test('custom attributes added in the form are emitted in the signed response', async ({ page }) => {
  const acsPost = captureAcsPost(page);

  await page.goto('/saml/login');
  await page.getByPlaceholder('https://sso.eu.boxyhq.com/api/oauth/saml').fill(sp.acsUrl);
  await page.getByPlaceholder('https://saml.boxyhq.com').fill(sp.entityId);

  await page.getByRole('button', { name: 'Add attribute' }).click();
  await page.getByRole('button', { name: 'Add attribute' }).click();

  await page.getByLabel('Attribute 1 name', { exact: true }).fill('discarded');
  await page.getByLabel('Attribute 1 value').fill('gone');

  await page.getByLabel('Attribute 2 name', { exact: true }).fill('department');
  await page.getByLabel('Attribute 2 value').fill('engineering');
  await page.getByLabel('Attribute 2 name format').selectOption('custom');
  await page.getByLabel('Attribute 2 custom name format').fill('urn:example:fmt');

  await page.getByRole('button', { name: 'Remove' }).first().click();
  await expect(page.getByLabel('Attribute 2 name', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Sign In' }).click();
  const { samlResponse } = await acsPost;

  const attributes = readAttributes(samlResponse);
  expect(attributes.find((a) => a.name === 'discarded')).toBeUndefined();
  expect(attributes.find((a) => a.name === 'department')).toEqual({
    name: 'department',
    nameFormat: 'urn:example:fmt',
    values: ['engineering'],
  });
});

test('customAttributes query parameter prefills rows', async ({ page }) => {
  const param = encodeURIComponent(JSON.stringify([{ name: 'team', value: 'blue' }]));
  await page.goto(`/saml/login?customAttributes=${param}`);
  await expect(page.getByLabel('Attribute 1 name', { exact: true })).toHaveValue('team');
  await expect(page.getByLabel('Attribute 1 value')).toHaveValue('blue');
});

test('importing a pasted SAML response prefills the custom attributes', async ({ page }) => {
  const acsPost = captureAcsPost(page);
  const basic = 'urn:oasis:names:tc:SAML:2.0:attrname-format:basic';
  const pasted = `<saml:Audience>https://sp.test
<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">GE_93887</saml:NameID>
<saml:Attribute Name="CSESrAbi" NameFormat="${basic}"><saml:AttributeValue>03075</saml:AttributeValue></saml:Attribute>
<saml:Attribute Name="CSESrcoduff" NameFormat="${basic}"><saml:AttributeValue/></saml:Attribute>`;

  await page.goto('/saml/login');
  await page.getByPlaceholder('https://sso.eu.boxyhq.com/api/oauth/saml').fill(sp.acsUrl);
  await page.getByPlaceholder('https://saml.boxyhq.com').fill(sp.entityId);

  await page.getByText('Import from a SAML response').click();
  await page.getByLabel('SAML response to import').fill(pasted);
  await page.getByRole('button', { name: 'Import attributes' }).click();
  await expect(page.getByRole('status')).toHaveText('Imported 2 attribute(s). NameID: GE_93887');
  await expect(page.getByLabel('Attribute 1 name', { exact: true })).toHaveValue('CSESrAbi');

  await page.getByRole('button', { name: 'Sign In' }).click();
  const { samlResponse } = await acsPost;
  expect(samlResponse).toMatch(/<saml:NameID[^>]*nameid-format:unspecified[^>]*>GE_93887<\/saml:NameID>/);
  const attributes = readAttributes(samlResponse);
  expect(attributes.find((a) => a.name === 'CSESrAbi')).toEqual({
    name: 'CSESrAbi',
    nameFormat: basic,
    values: ['03075'],
  });
  expect(attributes.find((a) => a.name === 'CSESrcoduff')?.values).toEqual(['']);
});
