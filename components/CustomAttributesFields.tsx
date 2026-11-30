import { useReducer, useState, type FormEvent } from 'react';
import {
  CUSTOM_NAME_FORMAT_OPTION,
  MAX_CUSTOM_ATTRIBUTES,
  STANDARD_NAME_FORMATS,
  rowsReducer,
  importSamlResponseAttributes,
  type NameIdSubject,
  rowsToInputs,
  validateAttributes,
  type AttributeRow,
} from 'lib/custom-attributes';

const inputClass =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary focus:ring-2 focus:ring-primary/30';
const buttonClass = 'rounded-md border border-gray-300 px-3 py-1 text-sm text-gray-700 hover:bg-gray-50';

const formatLabel = (format: string) => format.split(':').pop() ?? format;

export default function CustomAttributesFields({ initialRows = [] }: { initialRows?: AttributeRow[] }) {
  const [rows, dispatch] = useReducer(rowsReducer, initialRows);
  const [error, setError] = useState<string | undefined>();
  const [nameId, setNameId] = useState<NameIdSubject | undefined>();
  const [pasted, setPasted] = useState('');
  const [importMessage, setImportMessage] = useState<string | undefined>();

  const onImport = () => {
    const result = importSamlResponseAttributes(pasted);
    if (result.error) {
      setImportMessage(result.error);
      return;
    }
    dispatch({ type: 'set', rows: result.rows });
    setNameId(result.nameId);
    setError(undefined);
    setImportMessage(
      `Imported ${result.rows.length} attribute(s)${result.nameId ? `. NameID: ${result.nameId.value}` : ''}${result.warning ? `. ${result.warning}` : ''}`
    );
  };

  const serialized = JSON.stringify(rowsToInputs(rows));

  const onFormSubmit = (e: FormEvent<HTMLDivElement>) => {
    const result = validateAttributes(rowsToInputs(rows));
    if (!result.ok) {
      e.preventDefault();
      setError(result.error.message);
    } else {
      setError(undefined);
    }
  };

  return (
    <div
      className='col-span-2 space-y-2'
      data-testid='custom-attributes'
      // `submit` bubbles in React, so this runs for the enclosing form's submission.
      onSubmit={onFormSubmit}>
      <input type='hidden' name='customAttributes' value={serialized} />
      {nameId && (
        <>
          <input type='hidden' name='nameId' value={nameId.value} />
          <input type='hidden' name='nameIdFormat' value={nameId.format} />
        </>
      )}
      <div className='flex items-center justify-between'>
        <span className='text-sm font-medium text-gray-700'>Custom attributes</span>
        <input
          type='button'
          value='Add attribute'
          className={buttonClass}
          disabled={rows.length >= MAX_CUSTOM_ATTRIBUTES}
          onClick={() => dispatch({ type: 'add' })}
        />
      </div>

      <details className='rounded-md border border-gray-200 p-2'>
        <summary className='cursor-pointer text-sm text-gray-700'>Import from a SAML response</summary>
        <div className='mt-2 space-y-2'>
          <textarea
            aria-label='SAML response to import'
            placeholder='Paste a SAML response (XML or base64) to prefill the attributes below'
            rows={6}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            className={`${inputClass} font-mono`}
          />
          <input type='button' value='Import attributes' className={buttonClass} onClick={onImport} />
          {importMessage && (
            <p role='status' className='text-sm text-gray-700'>
              {importMessage}
            </p>
          )}
        </div>
      </details>

      {rows.map((row, index) => (
        <div key={index} className='grid grid-cols-2 gap-2 rounded-md border border-gray-200 p-2'>
          <input
            aria-label={`Attribute ${index + 1} name`}
            placeholder='Name'
            value={row.name}
            onChange={(e) => dispatch({ type: 'update', index, changes: { name: e.target.value } })}
            className={inputClass}
          />
          <input
            aria-label={`Attribute ${index + 1} value`}
            placeholder='Value'
            value={row.value}
            onChange={(e) => dispatch({ type: 'update', index, changes: { value: e.target.value } })}
            className={inputClass}
          />
          <select
            aria-label={`Attribute ${index + 1} name format`}
            value={row.nameFormat}
            onChange={(e) => dispatch({ type: 'update', index, changes: { nameFormat: e.target.value } })}
            className={inputClass}>
            {STANDARD_NAME_FORMATS.map((f) => (
              <option key={f} value={f}>
                {formatLabel(f)}
              </option>
            ))}
            <option value={CUSTOM_NAME_FORMAT_OPTION}>Custom</option>
          </select>
          <input
            type='button'
            value='Remove'
            className={buttonClass}
            onClick={() => dispatch({ type: 'remove', index })}
          />
          {row.nameFormat === CUSTOM_NAME_FORMAT_OPTION && (
            <input
              aria-label={`Attribute ${index + 1} custom name format`}
              placeholder='urn:example:attrname-format'
              value={row.customNameFormat}
              onChange={(e) =>
                dispatch({ type: 'update', index, changes: { customNameFormat: e.target.value } })
              }
              className={`${inputClass} col-span-2`}
            />
          )}
        </div>
      ))}

      {error && (
        <p role='alert' className='text-sm text-red-600'>
          {error}
        </p>
      )}
    </div>
  );
}
