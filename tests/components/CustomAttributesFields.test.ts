import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CustomAttributesFields from 'components/CustomAttributesFields';
import {
  CUSTOM_NAME_FORMAT_OPTION,
  DEFAULT_NAME_FORMAT,
  MAX_CUSTOM_ATTRIBUTES,
  STANDARD_NAME_FORMATS,
  newRow,
  parsePrefillCustomAttributes,
  type AttributeRow,
} from 'lib/custom-attributes';

const render = (initialRows?: AttributeRow[]) =>
  renderToStaticMarkup(createElement(CustomAttributesFields, { initialRows }));

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe('CustomAttributesFields', () => {
  it('renders zero rows by default with an enabled add control', () => {
    const html = render();
    assert.equal(count(html, 'placeholder="Name"'), 0);
    assert.match(html, /value="Add attribute"/);
    assert.doesNotMatch(html, /<input type="button"[^>]*disabled[^>]*value="Add attribute"/);
    assert.match(html, /<input type="hidden" name="customAttributes" value="\[\]"/);
  });

  it('disables the add control at the maximum', () => {
    const html = render(Array.from({ length: MAX_CUSTOM_ATTRIBUTES }, newRow));
    assert.equal(count(html, 'placeholder="Name"'), MAX_CUSTOM_ATTRIBUTES);
    assert.match(html, /<input type="button"[^>]*disabled[^>]*value="Add attribute"/);
  });

  it('offers the standard name formats plus Custom, with the default preselected', () => {
    const html = render([newRow()]);
    for (const f of STANDARD_NAME_FORMATS) assert.ok(html.includes(`value="${f}"`));
    assert.ok(html.includes(`value="${CUSTOM_NAME_FORMAT_OPTION}"`));
    assert.match(html, new RegExp(`<option value="${DEFAULT_NAME_FORMAT}" selected`));
  });

  it('shows the free-form URI input only for the Custom option', () => {
    assert.equal(count(render([newRow()]), 'custom name format'), 0);
    const custom = { ...newRow(), nameFormat: CUSTOM_NAME_FORMAT_OPTION, customNameFormat: 'urn:x:y' };
    const html = render([custom]);
    assert.equal(count(html, 'custom name format'), 1);
    assert.ok(html.includes('value="urn:x:y"'));
  });

  it('renders a prefilled row and serializes it into the hidden field', () => {
    const { rows } = parsePrefillCustomAttributes('[{"name":"department","value":"eng"}]');
    const html = render(rows);
    assert.ok(html.includes('value="department"'));
    assert.ok(html.includes('value="eng"'));
    assert.ok(html.includes('name="customAttributes"'));
    assert.ok(html.includes('&quot;name&quot;:&quot;department&quot;'));
  });
});
